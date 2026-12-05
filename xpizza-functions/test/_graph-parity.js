'use strict';
// THE base-vs-candidate trace harness (moved from test/sdk-hosted-parity.emulator.test.js, rule 4: one copy; PAYOUTS S8b-L Codex #638 P2-2
// is its second user). For an emulator suite that compares the REAL exported handlers of a BASE commit with the working tree:
//   loadGraph(side, extraStubs)  a FRESH module graph per call — the BASE graph from git (the WHOLE transitive relative graph, so no
//                                candidate module ever leaks into it) or the TIP graph from disk; `shared` files load ONCE for the process
//                                (the one firebase-admin app). A stub is (exports, loadRel) ⇒ exports, keyed by repo-relative path;
//                                `loadRel` loads another module of the SAME graph.
//   recorder(rtdb, { reads })    every RTDB write (set / update / remove / push / transaction / setWithPriority), in order, with its
//                                CLIENT-side value (a server timestamp stays the {'.sv'} sentinel); with `reads`, every get / once too
//   post(handler, body, headers) the response status, body and every header except date / connection / keep-alive (the ETag validated
//                                against the raw body)
//   wipe(rtdb, fs)               the emulator, refusing any non-local handle
//   canon(x), markEchoes(w, before)  random ids renamed in first-appearance order; a preserved server-timestamp echo canonicalised
const assert = require('assert');
const http = require('http');
const path = require('path');
const fsys = require('fs');
const Module = require('module');
const { execFileSync } = require('child_process');

function makeLoader({ repo, base, shared = new Set(), stubs = {} }) {
  const baseList = new Set(execFileSync('git', ['ls-tree', '-r', '--name-only', base], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n'));
  const readSrc = (side, repoRel) => (side === 'base' ? execFileSync('git', ['show', `${base}:${repoRel}`], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 }) : fsys.readFileSync(path.join(repo, repoRel), 'utf8'));
  const exists = (side, repoRel) => (side === 'base' ? baseList.has(repoRel) : fsys.existsSync(path.join(repo, repoRel)) && fsys.statSync(path.join(repo, repoRel)).isFile());
  function loadGraph(side, extraStubs = {}) {
    const mods = new Map();
    const all = { ...stubs, ...extraStubs };
    const resolveRel = (fromRepoRel, id) => {
      const abs = path.resolve(path.dirname(path.join(repo, fromRepoRel)), id);
      const rel = path.relative(repo, abs).replace(/\\/g, '/');
      for (const c of [rel, `${rel}.js`, `${rel}.json`, `${rel}/index.js`]) if (exists(side, c)) return c;
      throw new Error(`${side}: cannot resolve ${id} from ${fromRepoRel}`);
    };
    const load = (repoRel) => {
      if (shared.has(repoRel)) return require(path.join(repo, repoRel));
      if (mods.has(repoRel)) return mods.get(repoRel).exports;
      const filename = path.join(repo, repoRel);
      const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename));
      mods.set(repoRel, m);
      if (repoRel.endsWith('.json')) { m.exports = JSON.parse(readSrc(side, repoRel)); return m.exports; }
      const real = m.require.bind(m);
      m.require = (id) => (id.startsWith('.') ? load(resolveRel(repoRel, id)) : real(id));
      m._compile(readSrc(side, repoRel), filename);
      if (all[repoRel]) m.exports = all[repoRel](m.exports, load);
      return m.exports;
    };
    return load('xpizza-functions/index.js');
  }
  return { loadGraph, readSrc };
}

