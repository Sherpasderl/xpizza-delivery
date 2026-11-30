// «Entrega con PIN» (PLAN-portal-g6-sherpa-admin r1 §2.8 + r2 §1; mockup G6-d YPfhFBPx) — the screen's DECISIONS against 5f's REAL
// validator + rollout writer (xpizza-functions/delivery-pin-admin.js makePinAdmin at feat/pin-config-rollout-5f; the Envío admit() gate)
// over the functions suites' faithful RTDB. The stage is the node's own rollout record (the owner's CLI writes it), never a patched state.
// Run: node --test xpizza-portal/pin-logic.test.mjs
// Every body the screen builds is accepted by the REAL handler; every outcome is classified from the REAL handler's answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as P from './pin-logic.js';

const require = createRequire(import.meta.url);
const { fakeRtdb } = require('../xpizza-functions/test/_fake-rtdb-sdk.js');
const { makePinAdmin } = require('../xpizza-functions/delivery-pin-admin.js');

// 5f's REAL handlers; a tiny express-shaped req / res. `admins` decides the gate (platform_admins/{uid} === true).
const NOW = Date.UTC(2026, 11, 1, 22, 5);   // mar 1 dic 2026, 4:05 p. m. Honduras
function server({ node = null, admins = { uAdmin: true }, uid = 'uAdmin', registry = ['r_cen', 'r_tre', 'r_alt'] } = {}) {
  const db = fakeRtdb({ platform_admins: admins, ...(node ? { platform_config: { delivery_pin: node } } : {}) }, { strict: true });
  const h = makePinAdmin({ verifyIdToken: async (t) => { if (t !== 'TK') throw new Error('bad'); return { uid }; }, getDatabase: () => db, now: () => NOW,
    readRegistry: async () => (registry ? { ok: true, ids: registry } : { ok: false }) });
  const call = async (fn, method, body) => {
    const out = {};
    const res = { set() {}, status(s) { out.status = s; return { json: (b) => { out.body = b; return out; } }; } };
    await h[fn]({ method, body, get: (k) => (String(k).toLowerCase() === 'authorization' ? 'Bearer TK' : undefined) }, res);
    return out;
  };
  return { db, get: () => call('getDeliveryPinConfig', 'GET'), set: (b) => call('setDeliveryPinConfig', 'POST', b), node: async () => (await db.ref('platform_config/delivery_pin').once('value')).val() };
}
const RIDS = ['r_cen', 'r_tre', 'r_alt'];
const ROLL = (stage, canary = RIDS) => ({ stage, ...(stage === 'canary_ok' ? { canary_rids: Object.fromEntries(canary.map((r) => [r, true])) } : {}) });

test('🔴 loaded: an absent node reads as the owner defaults (L 1,500 · 5 intentos), rev 0, nobody enforcing, no audit line yet', async () => {
  const L = P.loadedState(await server().get());
  assert.equal(L.kind, 'config');
  assert.equal(L.rev, 0);
  assert.equal(L.updatedAt, null); assert.equal(P.auditLine(L.updatedAt), null, 'never changed: no «Cambiado por» line');
  assert.deepEqual(L.cfg, { lempiras: 1500, attempts: 5, mode: 'off', rids: [] });
});

test('🔴 fail-closed: a read WITHOUT a rollout record is the «dark» stage — every enforcement option locked', async () => {
  const L = P.loadedState(await server().get());
  assert.equal(L.stage, 'dark', 'rollout absent ⇒ the writer serves dark');
  assert.deepEqual(P.modesFor(L), { off: true, some: false, all: false });
  assert.deepEqual(P.modesFor({ ...L, stage: 'canary_ok', canary: ['r_cen'] }), { off: true, some: true, all: false });
  assert.deepEqual(P.modesFor({ ...L, stage: 'all_ok' }), { off: true, some: true, all: true });
  assert.equal(P.loadedState({ status: 200, body: { ...(await server().get()).body, rollout: { stage: 'everything' } } }).stage, 'dark', 'an unknown stage is dark');
});

