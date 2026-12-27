/**
 * Durable JSON store for dsh-focused-workspaces.
 *
 * Guarantees:
 * - atomic writes via temp file + rename, serialised on one queue;
 * - optimistic CAS via `expectedRevision` (stale writes rejected, never overwrite);
 * - corrupt, invalid or unsupported data enters a write-locked recovery state;
 * - migration backups and restores are verified by reading the exact bytes back;
 * - external edits are watched while self-writes are ignored.
 */
import { readFileSync, copyFileSync, mkdirSync, unlinkSync, existsSync } from 'node:fs';
import { mkdir, writeFile, rename, readFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import { dirname, basename } from 'node:path';
import { normaliseStore } from './policy.mjs';

export class RevisionConflictError extends Error {
  constructor(currentRevision) {
    super('配置已被其他窗口或操作更新，请刷新后重试');
    this.name = 'RevisionConflictError';
    this.code = 'REVISION_CONFLICT';
    this.currentRevision = currentRevision;
  }
}

export class RecoveryRequiredError extends Error {
  constructor(recovery) {
    super(recovery?.message || '配置需要恢复，已停止写入');
    this.name = 'RecoveryRequiredError';
    this.code = 'RECOVERY_REQUIRED';
    this.statusCode = 423;
    this.recovery = recovery;
  }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

export class Store {
  constructor({ file, logger, onExternalChange } = {}) {
    this.file = file;
    this.logger = logger ?? console;
    this.onExternalChange = onExternalChange ?? (() => {});
    this.queue = Promise.resolve();
    this.sequence = 0;
    this.lastWrittenText = '';
    this.disposed = false;
    this.events = [];
    this.loadBackupPath = null;
    this.recoveryState = null;
    this.watchTimer = null;
    this.watcher = null;

    this.store = this.#loadInitial();
    if (!this.lastWrittenText) this.lastWrittenText = serialise(this.store);
  }

  get recovery() {
    return this.recoveryState ? { ...this.recoveryState } : null;
  }

  get recoveryRequired() {
    return Boolean(this.recoveryState);
  }

  #loadInitial() {
    let text;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        this.lastWrittenText = '';
        return normaliseStore(null);
      }
      this.enterRecovery('STORE_READ_FAILED', `读取配置失败，已停止写入：${messageOf(error)}`);
      this.lastWrittenText = '';
      return normaliseStore(null);
    }

    this.lastWrittenText = text;
    const inspected = this.#inspectText(text, { backupLabel: 'corrupt' });
    if (inspected.error) {
      this.loadBackupPath = inspected.backupPath;
      this.enterRecovery(inspected.code, `${inspected.error}；已停止写入，原文件保持不变`, inspected.backupPath);
      return inspected.store;
    }
    return inspected.store;
  }

  #inspectText(text, { backupLabel } = {}) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      const backupPath = backupLabel ? this.backup(backupLabel) : null;
      return {
        code: 'STORE_CORRUPT',
        error: `配置文件 JSON 损坏：${messageOf(error)}`,
        backupPath,
        store: normaliseStore(null),
      };
    }

    const issues = [];
    const store = normaliseStore(parsed, issues);
    if (issues.length) {
      const backupPath = backupLabel ? this.backup('invalid') : null;
      return {
        code: 'STORE_INVALID_DATA',
        error: `配置校验失败：${issues.join('；')}`,
        backupPath,
        store,
      };
    }
    return { store };
  }

  enterRecovery(code, message, backupPath = null) {
    if (this.recoveryState) return this.recoveryState;
    this.recoveryState = {
      code,
      message: String(message),
      at: Date.now(),
      storePath: this.file,
      backupPath: backupPath ?? null,
      rawAvailable: existsSync(this.file),
    };
    this.#record('error', message, backupPath ? { backup: backupPath } : {});
    return this.recoveryState;
  }

  #assertWritable() {
    if (this.recoveryState) throw new RecoveryRequiredError(this.recoveryState);
  }

  /** Copy the current file beside itself and verify the copy byte-for-byte before returning its path. */
  backup(label = 'backup') {
    const safeLabel = String(label).replace(/[^a-z0-9-]+/gi, '-') || 'backup';
    let target = '';
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      target = this.file.replace(/\.json$/i, '') + `.${safeLabel}-${stamp()}-${++this.sequence}.bak`;
      copyFileSync(this.file, target);
      const original = readFileSync(this.file);
      const copied = readFileSync(target);
      if (!original.equals(copied)) throw new Error('备份读回内容与原文件不一致');
      return target;
    } catch (error) {
      if (target) {
        try { unlinkSync(target); } catch { /* remove only a failed copy */ }
      }
      if (error?.code !== 'ENOENT') {
        this.logger?.warn?.(`[focused-workspaces] 无法备份配置：${messageOf(error)}`);
      }
      return null;
    }
  }

  #record(level, message, extra = {}) {
    this.events.push({ level, message, at: Date.now(), ...extra });
    if (this.events.length > 60) this.events.splice(0, this.events.length - 60);
  }

  recordEvent(level, message, extra = {}) {
    this.#record(level, message, extra);
  }

  get snapshot() {
    return this.store;
  }

  startWatching() {
    if (this.disposed || this.watcher) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      this.watcher = watch(dirname(this.file), { persistent: false }, (_event, filename) => {
        if (filename && String(filename) !== basename(this.file)) return;
        if (this.watchTimer) clearTimeout(this.watchTimer);
        this.watchTimer = setTimeout(() => {
          this.watchTimer = null;
          void this.#reloadExternal();
        }, 500);
      });
      this.watcher.on('error', (error) => {
        this.#record('warn', `配置目录监听中断：${messageOf(error)}`);
      });
    } catch (error) {
      this.#record('warn', `无法监听配置文件外部修改：${messageOf(error)}`);
    }
  }

  #reloadExternal() {
    if (this.disposed) return;
    // Run inside the same serial queue as local updates so an in-flight read never overwrites a newer local commit.
    const run = async () => {
      if (this.disposed) return;
      let text;
      try {
        text = await readFile(this.file, 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') {
          this.enterRecovery('STORE_MISSING', '配置文件已被移除，已停止写入；请恢复文件后重试');
        } else {
          this.enterRecovery('STORE_READ_FAILED', `重读外部修改失败，已停止写入：${messageOf(error)}`);
        }
        return;
      }
      if (this.disposed) return;
      if (text === this.lastWrittenText || text === serialise(this.store)) {
        this.lastWrittenText = text;
        return;
      }
      const inspected = this.#inspectText(text, { backupLabel: 'corrupt' });
      if (inspected.error) {
        this.loadBackupPath = inspected.backupPath;
        this.enterRecovery(inspected.code, `检测到外部修改但${inspected.error}；已保留最后有效快照并停止写入`, inspected.backupPath);
        return;
      }
      if (this.recoveryState) {
        this.#record('warn', '检测到配置文件已通过校验，请使用恢复入口重新读取以解除写入封锁');
        return;
      }
      const next = inspected.store;
      next.revision = Math.max(next.revision, this.store.revision) + 1;
      this.store = next;
      this.lastWrittenText = text;
      this.#record('warn', '已加载外部对配置文件的修改');
      try {
        this.onExternalChange(next);
      } catch (error) {
        this.logger?.error?.(`[focused-workspaces] 外部修改对账异常：${messageOf(error)}`);
      }
    };
    const task = this.queue.then(run, run);
    this.queue = task.then(() => undefined, () => undefined);
  }

  /**
   * Enqueue a pure mutation `(current) => nextStore | { store, result }`.
   * `expectedRevision` is checked inside the serialised queue so concurrent
   * callers are ordered without read-modify-write races.
   */
  update(mutator, { expectedRevision, backupLabel } = {}) {
    const run = async () => {
      if (this.disposed) throw new Error('配置存储已关闭');
      this.#assertWritable();
      if (expectedRevision !== undefined && expectedRevision !== this.store.revision) {
        throw new RevisionConflictError(this.store.revision);
      }
      const current = this.store;
      const produced = mutator(current);
      const nextRaw = produced && typeof produced === 'object' && 'store' in produced ? produced.store : produced;
      const result = produced && typeof produced === 'object' && 'store' in produced ? produced.result : undefined;
      if (nextRaw === current) return { store: current, result };
      const next = normaliseStore(nextRaw);
      next.revision = current.revision + 1;
      const text = serialise(next);

      let backupPath = null;
      if (backupLabel) {
        backupPath = this.backup(backupLabel);
        if (!backupPath) {
          const message = '自动迁移前无法备份配置，已停止写入';
          this.enterRecovery('MIGRATION_BACKUP_FAILED', message);
          const error = new Error(message);
          error.code = 'MIGRATION_BACKUP_FAILED';
          throw error;
        }
      }

      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${++this.sequence}.tmp`;
      try {
        await writeFile(tmp, text, 'utf8');
        await rename(tmp, this.file);
      } catch (error) {
        const message = `配置写入失败，已停止写入：${messageOf(error)}`;
        this.enterRecovery('STORE_WRITE_FAILED', message, backupPath);
        this.#record('error', message);
        throw error;
      }
      this.store = next;
      this.lastWrittenText = text;
      return { store: next, result, backupPath };
    };
    const nextPromise = this.queue.then(run, run);
    // Keep the internal chain fulfilled so one failed write never blocks later writes.
    this.queue = nextPromise.then(() => undefined, () => undefined);
    return nextPromise;
  }

  /** Re-read and validate the on-disk file; only a clean read clears the recovery lock. */
  retryLoad() {
    const run = async () => {
      if (this.disposed) throw new Error('配置存储已关闭');
      let text;
      try {
        text = readFileSync(this.file, 'utf8');
      } catch (error) {
        const message = error?.code === 'ENOENT'
          ? '配置文件不存在，无法重新读取'
          : `重新读取配置失败：${messageOf(error)}`;
        this.enterRecovery('STORE_READ_FAILED', message);
        return { recovery: this.recovery, reloaded: false };
      }
      const inspected = this.#inspectText(text, { backupLabel: 'invalid' });
      if (inspected.error) {
        this.loadBackupPath = inspected.backupPath;
        this.enterRecovery(inspected.code, `${inspected.error}；已停止写入，原文件保持不变`, inspected.backupPath);
        return { recovery: this.recovery, reloaded: false };
      }
      this.store = inspected.store;
      this.lastWrittenText = text;
      this.loadBackupPath = null;
      this.recoveryState = null;
      this.#record('warn', '配置已重新读取并通过校验，写入已恢复');
      return { recovery: null, reloaded: true };
    };
    const task = this.queue.then(run, run);
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  /** Read a downloadable copy: the original on disk or the migration/corruption backup recorded in recovery state. */
  readRecoveryFile(kind = 'original') {
    if (kind !== 'original' && kind !== 'backup') {
      const error = new Error('未知的恢复文件类型');
      error.statusCode = 400;
      throw error;
    }
    const path = kind === 'backup' ? this.recoveryState?.backupPath : this.file;
    if (!path) {
      const error = new Error(kind === 'backup' ? '当前没有可用的迁移备份' : '当前没有可读取的配置文件');
      error.statusCode = 404;
      throw error;
    }
    return { path, data: readFileSync(path) };
  }

  /** Restore only the server-recorded backup, after protecting current bytes and validating the restored file. */
  restoreBackup() {
    const run = async () => {
      if (this.disposed) throw new Error('配置存储已关闭');
      const source = this.recoveryState?.backupPath;
      if (!source) {
        const error = new Error('当前没有可恢复的备份');
        error.statusCode = 409;
        throw error;
      }
      let sourceBytes;
      try {
        sourceBytes = await readFile(source);
      } catch (error) {
        const wrapped = new Error(`读取备份失败：${messageOf(error)}`);
        wrapped.statusCode = 409;
        throw wrapped;
      }
      const inspected = this.#inspectText(sourceBytes.toString('utf8'));
      if (inspected.error) {
        const error = new Error(`备份不能恢复：${inspected.error}`);
        error.statusCode = 409;
        throw error;
      }
      const currentBackup = this.backup('before-restore');
      if (!currentBackup) {
        const error = new Error('恢复前无法备份当前配置，已放弃恢复');
        error.statusCode = 409;
        throw error;
      }
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${++this.sequence}.tmp`;
      try {
        await writeFile(tmp, sourceBytes);
        await rename(tmp, this.file);
      } catch (error) {
        const message = `恢复写入失败：${messageOf(error)}`;
        this.enterRecovery('STORE_WRITE_FAILED', message, currentBackup);
        this.#record('error', message);
        throw error;
      }
      const written = await readFile(this.file);
      const verified = this.#inspectText(written.toString('utf8'));
      if (verified.error || !written.equals(sourceBytes)) {
        const message = `恢复后校验失败：${verified.error ?? '文件字节与备份不一致'}`;
        this.enterRecovery('STORE_INVALID_DATA', message, currentBackup);
        throw new Error(message);
      }
      this.store = verified.store;
      this.lastWrittenText = written.toString('utf8');
      this.loadBackupPath = null;
      this.recoveryState = null;
      this.#record('info', '已从备份恢复配置并通过重读校验', { backup: currentBackup, restoredFrom: source });
      return { backupPath: currentBackup, restoredFrom: source };
    };
    const task = this.queue.then(run, run);
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  dispose() {
    this.disposed = true;
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.watchTimer = null;
    if (this.watcher) {
      try { this.watcher.close(); } catch { /* already closed */ }
      this.watcher = null;
    }
  }
}

function serialise(store) {
  return `${JSON.stringify(store, null, 2)}\n`;
}

function messageOf(error) {
  return String(error?.message ?? error);
}
