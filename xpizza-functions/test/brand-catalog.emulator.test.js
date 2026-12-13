'use strict';
require('./_emulator-required')('firestore');
/**
 * G7a A1 + B5-ONBOARD (PLAN-5f-B5-ONBOARD r2 §4, r3 §2–§3) — createBrandCatalog on the Firestore emulator with the real SDK.
 * Run: npm run test:brand-catalog
 * What the in-memory double cannot prove (it applies writes immediately: no isolation, no rollback): two callers at once,
 * one-sided collisions with real update times, and that a failed or overtaken creation leaves NO partial catalog.
 * The function under test is called unchanged; the cells steer timing only through the Firestore handle they pass in.
 */
const assert = require('assert');
const admin = require('firebase-admin');
const BC = require('../catalog/brand-catalog');
const { sourceRefOf } = require('../catalog/source-store');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('brand-catalog.emulator: FAILED — exited without completing'); process.exitCode = 1; } });
if (!admin.apps.length) admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-xpizza' });
const db = admin.firestore();
const STAMP = Date.now().toString(36);
const idOf = (tag) => `bc_${tag}_${STAMP}`;
const parentRef = (id) => db.collection('restaurants').doc(id);
const state = async (id) => {
  const [p, s] = [await parentRef(id).get(), await sourceRefOf(db, id).get()];
  const t = (x) => (x.exists ? `${x.updateTime.seconds}.${x.updateTime.nanoseconds}` : null);
  return { parent: p.exists ? p.data() : null, source: s.exists ? s.data() : null, at: [t(p), t(s)] };
};
const created = (id) => ({ parent: { catalog: { kind: 'brand', brand_id: id }, pricing_key_mode: 'id' }, source: BC.bootstrapSource(id) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// a gate N callers reach before any of them goes on (released after `ms` at the latest, so a cell can never hang)
function gate(count, ms = 4000) {
  let arrived = 0; let open; const p = new Promise((r) => { open = r; });
  const timer = setTimeout(open, ms);
  return { reach: async () => { arrived += 1; if (arrived >= count) { clearTimeout(timer); open(); } await p; }, arrived: () => arrived };
}
// the SAME Firestore, with the FIRST attempt of each transaction held at `entry` (before it starts) and at `read` (after both
// of its absence reads). A retry (the SDK re-running the function after a lost commit) passes straight through.
function steered({ entry = null, read = null, onCreate = null } = {}) {
  let attempts = 0;
  return {
    attempts: () => attempts,
    fs: {
      collection: (name) => db.collection(name),
      runTransaction: async (fn) => {
        if (entry) await entry.reach();
        return db.runTransaction(async (tx) => {
          attempts += 1; const first = attempts === 1; let reads = 0;
          return fn({
            get: async (ref) => { const s = await tx.get(ref); reads += 1; if (first && read && reads === 2) await read.reach(); return s; },
            create: (ref, d) => { if (onCreate) onCreate(ref); return tx.create(ref, d); },
            set: (ref, d, o) => (o === undefined ? tx.set(ref, d) : tx.set(ref, d, o)), update: (ref, d) => tx.update(ref, d), delete: (ref) => tx.delete(ref),
          });
        });
      },
    },
  };
}

(async () => {
  let reference;
  {   // the uncontended creation: the reference every other cell compares with
    const id = idOf('solo');
    assert.deepStrictEqual(await BC.createBrandCatalog(db, id), { ok: true, outcome: 'created' });
    const st = await state(id);
    assert.deepStrictEqual({ parent: st.parent, source: st.source }, created(id));
    assert.doesNotThrow(() => BC.validateBootstrapSource(st.source, id));
    assert.strictEqual((await db.collection('restaurants').doc(id).collection('meta').listDocuments()).length, 1, 'no active pointer: the source is the only meta document');
    reference = (x) => JSON.stringify({ parent: x.parent, source: x.source }).split(x.parent.catalog.brand_id).join('<id>');
    assert.deepStrictEqual(await BC.createBrandCatalog(db, id), { ok: true, outcome: 'already_created' });
    assert.deepStrictEqual(await state(id), st, 'a second call: contents and update times unchanged');
    ok('real SDK: creation writes exactly the parent marker + the bootstrap source with the pair; a second call writes nothing');
    reference.solo = reference(st);
  }
  {   // (4) two callers at once: BOTH past their checks before either commits ⇒ exactly one winner
    const id = idOf('race');
    const entry = gate(2); const read = gate(2);
    const [a, b] = [steered({ entry, read }), steered({ entry, read })];
    const out = await Promise.all([BC.createBrandCatalog(a.fs, id), BC.createBrandCatalog(b.fs, id)]);
    assert.deepStrictEqual([entry.arrived(), read.arrived()], [2, 2], '🔴 both absence reads happen INSIDE a transaction (both callers were past them before either wrote): a check outside one never arrives here');
    assert.deepStrictEqual(out.map((o) => o.outcome).sort(), ['already_created', 'created'], '🔴 exactly one winner; the loser is told already_created');
    const st = await state(id);
    assert.deepStrictEqual({ parent: st.parent, source: st.source }, created(id));
    assert.strictEqual(reference(st), reference.solo, 'the winner\'s documents are byte-identical to an uncontended creation');
    assert.ok(a.attempts() + b.attempts() >= 3, `the loser re-ran after losing the commit (attempts ${a.attempts()} + ${b.attempts()})`);
    ok('two simultaneous creations of one id: one winner, one already_created, no partial or doubled document');
  }
  {   // (5) one-sided collisions, with real update times
    for (const [tag, seed] of [['ponly', (id) => parentRef(id).create({ pricing_key_mode: 'name' })], ['sonly', (id) => sourceRefOf(db, id).create({ restaurant_id: id, anything: true })]]) {
      const id = idOf(tag); await seed(id); const before = await state(id);
      assert.deepStrictEqual(await BC.createBrandCatalog(db, id), { ok: true, outcome: 'already_created' });
      assert.deepStrictEqual(await state(id), before, `🔴 ${tag}: nothing written — no second document beside the one that was there`);
    }
    ok('a parent-only and a source-only collision: already_created, nothing written');
  }
  {   // (6) retry after create + a later edit
    const id = idOf('edit');
    await BC.createBrandCatalog(db, id);
    await sourceRefOf(db, id).update({ 'structure.categories': [{ id: 'entradas', name: 'Entradas' }] });
    await parentRef(id).update({ name: 'Marca' });
    const before = await state(id);
    assert.deepStrictEqual(await BC.createBrandCatalog(db, id), { ok: true, outcome: 'already_created' });
    assert.deepStrictEqual(await state(id), before);
    ok('a retry after the catalog was edited: contents and update times unchanged');
  }
  {   // (7a) the SOURCE write fails ⇒ the parent rolls back
    const id = idOf('fail');
    const target = sourceRefOf(db, id).path;
    // every way a source could be written is made to fail for THIS path only: inside the transaction, and directly on the reference
    const proto = Object.getPrototypeOf(sourceRefOf(db, id)); const real = { create: proto.create, set: proto.set };
    const boom = (p) => { if (p === target) throw new Error('planted: the source write failed'); };
    proto.create = function (...a) { boom(this.path); return real.create.apply(this, a); };
    proto.set = function (...a) { boom(this.path); return real.set.apply(this, a); };
    let err = null;
    try { await BC.createBrandCatalog(steered({ onCreate: (ref) => boom(ref.path) }).fs, id); } catch (e) { err = e; } finally { proto.create = real.create; proto.set = real.set; }
    assert.ok(err && /planted/.test(err.message), `the call fails with the write's error: ${err && err.message}`);
    assert.deepStrictEqual(await state(id), { parent: null, source: null, at: [null, null] }, '🔴 the parent does NOT exist: no partial catalog');
    assert.deepStrictEqual(await BC.createBrandCatalog(db, id), { ok: true, outcome: 'created' }, 'and the id is still creatable afterwards');
    ok('a failed source write leaves nothing behind: the parent is rolled back');
  }
  {   // (7b) another writer creates the source between this call's reads and its commit
    const id = idOf('lace');
    const read = gate(2, 6000);   // released by the cell below (the second arrival), or after 6 s
    const s = steered({ read });
    const call = BC.createBrandCatalog(s.fs, id);
    while (read.arrived() < 1) await sleep(20);   // the call has read both documents as absent and is held before its writes
    const foreign = { restaurant_id: id, by: 'another writer' };
    // Firestore may make this write WAIT for the open transaction (pessimistic locks) — so it is started, given time, and the
    // call is released; whichever commits first, the outcome must be whole.
    const other = sourceRefOf(db, id).create(foreign).then(() => 'landed', (e) => `refused:${e.code}`);
    await sleep(400);
    await read.reach();
    const [res, otherRes] = [await call.then((r) => r, (e) => ({ threw: String(e.message).slice(0, 80) })), await other];
    const st = await state(id);
    if (otherRes === 'landed') {
      assert.deepStrictEqual([res, st.parent, st.source], [{ ok: true, outcome: 'already_created' }, null, foreign], '🔴 the other writer won: already_created, and the parent does NOT exist beside a source this call did not write');
    } else {
      assert.deepStrictEqual([res, otherRes, { parent: st.parent, source: st.source }], [{ ok: true, outcome: 'created' }, 'refused:6', created(id)], 'this call won: both of its documents, whole; the other writer was refused');
    }
    console.log(`    (7b ordering on this run: the other writer ${otherRes}; attempts ${s.attempts()})`);
    ok('an interleaved foreign source write: in either ordering the catalog is whole — never this call\'s parent beside another writer\'s source');
  }
  FINISHED = true;
  console.log(`brand-catalog.emulator: OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('brand-catalog.emulator FAILED:', e); process.exit(1); });