test('🔴 an unreadable answer shows NO figures (frame 9): 500, 503, transport, a 200 without a rev', async () => {
  for (const res of [{ status: 500, body: { ok: false } }, { status: 503, body: {} }, { transport: true }, { status: 200, body: { ok: true, config: { min_food_cents: 150000 } } }]) {
    assert.deepEqual(P.loadedState(res), { kind: 'unavailable' });
  }
  assert.equal(P.loadedState({ status: 403, body: { error: 'not_authorized' } }).kind, 'forbidden');
});

test('🔴 the threshold field: whole lempiras L 100 – L 20,000 (r1 §2.8), its own sentence otherwise', () => {
  for (const ok of ['100', '1500', '2000', '20000', ' 2000 ']) assert.equal(P.parseLempiras(ok).ok, true, ok);
  for (const bad of ['99', '20001', '1500.5', '1500,00', '', '-100', '1e3', 'abc', '0']) {
    const r = P.parseLempiras(bad);
    assert.equal(r.ok, false, bad);
    assert.equal(r.err, 'Usá lempiras enteros, de L\u00a0100 a L\u00a020,000.', bad);
  }
});

test('🔴 the attempts field: 3 – 10, its own sentence otherwise', () => {
  for (const ok of [3, 5, 10, '7']) assert.equal(P.parseAttempts(ok).ok, true, String(ok));
  for (const bad of [2, 11, 12, 0, 4.5, '', 'x', null]) {
    const r = P.parseAttempts(bad);
    assert.equal(r.ok, false, String(bad));
    assert.equal(r.err, 'Elegí entre 3 y 10 intentos.', String(bad));
  }
});

test('🔴 every body the screen builds is ACCEPTED by the real writer, and lands exactly what was reviewed', async () => {
  const drafts = [
    { lempiras: 2000, attempts: 5, mode: 'off', rids: [] },
    { lempiras: 100, attempts: 3, mode: 'off', rids: [] },
    { lempiras: 20000, attempts: 10, mode: 'off', rids: [] },
  ];
  for (const stage of ['dark', 'canary_ok', 'all_ok']) for (const d of drafts) {
    const s = server({ node: { rollout: ROLL(stage) } });
    const L = P.loadedState(await s.get());
    assert.equal(L.stage, stage, 'premise: the stage comes from the node');
    const body = P.toBody(L, d);
    const r = await s.set(body);
    assert.equal(r.status, 200, `accepted by the real writer: ${stage} ${JSON.stringify(body)}`);
    // what the REAL reader now serves (a partial write keeps the stored rest; an untouched default stays the reader's default)
    const after = P.loadedState(await s.get()).cfg;
    assert.equal(after.lempiras, d.lempiras, `${stage} lempiras`);
    assert.equal(after.attempts, d.attempts, `${stage} attempts`);
  }
  // canary_ok: the chosen approved branches; all_ok: every branch
  {
    const s = server({ node: { rollout: ROLL('canary_ok') } });
    const L = P.loadedState(await s.get());
    assert.equal((await s.set(P.toBody(L, { lempiras: 2000, attempts: 5, mode: 'some', rids: ['r_cen', 'r_tre'] }))).status, 200);
    const n = await s.node();
    assert.deepEqual(n.enforce_rids, { r_cen: true, r_tre: true });
    assert.notEqual(n.enforce_all, true);
  }
  {
    const s = server({ node: { rollout: ROLL('all_ok') } });
    const L = P.loadedState(await s.get());
    assert.equal((await s.set(P.toBody(L, { lempiras: 1500, attempts: 5, mode: 'all', rids: [] }))).status, 200);
    assert.equal((await s.node()).enforce_all, true);
  }
});

