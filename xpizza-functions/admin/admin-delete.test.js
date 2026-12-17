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
const { world, quiet, clone } = require('../test/_activation-world');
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
    assert.deepStrictEqual(Object.keys(node || {}), ['draft_seq'], `${L}: restaurants/${rid} keeps only the draft count: ${JSON.stringify(node).slice(0, 200)}`);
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
    assert.deepStrictEqual(w.authCalls, [['updateUser', device, { disabled: true }], ['revokeRefreshTokens', device]], `${L}: the device's Auth user is disabled and its tokens revoked: ${JSON.stringify(w.authCalls)}`);
    assert.strictEqual(w.db.get(`member_of/ownerN1/brands/${c.brandId}`), null, `${L}: the owner's index no longer names the brand`);
    const M = require('../access/membership');
    assert.deepStrictEqual(await M.myLocations({ db: w.db }, { uid: 'ownerN1', token: {} }), [], `${L}: the owner's locations are empty`);
    assert.deepStrictEqual(await M.myOwnerBrands({ db: w.db }, { uid: 'ownerN1', token: {} }), [], `${L}: the owner's brands are empty`);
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

  finished = true;
  if (fails.length) { console.log(`\nadmin-delete: ${fails.length} FAILED — ${fails.join(' | ')}`); process.exit(1); }
  console.log(`\nadmin-delete: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
