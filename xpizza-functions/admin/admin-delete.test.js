'use strict';
// B13 S5b (PLAN-5f-G6-B13-admin-cores r1 §3, r2 §1 §2 §6, r3 §2; PLAN-5f-B13-S5b-delta + the advisor's 12-16 add and 12-17 conditions) —
// adminDeleteDraftBrand: a restaurant that never opened is removed, its ids retired, its name freed. Every world is built by the REAL
// writers (test/_activation-world.js), then the REAL wrapper (admin/endpoint.js) and the REAL audit sweep in the fake's seams.
//   AD-DRAFT        a draft-only brand: gone everywhere, ids retired, tombstones left, ONE committed record
//   AD-AGAIN        the same NAME again ⇒ 200, a NEW id, invite rev 1 — also after a create that stopped half-way (both cases)
//   AD-MATERIALIZED a materialized + configured + paired brand with an accepted owner: devices revoked, config gone, the owner's login empty
//   AD-REFUSED      ever activated / a published menu / a stale generation ⇒ refused, NOTHING changed
//   AD-LAST-DRAFT   deleting a brand's only draft through the draft delete ⇒ brand_last_draft (the store, E10 and the CLI share it)
//   AD-REPLAY       the same op_id ⇒ the same 200; another request under it ⇒ op_conflict; the ORIGINAL create replayed ⇒ id_retired
// Run: node admin/admin-delete.test.js
const assert = require('assert');
const { world, quiet, clone, LOC, COPY, READY_TIME } = require('../test/_activation-world');
const S = require('../branches/branch-store');
const CLAIMS = require('../branches/id-claims');
const CF = require('../catalog/catalog-firestore');
const { sourceRefOf } = require('../catalog/source-store');
const { parentRefOf } = require('../catalog/brand-catalog');

let n = 0; const fails = [];
let finished = false;
process.on('exit', (code) => { if (!finished && code === 0) { console.log(`admin-delete: the run ended before its last cell (${n} passed)`); process.exitCode = 1; } });
async function cell(label, fn) { try { await fn(label.split(':')[0]); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label.split(':')[0]}: ${e.message}`); } }

let opn = 0;
const del = (w, b, opId = `delete-op-${String(++opn).padStart(4, '0')}`, gen = w.gen(b), at) => w.call('adminDeleteDraftBrand', { brand_id: b, op_id: opId, expected_generation: gen }, at === undefined ? w.tick() : at);
const outcomes = (w, op) => w.records().filter((r) => r.op === op).map((r) => String(r.outcome).split(':')[0]).sort();
const docOf = async (ref) => { const s = await ref.get(); return s.exists ? s.data() : null; };
// everything the database holds, audit bookkeeping aside — for «nothing changed»
const AUDIT_ROOTS = ['admin_audit', 'admin_audit_outbox', 'admin_audit_last', 'admin_audit_done'];
const everything = (w) => { const all = clone(w.db.get('') || {}); for (const k of AUDIT_ROOTS) delete all[k]; return all; };
// what a finished delete leaves, asserted in every cell that deletes
async function assertGone(w, L, c, { rids = [c.rid] } = {}) {
  const b = c.brandId;
  assert.strictEqual(w.db.get(`brands/${b}`), null, `${L}: the brand record is gone`);
  assert.strictEqual(w.db.get(`brand_ops/${b}`), null, `${L}: the lock is released`);
  assert.deepStrictEqual((await require('../branches/branch-check').checkBrand(w.db, b, { now: w.tick() })).findings, [], `${L}: the consistency check finds nothing left over`);
  assert.strictEqual((await w.call('adminGetBrand', { brand_id: b })).status, 404, `${L}: adminGetBrand answers not_found`);
  const roster = w.db.get(`brand_members/${b}`);
  assert.deepStrictEqual(Object.keys(roster).sort(), ['_closed', 'closed_at'], `${L}: the roster is exactly its tombstone: ${JSON.stringify(roster)}`);
  assert.strictEqual(roster._closed, true, `${L}: the roster tombstone is closed`);
  const pub = w.db.get(`public/brands/${b}`);
  assert.ok(pub && pub.deleted === true && Number.isSafeInteger(pub.source.gen) && Object.keys(pub).sort().join() === 'deleted,source', `${L}: the public listing is the tombstone: ${JSON.stringify(pub)}`);
  const claim = w.db.get(CLAIMS.claimPath(b));
  assert.ok(claim && claim.retired === true && claim.kind === 'brand' && claim.op_id === undefined, `${L}: the brand id is retired: ${JSON.stringify(claim)}`);
  for (const rid of rids) {
    const node = w.db.get(`restaurants/${rid}`);
    assert.deepStrictEqual([Object.keys(node || {}).sort(), (node || {}).handhelds], [['draft_seq', 'handhelds'], { _closed: true }], `${L}: restaurants/${rid} keeps only the draft count and its shut device registry: ${JSON.stringify(node).slice(0, 200)}`);
    const rc = w.db.get(CLAIMS.claimPath(rid));
    assert.ok(rc && rc.retired === true && rc.kind === 'location' && rc.op_id === undefined, `${L}: the rid ${rid} is retired: ${JSON.stringify(rc)}`);
    assert.strictEqual(w.db.get(`rid_reservations/${rid}`), null, `${L}: no reservation left for ${rid}`);
    assert.strictEqual(w.db.get(`restaurants/${rid}/platform_config`), null, `${L}: no config projection left for ${rid}`);
    assert.strictEqual(await docOf(require('../platform-config/source').sourceRef(w.fs, rid)), null, `${L}: no config source left for ${rid}`);
  }
  for (const [k, m] of Object.entries(w.db.get(`branch_op_ids/${b}`) || {})) assert.deepStrictEqual(m, { retired: true }, `${L}: the op-id mapping ${k} is retired`);
  assert.strictEqual(w.db.get(`catalog_integrity/${b}`), null, `${L}: no integrity node left`);
  assert.strictEqual(await docOf(parentRefOf(w.fs, b)), null, `${L}: the catalog's parent marker is gone`);
  const src = await docOf(sourceRefOf(w.fs, b));
  assert.ok(src && src.state === 'closed' && src.restaurant_id === b && Object.keys(src).sort().join() === 'closed_at,restaurant_id,state', `${L}: the catalog source is exactly the closed marker: ${JSON.stringify(src).slice(0, 200)}`);
  assert.strictEqual(await CF.getActiveVersionId(w.fs, b), null, `${L}: no active menu pointer`);
  assert.deepStrictEqual([...w.fs._raw.keys()].filter((k) => k.startsWith(`restaurants/${b}/`) && !k.startsWith(`restaurants/${b}/versions/`)), [`restaurants/${b}/meta/source`], `${L}: of the catalog only the closed marker is left`);
}