test('🔴 the stage caps what a body may carry: dark never sends enforce_*; canary_ok never sends enforce_all:true nor a rid outside the approved set', async () => {
  const s = server();
  const base = P.loadedState(await s.get());
  const dark = P.toBody({ ...base, stage: 'dark' }, { lempiras: 2000, attempts: 5, mode: 'all', rids: ['r_cen'] });
  assert.equal('enforce_all' in dark || 'enforce_rids' in dark, false, 'dark: the enforcement keys are never sent');
  const can = P.toBody({ ...base, stage: 'canary_ok', canary: ['r_cen'] }, { lempiras: 1500, attempts: 5, mode: 'all', rids: ['r_cen', 'r_alt'] });
  assert.notEqual(can.enforce_all, true, 'canary_ok: «todas» is never sent');
  assert.deepEqual(Object.keys(can.enforce_rids || {}), ['r_cen'], 'canary_ok: only approved rids');
});

test('🔴 only what changed is sent (a partial write keeps the stored rest): no change ⇒ not dirty, nothing to save', async () => {
  const s = server({ node: { min_food_cents: 200000, max_attempts: 6, enforce_rids: { r_cen: true }, rollout: ROLL('canary_ok'), version: 4 } });
  const L = P.loadedState(await s.get());
  assert.deepEqual(L.cfg, { lempiras: 2000, attempts: 6, mode: 'some', rids: ['r_cen'] });
  assert.equal(P.rawDirty(P.newDraft(L)), false);
  assert.equal(P.canSave(P.newDraft(L)), false, 'no change, nothing to save');
  assert.deepEqual(P.toBody(L, { ...L.cfg, attempts: 7 }), { expected_rev: 4, max_attempts: 7 });
  const d7 = P.editDraft(P.newDraft(L), { text: { attempts: '7' } });
  assert.equal(P.rawDirty(d7), true); assert.equal(P.canSave(d7), true);
  assert.deepEqual(P.toBody(d7.base, P.draftFields(d7).values), { expected_rev: 4, max_attempts: 7 });
  assert.equal((await s.set(P.toBody(L, { ...L.cfg, attempts: 7 }))).status, 200, 'the real writer takes it');
  assert.deepEqual((await s.node()).enforce_rids, { r_cen: true }, 'the stored rest is kept');
});

test('🔴 the confirm diff (frame 5) and the ONE effect sentence in G6-d\'s two drawn forms (callout by brand; saved banner by count), bold segments', () => {
  const L = { kind: 'config', rev: 2, updatedAt: null, stage: 'canary_ok', canary: RIDS, cfg: { lempiras: 1500, attempts: 5, mode: 'off', rids: [] } };
  const parts = { r_cen: { brand: 'Pizzería Del Valle', branch: 'Centro' }, r_tre: { brand: 'Pizzería Del Valle', branch: 'Col. Trejo' }, r_alt: { brand: 'X. Pizza', branch: 'Altara' } };
  const d = P.confirmDiff(L, { lempiras: 2000, attempts: 5, mode: 'some', rids: ['r_cen', 'r_tre'] }, parts);
  assert.deepEqual(d.rule, [{ k: 'Umbral de comida', was: 'L 1,500', now: 'L 2,000', tag: 'chg' }, { k: 'Intentos', was: null, now: '5', tag: 'same' }]);
  assert.deepEqual(d.where.map((r) => [r.tag, r.rid || null, r.k]), [['chg', null, 'Modo'], ['new', 'r_cen', 'Pizzería Del Valle · Centro'], ['new', 'r_tre', 'Pizzería Del Valle · Col. Trejo']]);
  // frame 5's callout, verbatim (no «nuevos»: the dialog's lede says it); the amount and each branch BOLD, the brand once in parentheses
  const some = { lempiras: 2000, mode: 'some', rids: ['r_cen', 'r_tre'] };
  assert.equal(P.effect(some, parts), 'Desde ahora, los pedidos con comida desde L 2,000 piden PIN en Centro y Col. Trejo (Pizzería Del Valle). En las demás sucursales el PIN se emite, pero no se exige.');
  assert.deepEqual(P.effectSegments(some, parts).filter((s) => s.b).map((s) => s.t), ['L 2,000', 'Centro', 'Col. Trejo'], 'the bold segments');
  assert.equal(P.effect({ lempiras: 2000, mode: 'some', rids: ['r_cen', 'r_tre', 'r_alt'] }, parts), 'Desde ahora, los pedidos con comida desde L 2,000 piden PIN en Centro y Col. Trejo (Pizzería Del Valle) y Altara (X. Pizza). En las demás sucursales el PIN se emite, pero no se exige.', 'two brands');
  // frame 6's banner, verbatim (before its fixed tail): «nuevos», the COUNT bold
  assert.equal(P.effect(some, parts, 'saved'), 'Desde ahora, los pedidos nuevos con comida desde L 2,000 piden PIN en 2 sucursales.');
  assert.deepEqual(P.effectSegments(some, parts, 'saved').filter((s) => s.b).map((s) => s.t), ['L 2,000', '2 sucursales']);
  assert.equal(P.effect({ lempiras: 2000, mode: 'all', rids: [] }, parts), 'Desde ahora, los pedidos con comida desde L 2,000 piden PIN en todas las sucursales, también en las que se sumen después.');
  assert.equal(P.effect({ lempiras: 2000, mode: 'off', rids: [] }, parts), 'Desde ahora, los pedidos con comida desde L 2,000 reciben PIN, pero ningún repartidor tiene que escribirlo.');
  assert.equal(P.effect({ lempiras: 2000, mode: 'some', rids: ['r_unknown'] }, {}), 'Desde ahora, los pedidos con comida desde L 2,000 piden PIN en r_unknown. En las demás sucursales el PIN se emite, pero no se exige.', 'a rid without a name shows as itself, never an empty slot');
});

