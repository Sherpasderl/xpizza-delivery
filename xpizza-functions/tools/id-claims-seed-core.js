'use strict';
// G7a A0 (PLAN-5f-G7a-catalog-foundation r2 §5) — the OWNER's one-time id-claim seed, the pure plan + the apply step.
// branches/id-claims.js refuses every new claim until this has run: it writes a claim for EVERY id already in use, so no new brand
// or branch can ever be given an id something else occupies.
//
//   planSeed({ brands, restaurants, reservations, opMaps, fsIds, claims })
//     → { claims: { [id]: { kind, brand_id, op_id } }, already, conflicts: [{ id, why }], uncovered: [id] }
//   · every brands/{b}                                  → { kind: 'brand', brand_id: b }   (its op when exactly one op-id mapping can be it; else 'seed')
//   · every rid a brand lists, every rid_reservations entry, every restaurants/{rid} holding a draft or an identity
//                                                       → { kind: 'location', brand_id }   (its op from the reservation / the draft /
//                                                          the op-id mapping that names it; else 'seed')
//   · a brand whose own id is also its location (a legacy brand: brand id == rid) is ONE tenant: one claim, kind 'brand'
//   · an id two DIFFERENT brands want, or an existing claim that differs from the plan → a CONFLICT: reported, nothing written for it
//   · a Firestore restaurants/{id} (catalog / config / statistics subtree, parent present or not) no planned claim covers
//                                                       → UNCOVERED: reported; the seed does not guess its tenant
//   runSeed({ db, fs, keys }, { apply, now }) → { plan, result, writes_on, refused? }   read ONCE → plan → apply; the ONE path the CLI
//     and the test worlds use. `keys(path)` = the SHALLOW key list of an RTDB node (tools/rtdb-shallow.js in production).
//   applySeed(db, plan, { now, writesOn }) → { written, kept, conflicts, seeded }   create-once per id; id_claims_meta/seeded is written
//     ONLY when the plan has no conflict and nothing uncovered and every claim landed.
//
// NO WRITER RUNS WHILE THE SEED DOES (Codex #620 P1-2, advisor 2026-12-03) — enforced HERE, the one place: --apply is refused unless
// the branch-write switch (platform_config/membership_writes_enabled, access/writes-flag.js) is OFF, and the switch is read again
// right before the marker is written. Runbook order: deploy A0 (every branch-writing function together) → the switch is OFF → dry
// run → --apply → enable. So the one discovery below is complete: nothing can allocate an id between it and the marker.
//
// NO OLD WRITER IS STILL RUNNING EITHER (Codex #633 P1, advisor 2026-12-04). Turning the switch OFF stops NEW admissions only: a
// request admitted a moment before can still be on its way to allocate an id. Every branch writer, old or new, works under its
// brand's lease (brand_ops/{brand}, branch-store.js runOp; the lease is taken within the function's 30 s life and lasts LEASE_MS),
// so the drain is verified here, not assumed:
//   · the dry run AND --apply REFUSE (`writer_active`) while ANY brand_ops lease is unexpired — read before the discovery;
//   · --apply also refuses (`drain_wait`) until the switch has been OFF for DRAIN_MS = LEASE_MS + a margin. The switch node is a
//     bare boolean, so the time it went OFF is the time the seed FIRST saw it OFF: the first --apply with the switch OFF records
//     id_claims_meta/writes_off = { at } (create-once) and answers `drain_wait`; a seed run that sees the switch ON removes it.
//     Keep the switch OFF from that first --apply until the seed is done: an ON → OFF flip the seed never saw is not visible
//     to it (the lease check still catches every writer that reached its lease).
// Runbook: deploy A0 → switch OFF → `--apply` (arms the drain, answers drain_wait) → wait DRAIN_MS → dry run → `--apply` → enable.
//
// BOUNDED DISCOVERY (Codex #620 P2-6). No root is downloaded. Each of the five RTDB roots (brands, branch_op_ids, rid_reservations,
// id_claims, restaurants) is listed SHALLOW (keys only), at most MAX_KEYS keys each — more ⇒ the run stops, nothing written. Then
// narrow reads by key: brands/{b}, branch_op_ids/{b}, rid_reservations/{rid}, id_claims/{id}, and for a restaurant ONLY
// restaurants/{rid}/draft and restaurants/{rid}/identity (never its orders, menu or config). Firestore: the restaurants document
// IDS only (parents present or not), fetched in PAGES of FS_PAGE through `fsPage(pageToken) → { ids, next }` (tools/firestore-ids.js
// in production) and stopped at the page where id MAX_KEYS + 1 appears (Codex #633 P2) — never the whole collection first.
// Work ≤ 6 listings + 6 × MAX_KEYS small reads, once per run.
// Names and counts only leave this module's callers (the CLI prints counts; ids are restaurant ids, never personal data).
const { claimPath, SEEDED_PATH, owns } = require('../branches/id-claims');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;
const SEED_OP = 'seed';
const MAX_KEYS = 5000;
const FS_PAGE = 500;
const WRITES_SWITCH = 'platform_config/membership_writes_enabled';
const WRITES_OFF_PATH = 'id_claims_meta/writes_off';
const OPS_ROOT = 'brand_ops';
const LEASE_MS = 10 * 60 * 1000;         // branch-store.js LEASE_MS (pinned equal by the seed test)
const DRAIN_MARGIN_MS = 2 * 60 * 1000;   // above the 30 s function life of every branch writer, with slack for clock skew
const DRAIN_MS = LEASE_MS + DRAIN_MARGIN_MS;