(async () => {
  await cell('AD-DRAFT: a draft-only brand is removed — record, roster, listing, catalog, draft; ids retired; ONE committed audit record', async (L) => {
    const w = await world();
    const c = await w.create();
    const other = await w.create('Pupusería Luna', 'Centro');
    const otherBefore = clone({ brand: w.db.get(`brands/${other.brandId}`), node: w.db.get(`restaurants/${other.rid}`), roster: w.db.get(`brand_members/${other.brandId}`) });
    const inviteBefore = w.db.get(`member_invites/${c.inviteId}`);
    assert.strictEqual(inviteBefore.state, 'open', `${L}: setup — the owner invite is open`);
    const createOp = Object.entries(w.db.get('admin_ops')).find(([, v]) => v.brand_id === c.brandId)[0];
    const r = await del(w, c.brandId);
    assert.deepStrictEqual([r.status, r.body], [200, { ok: true, brand_id: c.brandId, outcome: 'committed' }], `${L}: ${JSON.stringify(r.body)}`);
    await assertGone(w, L, c);
    assert.strictEqual(w.db.get(`member_invites/${c.inviteId}`).state, 'cancelled', `${L}: the owner invite is cancelled`);
    assert.strictEqual(w.db.get(`admin_ops/${createOp}`).superseded_by_delete, true, `${L}: the create receipt is kept, marked superseded`);
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['committed'], `${L}: one committed record`);
    assert.deepStrictEqual(clone({ brand: w.db.get(`brands/${other.brandId}`), node: w.db.get(`restaurants/${other.rid}`), roster: w.db.get(`brand_members/${other.brandId}`) }), otherBefore, `${L}: another brand is untouched`);
    const rec = w.record();
    assert.ok(!/taquer|sol|duena|@|\+504/i.test(JSON.stringify(rec).replace(c.brandId, '').replace(c.rid, '')), `${L}: the audit record carries ids and numbers only: ${JSON.stringify(rec)}`);
  });

  await cell('AD-AGAIN: the same name again ⇒ 200 on a NEW id with invite rev 1 — after a whole create, and after a create that stopped at the catalog or at the invite', async (L) => {
    for (const stop of ['none', 'catalog', 'invite']) {
      const w = await world();
      const body = { op_id: 'create-half-0001', name: 'Taquería Sol', first_branch: { location_name: 'Centro', phone: '+50499990000', hours: require('../test/_activation-world').H7, prep_default_min: 20 }, owner: { name: 'Dueña Uno', email: 'duena@taqueria.hn' } };
      let first;
      if (stop === 'catalog') { const run = w.fs.runTransaction; w.fs.runTransaction = async () => { w.fs.runTransaction = run; throw new Error('outage (test)'); }; }
      if (stop === 'invite') {
        const ref = w.db.ref; let armed = true;
        w.db.ref = (p) => { const r = ref(p); if (armed && typeof p === 'string' && /^brand_members\/[^/]+$/.test(p)) { const t = r.transaction; r.transaction = async (...a) => { if (armed) { armed = false; w.db.ref = ref; throw new Error('outage (test)'); } return t(...a); }; } return r; };
      }
      first = await quiet(() => w.call('adminCreateBrand', body));
      assert.strictEqual(first.status, stop === 'none' ? 200 : 503, `${L} [${stop}]: setup — the create ${stop === 'none' ? 'finishes' : 'stops'}: ${first.status} ${JSON.stringify(first.body)}`);
      const b = w.db.get('admin_ops/create-half-0001').brand_id;
      const rid = Object.keys(w.db.get(`brands/${b}/locations`))[0];
      assert.strictEqual((await docOf(sourceRefOf(w.fs, b))) === null, stop === 'catalog', `${L} [${stop}]: setup — the catalog is ${stop === 'catalog' ? 'absent' : 'present'}`);
      assert.strictEqual(w.db.get(`brand_members/${b}/owner_invite`) === null, stop !== 'none', `${L} [${stop}]: setup — the invite is ${stop === 'none' ? 'registered' : 'absent'}`);
      const r = await del(w, b);
      assert.deepStrictEqual([r.status, r.body], [200, { ok: true, brand_id: b, outcome: 'committed' }], `${L} [${stop}]: the delete: ${JSON.stringify(r.body)}`);
      await assertGone(w, `${L} [${stop}]`, { brandId: b, rid });
      const again = await w.call('adminCreateBrand', { ...body, op_id: 'create-again-0001' });
      assert.strictEqual(again.status, 200, `${L} [${stop}]: the same name is free again: ${JSON.stringify(again.body)}`);
      assert.notStrictEqual(again.body.brand_id, b, `${L} [${stop}]: a NEW brand id, never the retired one`);
      assert.notStrictEqual(again.body.rid, rid, `${L} [${stop}]: a NEW rid, never the retired one`);
      assert.strictEqual(again.body.invite.invite_rev, 1, `${L} [${stop}]: the new owner invite is revision 1`);
      assert.strictEqual(w.db.get(`brands/${again.body.brand_id}/name`), 'Taquería Sol', `${L} [${stop}]: the new brand carries the name`);
      await assertGone(w, `${L} [${stop}] after the new create`, { brandId: b, rid });   // nothing of the old one was revived
      // the ORIGINAL create, replayed after the delete: refused, nothing recreated
      const replay = await w.call('adminCreateBrand', body);
      assert.ok(replay.status === 409 && replay.body.error === 'id_retired', `${L} [${stop}]: the original create replayed ⇒ id_retired: ${replay.status} ${JSON.stringify(replay.body)}`);
      await assertGone(w, `${L} [${stop}] after the replay`, { brandId: b, rid });
    }
  });

  await cell('AD-MATERIALIZED: a materialized, configured, paired brand with an accepted owner — devices revoked, config and identity gone, the owner\'s branch list empty', async (L) => {
    const w = await world();
    const c = await w.create();
    await w.acceptOwner(c.inviteId);
    await w.materialize(c.rid, c.draftToken);
    await w.readyBranch(c.rid);
    const device = Object.keys(w.db.get(`restaurants/${c.rid}/handhelds`))[0];
    assert.strictEqual(w.db.get(`member_of/ownerN1/brands/${c.brandId}`), 'owner', `${L}: setup — the owner's index names the brand`);
    assert.ok(w.db.get(`restaurants/${c.rid}/platform_config`), `${L}: setup — the config is published`);
    const r = await del(w, c.brandId);
    assert.deepStrictEqual([r.status, r.body], [200, { ok: true, brand_id: c.brandId, outcome: 'committed' }], `${L}: ${JSON.stringify(r.body)}`);
    await assertGone(w, L, c);
    assert.deepStrictEqual(w.authCalls, [['createUser', device], ['createCustomToken', device], ['updateUser', device, { disabled: true }], ['revokeRefreshTokens', device]], `${L}: the device's Auth user is disabled and its tokens revoked: ${JSON.stringify(w.authCalls)}`);
    assert.strictEqual(w.db.get(`member_of/ownerN1/brands/${c.brandId}`), null, `${L}: the owner's index no longer names the brand`);
    const M = require('../access/membership');
    assert.deepStrictEqual(await M.myLocations({ db: w.db }, { uid: 'ownerN1', token: {} }), [], `${L}: the owner's locations are empty`);
    assert.deepStrictEqual(await M.myOwnerBrands({ db: w.db }, { uid: 'ownerN1', token: {} }), [], `${L}: the owner's brands are empty`);
    // the former owner's next LOGIN (delta §9): both first reads of the portal answer 200 with an empty list, never an error
    const get = { method: 'GET', get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer t_owner' : undefined) };
    const vt = async () => ({ uid: 'ownerN1', email: 'duena@taqueria.hn', email_verified: true });
    const branches = await quiet(() => require('../portal/ops-core').getMyBranchesCore({ db: w.db, verifyIdToken: vt, now: () => w.tick(), fs: w.fs }, get));
    const restaurants = await quiet(() => require('../catalog/portal-reads').getMyRestaurantsCore({ db: w.db, verifyIdToken: vt }, get));
    assert.deepStrictEqual([branches.status, branches.body.branches, restaurants.status, restaurants.body.restaurants], [200, [], 200, []], `🔴 ${L}: the login reads: ${JSON.stringify([branches.body, restaurants.body]).slice(0, 300)}`);
  });

  await cell('AD-PII: ids, codes and numbers only in the delete\'s receipt, its audit rows and its op record — never a name, an address or a phone', async (L) => {
    const w = await world();
    const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken);
    const gen = w.gen(c.brandId); const at = w.tick(); let lock = null;
    w.db.hooks[`brand_members/${c.brandId}`] = async () => { lock = clone(w.db.get(`brand_ops/${c.brandId}`)); };   // the op record, mid-way
    const r = await del(w, c.brandId, 'delete-pii-0001', gen, at);
    assert.strictEqual(r.status, 200, `${L}: ${JSON.stringify(r.body)}`);
    const stale = await del(w, c.brandId, 'delete-pii-0002', gen);   // a refused one too
    assert.strictEqual(stale.status, 404, `${L}: a second op on the deleted brand: ${JSON.stringify(stale.body)}`);
    await quiet(() => w.sweep(at + 60 * 60 * 1000));
    const text = JSON.stringify([lock, w.db.get('admin_ops/delete-pii-0001'), w.db.get('admin_ops/delete-pii-0002'), w.records().filter((x) => x.op === 'adminDeleteDraftBrand'), w.db.get('admin_audit_outbox'), w.db.get('admin_audit_done'), w.db.get(`admin_audit_last`),
      w.db.get(`brand_members/${c.brandId}`), w.db.get(`public/brands/${c.brandId}`), await docOf(sourceRefOf(w.fs, c.brandId)), w.db.get(CLAIMS.claimPath(c.brandId)), w.db.get(CLAIMS.claimPath(c.rid))]);
    assert.ok(lock && lock.kind === 'delete_brand', `${L}: setup — the op record was captured mid-way`);
    for (const secret of ['Taquería', 'Dueñ', 'duena@', '@taqueria', '+504', '9999', 'Blvd', 'Tablet']) /* the ids taqueria_sol / …_centro are ids, not the name */ assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), `🔴 ${L}: «${secret}» appears in what the delete wrote or left: ${text.slice(Math.max(0, text.toLowerCase().indexOf(secret.toLowerCase()) - 80), text.toLowerCase().indexOf(secret.toLowerCase()) + 60)}`);
  });

  await cell('AD-REFUSED: ever activated, a published menu, a stale generation ⇒ refused and NOTHING changed', async (L) => {
    {   // activated, then deactivated: never deletable
      const w = await world({ routing: true });
      const c = await w.readyBrand();
      const a = await w.call('adminActivateBrand', { brand_id: c.brandId, open: [c.rid], expected_generation: w.gen(c.brandId) });
      assert.strictEqual(a.status, 200, `${L}: setup — activated: ${JSON.stringify(a.body)}`);
      const d = await w.call('adminDeactivateBrand', { brand_id: c.brandId, expected_generation: w.gen(c.brandId) });
      assert.strictEqual(d.status, 200, `${L}: setup — deactivated: ${JSON.stringify(d.body)}`);
      const before = everything(w); const fsBefore = await docOf(sourceRefOf(w.fs, c.brandId));
      const r = await del(w, c.brandId);
      assert.deepStrictEqual([r.status, r.body], [409, { error: 'ever_activated' }], `${L}: ${JSON.stringify(r.body)}`);
      const after = everything(w); delete after.admin_ops; delete before.admin_ops;
      assert.deepStrictEqual(after, before, `${L}: an ever-activated brand is left exactly as it was`);
      assert.deepStrictEqual(await docOf(sourceRefOf(w.fs, c.brandId)), fsBefore, `${L}: its catalog source too`);
      assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['refused'], `${L}: one refused record`);
      await quiet(() => w.sweep(w.tick() + 3 * 60 * 60 * 1000));
      assert.deepStrictEqual([outcomes(w, 'adminDeleteDraftBrand'), w.db.get('admin_audit_outbox')], [['refused'], null], `🔴 ${L}: a refused delete stays refused after the sweep (its proof was voided), no intent left open`);
    }
    {   // a branch with an order. No real writer gives a never-opened brand an order, so the row is written here by hand: the refusal is the fence for that state
      const w = await world();
      const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken);
      await w.db.ref('orders/o_fence').set({ restaurant_id: c.rid, status: 'delivered', total: 100 });
      const before = everything(w);
      const r = await del(w, c.brandId);
      assert.deepStrictEqual([r.status, r.body], [409, { error: 'not_a_draft' }], `🔴 ${L}: a branch with an order: ${JSON.stringify(r.body)}`);
      const after = everything(w); delete after.admin_ops; delete before.admin_ops;
      assert.deepStrictEqual(after, before, `${L}: a branch with an order: nothing changed`);
    }
    {   // a published menu, never activated
      const w = await world();
      const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken); await w.publishMenu(c.brandId, c.rid);
      const before = everything(w); const fsBefore = await docOf(sourceRefOf(w.fs, c.brandId));
      const r = await del(w, c.brandId);
      assert.deepStrictEqual([r.status, r.body], [409, { error: 'not_a_draft' }], `${L}: a published menu: ${JSON.stringify(r.body)}`);
      const after = everything(w); delete after.admin_ops; delete before.admin_ops;
      assert.deepStrictEqual(after, before, `${L}: a brand with a published menu is left exactly as it was`);
      assert.deepStrictEqual(await docOf(sourceRefOf(w.fs, c.brandId)), fsBefore, `${L}: its catalog source too (never marked closed)`);
    }
    {   // a stale generation
      const w = await world();
      const c = await w.create();
      const before = everything(w);
      const r = await del(w, c.brandId, undefined, w.gen(c.brandId) + 1);
      assert.deepStrictEqual([r.status, r.body], [409, { error: 'stale' }], `${L}: a stale generation: ${JSON.stringify(r.body)}`);
      const after = everything(w); delete after.admin_ops; delete before.admin_ops;
      assert.deepStrictEqual(after, before, `${L}: a stale delete changes nothing`);
      const missing = await del(w, 'no_such_brand');
      assert.deepStrictEqual([missing.status, missing.body], [404, { error: 'not_found' }], `${L}: an unknown brand`);
    }
  });

  await cell('AD-LAST-DRAFT: the draft delete never closes a brand — a brand\'s only draft ⇒ brand_last_draft, nothing changed; a second draft still goes', async (L) => {
    const w = await world();
    const c = await w.create();
    const before = everything(w);
    const r = await S.deleteBranchDraft(w.db, { rid: c.rid, brandId: c.brandId, now: w.tick(), clock: () => w.T });
    assert.deepStrictEqual(r, { ok: false, error: 'brand_last_draft' }, `${L}: the store (the CLI's path): ${JSON.stringify(r)}`);
    const bound = await S.deleteBranchDraft(w.db, { rid: c.rid, brandId: c.brandId, now: w.tick(), clock: () => w.T, bind: true, token: c.draftToken });
    assert.deepStrictEqual(bound, { ok: false, error: 'brand_last_draft' }, `${L}: the portal's bound delete (E10): ${JSON.stringify(bound)}`);
    assert.deepStrictEqual(everything(w), before, `${L}: nothing changed`);
    const d2 = await S.createDraft(w.db, { input: { brand_id: c.brandId, location_name: 'Norte', phone: '+50499990000', hours: require('../test/_activation-world').H7, prep_default_min: 20 }, opId: 'op_second_0001', callerUid: 'tbadmin', now: w.tick(), clock: () => w.T });
    assert.strictEqual(d2.ok, true, `${L}: setup — a second draft: ${JSON.stringify(d2)}`);
    const r2 = await S.deleteBranchDraft(w.db, { rid: d2.rid, brandId: c.brandId, now: w.tick(), clock: () => w.T });
    assert.deepStrictEqual(r2, { ok: true }, `${L}: an additional draft is deleted as before: ${JSON.stringify(r2)}`);
    assert.strictEqual(w.db.get(CLAIMS.claimPath(d2.rid)), null, `${L}: its rid is released (a draft deleted inside a living brand keeps today's rule)`);
    assert.ok(w.db.get(`brands/${c.brandId}`), `${L}: the brand stands`);
  });

  await cell('AD-REPLAY: the same op_id ⇒ the same 200 and nothing re-run; another request under it ⇒ op_conflict', async (L) => {
    const w = await world();
    const c = await w.create(); const gen = w.gen(c.brandId);
    const r = await del(w, c.brandId, 'delete-same-0001', gen);
    assert.strictEqual(r.status, 200, `${L}: ${JSON.stringify(r.body)}`);
    const snap = everything(w);
    const again = await del(w, c.brandId, 'delete-same-0001', gen);
    assert.deepStrictEqual([again.status, again.body], [200, { ok: true, brand_id: c.brandId, outcome: 'committed' }], `${L}: the retry answers the same 200: ${JSON.stringify(again.body)}`);
    assert.deepStrictEqual(everything(w), snap, `${L}: the retry re-ran nothing`);
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['committed', 'refused'], `${L}: one committed record, the retry recorded as a replay`);
    const other = await w.create('Pupusería Luna');
    const conflict = await del(w, other.brandId, 'delete-same-0001');
    assert.deepStrictEqual([conflict.status, conflict.body], [409, { error: 'op_conflict' }], `${L}: the op id under another request: ${JSON.stringify(conflict.body)}`);
    assert.ok(w.db.get(`brands/${other.brandId}`), `${L}: the other brand stands`);
  });

  // ── batch 2: the publication race (both orders), the closed source, the crash points, the tombstones ─────────────────────────
  const FW = require('../test/_formless-world');
  const editorOf = (w, c, uid = 'ownerN1') => FW.handleOf({ fs: w.fs, rtdb: w.db, loc: c.rid, catalogId: c.brandId, uid });
  // a brand whose owner has a first menu SAVED and reviewed, one call away from its first publication (the editor's own path)
  async function menuInFlight(w) {
    process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
    const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken);
    const h = editorOf(w, c);
    const step = async (mutate) => { const g = await h.get(); assert.strictEqual(g.status, 200, `setup — the editor read: ${g.status}`); const src = clone(g.body.source); mutate(src); const sv = await h.save(src, g.body.sourceUpdateTime); assert.strictEqual(sv.status, 200, `setup — the save: ${sv.status} ${JSON.stringify(sv.body).slice(0, 160)}`); return sv; };
    await step((x) => { x.structure.staged_categories = [{ id: 'platos', name: 'Platos', after: null }]; });
    const saved = await step((x) => { const e = x.structure.staged_categories[0]; x.structure.categories = [...x.structure.categories, { id: e.id, name: e.name }]; delete x.structure.staged_categories;
      const r = 'tmp:b12bfeed-0001'; x.items.push({ ref: r, price: 120, display: { cat: e.id, name: 'Plato de la casa', price: 120, desc: 'nuevo' } }); x.structure.item_order.push(r); });
    return { c, h, saved };
  }
  const fsDump = (w) => JSON.stringify([...w.fs._raw.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));

  await cell('AD-RACE-LATE: a publication in flight (authorized, checked, about to flip) that lands AFTER the delete meets the closed source in its own transaction — refused, no menu, no pointer; a publication started after the delete is refused too', async (L) => {
    const w = await world();
    const { c, h, saved } = await menuInFlight(w);
    let r = null; let reached = 0; let held = null;
    // the REAL version publisher, entered only after the whole delete ran: its flip transaction is what meets the closed source
    const p = await h.publish(saved, { wrapPublishVersion: (real) => async (...args) => { reached += 1; held = args; r = await del(w, c.brandId); return real(...args); } });
    assert.deepStrictEqual([reached, r && r.status, r && r.body.outcome], [1, 200, 'committed'], `${L}: setup — the delete ran inside the publication: ${JSON.stringify(r && r.body)}`);
    assert.ok(p.status >= 400 && p.status !== 200 && !(p.body && p.body.first_publication), `${L}: the in-flight publication is refused: ${p.status} ${JSON.stringify(p.body).slice(0, 200)}`);
    await assertGone(w, L, c);   // the source is exactly the closed marker, no active pointer, no parent doc
    assert.strictEqual(w.db.get(`menus/${c.brandId}`), null, `${L}: no kitchen menu mirrored for the deleted brand`);
    const dbAfter = JSON.stringify(everything(w)); const fsAfter = fsDump(w);
    const late = await h.publish(saved);
    assert.deepStrictEqual([late.status, late.body], [403, { error: 'not_authorized' }], `${L}: a publication started after the delete: ${late.status} ${JSON.stringify(late.body).slice(0, 200)}`);
    assert.deepStrictEqual([JSON.stringify(everything(w)), fsDump(w)], [dbAfter, fsAfter], `${L}: it wrote nothing, in either store`);
    // a publisher with NO draft check of its own (the owner tool's writer, tools/publish-version.js): the flip's transaction refuses the closed source
    // (the very candidate the publication above built, with the owner tool's expectation: no active version, no draft revision)
    const { publishVersion } = require('../catalog/catalog-publish');
    let err = null;
    try { await quiet(() => publishVersion(held[0], held[1], held[2], { ...held[3], expected: { activeVersionId: null } })); } catch (e) { err = e; }
    assert.ok(err && /^catalog_closed/.test(String(err.message)), `🔴 ${L}: the flip refuses a closed source: ${err && err.message}`);
    const src = await docOf(sourceRefOf(w.fs, c.brandId));
    assert.deepStrictEqual([await CF.getActiveVersionId(w.fs, c.brandId), src && src.state, Object.keys(src).sort().join(), JSON.stringify(everything(w))], [null, 'closed', 'closed_at,restaurant_id,state', dbAfter], `🔴 ${L}: nothing is activated over the closed source, the marker and the database are as they were`);
  });

  await cell('AD-RACE-FIRST: a publication that lands FIRST (after the delete planned, before it closes the catalog) — the delete answers not_a_draft, its closing flag undone, nothing else touched', async (L) => {
    const w = await world();
    const { c, h, saved } = await menuInFlight(w);
    const gen0 = w.gen(c.brandId); let published = null;
    w.db.hooks[`brands/${c.brandId}`] = async () => { published = await h.publish(saved); };   // right before the delete writes its closing flag
    const before = everything(w);
    const r = await del(w, c.brandId);
    assert.deepStrictEqual([published && published.status, published && published.body.first_publication], [200, true], `${L}: setup — the publication landed inside the delete: ${JSON.stringify(published && published.body).slice(0, 200)}`);
    assert.deepStrictEqual([r.status, r.body], [409, { error: 'not_a_draft' }], `${L}: ${JSON.stringify(r.body)}`);
    const brand = w.db.get(`brands/${c.brandId}`);
    assert.deepStrictEqual([brand.closing, brand.projection_gen, w.db.get(`brand_ops/${c.brandId}`)], [undefined, gen0 + 2, null], `${L}: the closing flag is undone (generation moved twice), the lock released`);
    assert.deepStrictEqual({ ...brand, projection_gen: gen0 }, before.brands[c.brandId], `${L}: the brand record is otherwise as before`);
    assert.deepStrictEqual(w.db.get('restaurants'), before.restaurants, `🔴 ${L}: the device registries the delete had shut are reopened — every branch is exactly as before`);
    assert.deepStrictEqual([w.db.get(`brand_members/${c.brandId}`), w.db.get(`restaurants/${c.rid}/identity`), w.db.get(CLAIMS.claimPath(c.brandId))], [before.brand_members[c.brandId], before.restaurants[c.rid].identity, before.id_claims[c.brandId]], `${L}: roster, identity and claim untouched`);
    assert.ok((await CF.getActiveVersionId(w.fs, c.brandId)) != null && (await docOf(sourceRefOf(w.fs, c.brandId))).state !== 'closed', `${L}: the menu stands published, its source never closed`);
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['refused'], `${L}: one refused record`);
    const g = await h.get(); assert.strictEqual(g.status, 200, `${L}: the owner keeps editing: ${g.status}`);
    const again = await del(w, c.brandId);
    assert.deepStrictEqual([again.status, again.body], [409, { error: 'not_a_draft' }], `${L}: a later delete is refused at once (a published menu)`);
  });

  await cell('AD-CRASH-CATALOG: the delete dies after the catalog transaction, before the roster tombstone — a save, a reset, a publication, an admin write and a pairing are refused meanwhile; the retry finishes it', async (L) => {
    const w = await world();
    const { c, h, saved } = await menuInFlight(w);
    await w.config(c.rid);
    const gen = w.gen(c.brandId);
    w.db.hooks[`brand_members/${c.brandId}`] = async () => { throw new Error('outage (test): before the roster tombstone'); };
    const at = w.tick();
    const dead = await quiet(() => del(w, c.brandId, 'delete-crash-0001', gen, at));
    assert.deepStrictEqual([dead.status, dead.body], [503, { error: 'unavailable', retryable: true }], `${L}: the dead call reports no success: ${dead.status} ${JSON.stringify(dead.body)}`);
    const src = await docOf(sourceRefOf(w.fs, c.brandId));
    assert.deepStrictEqual([src && src.state, w.db.get(`brand_members/${c.brandId}`)._closed, typeof w.db.get(`brands/${c.brandId}/closing/op_id`)], ['closed', undefined, 'string'], `${L}: premise — the catalog is closed, the roster still stands, the brand is closing`);
    const mid = JSON.stringify(everything(w)); const fsMid = fsDump(w);
    // the owner is still a member here: each catalog write meets the closed source itself
    const g = await h.get();
    const sv = await h.save(clone(saved.body.source || {}), g.body && g.body.sourceUpdateTime);
    assert.deepStrictEqual([sv.status, sv.body.error], [409, 'catalog_closed'], `${L}: a save on the closed source: ${sv.status} ${JSON.stringify(sv.body).slice(0, 160)}`);
    const pb = await h.publish(saved);
    assert.deepStrictEqual([pb.status, pb.body.error], [409, 'publish_blocked'], `${L}: a publication on the closed source (its draft is the empty marker): ${pb.status} ${JSON.stringify(pb.body).slice(0, 160)}`);
    const { resetDraftToLiveCore } = require('../catalog/reset-draft');
    const { authorizeCatalogEdit } = require('../catalog/catalog-edit-auth');
    const rq = { method: 'POST', query: { restaurantId: c.rid }, get: (x) => (String(x).toLowerCase() === 'authorization' ? 'Bearer t' : undefined) };
    const rs = await quiet(() => resetDraftToLiveCore({ db: w.fs, authorize: (r, q) => authorizeCatalogEdit({ db: w.db, verifyIdToken: async () => ({ uid: 'ownerN1', email: 'ownerN1@b12.example' }) }, q, r), readActiveVersionId: CF.getActiveVersionId, previewVersion: async () => { throw new Error('never reached'); } }, { restaurantId: c.rid, expectedRevision: 'x' }, rq));
    assert.deepStrictEqual([rs.status, rs.body.error], [409, 'no_active_version'], `${L}: a draft reset on the closed source: ${rs.status} ${JSON.stringify(rs.body).slice(0, 160)}`);
    // a Sherpa-admin write outside the lifecycle lock, and a pairing
    const cfg = await w.call('adminSetConfigSection', { rid: c.rid, section: 'ready_time', expected_rev: 2, value: { default_min: 25 } });
    assert.deepStrictEqual([cfg.status, cfg.body], [409, { error: 'brand_closing' }], `${L}: a config write on a closing brand: ${JSON.stringify(cfg.body)}`);
    assert.deepStrictEqual([JSON.stringify(everything(w)), fsDump(w)], [mid, fsMid], `${L}: every refusal wrote nothing, in either store`);
    const regMid = JSON.stringify(w.db.get('restaurants'));
    let pairErr = null; try { await w.handheld(c.rid); } catch (e) { pairErr = e; }
    assert.ok(pairErr && /brand_closing/.test(String(pairErr.message)), `${L}: a pairing on a closing brand: ${pairErr && pairErr.message}`);
    assert.deepStrictEqual([JSON.stringify(w.db.get('restaurants')), w.authCalls.filter((x) => x[0] === 'createCustomToken').length], [regMid, 0], `${L}: the refused pairing registered nothing and was issued no token (it only spent a pairing number)`);
    // the retry (the same op, after the dead call's lease)
    const again = await del(w, c.brandId, 'delete-crash-0001', gen, at + S.LEASE_MS + 60 * 1000);
    assert.deepStrictEqual([again.status, again.body], [200, { ok: true, brand_id: c.brandId, outcome: 'committed' }], `${L}: the retry finishes: ${JSON.stringify(again.body)}`);
    await assertGone(w, L, c);
    // «committed» belongs to the attempt that FINISHED the delete (the retry); the dead attempt, which stopped half-way, is settled by the sweep as not committed
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['committed'], `🔴 ${L}: before the sweep — the retry that finished the delete is the committed record`);
    await quiet(() => w.sweep(at + 2 * S.LEASE_MS + 10 * 60 * 1000));
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['committed', 'refused'], `🔴 ${L}: ONE committed record (the attempt that finished); the attempt that died half-way is recorded not committed`);
    assert.deepStrictEqual(w.db.get('admin_audit_outbox'), null, `${L}: no intent left open`);
  });

  await cell('AD-TOMBSTONES: what a deleted brand leaves is never revived, reused or collided with — a roster write, an invite acceptance, a catalog creation, a listing publication planned before the delete, a revoked device, the schedule read; the same name again gets its own records', async (L) => {
    const R = require('../access/roster'); const I = require('../access/invites'); const BS = require('../brands/brand-store'); const BC = require('../catalog/brand-catalog');
    const w = await world();
    const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken); const dev = await w.handheld(c.rid);
    const b = c.brandId;
    const plan = BS.planPublish({ brandId: b, brand: await BS.readNode(w.db, BS.brandPath(b)), identities: await BS.readIdentities(w.db), current: await BS.readNode(w.db, BS.publicPath(b)) });   // a listing publication planned BEFORE the delete
    const r = await del(w, b);
    assert.strictEqual(r.status, 200, `${L}: setup — deleted: ${JSON.stringify(r.body)}`);
    await assertGone(w, L, c);
    const left = async () => JSON.stringify([everything(w), fsDump(w)]);
    const T0 = await left();
    // the roster: an owner grant by the platform's own tool, and the cancelled invite accepted by its addressee under another account
    const grant = await quiet(() => R.mutateRoster({ db: w.db, now: () => w.tick() }, b, { kind: 'cli', operator: 'ops' }, { type: 'bootstrap_owner', uid: 'ownerZ9', profile: { name: 'Otro', email: 'otro@taqueria.hn' } }));
    assert.deepStrictEqual(grant, { ok: false, code: 'brand_invalid' }, `🔴 ${L}: a roster write for the deleted brand: ${JSON.stringify(grant)}`);
    const acc = await quiet(() => I.acceptInvite({ db: w.db, now: () => w.tick() }, { uid: 'ownerZ9', token: { email: 'duena@taqueria.hn', email_verified: true } }, c.inviteId));
    assert.ok(acc && acc.ok === false, `🔴 ${L}: the cancelled invite grants nothing: ${JSON.stringify(acc)}`);
    // the catalog: a creation under the retired id writes nothing over the marker
    const made = await BC.createBrandCatalog(w.fs, b);
    assert.deepStrictEqual(made, { ok: true, outcome: 'already_created' }, `🔴 ${L}: the closed marker is never replaced by a new catalog: ${JSON.stringify(made)}`);
    // the listing: a publication planned before the delete applies nothing over the tombstone
    assert.ok(plan && plan.ok !== false, `${L}: setup — the publication was planned: ${JSON.stringify(plan).slice(0, 200)}`);
    const ap = await BS.applyPublish(w.db, plan);
    assert.deepStrictEqual(ap, { ok: false, error: 'brand_deleted' }, `🔴 ${L}: a late listing publication: ${JSON.stringify(ap)}`);
    const pubNow = await quiet(() => BS.publishBrandProjection(w.db, b, { now: w.tick() }));
    assert.deepStrictEqual(pubNow, { ok: false, error: 'brand_not_found' }, `🔴 ${L}: a new listing publication of the deleted brand: ${JSON.stringify(pubNow)}`);
    // the revoked device: its token is refused
    const D = require('../merchant/merchant-devices'); let hbErr = null;
    try { await D.heartbeat({ db: w.db, resolveBrand: require('../merchant/merchant-brand').resolveBrand, HttpsError: class extends Error { constructor(code, m) { super(m); this.code = code; } }, now: () => w.tick() }, { uid: dev, token: { handheld: true, rid: c.rid } }, { rid: c.rid }); } catch (e) { hbErr = e; }
    assert.ok(hbErr && typeof hbErr.code === 'string', `🔴 ${L}: the revoked device's heartbeat is refused: ${hbErr && hbErr.stack}`);
    assert.strictEqual(await left(), T0, `🔴 ${L}: none of it changed anything the delete left, in either store`);
    // the schedule read's listing: the deleted brand's rid is not listed
    const SO = require('../schedule/schedule-only'); SO._resetListedCache();
    assert.strictEqual(await SO.isPubliclyListed(w.db, c.rid, w.tick()), false, `🔴 ${L}: the tombstone lists no location`);
    // the same name again: its own id, roster, listing and catalog — the tombstones exactly as they were
    const tomb = clone([w.db.get(`brand_members/${b}`), w.db.get(`public/brands/${b}`), await docOf(sourceRefOf(w.fs, b)), w.db.get(CLAIMS.claimPath(b)), w.db.get(CLAIMS.claimPath(c.rid))]);
    const n2 = await w.create();
    assert.notStrictEqual(n2.brandId, b, `🔴 ${L}: a new id`); assert.notStrictEqual(n2.rid, c.rid, `🔴 ${L}: a new rid`);
    assert.deepStrictEqual(clone([w.db.get(`brand_members/${b}`), w.db.get(`public/brands/${b}`), await docOf(sourceRefOf(w.fs, b)), w.db.get(CLAIMS.claimPath(b)), w.db.get(CLAIMS.claimPath(c.rid))]), tomb, `🔴 ${L}: the tombstones are untouched by the new brand`);
    assert.deepStrictEqual([w.db.get(`brand_members/${n2.brandId}`)._closed, (await docOf(sourceRefOf(w.fs, n2.brandId))).state, w.db.get(CLAIMS.claimPath(n2.brandId)).retired], [undefined, 'bootstrap', undefined], `🔴 ${L}: the new brand's roster, catalog and claim are its own, live`);
    const list = await w.call('adminListBrands', {});
    assert.deepStrictEqual([list.status, JSON.stringify(list.body).includes(`"${b}"`), JSON.stringify(list.body).includes(`"${n2.brandId}"`)], [200, false, true], `🔴 ${L}: the admin list shows the new brand and never the deleted one`);
    // INSIDE a delete (it died after the roster tombstone, the brand record still there): the tombstone itself refuses every roster op
    const w2 = await world(); const c2 = await w2.create(); const at = w2.tick(); const gen2 = w2.gen(c2.brandId);
    w2.db.hooks[`public/brands/${c2.brandId}`] = async () => { throw new Error('outage (test): before the listing tombstone'); };
    const dead = await quiet(() => del(w2, c2.brandId, 'delete-tomb-0001', gen2, at));
    assert.deepStrictEqual([dead.status, w2.db.get(`brand_members/${c2.brandId}`)._closed, w2.db.get(`brands/${c2.brandId}`) != null], [503, true, true], `${L}: premise — died with the roster closed and the brand record present`);
    const mid = JSON.stringify(everything(w2));
    const g2 = await quiet(() => R.mutateRoster({ db: w2.db, now: () => w2.tick() }, c2.brandId, { kind: 'cli', operator: 'ops' }, { type: 'bootstrap_owner', uid: 'ownerZ9', profile: { name: 'Otro', email: 'otro@taqueria.hn' } }));
    assert.deepStrictEqual(g2, { ok: false, code: 'brand_closing' }, `🔴 ${L}: a roster write on the tombstone: ${JSON.stringify(g2)}`);
    const a2 = await quiet(() => I.acceptInvite({ db: w2.db, now: () => w2.tick() }, { uid: 'ownerN1', token: { email: 'duena@taqueria.hn', email_verified: true } }, c2.inviteId));
    assert.ok(a2 && a2.ok === false, `🔴 ${L}: the owner's invite is not accepted into a closed roster: ${JSON.stringify(a2)}`);
    const rs = await w2.call('adminResendOwnerInvite', { brand_id: c2.brandId, invite_rev: 1 });
    assert.deepStrictEqual([rs.status, rs.body], [404, { error: 'not_found' }], `🔴 ${L}: an owner-invite resend once the roster is closed (nothing attempted): ${JSON.stringify(rs.body)}`);
    const mid2 = everything(w2); const midWas = JSON.parse(mid); delete mid2.admin_ops; delete midWas.admin_ops;
    assert.deepStrictEqual(mid2, midWas, `🔴 ${L}: the refused writes changed nothing`);
    const fin = await del(w2, c2.brandId, 'delete-tomb-0001', gen2, at + S.LEASE_MS + 60 * 1000);
    assert.deepStrictEqual([fin.status, fin.body.outcome], [200, 'committed'], `${L}: the retry finishes: ${JSON.stringify(fin.body)}`);
    await assertGone(w2, L, c2);
  });

  await cell('AD-BUSY: while the delete holds the brand\'s lock, a lifecycle write of the same brand answers brand_busy and changes nothing; the delete finishes', async (L) => {
    const w = await world();
    const c = await w.create(); await w.acceptOwner(c.inviteId);
    const gen = w.gen(c.brandId); const seen = [];
    w.db.hooks[`brands/${c.brandId}`] = async () => {   // inside the delete, right before it writes its closing flag
      const before = JSON.stringify([w.db.get('brands'), w.db.get('restaurants')]);
      seen.push(await w.call('adminActivateBrand', { brand_id: c.brandId, open: [c.rid], expected_generation: gen }));
      seen.push(await w.call('adminMaterialize', { rid: c.rid, draft_token: c.draftToken, location: LOC }));
      assert.strictEqual(JSON.stringify([w.db.get('brands'), w.db.get('restaurants')]), before, `🔴 ${L}: the refused writes changed nothing`);
    };
    const r = await del(w, c.brandId, undefined, gen);
    assert.deepStrictEqual(seen.map((x) => [x.status, x.body.error]), [[409, 'brand_busy'], [409, 'brand_busy']], `🔴 ${L}: ${JSON.stringify(seen.map((x) => x.body))}`);
    assert.deepStrictEqual([r.status, r.body.outcome], [200, 'committed'], `${L}: the delete finishes: ${JSON.stringify(r.body)}`);
    await assertGone(w, L, c);
  });

  await cell('AD-SAME-OP: two requests of the SAME op meet — the one that finds the brand busy never spends the op: the holder finishes (the receipt is done), or the holder dies and the retry resumes and finishes', async (L) => {
    for (const crash of [false, true]) {
      const w = await world();
      const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken);
      const gen = w.gen(c.brandId); const at = w.tick(); const OP = 'delete-same-0001';
      let release; const aDone = new Promise((r) => { release = r; });
      let holding; const bHolds = new Promise((r) => { holding = r; });
      let pB;
      w.db.hooks[`brand_ops/${c.brandId}`] = async () => {   // request A has created the receipt and is about to take the lock: request B takes it first…
        w.db.hooks[`brands/${c.brandId}`] = async () => {    // …and holds it (right before its closing flag) until A has answered
          holding(); await aDone;
          if (crash) w.db.hooks[`brand_members/${c.brandId}`] = async () => { throw new Error('outage (test): before the roster tombstone'); };
        };
        pB = del(w, c.brandId, OP, gen, at + 1);
        await bHolds;
      };
      let a; let b;
      await quiet(async () => {   // ONE quiet span over both requests (the dying holder logs its outage)
      a = await del(w, c.brandId, OP, gen, at);
      assert.deepStrictEqual([a.status, a.body.error], [409, 'brand_busy'], `${L} [crash=${crash}]: the request that met its own op's lock: ${JSON.stringify(a.body)}`);
      assert.deepStrictEqual([w.db.get(`admin_ops/${OP}/refused`), w.db.get(`admin_ops/${OP}/kind`)], [null, 'delete_brand'], `🔴 ${L} [crash=${crash}]: a busy answer never spends the op — the receipt stays open`);
      release(); b = await pB;
      });
      if (!crash) {
        assert.deepStrictEqual([b.status, b.body], [200, { ok: true, brand_id: c.brandId, outcome: 'committed' }], `${L}: the holder finishes: ${JSON.stringify(b.body)}`);
        assert.deepStrictEqual([typeof w.db.get(`admin_ops/${OP}/result`), w.db.get(`admin_ops/${OP}/refused`)], ['object', null], `🔴 ${L}: the holder finished ⇒ the receipt is DONE, not refused`);
      } else {
        assert.deepStrictEqual([b.status, b.body], [503, { error: 'unavailable', retryable: true }], `${L}: the holder dies: ${JSON.stringify(b.body)}`);
        assert.deepStrictEqual([w.db.get(`brand_members/${c.brandId}`)._closed, w.db.get(`admin_ops/${OP}/refused`)], [undefined, null], `${L}: premise — the roster still stands, the receipt is open`);
      }
      const again = await del(w, c.brandId, OP, gen, at + S.LEASE_MS + 60 * 1000);
      assert.deepStrictEqual([again.status, again.body], [200, { ok: true, brand_id: c.brandId, outcome: 'committed' }], `🔴 ${L} [crash=${crash}]: the retry of the same op ${crash ? 'resumes and finishes' : 'answers the same 200'}: ${again.status} ${JSON.stringify(again.body)}`);
      await assertGone(w, L, c);
      await quiet(() => w.sweep(w.tick() + 3 * 60 * 60 * 1000));
      assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand').filter((o) => o === 'committed'), ['committed'], `🔴 ${L} [crash=${crash}]: exactly ONE committed record for the delete: ${outcomes(w, 'adminDeleteDraftBrand')}`);
    }
  });

  await cell('AD-NEVER-RAN: a delete that met ANOTHER op\'s lock and was never retried reads done NOWHERE — its audit row is a refusal, the receipt has no result and no proof, the sweep adds nothing, the brand stands; the same op can still run later', async (L) => {
    const w = await world();
    const c = await w.create(); await w.acceptOwner(c.inviteId);
    const gen = w.gen(c.brandId); const OP = 'delete-never-0001'; let r = null;
    w.db.hooks[`restaurants/${c.rid}`] = async () => { r = await del(w, c.brandId, OP, gen); };   // inside ANOTHER op of the brand (the branch's materialization), which holds the lock
    const m = await w.call('adminMaterialize', { rid: c.rid, draft_token: c.draftToken, location: LOC });
    assert.strictEqual(m.status, 200, `${L}: premise — the other op finishes: ${JSON.stringify(m.body)}`);
    assert.deepStrictEqual([r && r.status, r && r.body.error], [409, 'brand_busy'], `${L}: premise — the delete met another op's lock: ${JSON.stringify(r && r.body)}`);
    const state = () => [outcomes(w, 'adminDeleteDraftBrand'), w.db.get(`admin_ops/${OP}/result`), w.db.get(`admin_ops/${OP}/refused`), w.db.get(`admin_ops/${OP}/audit_keys`), typeof w.db.get(`brands/${c.brandId}/name`), w.db.get(`admin_audit_last/brand_${c.brandId}/op`) === 'adminDeleteDraftBrand'];
    assert.deepStrictEqual(state(), [['refused'], null, null, null, 'string', false], `🔴 ${L}: nothing says the delete is done: ${JSON.stringify(state())}`);
    await quiet(() => w.sweep(w.tick() + 3 * 60 * 60 * 1000));
    assert.deepStrictEqual(state(), [['refused'], null, null, null, 'string', false], `🔴 ${L}: the sweep adds no committed record: ${JSON.stringify(state())}`);
    const later = await del(w, c.brandId, OP, gen, w.tick() + 4 * 60 * 60 * 1000);
    assert.deepStrictEqual([later.status, later.body.outcome], [200, 'committed'], `${L}: the same op, retried later, runs: ${JSON.stringify(later.body)}`);
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['committed', 'refused'], `${L}: ONE committed record, for the attempt that finished it`);
    await assertGone(w, L, c);
  });

  await cell('AD-VOIDED: an attempt the sweep voided while it was still running writes no result and no proof — it answers audit_voided, and the retry of the same op finishes with the ONE committed record', async (L) => {
    const w = await world();
    const c = await w.create(); await w.acceptOwner(c.inviteId);
    const gen = w.gen(c.brandId); const at = w.tick(); const OP = 'delete-void-0001';
    w.db.hooks[`brands/${c.brandId}`] = async () => {   // the attempt is running (about to write its closing flag)…
      w.db.hooks[`admin_ops/${OP}`] = async () => { await quiet(() => w.sweep(at + 3 * 60 * 60 * 1000)); };   // …and the sweep settles its intent right before its result write
    };
    const r = await quiet(() => del(w, c.brandId, OP, gen, at));
    assert.deepStrictEqual([r.status, r.body], [503, { error: 'audit_voided', retryable: true }], `🔴 ${L}: the voided attempt: ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual([w.db.get(`admin_ops/${OP}/result`), outcomes(w, 'adminDeleteDraftBrand')], [null, ['refused']], `🔴 ${L}: no result, and the audit says not committed`);
    const again = await del(w, c.brandId, OP, gen, at + S.LEASE_MS + 60 * 1000);
    assert.deepStrictEqual([again.status, again.body.outcome], [200, 'committed'], `${L}: the retry finishes: ${JSON.stringify(again.body)}`);
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['committed', 'refused'], `${L}: ONE committed record`);
    await assertGone(w, L, c);
  });

  await cell('AD-PAIR-RACE: a pairing in flight meets the delete, both orders — it finds the registry shut (no device row, no Auth user, no token), or it registers first and the delete revokes it', async (L) => {
    const paired = (w, uid) => w.authCalls.filter((x) => x[1] === uid).map((x) => (x[0] === 'updateUser' ? `updateUser:${JSON.stringify(x[2])}` : x[0]));
    {   // the pairing passed every check and is paused creating its Auth user; the delete runs to its 200; the pairing resumes
      const w = await world();
      const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken); await w.config(c.rid);
      let d = null; let uid = null;
      w.onCreateUser = async (u) => { uid = u; d = await del(w, c.brandId); };
      let err = null; try { await w.handheld(c.rid); } catch (e) { err = e; }
      assert.deepStrictEqual([d && d.status, d && d.body.outcome], [200, 'committed'], `${L}: premise — the delete finished while the pairing was paused: ${JSON.stringify(d && d.body)}`);
      assert.ok(err && /brand_closing/.test(String(err.message)), `🔴 ${L}: the late pairing is refused: ${err && err.message}`);
      assert.deepStrictEqual(w.db.get(`restaurants/${c.rid}`), { draft_seq: w.db.get(`restaurants/${c.rid}/draft_seq`), handhelds: { _closed: true } }, `🔴 ${L}: the late pairing left no device row: ${JSON.stringify(w.db.get(`restaurants/${c.rid}`))}`);
      assert.deepStrictEqual(paired(w, uid), ['createUser', 'deleteUser'], `🔴 ${L}: the late pairing left no Auth user and was issued no token: ${JSON.stringify(paired(w, uid))}`);
      await assertGone(w, L, c);
    }
    {   // the paused pairing resumes AFTER the delete scanned the devices and before the branch is cleaned up: the door was shut first
      const w = await world();
      const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken); await w.config(c.rid);
      let err = null; let tried = false;
      let go; const released = new Promise((r) => { go = r; }); let paused; const isPaused = new Promise((r) => { paused = r; });
      w.onCreateUser = async () => { paused(); await released; };   // the pairing passed every check and waits, creating its Auth user
      const pairing = w.handheld(c.rid).then(() => null, (e) => e);
      await isPaused;
      w.db.hooks[`public/brands/${c.brandId}`] = async () => { tried = true; go(); err = await pairing; };   // inside the delete, right after its device scan: the pairing resumes
      const d = await del(w, c.brandId);
      assert.deepStrictEqual([d.status, d.body.outcome, tried], [200, 'committed', true], `${L}: the delete finishes; a pairing was tried after its device scan: ${JSON.stringify(d.body)}`);
      assert.ok(err && /brand_closing/.test(String(err.message)), `🔴 ${L}: a pairing after the device scan meets the shut registry: ${err && err.message}`);
      assert.deepStrictEqual(w.authCalls.map((x) => x[0]), ['createUser', 'deleteUser'], `🔴 ${L}: a pairing after the device scan left no Auth user and no token: ${JSON.stringify(w.authCalls)}`);
      await assertGone(w, L, c);
    }
    {   // the pairing registers right before the delete shuts the registry: the delete's scan (after the door) revokes it
      const w = await world();
      const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken); await w.config(c.rid);
      let uid = null;
      w.db.hooks[`restaurants/${c.rid}/handhelds`] = async () => { uid = await w.handheld(c.rid); };   // inside the delete, right before it shuts the registry
      const d = await del(w, c.brandId);
      assert.deepStrictEqual([d.status, d.body.outcome, typeof uid], [200, 'committed', 'string'], `${L}: the delete finishes; the pairing had registered: ${JSON.stringify(d.body)}`);
      assert.deepStrictEqual(paired(w, uid), ['createUser', 'createCustomToken', 'updateUser:{"disabled":true}', 'revokeRefreshTokens'], `🔴 ${L}: a device registered before the door is revoked by the delete (Auth user disabled, tokens revoked): ${JSON.stringify(paired(w, uid))}`);
      await assertGone(w, L, c);
    }
  });

  await cell('AD-REDECIDED: a refusal is never stored — a delete refused because the brand changed under it (the audit sweep marked the brand record) is decided again by the same op_id, and that 200 is the one committed record', async (L) => {
    const w = await world();
    const c = await w.create(); await w.acceptOwner(c.inviteId);
    // an admin write on the brand record dies and leaves its audit intent open: the sweep will mark brands/{b} (no generation change)
    w.db.hooks[`brand_ops/${c.brandId}`] = async () => { throw new Error('outage (test): a dead admin write on the brand'); };
    const dead = await quiet(() => w.call('adminDeactivateBrand', { brand_id: c.brandId, expected_generation: w.gen(c.brandId) }));
    assert.strictEqual(dead.status, 503, `${L}: premise — the other write died: ${JSON.stringify(dead.body)}`);
    const gen = w.gen(c.brandId); const OP = 'delete-again-0001'; const at = w.tick() + 3 * 60 * 1000;
    w.db.hooks[`restaurants/${c.rid}/handhelds`] = async () => { await quiet(() => w.sweep(at)); };   // request A has planned; the sweep marks the brand record
    const a = await del(w, c.brandId, OP, gen, at);
    assert.deepStrictEqual([a.status, a.body, w.gen(c.brandId)], [409, { error: 'stale' }, gen], `${L}: premise — request A is refused (the brand changed under it, its generation did not): ${JSON.stringify(a.body)}`);
    assert.deepStrictEqual([w.db.get(`admin_ops/${OP}/refused`), w.db.get(`admin_ops/${OP}/result`), w.db.get(`restaurants/${c.rid}/handhelds`), w.db.get(`brands/${c.brandId}/closing`)], [null, null, null, null], `🔴 ${L}: the refusal stored nothing on the receipt, and reopened the device registry it had shut`);
    const b = await del(w, c.brandId, OP, gen, at + 1);
    assert.deepStrictEqual([b.status, b.body], [200, { ok: true, brand_id: c.brandId, outcome: 'committed' }], `🔴 ${L}: the same op_id is decided again and finishes: ${b.status} ${JSON.stringify(b.body)}`);
    const again = await del(w, c.brandId, OP, gen, at + 2);
    assert.deepStrictEqual([again.status, again.body.outcome], [200, 'committed'], `${L}: and replays its 200: ${JSON.stringify(again.body)}`);
    await assertGone(w, L, c);
    await quiet(() => w.sweep(at + 3 * 60 * 60 * 1000));
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['committed', 'refused', 'refused'], `🔴 ${L}: ONE committed record (the request that finished), the refusal and the replay`);
  });

  await cell('AD-DOOR-FIRST: the delete dies before it flags the brand closing — the device registry is already shut: a pairing started then is refused with nothing usable left, even when its Auth clean-up fails; the retry finishes', async (L) => {
    const w = await world();
    const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken); await w.config(c.rid);
    const gen = w.gen(c.brandId); const at = w.tick();
    w.db.hooks[`brands/${c.brandId}`] = async () => { throw new Error('outage (test): before the closing flag'); };
    const dead = await quiet(() => del(w, c.brandId, 'delete-door-0001', gen, at));
    assert.deepStrictEqual([dead.status, w.db.get(`brands/${c.brandId}/closing`), w.db.get(`restaurants/${c.rid}/handhelds`)], [503, null, { _closed: true }], `🔴 ${L}: the registry is shut BEFORE the brand is flagged closing`);
    for (const failing of [false, true]) {
      const calls = w.authCalls.length; const reg = JSON.stringify(w.db.get('restaurants'));
      if (failing) w.onDeleteUser = async () => { throw new Error('auth down (test)'); };
      let err = null; try { await w.handheld(c.rid); } catch (e) { err = e; }
      assert.ok(err && /brand_closing/.test(String(err.message)), `🔴 ${L} [clean-up fails=${failing}]: a pairing started after the crash is refused: ${err && err.message}`);
      assert.deepStrictEqual([JSON.stringify(w.db.get('restaurants')), w.authCalls.slice(calls).map((x) => x[0])], [reg, ['createUser', 'deleteUser']], `🔴 ${L} [clean-up fails=${failing}]: no device row and no token${failing ? ' — DECLARED LIMIT: its Auth user stays, with nothing to open' : ''}: ${JSON.stringify(w.authCalls.slice(calls))}`);
    }
    const again = await del(w, c.brandId, 'delete-door-0001', gen, at + S.LEASE_MS + 60 * 1000);
    assert.deepStrictEqual([again.status, again.body.outcome], [200, 'committed'], `${L}: the retry finishes: ${JSON.stringify(again.body)}`);
    await assertGone(w, L, c);
  });

  await cell('AD-CLI-RESUME: an admin delete dies mid-way and the owner\'s CLI resume finishes it — the receipt has its result and no proof (the CLI is not audited); the first request of the op adopts it and is the ONE committed record', async (L) => {
    const w = await world();
    const c = await w.create(); await w.acceptOwner(c.inviteId);
    const gen = w.gen(c.brandId); const at = w.tick(); const OP = 'delete-cli-0001';
    w.db.hooks[`brand_members/${c.brandId}`] = async () => { throw new Error('outage (test): before the roster tombstone'); };
    const dead = await quiet(() => del(w, c.brandId, OP, gen, at));
    assert.strictEqual(dead.status, 503, `${L}: premise — the admin delete died: ${JSON.stringify(dead.body)}`);
    const { fxOf } = require('../test/_delete-brand');
    const cli = await S.resumeBranchOp(w.db, { brandId: c.brandId, now: at + S.LEASE_MS + 60 * 1000, callId: 'cli-resume-1', fx: fxOf(w.db, w.fs) });
    assert.deepStrictEqual([cli.ok, typeof w.db.get(`admin_ops/${OP}/result`)], [true, 'object'], `${L}: the CLI resume finishes the delete: ${JSON.stringify(cli)}`);
    await assertGone(w, L, c);
    await quiet(() => w.sweep(at + 3 * 60 * 60 * 1000));
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['refused'], `${L}: before any replay — only the dead attempt's «not committed» row (the CLI writes no audit row)`);
    const first = await del(w, c.brandId, OP, gen, at + 4 * 60 * 60 * 1000);
    const second = await del(w, c.brandId, OP, gen, at + 4 * 60 * 60 * 1000 + 1);
    assert.deepStrictEqual([first.status, first.body.outcome, second.status], [200, 'committed', 200], `${L}: the replays answer 200: ${JSON.stringify(first.body)}`);
    assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand'), ['committed', 'refused', 'refused'], `🔴 ${L}: the first replay adopted the proofless result — ONE committed record, the next replay is a replay: ${outcomes(w, 'adminDeleteDraftBrand')}`);
  });

  await cell('AD-PRUNED: a day later the audit sweep prunes the proof from the receipt — a replay of the op is still a replay: ONE committed record, for a delete an admin request finished and for one the CLI finished and a request adopted', async (L) => {
    const DAY = 24 * 60 * 60 * 1000;
    for (const cli of [false, true]) {
      const w = await world();
      const c = await w.create(); await w.acceptOwner(c.inviteId);
      const gen = w.gen(c.brandId); const at = w.tick(); const OP = 'delete-prune-0001'; let t = at;
      if (cli) {
        w.db.hooks[`brand_members/${c.brandId}`] = async () => { throw new Error('outage (test): before the roster tombstone'); };
        await quiet(() => del(w, c.brandId, OP, gen, at));
        const { fxOf } = require('../test/_delete-brand');
        t = at + S.LEASE_MS + 60 * 1000;
        assert.strictEqual((await S.resumeBranchOp(w.db, { brandId: c.brandId, now: t, callId: 'cli-resume-2', fx: fxOf(w.db, w.fs) })).ok, true, `${L} [cli]: premise — the CLI resume finishes`);
        await quiet(() => w.sweep(t + 60 * 60 * 1000));
        t += 2 * 60 * 60 * 1000;
      }
      const done = await del(w, c.brandId, OP, gen, t);
      assert.deepStrictEqual([done.status, done.body.outcome, w.db.get(`admin_ops/${OP}/proof_key`) != null, w.db.get(`admin_ops/${OP}/audit_keys`) != null], [200, 'committed', true, true], `${L} [cli=${cli}]: premise — finished${cli ? ' by the CLI and adopted by this request' : ''}, the proof stands: ${JSON.stringify(done.body)}`);
      for (const k of [2, 4]) await quiet(() => w.sweep(t + k * DAY));   // the record is written, then (a day after) the proof is pruned
      assert.deepStrictEqual(Object.values(w.db.get(`admin_ops/${OP}/audit_keys`) || {}).filter((v) => v !== null && typeof v === 'object'), [], `${L} [cli=${cli}]: premise — the sweep pruned the proof from the receipt`);
      const replay = await del(w, c.brandId, OP, gen, t + 5 * DAY);
      assert.deepStrictEqual([replay.status, replay.body.outcome], [200, 'committed'], `${L} [cli=${cli}]: the replay answers the same 200: ${JSON.stringify(replay.body)}`);
      await quiet(() => w.sweep(t + 8 * DAY));
      assert.deepStrictEqual(outcomes(w, 'adminDeleteDraftBrand').filter((o) => o === 'committed'), ['committed'], `🔴 ${L} [cli=${cli}]: a replay after the proof was pruned is still a replay — ONE committed record: ${outcomes(w, 'adminDeleteDraftBrand')}`);
    }
  });

  await cell('AD-CRASH-STEPS: the delete dies right after ANY of its writes — the retry of the same request finishes it, nothing half-applied, and the audit holds exactly ONE committed record', async (L) => {
    let points = 0;
    for (let k = 1; ; k += 1) {
      const w = await world();
      const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken); await w.config(c.rid); await w.handheld(c.rid);
      const gen = w.gen(c.brandId); const at = w.tick();
      let count = 0; let died = false; const push = w.db.writes.push.bind(w.db.writes);
      w.db.writes.push = (e) => { const out = push(e); if (!died && (count += 1) === k) { died = true; throw new Error(`outage (test): after write ${k} (${e[1]})`); } return out; };
      const first = await quiet(() => del(w, c.brandId, 'delete-steps-0001', gen, at));
      w.db.writes.push = push;
      if (!died) { assert.deepStrictEqual([first.status, first.body.outcome], [200, 'committed'], `${L}: the undisturbed run`); break; }
      points += 1;
      if (w.db.get(`brands/${c.brandId}/closing`) != null) assert.strictEqual((w.db.get(`restaurants/${c.rid}/handhelds`) || {})._closed, true, `🔴 ${L} (k=${k}): the brand is flagged closing ⇒ its device registry is shut, at every crash point`);
      const again = await quiet(() => del(w, c.brandId, 'delete-steps-0001', gen, at + S.LEASE_MS + 60 * 1000));
      assert.deepStrictEqual([again.status, again.body], [200, { ok: true, brand_id: c.brandId, outcome: 'committed' }], `🔴 ${L} (k=${k}): the retry finishes: first ${first.status} ${JSON.stringify(first.body)}, retry ${again.status} ${JSON.stringify(again.body)}`);
      await assertGone(w, `${L} (k=${k})`, c);
      await quiet(() => w.sweep(at + 3 * S.LEASE_MS + 60 * 60 * 1000));
      assert.deepStrictEqual([outcomes(w, 'adminDeleteDraftBrand').filter((o) => o === 'committed').length, w.db.get('admin_audit_outbox')], [1, null], `🔴 ${L} (k=${k}): ONE committed record, no intent left open: ${JSON.stringify(outcomes(w, 'adminDeleteDraftBrand'))}`);
    }
    assert.ok(points >= 20, `${L}: the delete was cut at every one of its writes (${points})`);
  });

  await cell('AD-FAMILIES: every writer family outside the lifecycle lock meets the delete at its own decision point — admin config and owner-invite writes (brand_closing), every roster op (the tombstone), team / branch operations / pairing of the former owner (no longer a member)', async (L) => {
    const R = require('../access/roster'); const T = require('../access/team-core'); const OPS = require('../portal/ops-core'); const M = require('../access/membership');
    const { verifyIdToken } = require('../test/_activation-world');
    const owner = { uid: 'ownerN1', token: { email: 'duena@taqueria.hn', email_verified: true, name: 'Dueña' } };
    const teamDeps = (w) => ({ db: w.db, now: () => w.tick(), randomToken: () => `adTok${String(w.tick()).slice(-6)}BBBBBBBBBBBBBBBBBBBB` });
    // (1) INSIDE a delete — it died after closing the catalog; the roster still stands, the brand is closing
    const w = await world();
    const c = await w.create(); await w.acceptOwner(c.inviteId); await w.materialize(c.rid, c.draftToken); await w.config(c.rid);
    const gen = w.gen(c.brandId); const at = w.tick();
    w.db.hooks[`brand_members/${c.brandId}`] = async () => { throw new Error('outage (test): before the roster tombstone'); };
    assert.strictEqual((await quiet(() => del(w, c.brandId, 'delete-fam-0001', gen, at))).status, 503, `${L}: setup — the delete died mid-way`);
    const mid = everything(w); delete mid.admin_ops;
    const admin = {
      adminInitConfig: { rid: c.rid, expected_rev: null, value: { whatsapp_copy: COPY, ready_time: READY_TIME } },
      adminSetConfigSection: { rid: c.rid, section: 'ready_time', expected_rev: 2, value: { default_min: 25 } },
      adminPublishConfig: { rid: c.rid, expected_rev: 2 },
      adminResendOwnerInvite: { brand_id: c.brandId, invite_rev: 1 },
      adminMarkOwnerInviteSent: { brand_id: c.brandId, invite_rev: 1, ok: true },
    };
    for (const [name, body] of Object.entries(admin)) {
      const r = await w.call(name, body);
      assert.deepStrictEqual([r.status, r.body], [409, { error: 'brand_closing' }], `🔴 ${L}: ${name} on a closing brand: ${r.status} ${JSON.stringify(r.body)}`);
    }
    const now1 = everything(w); delete now1.admin_ops;
    assert.deepStrictEqual(now1, mid, `🔴 ${L}: the refused admin writes changed nothing`);
    // a team invite the owner sends in this window LANDS (the roster is still open) — and the delete's roster step cancels it
    const inv = await quiet(() => T.teamInvite(teamDeps(w), owner, { name: 'Ana Gerente', brandId: c.brandId, rids: [c.rid], email: 'ana@taqueria.hn' }));
    assert.ok(inv && inv.ok === true && typeof inv.inviteId === 'string', `${L}: setup — a team invite sent inside the window: ${JSON.stringify(inv)}`);
    assert.strictEqual(w.db.get(`member_invites/${inv.inviteId}/state`), 'open', `${L}: setup — it is open`);
    const fin = await del(w, c.brandId, 'delete-fam-0001', gen, at + S.LEASE_MS + 60 * 1000);
    assert.deepStrictEqual([fin.status, fin.body.outcome], [200, 'committed'], `${L}: the retry finishes: ${JSON.stringify(fin.body)}`);
    await assertGone(w, L, c);
    assert.deepStrictEqual([w.db.get(`member_invites/${inv.inviteId}/state`), w.db.get(`member_invites/${c.inviteId}/state`), w.db.get('member_of')], ['cancelled', 'consumed', null], `🔴 ${L}: the invite sent inside the window is cancelled by the delete; no membership index is left`);
    // (2) the roster tombstone refuses EVERY op type the roster knows, for every kind of actor
    const tomb = w.db.get(`brand_members/${c.brandId}`);
    for (const type of R.OPS) for (const actor of [{ kind: 'owner', uid: 'ownerN1' }, { kind: 'cli', operator: 'ops' }, { kind: 'platform' }]) {
      assert.deepStrictEqual(R.applyOp(clone(tomb), actor, { type }, w.tick()), { code: 'brand_closing' }, `🔴 ${L}: ${type} by ${actor.kind} on the tombstone`);
    }
    // (3) AFTER the delete — the former owner is no member of anything: every merchant writer stops at the membership check
    const access = await M.resolveAccess({ db: w.db }, owner, c.rid);
    assert.deepStrictEqual([access.caps, Object.values(access.facts || { x: true }).some((v) => v === true), access.tier], [[], false, null], `🔴 ${L}: the former owner holds no role and no capability on the deleted branch: ${JSON.stringify(access)}`);
    const after = JSON.stringify(everything(w)); const fsAfter = fsDump(w);
    const t2 = await quiet(() => T.teamInvite(teamDeps(w), owner, { name: 'Ana Gerente', brandId: c.brandId, rids: [c.rid], email: 'ana2@taqueria.hn' }));
    assert.ok(t2 && t2.ok !== true, `🔴 ${L}: a team invite for the deleted brand: ${JSON.stringify(t2)}`);
    const post = (body) => ({ method: 'POST', body, get: (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer t_owner' : undefined), headers: { authorization: 'Bearer t_owner' } });
    const vt = async () => ({ uid: 'ownerN1', email: 'duena@taqueria.hn', email_verified: true });
    const pause = await quiet(() => OPS.setBranchPauseCore({ db: w.db, verifyIdToken: vt, now: () => w.tick() }, post({ rid: c.rid, op: 'pause', reason: 'Otro', dur_min: null })));
    assert.ok(pause.status === 403 || pause.status === 404, `🔴 ${L}: a branch pause by the former owner: ${pause.status} ${JSON.stringify(pause.body)}`);
    const upd = await quiet(() => OPS.updateBranchCore({ db: w.db, verifyIdToken: vt }, post({ rid: c.rid, expectedVersion: 1, patch: { prep_default_min: 30 } })));
    assert.ok(upd.status === 403 || upd.status === 404, `🔴 ${L}: a branch edit by the former owner: ${upd.status} ${JSON.stringify(upd.body)}`);
    let pairErr = null; try { await w.handheld(c.rid); } catch (e) { pairErr = e; }
    assert.ok(pairErr && typeof pairErr.code === 'string', `🔴 ${L}: a pairing by the former owner: ${pairErr && pairErr.stack}`);
    assert.deepStrictEqual([JSON.stringify(everything(w)), fsDump(w)], [after, fsAfter], `🔴 ${L}: none of it wrote anything, in either store`);
    void verifyIdToken;
  });

  finished = true;
  if (fails.length) { console.log(`\nadmin-delete: ${fails.length} FAILED — ${fails.join(' | ')}`); process.exit(1); }
  console.log(`\nadmin-delete: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