test('🔴 SAVED only on the real writer\'s clean 200 (rev + 1), then the audit line; a stale save is UNKNOWN until a fresh GET says «stale»', async () => {
  const s = server({ node: { min_food_cents: 150000, max_attempts: 5, version: 1 } });
  const L = P.loadedState(await s.get());
  const a = P.startAttempt(L, { lempiras: 2000, attempts: 5, mode: 'off', rids: [] });
  const okA = await s.set(a.body);
  const saved = P.classifyPost(a, okA);
  assert.equal(saved.kind, 'saved', 'MUT:saved-kind');
  assert.equal(saved.loaded.rev, 2, '🔴 #526-4: the COMMITTED snapshot is adopted from the POST itself');
  assert.equal(saved.loaded.cfg.lempiras, 2000);
  const after = P.loadedState(await s.get());
  assert.equal(after.rev, 2);
  assert.equal(P.auditLine(after.updatedAt), 'Cambiado por Sherpa · mar\u00a01\u00a0dic, 4:05\u00a0p.\u00a0m.', 'G6-d: no name, the date one unit, THE portal clock');
  const c = P.startAttempt(after, { lempiras: 2100, attempts: 5, mode: 'off', rids: [] });
  assert.equal(P.classifyPost(c, okA).kind, 'unknown', 'a real 200 that is not THIS attempt\'s commit (rev ≠ expected + 1) is never «saved»');
  // a second tab still on rev 1
  const b = P.startAttempt(L, { lempiras: 3000, attempts: 5, mode: 'off', rids: [] });
  const r = await s.set(b.body);
  assert.equal(r.status, 409); assert.equal(r.body.error, 'stale', 'premise: the real writer\'s code');
  const st = P.classifyPost(b, r);
  assert.equal(st.kind, 'refused', '🔴 #526-2: a definitive 409 stale is a refusal, never «unknown»');
  assert.equal(st.code, 'stale');
  assert.equal(st.loaded.rev, 2, 'its OWN snapshot: the current version, no second read');
  assert.equal(st.loaded.cfg.lempiras, 2000);
  assert.equal(P.refusalTitle('stale'), 'Alguien de Sherpa guardó antes que vos', 'G6-d frame 7: never a name');
});

