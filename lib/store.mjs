/**
 * Durable JSON store for dsh-focused-workspaces.
 *
 * Guarantees:
 * - atomic writes via temp file + rename, serialised on one queue;
 * - optimistic CAS via `expectedRevision` (stale writes rejected, never overwrite);
 * - corrupt JSON backed up before falling back, never overwritten silently;
 * - external edits picked up via debounced directory watch (immune to Windows
 *   file-watch invalidation after atomic rename), ignoring self-writes.
 */
import { readFileSync, copyFileSync, mkdirSync } from 'node:fs';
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
    this.watchTimer = null;
    this.watcher = null;

    this.store = this.#loadInitial();
    if (!this.lastWrittenText) this.lastWrittenText = serialise(this.store);
  }

  #loadInitial() {
    let text;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') this.#record('warn', `读取配置失败，先按空配置运行：${messageOf(error)}`);
      this.lastWrittenText = '';
      return normaliseStore(null);
    }

    this.lastWrittenText = text;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      const backup = this.#backupCorrupt();
      this.loadBackupPath = backup;
      this.#record('error', `配置文件 JSON 损坏，已备份原文件后从空配置启动：${messageOf(error)}`, backup ? { backup } : {});
      return normaliseStore(null);
    }

    const normalised = normaliseStore(parsed);
    // Surface field-level drops without aborting the rest of the configuration.
    if (parsed && typeof parsed === 'object') {
      const droppedRules = rawObjectSize(parsed.rules) - Object.keys(normalised.rules).length;
      const droppedPresets = rawArrayLength(parsed.presets) - normalised.presets.length;
      const droppedGroups = rawArrayLength(parsed.groups) - normalised.groups.length;
      if (droppedRules > 0 || droppedPresets > 0 || droppedGroups > 0) {
        this.#record('warn', `配置中有字段格式不合法已跳过：规则 ${Math.max(0, droppedRules)} 条、预设 ${Math.max(0, droppedPresets)} 个、分组 ${Math.max(0, droppedGroups)} 个`);
      }
    }
    return normalised;
  }

  #backupCorrupt() {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const backup = this.file.replace(/\.json$/i, '') + `.corrupt-${stamp()}.bak`;
      copyFileSync(this.file, backup);
      return backup;
    } catch (error) {
      this.logger?.warn?.(`[focused-workspaces] 无法备份损坏配置：${messageOf(error)}`);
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
        if (error?.code !== 'ENOENT') this.#record('warn', `重读外部修改失败：${messageOf(error)}`);
        return;
      }
      if (this.disposed) return;
      if (text === this.lastWrittenText || text === serialise(this.store)) {
        this.lastWrittenText = text;
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        this.#record('warn', `检测到外部修改但 JSON 无法解析，已忽略本次外部改动：${messageOf(error)}`);
        return;
      }
      const next = normaliseStore(parsed);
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
  update(mutator, { expectedRevision } = {}) {
    const run = async () => {
      if (this.disposed) throw new Error('配置存储已关闭');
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

      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${++this.sequence}.tmp`;
      try {
        await writeFile(tmp, text, 'utf8');
        await rename(tmp, this.file);
      } catch (error) {
        this.#record('error', `配置写入失败：${messageOf(error)}`);
        throw error;
      }
      this.store = next;
      this.lastWrittenText = text;
      return { store: next, result };
    };
    const nextPromise = this.queue.then(run, run);
    // Keep the internal chain fulfilled so one failed write never blocks later writes.
    this.queue = nextPromise.then(() => undefined, () => undefined);
    return nextPromise;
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

function rawObjectSize(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).length : 0;
}

function rawArrayLength(value) {
  return Array.isArray(value) ? value.length : 0;
}
