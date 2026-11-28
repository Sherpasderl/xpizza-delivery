'use strict';
/* tools/emu-cache.js — the shared emulator jar cache (SLOTS-README; Codex #443 P2-5, #444 #2).
 * Every lock cell runs on a PRIVATE ephemeral port (XPIZZA_EMU_CACHE_LOCK_PORT) and a private temp cache, so it never
 * contends with a real `prepare` or touches ~/.cache/firebase/emulators.
 * Run: node tools/emu-cache.test.js
 */
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const EE = require('../lib/emulator-endpoint');
const A = require('./emu-alloc');
const C = require('./emu-cache');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen({ port: 0, host: '127.0.0.1' }, () => { const p = s.address().port; s.close(() => res(p)); }); });
const childEnv = (extra) => { const env = { ...process.env, ...extra }; if (env.NODE_OPTIONS) env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/--require[= ]\S*count-marks\.js/g, '').trim(); if (!env.NODE_OPTIONS) delete env.NODE_OPTIONS; return env; };
// a child that takes the prepare lock, prints «A <t>» when it holds it and «R <t>» just before releasing, after holdMs
const HOLDER = (holdMs) => `const C=require(${JSON.stringify(path.join(__dirname, 'emu-cache.js'))});C.withLock(async()=>{process.stdout.write('A '+Date.now()+'\\n');await new Promise(r=>setTimeout(r,${holdMs}));process.stdout.write('R '+Date.now()+'\\n');},{pollMs:50,deadlineMs:20000}).then(()=>process.exit(0),(e)=>{console.error(e.message);process.exit(1)});`;
const run = (env, holdMs) => new Promise((res) => { const c = spawn(process.execPath, ['-e', HOLDER(holdMs)], { env: childEnv(env) }); let out = ''; c.stdout.on('data', (d) => { out += d; }); c.on('exit', (code) => res({ code, out })); });
const times = (out) => Object.fromEntries(out.trim().split('\n').map((l) => l.split(' ')).map(([k, t]) => [k, Number(t)]));

(async () => {
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'emu-cache-test-'));
  try {
    // ── 1. the lock port is disjoint from every emulator band of every slot and from the sentinel / fixture / handoff ranges ──
    {
      const bands = new Set(); for (let s = 0; s < A.SLOTS; s++) for (const p of Object.values(EE.planPorts(s * 10))) bands.add(p);
      const reserved = [A.SENTINEL_BASE, A.FIXTURE_SENTINEL_BASE, A.FIXTURE_SENTINEL_BASE + A.SLOTS].flatMap((b) => [...Array(A.SLOTS).keys()].map((s) => b + s));
      assert.ok(!bands.has(C.LOCK_PORT) && !reserved.includes(C.LOCK_PORT) && !(C.LOCK_PORT >= 8000 && C.LOCK_PORT <= 8079), `🔴 the prepare lock port ${C.LOCK_PORT} overlaps a band / a sentinel range`);
      ok(`the prepare lock port ${C.LOCK_PORT} is clear of all ${bands.size} band ports and the sentinel / fixture / handoff ranges`);
    }
    const port = await freePort(); const env = { XPIZZA_EMU_CACHE_LOCK_PORT: String(port), FIREBASE_EMULATORS_PATH: tmpCache };
    // ── 2. CONCURRENT CONTENDERS: two prepares at once hold the lock one after the other, never together ──────────────────────
    {
      const [x, y] = await Promise.all([run(env, 700), run(env, 700)]);
      assert.strictEqual(x.code, 0, `premise — contender 1 ran: ${x.out}`); assert.strictEqual(y.code, 0, `premise — contender 2 ran: ${y.out}`);
      const [p, q] = [times(x.out), times(y.out)].sort((u, v) => u.A - v.A);
      assert.ok(p.A && p.R && q.A && q.R, 'premise — both reported their hold');
      assert.ok(q.A >= p.R, `🔴 two prepares held the lock at once: [${p.A}, ${p.R}] and [${q.A}, ${q.R}]`);
      ok('two concurrent prepares hold the lock one after the other — never together');
    }
    // ── 3. A KILLED HOLDER: SIGKILL mid-hold leaves nothing to reclaim — the next prepare gets the lock at once ───────────────
    {
      const holder = spawn(process.execPath, ['-e', HOLDER(60000)], { env: childEnv(env) });
      await new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('🔴 the holder did not take the lock within 10 s')), 10000);
        holder.stdout.once('data', () => { clearTimeout(t); res(); }); holder.once('exit', (c) => { clearTimeout(t); rej(new Error(`holder exited ${c}`)); }); });
      try {
        assert.strictEqual(await A.bindSentinel(port), null, 'premise — the live holder owns the lock');
        holder.kill('SIGKILL'); await new Promise((r) => holder.once('exit', r));
        const t0 = Date.now(); let got = false;
        await C.withLock(async () => { got = true; }, { pollMs: 50, deadlineMs: 5000 });
        assert.ok(got && Date.now() - t0 < 2000, `🔴 a SIGKILLed holder's lock was not released at once (${Date.now() - t0} ms)`);
      } finally { if (holder.exitCode === null && holder.signalCode === null) holder.kill('SIGKILL'); }
      ok('a SIGKILLed holder leaves no stale lock: the next prepare takes it at once');
    }
    // ── 4. NOTHING ON DISK: the lock writes no file (no empty / half-written lock can ever exist) ───────────────────────────
    {
      await C.withLock(async () => { assert.deepStrictEqual(fs.readdirSync(tmpCache), [], '🔴 the lock wrote into the cache dir'); }, { pollMs: 50, deadlineMs: 5000 });
      assert.deepStrictEqual(fs.readdirSync(tmpCache), [], '🔴 the lock left a file behind');
      ok('the lock is a kernel socket only: no lock file is ever written, so none can be left empty or stale');
    }
    // ── 5. CHECK: missing and wrong-size jars are named and fail (exit 1); the CLI's expected values are what is compared ──
    {
      const cli = path.join(__dirname, 'emu-cache.js');
      const r1 = spawnSync(process.execPath, [cli, 'check'], { env: childEnv({ FIREBASE_EMULATORS_PATH: tmpCache }), encoding: 'utf8' });
      assert.strictEqual(r1.status, 1, '🔴 an empty cache passed check'); assert.match(r1.stdout, /database: missing/, 'the missing jar is named');
      const db = C.status().rows.find((r) => r.name === 'database');   // the real cache's row: its file name
      fs.writeFileSync(path.join(tmpCache, path.basename(db.file)), 'not a jar');
      const r2 = spawnSync(process.execPath, [cli, 'check'], { env: childEnv({ FIREBASE_EMULATORS_PATH: tmpCache }), encoding: 'utf8' });
      assert.strictEqual(r2.status, 1, '🔴 a wrong-size jar passed check'); assert.match(r2.stdout, /database: size 9 ≠/, 'the wrong size is named');
      ok('check fails (exit 1) on a missing jar and on a wrong-size jar, naming each');
    }
  } finally { fs.rmSync(tmpCache, { recursive: true, force: true }); }
  console.log(`emu-cache.test: OK (${n})`);
})().catch((e) => { console.error(e && e.message ? e.message : e); process.exit(1); });