test('🔴 a lost answer is settled by a fresh GET: rev unchanged ⇒ not_landed; rev moved ⇒ UNPROVEN, never «saved» (never a blind resend)', async () => {
  const s = server({ node: { min_food_cents: 150000, max_attempts: 5, version: 1 } });
  const L = P.loadedState(await s.get());
  const a = P.startAttempt(L, { lempiras: 2500, attempts: 5, mode: 'off', rids: [] });
  assert.equal(P.classifyRecovery(a, await s.get()), 'not_landed', 'nothing written yet');
  await s.set(a.body);   // landed, the answer lost
  assert.equal(P.classifyPost(a, { transport: true }).kind, 'unknown');
  assert.equal(P.classifyRecovery(a, await s.get()), 'unproven', 'MUT:recovery-proof (the server keeps no claim id: matching rev + values prove nothing)');
});

test('🔴 #528-2: recovery NEVER returns «saved»; a known refusal ends its attempt; the UNPROVEN copy is the owner-approved one', async () => {
  const s = server({ node: { min_food_cents: 150000, max_attempts: 5, version: 1 } });
  const L = P.loadedState(await s.get());
  const a = P.startAttempt(L, { lempiras: 2500, attempts: 5, mode: 'off', rids: [] });
  await s.set({ expected_rev: 1, min_food_cents: 250000 });   // ANOTHER admin lands exactly these values at rev + 1
  const moved = await s.get();
  assert.equal(P.classifyRecovery(a, moved), 'unproven', 'matching values at rev + 1 are someone else\'s as easily as ours');
  await s.set({ expected_rev: 2, max_attempts: 6 });
  assert.equal(P.classifyRecovery(a, await s.get()), 'unproven', 'rev + 2: unproven too');
  assert.equal(P.refusalTitle('unproven'), 'No pudimos confirmar si se guardó');
  assert.equal(P.refusalCopy('unproven'), 'Esta es la versión actual: revisala y, si hace falta, editá sobre ella.');
});

test('🔴 #532 (owner 11-30): «Tus cambios sin guardar» lists ONLY what the admin changed, before → theirs, invalid text as typed', async () => {
  const s = server({ node: { min_food_cents: 150000, max_attempts: 5, rollout: ROLL('canary_ok'), version: 2 } });
  const L = P.loadedState(await s.get());
  const d0 = P.newDraft(L);
  assert.deepEqual(P.unsavedRows(d0), [], 'a clean draft has nothing to list');
  const d = P.editDraft(d0, { text: { lempiras: '2000' }, mode: 'some', rids: ['r_cen'] });
  const rows = P.unsavedRows(d, { r_cen: { brand: 'Pizzería Del Valle', branch: 'Centro' } });
  assert.deepEqual(rows.map((r) => [r.k, r.was, r.now, r.tag]), [
    ['Umbral de comida', 'L\u00a01,500', 'L\u00a02,000', 'chg'],
    ['Modo', 'Desactivado', 'Prueba en 1 sucursal', 'chg'],
    ['Pizzería Del Valle · Centro', null, null, 'new'],
  ], 'the attempts were never touched: not listed');
  const bad = P.editDraft(d0, { text: { attempts: '12' } });
  assert.deepEqual(P.unsavedRows(bad).map((r) => [r.k, r.was, r.now]), [['Intentos', '5', '12']], 'MUT:unsaved-raw (invalid text is still the admin\'s input)');
  // #535-2: a later stale MERGES by field — an earlier row stays; a field typed again shows its newest value; never a whole replace
  const first = P.unsavedRows(P.editDraft(d0, { text: { lempiras: '2000', attempts: '7' } }));
  const later = P.unsavedRows(P.editDraft(d0, { text: { attempts: '8' }, mode: 'some', rids: ['r_cen'] }));
  assert.deepEqual(P.mergeUnsaved(first, later).map((r) => [r.k, r.now]),
    [['Umbral de comida', 'L\u00a02,000'], ['Intentos', '8'], ['Modo', 'Prueba en 1 sucursal'], ['r_cen', null]], 'MUT:merge-by-field');
  assert.deepEqual(P.mergeUnsaved(null, first), first);
});