function planSeed({ brands, restaurants, reservations, opMaps, fsIds, claims }) {
  const B = isObj(brands) ? brands : {}; const R = isObj(restaurants) ? restaurants : {}; const RES = isObj(reservations) ? reservations : {};
  const M = isObj(opMaps) ? opMaps : {}; const C = isObj(claims) ? claims : {};
  const want = new Map();   // id → [owner…]
  const add = (id, owner) => { if (isStr(id)) want.set(id, [...(want.get(id) || []), owner]); };
  // the op that allocated a rid, when a record still says so
  const opOf = (brandId, rid) => {
    const r = RES[rid]; if (isObj(r) && r.brand_id === brandId && isStr(r.op_id)) return r.op_id;
    const d = isObj(R[rid]) ? R[rid].draft : null; if (isObj(d) && d.brand_id === brandId && isStr(d.op_id)) return d.op_id;
    for (const [opId, mp] of Object.entries(isObj(M[brandId]) ? M[brandId] : {})) if (isObj(mp) && mp.rid === rid) return opId;
    return SEED_OP;
  };
  // the op that created a brand: known only when the brand has exactly ONE op-id mapping that allocated a rid (its first draft's);
  // otherwise 'seed' — a replay of an unidentifiable old create op is then refused (the safe direction), never guessed
  const brandOpOf = (b) => { const ops = Object.entries(isObj(M[b]) ? M[b] : {}).filter(([, mp]) => isObj(mp) && isStr(mp.rid)); return ops.length === 1 && isObj(B[b].activation) && B[b].activation.state !== 'legacy' ? ops[0][0] : SEED_OP; };
  for (const b of Object.keys(B)) {
    add(b, { kind: 'brand', brand_id: b, op_id: isObj(B[b]) ? brandOpOf(b) : SEED_OP });
    for (const rid of Object.keys(isObj(B[b]) && isObj(B[b].locations) ? B[b].locations : {})) add(rid, { kind: 'location', brand_id: b, op_id: opOf(b, rid) });
  }
  for (const [rid, r] of Object.entries(RES)) if (isObj(r) && isStr(r.brand_id)) add(rid, { kind: 'location', brand_id: r.brand_id, op_id: opOf(r.brand_id, rid) });
  for (const [rid, node] of Object.entries(R)) {
    if (!isObj(node)) continue;
    if (isObj(node.draft) && isStr(node.draft.brand_id)) add(rid, { kind: 'location', brand_id: node.draft.brand_id, op_id: opOf(node.draft.brand_id, rid) });
    if (isObj(node.identity)) { const b = isStr(node.identity.brand_id) ? node.identity.brand_id : rid; add(rid, { kind: 'location', brand_id: b, op_id: opOf(b, rid) }); }
  }
  const out = { claims: {}, already: 0, conflicts: [], uncovered: [] };
  for (const [id, owners] of want) {
    const tenants = [...new Set(owners.map((o) => o.brand_id))];
    if (tenants.length > 1) { out.conflicts.push({ id, why: 'two_brands' }); continue; }
    // one tenant: a brand claim wins over its own location claim (a legacy brand IS its location); among location claims a real op wins over 'seed'
    const owner = owners.find((o) => o.kind === 'brand') || owners.find((o) => o.op_id !== SEED_OP) || owners[0];
    if (owners.some((o) => o.kind === 'location' && o.op_id !== SEED_OP && o.op_id !== owner.op_id && owner.kind === 'location')) { out.conflicts.push({ id, why: 'two_ops' }); continue; }
    const cur = C[id];
    if (cur != null) { if (owns(cur, owner)) { out.already += 1; continue; } out.conflicts.push({ id, why: 'claim_differs' }); continue; }
    out.claims[id] = { kind: owner.kind, brand_id: owner.brand_id, op_id: owner.op_id, inc: SEED_OP };   // inc: the seed's incarnation (id-claims.js)
  }
  const covered = new Set([...want.keys()]);
  for (const id of Array.isArray(fsIds) ? fsIds : []) if (isStr(id) && !covered.has(id)) out.uncovered.push(id);
  for (const id of Object.keys(C)) if (!covered.has(id)) out.conflicts.push({ id, why: 'claim_without_owner' });
  out.conflicts.sort((a, z) => (a.id < z.id ? -1 : 1)); out.uncovered.sort();
  return out;
}

