// Cross-platform test launcher: keeps temp files inside the workspace (avoids Windows sandbox EPERM).
import { mkdirSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = resolve(root, '.tmp-tests');
mkdirSync(tmpDir, { recursive: true });

const testFiles = readdirSync(resolve(root, 'tests'))
  .filter((f) => f.endsWith('.test.mjs'))
  .map((f) => resolve(root, 'tests', f));

const res = spawnSync(process.execPath, ['--test', '--test-isolation=none', ...testFiles], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, TEMP: tmpDir, TMP: tmpDir },
});
process.exit(res.status ?? 1);