test('🔴 a real 400 / 403 are refusals with their own copy, never «Error»', async () => {
  const s = server({ node: { min_food_cents: 150000, max_attempts: 5, version: 1 } });
  const bad = await s.set({ expected_rev: 1, max_attempts: 12 });   // what the screen never sends; the writer's own 400
  assert.equal(bad.status, 400);
  assert.equal(P.refusalCopy(P.postClaim(bad)), 'No se guardó. Revisá los campos marcados.');
  const no = await server({ admins: {} }).set({ expected_rev: 0, max_attempts: 5 });
  assert.equal(no.status, 403);
  assert.equal(P.postClaim(no), 'forbidden');
  // rollout_locked from the REAL writer: a body beyond the stage (an old tab; the screen itself never builds one)
  const locked = await server().set({ expected_rev: 0, enforce_all: true });
  assert.equal(locked.status, 409); assert.equal(P.postClaim(locked), 'rollout_locked');
  assert.equal(P.refusalCopy('rollout_locked'), 'Esa opción todavía no está habilitada para la prueba. Recargá para ver las sucursales aprobadas.');
  assert.equal(P.refusalCopy('stale'), 'Tus cambios no se guardaron. Esta es la versión actual, guardada hace un momento: revisala y, si hace falta, editá sobre ella.');
});

test('🔴 bad_selector (frame 8): a retained rid the registry no longer holds — the REAL 400 names it, the draft is kept, nothing is written', async () => {
  const s = server({ node: { enforce_rids: { r_cen: true, r_gone: true }, rollout: ROLL('canary_ok', ['r_cen', 'r_gone']), version: 3 } });
  const L = P.loadedState(await s.get());
  const a = P.startAttempt(L, { ...L.cfg, attempts: 7 });   // touches only attempts; the merged node still holds r_gone
  const r = await s.set(a.body);
  assert.equal(r.status, 400); assert.equal(r.body.error, 'bad_selector');
  assert.equal(P.postClaim(r), 'bad_selector');
  assert.deepEqual(P.goneRids(r), ['r_gone'], 'the «Ya no existe» rows');
  const rb = P.classifyPost(a, r);
  assert.deepEqual([rb.kind, rb.code], ['refused', 'bad_selector'], 'a definitive refusal, handled directly');
  assert.equal((await s.node()).version, 3, 'nothing written');
  // a parser-level bad_selector (the request's OWN selector malformed) carries no node and no list: [] , the copy still guides
  const p = await s.set({ expected_rev: 3, enforce_rids: { 'BAD KEY': true } });
  assert.equal(p.status, 400); assert.equal(p.body.error, 'bad_selector');
  assert.deepEqual(P.goneRids(p), []);
  assert.deepEqual(P.goneRids({ status: 400, body: { error: 'bad_selector', unknown_rids: ['r_x', 'NOT A RID', 7, 'r_x'] } }), ['r_x'], 'only well-formed rids, once');
  assert.equal(P.refusalCopy('bad_selector'), 'Una sucursal de la lista ya no existe en Sherpa. Quitala y volvé a guardar.');
  assert.equal(P.COPY.gone, 'Ya no existe');
});

test('🔴 the registry unreadable ⇒ the real 503 writes nothing; the save is UNKNOWN, then the fresh GET says not_landed', async () => {
  const s = server({ node: { version: 1 }, registry: null });
  const L = P.loadedState(await s.get());
  const a = P.startAttempt(L, { ...L.cfg, attempts: 7 });
  const r = await s.set(a.body);
  assert.equal(r.status, 503);
  assert.equal(P.classifyPost(a, r).kind, 'unknown', 'a 503 judged nothing: UNKNOWN until a fresh GET');
  assert.equal(P.classifyRecovery(a, await s.get()), 'not_landed');
});

