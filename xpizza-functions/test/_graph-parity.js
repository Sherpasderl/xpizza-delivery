'use strict';
// THE base-vs-candidate trace harness (moved from test/sdk-hosted-parity.emulator.test.js, rule 4: one copy; PAYOUTS S8b-L Codex #638 P2-2
// is its second user). For an emulator suite that compares the REAL exported handlers of a BASE commit with the working tree:
//   loadGraph(side, extraStubs)  a FRESH module graph per call — the BASE graph from git (the WHOLE transitive relative graph, so no
//                                candidate module ever leaks into it) or the TIP graph from disk; `shared` files load ONCE for the process
//                                (the one firebase-admin app). A stub is (exports, loadRel) ⇒ exports, keyed by repo-relative path;
//                                `loadRel` loads another module of the SAME graph.
//   recorder(rtdb, { reads })    every RTDB write (set / update / remove / push / transaction / setWithPriority), in order, with its
//                                CLIENT-side value (a server timestamp stays the {'.sv'} sentinel); a transaction also keeps its
//                                COMMITTED value (non-enumerable `resolved`: never compared, only used to identify server timestamps).
//                                With `reads` (Codex #644 P2-2), every get / once: its method, event, the FULL query (every orderBy* /
//                                equalTo / startAt / startAfter / endAt / endBefore / limitTo* with its arguments, in order) and the
//                                RETURNED value — all compared
//   markRequestEchoes(...)       a server timestamp resolved INSIDE the request, canonicalised only where a field EQUALS it exactly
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

const QUERY_METHODS = ['orderByChild', 'orderByKey', 'orderByValue', 'orderByPriority', 'equalTo', 'startAt', 'startAfter', 'endAt', 'endBefore', 'limitToFirst', 'limitToLast'];
// a transaction entry's COMMITTED value, kept off the compared shape
function withResolved(entry, v) { Object.defineProperty(entry, 'resolved', { value: v, enumerable: false, configurable: true, writable: true }); return entry; }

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
        return orig.apply(this, [wrapped, ...a.slice(1)]).then((res) => {
          entry.committed = !!(res && res.committed); entry.value = last === undefined ? null : last;
          withResolved(entry, res && res.snapshot ? JSON.parse(JSON.stringify(res.snapshot.val() === undefined ? null : res.snapshot.val())) : null);
          return res;
        });
      }
      entry.value = a[0] === undefined ? null : JSON.parse(JSON.stringify(a[0]));
      rec.on.push(entry);
      return orig.apply(this, a);
    };
  }
  if (reads) {
    // the query a read runs: every builder call is tagged on the query it returns (non-enumerable), so the read sees the whole chain
    for (const qm of QUERY_METHODS) {
      const p = protoWith(qm); const orig = p && p[qm]; if (typeof orig !== 'function') continue;
      p[qm] = function (...a) {
        const q = orig.apply(this, a);
        try { Object.defineProperty(q, '__gpq', { value: [...(this.__gpq || []), [qm, ...a.map((x) => (x === undefined ? null : x))]], enumerable: false, configurable: true }); } catch (_) {}
        return q;
      };
    }
    for (const op of ['get', 'once']) {
      const p = protoWith(op); const orig = p && p[op]; if (typeof orig !== 'function') continue;
      p[op] = function (...a) {
        if (!rec.on) return orig.apply(this, a);
        const entry = { op: 'read', method: op, ...(op === 'once' ? { event: typeof a[0] === 'string' ? a[0] : null } : {}), path: pathOf(this), query: this.__gpq || [], value: '<pending>' };
        rec.on.push(entry);
        const pr = orig.apply(this, a);
        return pr && typeof pr.then === 'function' ? pr.then((snap) => { entry.value = snap && typeof snap.val === 'function' ? JSON.parse(JSON.stringify(snap.val() === undefined ? null : snap.val())) : '<no-snapshot>'; return snap; }) : pr;
      };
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

// Codex #644 P2-1: a server timestamp resolved INSIDE this request is real wall-clock time, so a field that COPIES it differs per run.
// The resolved values are read EXACTLY: at each path a write's client value held {'.sv'} (the N-th such sentinel), the value stored
// there after the request (<TS:stored:N>), and for a transaction also its own committed value (`resolved`; the SDK resolves it
// locally, a few ms off the stored one: <TS:commit:N>). A number under an `at` / *_at key is replaced
// ONLY when it EQUALS one of them (→ <TS:commit:N> or <TS:stored:N>), on each side separately; anything else (T+1010 where the server said T+10)
// stays a number and is compared. Applied to the writes, the read values and the response body.
function markRequestEchoes(writes, after, body) {
  const R = new Map(); let N = 0;
  const isSv = (v) => !!v && typeof v === 'object' && v['.sv'] === 'timestamp' && Object.keys(v).length === 1;
  for (const e of writes) {
    if (e.op === 'read') continue;
    const visit = (v, rel, resolvedRoot, absPath) => {
      if (isSv(v)) {
        // Codex #647 P2-1: each sentinel N gets TWO distinct markers — <TS:commit:N> (a transaction's committed, SDK-local value) and
        // <TS:stored:N> (the value stored) — so a field copying the commit value never equals one copying the stored value. Where the
        // two numbers coincide, the stored marker is the one used (set last).
        N += 1;
        const c = resolvedRoot !== undefined ? at(resolvedRoot, rel) : undefined; const st = at(after, absPath);
        if (typeof c === 'number') R.set(c, `<TS:commit:${N}>`);
        if (typeof st === 'number') R.set(st, `<TS:stored:${N}>`);
        return;
      }
      if (!v || typeof v !== 'object') return;
      for (const [k, x] of Object.entries(v)) visit(x, `${rel}/${k}`, resolvedRoot, `${absPath}/${k}`);
    };
    if (e.op === 'transaction') visit(e.value, '', e.resolved == null ? null : e.resolved, e.path);
    else visit(e.value, '', undefined, e.path);
  }
  const fix = (v) => { if (!v || typeof v !== 'object') return v; for (const [k, x] of Object.entries(v)) { if (/(^|_)at$/.test(k) && typeof x === 'number' && R.has(x)) v[k] = R.get(x); else fix(x); } return v; };
  for (const e of writes) {
    // a read of the timestamp LEAF itself (tip-pref reads orders/{id}/created_at): the same exact rule on its path's last segment
    if (e.op === 'read' && typeof e.value === 'number' && /(^|_)at$/.test(e.path.split('/').pop()) && R.has(e.value)) e.value = R.get(e.value);
    else fix(e.value);
  }
  return { writes, body: fix(body) };
}

module.exports = { makeLoader, recorder, post, wipe, canon, markEchoes, markRequestEchoes, withResolved, at };