async function applySeed(db, plan, { now = Date.now, writesOn = null } = {}) {
  const res = { written: 0, kept: 0, conflicts: 0, seeded: false };
  for (const [id, owner] of Object.entries(plan.claims)) {
    const r = await db.ref(claimPath(id)).transaction((cur) => (cur === null ? owner : undefined));   // create-once
    const val = r.snapshot.val();
    if (!owns(val, owner)) { res.conflicts += 1; continue; }
    if (r.committed) res.written += 1; else res.kept += 1;
  }
  if (!plan.conflicts.length && !plan.uncovered.length && res.conflicts === 0) {
    if (writesOn && (await writesOn())) { res.refused = 'writes_enabled'; return res; }   // a writer was enabled mid-run: the discovery may be stale — no marker
    await db.ref(SEEDED_PATH).transaction((cur) => (cur === null ? { at: now(), claims: plan.already + res.written + res.kept } : undefined));
    res.seeded = true;
  }
  return res;
}

// what the seed reads, in one place (the CLI and every test world go through it) — bounded, see the header
const tooMany = (root) => { const e = new Error(`id-claims-seed: more than ${MAX_KEYS} keys under ${root}`); e.code = 'seed_too_large'; return e; };
async function readInputs({ db, fsPage, keys }) {
  if (typeof keys !== 'function') throw new Error('id-claims-seed: a shallow key lister is required');
  const get = async (p) => (await db.ref(p).once('value')).val();
  const list = async (root) => { const k = await keys(root); if (!Array.isArray(k)) throw new Error(`id-claims-seed: no key list for ${root}`); if (k.length > MAX_KEYS) throw tooMany(root); return k; };
  const each = async (root) => { const out = {}; for (const k of await list(root)) out[k] = await get(`${root}/${k}`); return out; };
  const [brands, opMaps, reservations, claims] = [await each('brands'), await each('branch_op_ids'), await each('rid_reservations'), await each('id_claims')];
  const restaurants = {};
  for (const rid of await list('restaurants')) restaurants[rid] = { draft: await get(`restaurants/${rid}/draft`), identity: await get(`restaurants/${rid}/identity`) };
  return { brands, restaurants, reservations, opMaps, fsIds: await fsIdsOf(fsPage), claims };
}
// the Firestore restaurants ids, page by page; stops at the page that brings the count over the bound
async function fsIdsOf(fsPage) {
  if (typeof fsPage !== 'function') throw new Error('id-claims-seed: a Firestore id pager is required');
  const ids = []; let token = null;
  for (;;) {
    const page = await fsPage(token);
    if (!isObj(page) || !Array.isArray(page.ids)) throw new Error('id-claims-seed: no id page for firestore restaurants');
    ids.push(...page.ids);
    if (ids.length > MAX_KEYS) throw tooMany('firestore restaurants');
    if (!isStr(page.next)) return ids;
    token = page.next;
  }
}