// ── Codex #526 (round 1 REVISE): the draft is ONE frozen object — {base, raw inputs}, set at the first edit, changed only by the user ──
test('🔴 #526 root: the draft freezes its base (rev + config) and keeps the RAW inputs; dirty = raw ≠ base, so invalid text is unsaved', async () => {
  const s = server({ node: { min_food_cents: 150000, max_attempts: 5, version: 1 } });
  const L = P.loadedState(await s.get());
  const d0 = P.newDraft(L);
  assert.ok(Object.isFrozen(d0) && Object.isFrozen(d0.base) && Object.isFrozen(d0.text), 'frozen: nothing but a user edit makes a new draft');
  assert.equal(d0.base.rev, 1);
  assert.equal(P.rawDirty(d0), false);
  const bad = P.editDraft(d0, { text: { lempiras: '1500.5' } });
  assert.equal(bad.base, d0.base, 'an edit keeps the SAME base');
  assert.equal(P.rawDirty(bad), true, '🔴 #526-6: invalid text is an unsaved change (the leave guard holds)');
  assert.equal(P.draftFields(bad).ok, false);
  assert.equal(P.canSave(bad), false);
  assert.equal(P.rawDirty(P.editDraft(d0, { mode: 'some' })), true, 'a mode choice is a change');
  assert.equal(P.rawDirty(P.editDraft(bad, { text: { lempiras: '1500' } })), false, 'typed back to the base ⇒ clean');
});

test('🔴 #526-5: «Solo en algunas sucursales» with NO branch is refused inline (≥ 1), never sent — the server reads an empty list as «off»', async () => {
  const s = server({ node: { rollout: ROLL('canary_ok'), version: 2 } });
  const L = P.loadedState(await s.get());
  const none = P.editDraft(P.newDraft(L), { mode: 'some' });
  const f = P.draftFields(none);
  assert.equal(f.ok, false, 'MUT:needs-branch');
  assert.equal(f.branchErr, 'Elegí al menos una sucursal.');
  assert.equal(P.canSave(none), false);
  const one = P.editDraft(none, { rids: ['r_cen'] });
  assert.equal(P.draftFields(one).branchErr, null);
  assert.equal(P.canSave(one), true);
  assert.equal((await s.set(P.toBody(one.base, P.draftFields(one).values))).status, 200, 'the real writer takes ONE branch');
  // dark: the stage locks the card, so an empty list is never the user's to fix
  const dark = P.loadedState(await server().get());
  assert.equal(P.draftFields(P.newDraft(dark)).branchErr, null);
});

test('🔴 #526-2: a definitive 409 stale whose values EQUAL the draft is still stale (never «Guardado»), shown with ITS snapshot', async () => {
  const s = server({ node: { min_food_cents: 150000, max_attempts: 5, version: 1 } });
  const L = P.loadedState(await s.get());
  await s.set({ expected_rev: 1, min_food_cents: 250000 });   // another admin saves exactly what this tab will send
  const a = P.startAttempt(L, { lempiras: 2500, attempts: 5, mode: 'off', rids: [] });
  const r = await s.set(a.body);
  assert.equal(r.status, 409, 'premise: the real writer refuses the old rev');
  const out = P.classifyPost(a, r);
  assert.deepEqual([out.kind, out.code, out.loaded.rev], ['refused', 'stale', 2], 'MUT:stale-definitive');
  assert.equal(P.refusalSnapshot({ status: 409, body: { ok: false, error: 'stale' } }), null, 'no node on the answer ⇒ no snapshot');
  const bare = P.classifyPost(a, { status: 409, body: { ok: false, error: 'stale' } });
  assert.deepEqual([bare.kind, bare.code, bare.loaded], ['refused', 'stale', null], 'MUT:bare-stale-ends (#532-4: a known refusal ends its attempt, node or not)');
});
