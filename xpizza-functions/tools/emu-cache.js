#!/usr/bin/env node
'use strict';
/* The Firebase emulator binary cache, shared by every slot (Codex #443 P2-5; tools/SLOTS-README.md).
 *
 * The installed CLI checks whether a jar exists and then copies the download straight into the SHARED cache dir
 * (firebase-tools lib/emulator/download.js), with no atomic publish. Two heavy slots starting cold at once could
 * overwrite each other or launch a half-written jar. So the cache is prepared ONCE, serialized, BEFORE both slots
 * start, and heavy.sh refuses to start while it is missing or wrong.
 *
 *   node tools/emu-cache.js check     exit 0 when every jar the runner can start is present with the CLI's own
 *                                     expected size + md5; else exit 1, naming each missing / bad jar
 *   node tools/emu-cache.js prepare   one at a time (the PREPARE LOCK below), download what is missing
 *                                     or bad with the CLI's own `firebase setup:emulators:<name>`, then check again.
 *                                     Idempotent: a good cache does nothing.
 *
 * THE PREPARE LOCK (Codex #444): a kernel-held listening socket on 127.0.0.1:LOCK_PORT — the same sentinel pattern as
 * tools/emu-alloc.js. Only the holder can release it (it closes its own server), and the kernel releases it when the
 * holder dies (even SIGKILL). There is no lock file, so there is no stale lock to reclaim, no reclaim race between two
 * contenders, and no half-written (empty) lock. LOCK_PORT 6399 sits just below the sentinel pool (6400-) and above the
 * tasks band's top (6390); emu-cache.test asserts that. SHERPA_EMU_CACHE_LOCK_PORT overrides it (tests only).
 *
 * The expected size / md5 / file name come from the INSTALLED CLI's downloadableEmulatorInfo.json, the same values
 * its own download verifies against, so this follows a CLI upgrade without edits.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');
const { bindSentinel, closeServer } = require('./emu-alloc');
const LOCK_PORT = 6399;
const lockPort = () => (process.env.SHERPA_EMU_CACHE_LOCK_PORT ? Number(process.env.SHERPA_EMU_CACHE_LOCK_PORT) : LOCK_PORT);

// the jars tools/emulator-run.js can start (SERVICE_LISTENERS: functions / auth / hub / logging download nothing)
const NEEDED = ['database', 'firestore', 'storage'];
const cacheDir = () => process.env.FIREBASE_EMULATORS_PATH || path.join(os.homedir(), '.cache', 'firebase', 'emulators');

function cliRoot() {
  const bin = execFileSync('/bin/sh', ['-c', 'command -v firebase'], { encoding: 'utf8' }).trim();
  if (!bin) throw new Error('firebase CLI not on PATH');
  let d = path.dirname(fs.realpathSync(bin));
  while (d !== path.dirname(d) && !fs.existsSync(path.join(d, 'lib', 'emulator', 'downloadableEmulatorInfo.json'))) d = path.dirname(d);
  if (!fs.existsSync(path.join(d, 'lib', 'emulator', 'downloadableEmulatorInfo.json'))) throw new Error(`no firebase-tools package above ${bin}`);
  return d;
}

function status() {
  const root = cliRoot(); const info = JSON.parse(fs.readFileSync(path.join(root, 'lib', 'emulator', 'downloadableEmulatorInfo.json'), 'utf8'));
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const rows = NEEDED.map((name) => {
    const d = info[name];
    if (!d || !d.downloadPathRelativeToCacheDir || !d.expectedSize || !d.expectedChecksum) return { name, ok: false, why: 'the installed CLI lists no download details' };
    const file = path.join(cacheDir(), d.downloadPathRelativeToCacheDir);
    if (!fs.existsSync(file)) return { name, file, ok: false, why: 'missing' };
    const size = fs.statSync(file).size;
    if (size !== d.expectedSize) return { name, file, ok: false, why: `size ${size} ≠ ${d.expectedSize}` };
    const md5 = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex');
    if (md5 !== d.expectedChecksum) return { name, file, ok: false, why: `md5 ${md5} ≠ ${d.expectedChecksum}` };
    return { name, file, ok: true, why: `v${d.version}` };
  });
  return { version, rows };
}

function report({ version, rows }) {
  for (const r of rows) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}: ${r.why}${r.file ? `  (${path.basename(r.file)})` : ''}`);
  const bad = rows.filter((r) => !r.ok);
  console.log(bad.length ? `emu-cache: ${bad.length} of ${rows.length} jar(s) missing or bad (firebase-tools ${version}) — run \`node tools/emu-cache.js prepare\` ONCE, before the slots`
    : `emu-cache: OK — ${rows.length} jars verified (firebase-tools ${version})`);
  return bad.length ? 1 : 0;
}

async function withLock(fn, { deadlineMs = 15 * 60 * 1000, pollMs = 1000 } = {}) {
  const port = lockPort(); const end = Date.now() + deadlineMs; let said = false; let lock;
  while (!(lock = await bindSentinel(port))) {   // null = held by a live holder (EADDRINUSE); any other bind error throws
    if (Date.now() > end) throw new Error(`the prepare lock 127.0.0.1:${port} is still held after ${Math.round(deadlineMs / 60000)} min`);
    if (!said) { console.log(`emu-cache: waiting for the prepare lock (127.0.0.1:${port}) — another prepare is running`); said = true; }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  try { return await fn(); } finally { await closeServer(lock); }
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'check') return report(status());
  if (cmd === 'prepare') return withLock(async () => {
    for (const r of status().rows.filter((x) => !x.ok)) {
      console.log(`emu-cache: preparing ${r.name} (${r.why})`);
      if (r.file && fs.existsSync(r.file)) fs.rmSync(r.file, { force: true });   // a wrong-size / wrong-md5 jar is replaced, never trusted
      const res = spawnSync('firebase', [`setup:emulators:${r.name}`], { stdio: 'inherit' });
      if (res.status !== 0) { console.error(`emu-cache: firebase setup:emulators:${r.name} failed (${res.status ?? res.signal})`); return 1; }
    }
    return report(status());
  });
  console.error('usage: node tools/emu-cache.js check | prepare'); return 2;
}

if (require.main === module) main().then((rc) => { process.exitCode = rc; }, (e) => { console.error(`emu-cache: ${e.message}`); process.exitCode = 1; });
module.exports = { status, NEEDED, cacheDir, withLock, LOCK_PORT };