// the ORDERED recorder (client-side values; the same SDK serves both graphs). One per process.
function recorder(rtdb, { reads = false } = {}) {
  const rec = { on: null };
  const protoWith = (name) => { let p = Object.getPrototypeOf(rtdb.ref('x')); while (p && !Object.prototype.hasOwnProperty.call(p, name)) p = Object.getPrototypeOf(p); return p; };
  const pathOf = (r) => { try { return decodeURIComponent(new URL(r.toString()).pathname).replace(/^\//, ''); } catch (_) { return '?'; } };
  const refProto = protoWith('update');
  for (const op of ['set', 'update', 'remove', 'push', 'transaction', 'setWithPriority']) {
    const orig = refProto[op]; if (typeof orig !== 'function') continue;
    refProto[op] = function (...a) {
      if (!rec.on) return orig.apply(this, a);
      const entry = { op, path: pathOf(this) };
      if (op === 'transaction') {   // the CLIENT value: the update function's last return (the server resolves {'.sv'} on commit — real time)
        rec.on.push(entry); const fn = a[0]; let last;
        const wrapped = (cur) => { const v = fn(cur); last = v === undefined ? '<abort>' : JSON.parse(JSON.stringify(v === null ? null : v)); return v; };
        return orig.apply(this, [wrapped, ...a.slice(1)]).then((res) => { entry.committed = !!(res && res.committed); entry.value = last === undefined ? null : last; return res; });
      }
      entry.value = a[0] === undefined ? null : JSON.parse(JSON.stringify(a[0]));
      rec.on.push(entry);
      return orig.apply(this, a);
    };
  }
  if (reads) {
    for (const op of ['get', 'once']) {
      const p = protoWith(op); const orig = p && p[op]; if (typeof orig !== 'function') continue;
      p[op] = function (...a) { if (rec.on) rec.on.push({ op: 'read', path: pathOf(this) }); return orig.apply(this, a); };
    }
  }
  return { start: () => { rec.on = []; }, stop: () => { const w = rec.on || []; rec.on = null; return w; }, pause: () => { const w = rec.on; rec.on = null; return w; }, resume: (w) => { rec.on = w; } };
}

function post(handler, body, headers = {}) {
  const express = require('express');
  return new Promise((resolve, reject) => {
    const w = express(); w.use(express.json({ limit: '1mb' })); w.use(handler);
    const s = http.createServer(w).listen(0, '127.0.0.1', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${s.address().port}/`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
        const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
        const hdr = {}; r.headers.forEach((v, k) => { if (!['date', 'connection', 'keep-alive', 'etag'].includes(k)) hdr[k] = v; });
        // Codex r3 P2-2: the ETag is a hash of the RAW body (random ids), so its VALUE differs per run; it is VALIDATED here against
        // this response's own raw body with the same library Express uses, and its presence + weak/strong semantics are compared
        const tag = r.headers.get('etag');
        if (tag != null) { const weak = tag.startsWith('W/'); hdr.etag = { present: true, weak, matchesBody: tag === require('etag')(t, { weak }) }; }
        s.close(() => resolve({ status: r.status, json: j, text: t, headers: hdr }));
      } catch (e) { s.close(() => reject(e)); }
    });
  });
}

async function wipe(rtdb, fs) {
  const url = rtdb.ref().toString();
  assert.match(url, /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//, `🔴 refusing to wipe: the RTDB handle resolves to ${url}`);
  assert.match(String(process.env.FIRESTORE_EMULATOR_HOST || ''), /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/, '🔴 refusing to wipe: Firestore is not the local emulator');
  for (const c of await fs.listCollections()) await fs.recursiveDelete(c);
  await rtdb.ref().remove();
}

// random ids renamed in first-appearance order (type-preserving otherwise)
function canon(x) {
  const seen = new Map(); const rename = (s) => { if (!seen.has(s)) seen.set(s, `<id${seen.size + 1}>`); return seen.get(s); };
  const TOKEN_KEY = /(attempt_id|poll_token|tracking_token|claim_id|hosted_order_id|active_attempt_id)$/;
  const toks = new Set();
  (function scan(v, k) { if (v && typeof v === 'object') { for (const [kk, vv] of Object.entries(v)) { if (/^(payment_attempts|order_tracking)\//.test(String(kk)) || /^-[A-Za-z0-9_-]{19}$/.test(kk)) toks.add(kk.split('/')[1] || kk); scan(vv, kk); } } else if (typeof v === 'string' && TOKEN_KEY.test(String(k || ''))) toks.add(v); })(x);
  for (const e of (x.writes || [])) { const m = e.path.match(/^(?:payment_attempts|order_tracking)\/([^/]+)/); if (m) toks.add(m[1]); const p = e.path.match(/\/(-[A-Za-z0-9_-]{19})/); if (p) toks.add(p[1]); }
  const sorted = [...toks].filter(Boolean).sort((p, q) => q.length - p.length);
  const fix = (s) => { let o = s; for (const t of sorted) if (o.includes(t)) o = o.split(t).join(rename(t)); return o; };
  return JSON.parse(fix(JSON.stringify(x)));
}
// Codex r3 P2-1: a numeric created_at is canonicalised ONLY when it is an IDENTIFIED server-timestamp echo — the database held that
// EXACT value at that path BEFORE the request (a server-resolved {'.sv'} from an earlier write) and this write PRESERVES it.
// Every other number (application-clock timestamps included, e.g. rewards-reserve's) is compared EXACTLY.
const at = (root, p) => p.split('/').filter(Boolean).reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), root);
function markEchoes(writes, before) {
  for (const e of writes) {
    if (e.op === 'read') continue;   // (the read records this helper adds are never values)
    const visit = (v, p) => {
      if (!v || typeof v !== 'object') return v;
      for (const [k, x] of Object.entries(v)) {
        const q = `${p}/${k}`;
        if (k === 'created_at' && typeof x === 'number') { if (at(before, q) === x) v[k] = '<server-ts-echo>'; }
        else visit(x, q);
      }
      return v;
    };
    if (e.op === 'update' && e.value && typeof e.value === 'object') {   // a multi-path patch: each key is a path below e.path
      for (const [k, x] of Object.entries(e.value)) {
        const q = `${e.path}/${k}`;
        if (/(^|\/)created_at$/.test(k) && typeof x === 'number') { if (at(before, q) === x) e.value[k] = '<server-ts-echo>'; }
        else visit(x, q);
      }
    } else visit(e.value, e.path);
  }
  return writes;
}

module.exports = { makeLoader, recorder, post, wipe, canon, markEchoes, at };
