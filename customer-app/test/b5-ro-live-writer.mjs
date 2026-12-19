// B5-RO (advisor 12-08 condition 1): the LIVE writer proof. Regenerates the reorder fixture from THIS tree's writer (5f's generator,
// xpizza-functions/test/b5-reorder-fixture.js) into a temp file, then runs the B5-RO matrix cell of capp-s7a2 against it
// (B5_RO_FIXTURE). The tracked fixture is never rewritten. Used by mutant b5ro-1 (a planted writer bug must kill the app's cell);
// green on an unmutated tree. Exit code = the cell's.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), APP = join(HERE, '..'), FN = join(APP, '..', 'xpizza-functions');
const dir = mkdtempSync(join(tmpdir(), 'b5-ro-')), out = join(dir, 'b5-reorder.json');
let rc = 1;
try {
  const gen = spawnSync(process.execPath, ['test/b5-reorder-fixture.js', '--out', out], { cwd: FN, stdio: 'inherit' });
  if (gen.status !== 0) { console.error('b5-ro-live-writer: the generator failed'); rc = gen.status || 1; }
  else rc = spawnSync(process.execPath, ['--test', '--test-name-pattern=B5-RO: every extras model', 'capp-s7a2.test.mjs'], { cwd: APP, stdio: 'inherit', env: { ...process.env, B5_RO_FIXTURE: out } }).status ?? 1;
} finally { rmSync(dir, { recursive: true, force: true }); }
process.exit(rc);