// is any branch writer still at work? → the number of brand_ops records whose lease has not expired (bounded: keys, then one leaf each)
async function activeWriters({ db, keys }, now) {
  if (typeof keys !== 'function') throw new Error('id-claims-seed: a shallow key lister is required');
  const k = await keys(OPS_ROOT);
  if (!Array.isArray(k)) throw new Error(`id-claims-seed: no key list for ${OPS_ROOT}`);
  if (k.length > MAX_KEYS) throw tooMany(OPS_ROOT);
  let active = 0;
  for (const b of k) { const until = (await db.ref(`${OPS_ROOT}/${b}/lease/until`).once('value')).val(); if (!(Number.isFinite(until) && until <= now)) active += 1; }   // a record with no readable lease counts as active (fail closed)
  return active;
}

// the whole run: no writer at work → read ONCE → plan → (only with apply, only when the plan is clean, only with the write switch
// OFF for DRAIN_MS) write.
// → { plan: null | planSeed's, result: null | applySeed's, writes_on, refused?, active?, wait_ms? }
//   refused: 'writer_active' (a lease is unexpired — dry run and apply alike; no discovery is made) | 'writes_enabled' |
//            'drain_wait' (the switch has not been OFF long enough; wait_ms says how long is left)
async function runSeed({ db, fsPage, keys }, { apply = false, now = Date.now } = {}) {
  const writesOn = async () => (await db.ref(WRITES_SWITCH).once('value')).val() === true;
  const on = await writesOn();
  const active = await activeWriters({ db, keys }, now());
  if (active > 0) return { plan: null, result: null, writes_on: on, refused: 'writer_active', active };
  const plan = planSeed(await readInputs({ db, fsPage, keys }));
  if (!apply) return { plan, result: null, writes_on: on };
  if (on) { await db.ref(WRITES_OFF_PATH).remove(); return { plan, result: null, writes_on: true, refused: 'writes_enabled' }; }
  // the switch is OFF: since when? (create-once — the FIRST --apply that saw it OFF)
  const off = await db.ref(WRITES_OFF_PATH).transaction((cur) => (cur === null ? { at: now() } : undefined));
  const since = off.snapshot.val();
  const waited = isObj(since) && Number.isFinite(since.at) ? now() - since.at : -1;
  if (!(waited >= DRAIN_MS)) return { plan, result: null, writes_on: false, refused: 'drain_wait', wait_ms: DRAIN_MS - Math.max(waited, 0) };
  if (plan.conflicts.length || plan.uncovered.length) return { plan, result: null, writes_on: false };
  const result = await applySeed(db, plan, { now, writesOn });
  return { plan, result, writes_on: false, ...(result.refused ? { refused: result.refused } : {}) };
}

// ── the REPAIR (owner 2026-12-05, Codex #658 P2) ─────────────────────────────────────────────────────────────────────────────
// A STRAND is a claim nothing owns: no brand record, no listed / reserved / drafted / materialized location, no Firestore
// restaurants subtree under that id. It can be left by a writer that lost its lease and allocated late, then stopped. It is fail
// closed (the id just cannot be given out again) and no writer removes it: a claim is only ever released by the incarnation that
// wrote it. This is the ONE supported way to clear one — the owner's, by hand, with every writer drained.
//   runRepair({ db, fsPage, keys }, { apply, now }) → { strands: [{ id, kind, brand_id, op_id, inc }], kept_fs: [id], writes_on,
//                                                       refused?, active?, wait_ms?, removed?, changed? }
//   · the SAME drain rule as the seed: refused `writer_active` while any brand lease is unexpired (dry run too); --apply refused
//     with the switch ON (`writes_enabled`) or OFF for less than DRAIN_MS (`drain_wait`, armed by the same create-once stamp)
//   · a claim whose id has a Firestore restaurants subtree is NEVER removed (`kept_fs`: data lives under that id)
//   · --apply: per strand, FIRST the create-once record id_claims_meta/repairs/{id}~{inc} = { id, kind, brand_id, op_id, inc, at }
//     (ids only), THEN one transaction that removes the claim only while it is still EXACTLY the listed incarnation; the record
//     is then closed with `removed`. A claim that changed since the listing is left alone (`changed`).
const REPAIRS_ROOT = 'id_claims_meta/repairs';
const SAFE_KEY = /^[A-Za-z0-9_-]{1,200}$/;
const repairPath = (c) => `${REPAIRS_ROOT}/${c.id}~${c.inc}`;
async function runRepair({ db, fsPage, keys }, { apply = false, now = Date.now } = {}) {
  const writesOn = async () => (await db.ref(WRITES_SWITCH).once('value')).val() === true;
  const on = await writesOn();
  const active = await activeWriters({ db, keys }, now());
  if (active > 0) return { strands: [], kept_fs: [], writes_on: on, refused: 'writer_active', active };
  const inputs = await readInputs({ db, fsPage, keys });
  const plan = planSeed(inputs);
  const inFs = new Set(inputs.fsIds);
  const loose = plan.conflicts.filter((c) => c.why === 'claim_without_owner').map((c) => ({ id: c.id, ...inputs.claims[c.id] }));
  const ok = (c) => isStr(c.kind) && isStr(c.brand_id) && isStr(c.op_id) && isStr(c.inc) && SAFE_KEY.test(c.id) && SAFE_KEY.test(c.inc);
  const strands = loose.filter((c) => !inFs.has(c.id) && ok(c)).map((c) => ({ id: c.id, kind: c.kind, brand_id: c.brand_id, op_id: c.op_id, inc: c.inc }));
  const out = { strands, kept_fs: loose.filter((c) => inFs.has(c.id)).map((c) => c.id), malformed: loose.filter((c) => !inFs.has(c.id) && !ok(c)).length, writes_on: on };
  if (!apply) return out;
  if (on) { await db.ref(WRITES_OFF_PATH).remove(); return { ...out, refused: 'writes_enabled' }; }
  const off = await db.ref(WRITES_OFF_PATH).transaction((cur) => (cur === null ? { at: now() } : undefined));
  const since = off.snapshot.val();
  const waited = isObj(since) && Number.isFinite(since.at) ? now() - since.at : -1;
  if (!(waited >= DRAIN_MS)) return { ...out, refused: 'drain_wait', wait_ms: DRAIN_MS - Math.max(waited, 0) };
  let removed = 0; let changed = 0;
  for (const c of strands) {
    if ((await writesOn()) || (await activeWriters({ db, keys }, now())) > 0) return { ...out, removed, changed, refused: 'writes_enabled' };   // a writer appeared mid-run: stop
    await db.ref(repairPath(c)).transaction((cur) => (cur === null ? { ...c, at: now() } : undefined));   // the record FIRST, create-once
    let gone = false;
    await db.ref(claimPath(c.id)).transaction((cur) => { gone = isObj(cur) && owns(cur, c) && cur.inc === c.inc; return gone || cur === null ? null : undefined; });
    await db.ref(`${repairPath(c)}/removed`).set(gone);
    if (gone) removed += 1; else changed += 1;
  }
  return { ...out, removed, changed };
}

// counts only — what the CLI prints
const summary = (plan) => ({ to_claim: Object.keys(plan.claims).length, brands: Object.values(plan.claims).filter((o) => o.kind === 'brand').length,
  locations: Object.values(plan.claims).filter((o) => o.kind === 'location').length, already_claimed: plan.already, conflicts: plan.conflicts.length, uncovered: plan.uncovered.length });

const parseArgs = (argv) => {
  let apply = false; let repair = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project') { i++; continue; }
    if (a.startsWith('--project=')) continue;
    if (a === '--apply') { apply = true; continue; }
    if (a === '--repair') { repair = true; continue; }
    return { ok: false, error: 'unknown argument (only --project <id>, --repair and --apply are accepted)' };
  }
  return { ok: true, apply, repair };
};

module.exports = { planSeed, applySeed, readInputs, runSeed, runRepair, REPAIRS_ROOT, activeWriters, summary, parseArgs, SEED_OP, MAX_KEYS, FS_PAGE, WRITES_SWITCH, WRITES_OFF_PATH, LEASE_MS, DRAIN_MS };
