// «Restaurantes» (G6-a) — the pure decisions (restaurantes-logic.js). The cells marked [PROVISIONAL] run against the CONTRACT FAKE
// (restaurantes-contract-fake.mjs), never a real writer: each is re-pinned to 5f's REAL admin cores when S1/S4/S5 land (advisor 12-02).
// Run: node --test xpizza-portal/restaurantes-logic.test.mjs
import { createRequire } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from './restaurantes-logic.js';
import { makeContractFake } from './restaurantes-contract-fake.mjs';
import { activationWorld } from './restaurantes-s1-world.mjs';

const NB = ' ';
const HOURS = { mon: { open: true, start: '11:00', end: '21:00' }, tue: { open: true, start: '11:00', end: '21:00' }, wed: { open: true, start: '11:00', end: '21:00' },
  thu: { open: true, start: '11:00', end: '21:00' }, fri: { open: true, start: '11:00', end: '23:00' }, sat: { open: true, start: '11:00', end: '23:00' }, sun: { open: true, start: '12:00', end: '21:00' } };
const fullDraft = (opId = 'op-1') => L.editCreate(L.newCreateDraft(opId), { name: ' Pizzería Del Valle ', branch: { name: 'Centro', phone: '9500 0100', prep: 25, hours: HOURS }, owner: { name: 'Ana Reyes', email: 'duena@ejemplo.test' } });

test('chips: the four server codes map 1:1 to the drawn chips; an unknown code draws none', () => {
  assert.deepEqual(['draft', 'pending', 'active', 'off'].map((c) => [L.chipOf(c).cls, L.chipOf(c).label]),
    [['neu', 'Borrador'], ['lav', 'Por activar'], ['mint', 'Activo'], ['rose', 'Desactivado']]);
  assert.equal(L.chipOf('legacy'), null, 'the portal never derives a chip from activation_state');
  assert.equal(L.chipOf(undefined), null);
  assert.deepEqual(['draft', 'staged', 'active', 'inactive'].map((x) => L.branchChipOf(x).label), ['Borrador', 'Por activar', 'Activo', 'Desactivado']);
});

test('list hint: ready_summary decides when present; otherwise chip + owners only (never a second readiness computation)', () => {
  assert.deepEqual(L.listHint({ chip: 'pending', owners: 1, ready_summary: { unmet: 2, rid: 'r', branch_name: 'Centro', top_hint: 'identity_hours' } }), { text: 'Faltan 2 puntos en Centro', ok: false });
  assert.deepEqual(L.listHint({ chip: 'pending', owners: 1, ready_summary: { unmet: 1, rid: 'r', branch_name: 'Centro', top_hint: 'x' } }), { text: 'Falta 1 punto en Centro', ok: false });
  assert.deepEqual(L.listHint({ chip: 'active', owners: 1, ready_summary: { unmet: 0, rid: 'r', branch_name: 'Lomas del Guijarro', top_hint: null } }), { text: 'Recibe pedidos en Lomas del Guijarro', ok: true });
  assert.deepEqual(L.listHint({ chip: 'active', owners: 1 }), { text: 'Recibe pedidos', ok: true });
  assert.deepEqual(L.listHint({ chip: 'draft', owners: 0 }), { text: 'El dueño aún no aceptó la invitación', ok: false });
  assert.deepEqual(L.listHint({ chip: 'draft', owners: 0, ready_summary: null }), { text: 'El dueño aún no aceptó la invitación', ok: false });
  assert.deepEqual(L.listHint({ chip: 'off', owners: 1 }), { text: 'No recibe pedidos', ok: false });
  assert.equal(L.countText(1), `1${NB}sucursal`);
  assert.equal(L.countText(2), `2${NB}sucursales`);
  // 5f #610 fold (969e7b6ba): the «N sucursales» is branches.total — every non-retired branch, drafts included; null over the cap ⇒ «—», never a number
  assert.equal(L.listCount({ branches: { total: 2, staged: 1, member: 1 } }), `2${NB}sucursales`);
  assert.equal(L.listCount({ branches: { total: 1, staged: 1, member: 0 } }), `1${NB}sucursal`, 'a draft-only brand counts its draft');
  assert.equal(L.listCount({ branches: { total: null, staged: 1, member: 0 } }), '—', 'over the cap: no number');
  for (const bad of [{}, { branches: null }, { branches: { total: -1 } }, { branches: { total: 1.5 } }, { branches: { total: '2' } }, { branches: { member: 3 } }]) assert.equal(L.listCount(bad), '—', JSON.stringify(bad));
});

test('list page: a malformed page is unreadable (null), never partially drawn', () => {
  assert.deepEqual(L.parseListPage({ brands: [{ brand_id: 'a', name: 'A' }], next: null }), { rows: [{ brand_id: 'a', name: 'A' }], next: null });
  assert.equal(L.parseListPage({ brands: [{ brand_id: '', name: 'A' }] }), null);
  assert.deepEqual(L.parseListPage({ brands: [{ brand_id: 'x', invalid: true, name: 'leak' }], next: 'k' }), { rows: [{ brand_id: 'x', invalid: true }], next: 'k' }, 'an invalid record keeps only its id');
  assert.equal(L.parseDetail({ brand: { name: 'A' }, branches: [{ rid: 'r1', name: 'C', lifecycle: 'retired' }, { rid: 'r2', name: 'D', lifecycle: 'draft' }] }).branches.length, 1, 'a retired branch is not drawn');
  assert.equal(L.parseListPage({ brands: 'x' }), null);
  assert.equal(L.parseListPage(null), null);
});

test('create builder: one op_id for the builder\'s life; every step checks its own fields; the body is exactly 5f S4\'s', () => {
  const d0 = L.newCreateDraft('op-9');
  assert.equal(L.editCreate(d0, { name: 'X', opId: 'other' }).opId, 'op-9', 'an edit can never mint a new op_id');
  assert.deepEqual(L.stepErrors(d0, 1), { name: 'name_required' });
  assert.deepEqual(L.stepErrors(L.editCreate(d0, { name: 'x'.repeat(80) }), 1), {}, 'a restaurant name: 1–80 (S4, the same as its rename)');
  assert.deepEqual(L.stepErrors(L.editCreate(d0, { name: 'x'.repeat(81) }), 1), { name: 'name_long' });
  assert.deepEqual([60, 61].map((n) => L.stepErrors(L.editCreate(fullDraft(), { branch: { name: 'x'.repeat(n) } }), 2)), [{}, { branchName: 'branch_long' }], 'a branch name: 1–60');
  assert.deepEqual([80, 81].map((n) => L.stepErrors(L.editCreate(fullDraft(), { owner: { name: 'x'.repeat(n) } }), 3)), [{}, { ownerName: 'owner_long' }], 'the owner name: 1–80');
  const d = fullDraft();
  for (const s of [1, 2, 3]) assert.equal(L.stepOk(d, s), true, `step ${s}`);
  assert.deepEqual(L.stepErrors(L.editCreate(d, { branch: { phone: '2500 0100' } }), 2), { phone: 'bad_phone' }, 'the server literal: an HN mobile');
  const bad = L.editCreate(d, { branch: { hours: { ...HOURS, tue: { open: true, start: '11:00', end: '09:00' } } } });
  assert.deepEqual(L.stepErrors(bad, 2), { hours: { days: ['tue'], kind: 'order' } });
  const missing = L.editCreate(d, { branch: { hours: { mon: HOURS.mon } } });
  assert.equal(L.stepErrors(missing, 2).hours.kind, 'missing');
  assert.deepEqual(L.stepErrors(L.editCreate(d, { owner: { email: 'no' } }), 3), { email: 'bad_email' });
  assert.deepEqual(L.createBody(d), { op_id: 'op-1', name: 'Pizzería Del Valle', first_branch: { location_name: 'Centro', phone: '+50495000100', hours: HOURS, prep_default_min: 25 },
    owner: { name: 'Ana Reyes', email: 'duena@ejemplo.test' } });
  assert.equal(L.stepPrep(25, 1), 30);
  assert.equal(L.stepPrep(5, -1), 5);
  assert.equal(L.stepPrep(120, 1), 120);
});

test('review line: hours collapse into runs, 12 h with non-breaking units', () => {
  assert.equal(L.hoursSummary(HOURS), `lun–jue 11:00${NB}a.${NB}m. – 9:00${NB}p.${NB}m. · vie–sáb 11:00${NB}a.${NB}m. – 11:00${NB}p.${NB}m. · dom 12:00${NB}p.${NB}m. – 9:00${NB}p.${NB}m.`);
  assert.equal(L.time12('00:30'), `12:30${NB}a.${NB}m.`);
});

test('outcomes: 200 → committed / deferred; audit_voided → retry (same request); 403 → forbidden; 4xx code → refused; else unknown', () => {
  assert.equal(L.classify({ status: 200, body: { outcome: 'committed' } }).kind, 'committed');
  assert.equal(L.classify({ status: 200, body: { outcome: 'committed_publication_deferred' } }).kind, 'deferred');
  assert.equal(L.classify({ status: 503, body: { error: 'audit_voided' } }).kind, 'retry');
  assert.equal(L.classify({ status: 403, body: { error: 'not_authorized' } }).kind, 'forbidden');
  assert.deepEqual(L.classify({ status: 409, body: { error: 'stale' } }), { kind: 'refused', code: 'stale', body: { error: 'stale' } });
  assert.equal(L.classify({ status: 503, body: { error: 'unavailable' } }).kind, 'unknown');
  assert.equal(L.classify({ status: 200, body: null }).kind, 'unknown', 'a 200 that cannot be read is not proof');
  assert.equal(L.classify(null).kind, 'unknown');
  assert.deepEqual(L.refusalField('name_taken'), { step: 1, field: 'name' });
  assert.deepEqual(L.refusalField('bad_hours'), { step: 2, field: 'hours' });
  assert.equal(L.refusalField('stale'), null);
  assert.deepEqual(L.refusalCopy('something_new'), L.REFUSAL_COPY.family, 'an unknown code shows the family copy, never the raw code');
});

test('create / resend answers: the nested invite (5f r0 D-3); a resend email is returned, never kept', () => {
  assert.deepEqual(L.createResult({ brand_id: 'b', rid: 'b_c', draft_token: 't', invite: { invite_id: 'i', invite_rev: 1 } }), { brandId: 'b', rid: 'b_c', invite: { inviteId: 'i', inviteRev: 1 } });
  assert.deepEqual(L.createResult({ brand_id: 'b', rid: 'b_c', invite_id: 'i', invite_rev: 1 }), { brandId: 'b', rid: 'b_c', invite: null }, 'a flat invite is not the wire');
  assert.equal(L.createResult({ brand_id: 'b' }), null);
  assert.deepEqual(L.resendResult({ invite: { invite_id: 'i2', invite_rev: 2 }, owner: { name: 'Ana', email: 'a@b.co' } }), { inviteId: 'i2', inviteRev: 2, email: 'a@b.co' });
  assert.equal(L.resendResult({ invite: { invite_id: 'i2', invite_rev: 2 } }), null, 'no email ⇒ the link cannot be sent ⇒ not a usable answer');
});

test('readiness: one row per key in the drawn order; hints → reason + link; pending is lavender; unknown hint → family; closing per branch', () => {
  const rows = L.checklist([
    { key: 'routing', ok: false, fix_hint: 'routing_not_ready' }, { key: 'catalog', ok: true, fix_hint: null },
    { key: 'catalog_integrity', ok: false, fix_hint: 'integrity_pending' }, { key: 'config', ok: true, fix_hint: null },
    { key: 'identity', ok: false, fix_hint: 'identity_hours' }, { key: 'team', ok: false, fix_hint: 'brand_new_hint' },
    { key: 'handheld', ok: true, fix_hint: null }]);
  assert.deepEqual(rows.map((r) => r.key), ['catalog', 'catalog_integrity', 'config', 'identity', 'team', 'handheld', 'routing']);
  assert.deepEqual(rows.map((r) => r.state), ['ok', 'pending', 'ok', 'bad', 'bad', 'ok', 'bad']);
  assert.deepEqual([rows[3].reason, rows[3].fix], ['Falta el horario', 'Sucursales']);
  assert.deepEqual([rows[4].reason, rows[4].fix], ['Falta resolver este punto.', null], 'an unknown hint: family copy, no link, never the raw code');
  assert.equal(rows[6].fix, null, 'routing is Sherpa-side: no link');
  assert.equal(L.unmetCount(rows), 4);
  assert.deepEqual(L.closingRows({ rid: 'r', key: 'closing', ok: false, fix_hint: 'branch_has_live_orders' }, 'Col. Trejo'),
    [{ key: 'closing', label: 'Pedidos activos', state: 'bad', reason: 'Col. Trejo tiene pedidos activos o programados. Resolvelos desde Central antes de activar.', fix: null }]);
  assert.deepEqual(L.closingRows({ rid: 'r', key: 'closing', ok: true }, 'Col. Trejo'), [], 'nothing pending there: no row');
  const missing = L.checklist([]);
  assert.equal(missing.length, 7);
  assert.ok(missing.every((r) => r.state === 'unknown'), 'a key the server did not answer is never shown as met');
  assert.deepEqual(L.openSet(['r2', 'r1', 'r2']), ['r2', 'r1'], 'each chosen branch once, in the order chosen; none implied (codex #635-5)');
  assert.deepEqual(L.openSet([]), [], 'nothing chosen, nothing open');
  assert.equal(L.parseReadiness({ branches: [{ rid: 'r', items: 'x' }], closing: [] }), null);
});

test('who · when: last_change { kind, at } (5f S5a; kind = the endpoint name) → «… por Sherpa · {fecha}», no name ever; a kind without its own verb reads «Cambiado»', () => {
  const at = Date.UTC(2026, 11, 1, 22, 5); const tail = ` por Sherpa · mar${NB}1${NB}dic, 4:05${NB}p.${NB}m.`;
  assert.deepEqual(['adminCreateBrand', 'adminActivateBrand', 'adminDeactivateBrand', 'adminRename', 'adminSetConfigSection'].map((kind) => L.whoLine({ kind, at })),
    ['Creado', 'Activado', 'Desactivado', 'Renombrado', 'Cambiado'].map((v) => v + tail), 'the endpoint name, mapped in one place');
  assert.deepEqual([null, undefined, {}, { kind: 'adminCreateBrand', at: 0 }, { at }, { op: 'adminCreateBrand', at }].map((c) => L.whoLine(c)), [null, null, null, null, null, null], 'absent or unreadable ⇒ no line');
});

// the drift cell against 5f's ONE list (admin/change-kinds.js): a kind added, renamed or dropped there fails here until its words are decided
test('[S5a REAL] CHANGE_KINDS: every operation that moves last_change has its decided verb, and no verb names an operation the server lacks', () => {
  const KINDS = createRequire(import.meta.url)('../xpizza-functions/admin/change-kinds.js'); const at = Date.UTC(2026, 11, 1, 22, 5);
  const WORDS = { adminCreateBrand: 'Creado', adminRename: 'Renombrado', adminMaterialize: 'Cambiado', adminSetLocation: 'Cambiado', adminInitConfig: 'Cambiado', adminSetConfigSection: 'Cambiado',
    adminPublishConfig: 'Cambiado', adminActivateBrand: 'Activado', adminDeactivateBrand: 'Desactivado', adminCorrectOwnerEmail: 'Cambiado' };
  assert.deepEqual([...KINDS.CHANGE_KINDS].sort(), Object.keys(WORDS).sort(), 'the decided list is the server\'s list');
  assert.deepEqual(KINDS.CHANGE_KINDS.map((kind) => [kind, L.whoLine({ kind, at }).split(' por Sherpa')[0]]), KINDS.CHANGE_KINDS.map((kind) => [kind, WORDS[kind]]));
  assert.deepEqual(Object.keys(L.CHANGE_VERB).filter((k) => !KINDS.CHANGE_KINDS.includes(k)), [], 'no verb for an operation that never moves it');
});

test('detail: invite chip/note, resend availability, team line, delete only on a never-activated Borrador', () => {
  assert.equal(L.canResend({ status: 'sent', invite_rev: 1 }), true);
  assert.equal(L.canResend({ status: 'accepted', invite_rev: 1 }), false);
  assert.equal(L.canResend({ status: 'failed' }), false, 'no invite_rev ⇒ nothing to bind the resend to');
  assert.equal(L.teamLine({ owners: 2, managers: 1, people: 3 }), '3 personas · 1 gerente');
  assert.equal(L.teamLine({ owners: 1, managers: 1, people: 1 }), '1 persona · 1 gerente', 'one person, both roles (codex #635-7)');
  assert.equal(L.teamLine({ owners: 1, managers: 0, people: 1 }), '1 persona');
  assert.equal(L.teamLine({ owners: 0, managers: 0, people: 0 }), 'Sin equipo todavía');
  assert.equal(L.teamLine(null), 'Sin equipo todavía');
  assert.equal(L.canDeleteDraft({ chip: 'draft', ever_activated: false }), true);
  assert.equal(L.canDeleteDraft({ chip: 'off', ever_activated: true }), false);
  assert.equal(L.canDeleteDraft({ chip: 'draft', ever_activated: true }), false);
  assert.equal(L.canDeleteDraft({ chip: 'pending', ever_activated: false }), false);
});
// S4's contract: after a DEFINITIVE refusal of the brand step the op_id is spent. The set is the server's own map, read from its source.
test('[S4] the spent codes are exactly the server\'s DEFINITIVE map; renewOp is the only way to a new op_id and keeps every field', () => {
  const src = readFileSync(new URL('../xpizza-functions/admin/owner-writes.js', import.meta.url), 'utf8');
  const map = /const DEFINITIVE = \{([^}]*)\}/.exec(src); assert.ok(map, 'premise: the server map');
  assert.deepEqual([...L.SPENT].sort(), [...new Set([...map[1].matchAll(/: '([a-z_]+)'/g)].map((m) => m[1]))].sort());
  const d = fullDraft('op-A'); const n = L.renewOp(d, 'op-B');
  assert.deepEqual([n.opId, { ...n, opId: 'op-A' }], ['op-B', { ...d }]);
});
// what one answer means for the create: field | spent | renew | conflict | refused | held — `held` keeps the SAME op_id
test('[S4] createRefusal: a field refusal, a spent op, a conflict, an input refusal, and everything that may still be running', () => {
  const of = (code, status = 409) => L.createRefusal(code, status);
  assert.deepEqual(['name_taken', 'allocation_lost', 'rid_exhausted', 'op_conflict', 'brand_busy', 'writes_disabled', 'something_new'].map((c) => of(c)),
    ['field', 'renew', 'spent', 'conflict', 'held', 'held', 'held']);
  assert.deepEqual(['bad_phone', 'bad_hours', 'bad_email', 'bad_prep', 'bad_request'].map((c) => of(c, 400)), ['field', 'field', 'field', 'refused', 'refused']);
  assert.deepEqual([of('id_retired'), L.SPENT.includes('id_retired')], ['spent', true], '5f S5b: the restaurant this op was creating was deleted — the op never succeeds, so it is spent (never held)');
});

// ── activation on S5a's REAL endpoints ───────────────────────────────────────────────────────────────────────────────────
test('[S5a REAL] activation: the preview and not_ready carry the same two lists (not_ready without a generation); stale, open_required and committed classify', async () => {
  const w = await activationWorld(); const { b, A, B } = await w.twoOff('Pizzería Del Valle'); await w.order('o1', B, 'scheduled');
  const g = w.a.gen(b); const ask = (fn, open, gen = g) => w.call(fn, { brand_id: b, open, expected_generation: gen });
  const pre = await ask('adminGetReadiness', L.openSet([A])); const no = await ask('adminActivateBrand', [A]);
  assert.deepEqual([pre.status, no.status, L.classify(no).code, 'generation' in no.body], [200, 409, 'not_ready', false]);
  assert.deepEqual(L.parseReadiness(no.body), L.parseReadiness(pre.body));
  assert.deepEqual(L.parseReadiness(pre.body).closing, [{ rid: B, key: 'closing', ok: false, fix_hint: 'branch_has_live_orders' }]);
  assert.equal(L.unmetCount(L.checklist(pre.body.branches[0].items)), 0, 'the closing branch is the only blocker');
  assert.equal(L.parseReadiness({ error: 'not_ready', closing: no.body.closing }), null, 'only the closing branch: not a whole list');
  assert.equal(L.parseReadiness({ branches: pre.body.branches, closing: [{ key: 'closing' }] }), null, 'a closing item that names no branch');
  assert.deepEqual([L.classify(await ask('adminActivateBrand', [A], g + 1)).code, L.classify(await ask('adminActivateBrand', [])).code], ['stale', 'open_required']);
  await w.order('o1', B, 'delivered');
  assert.equal(L.classify(await ask('adminActivateBrand', [A])).kind, 'committed');
  assert.equal(L.classify(await ask('adminActivateBrand', [A], g + 1)).code, 'brand_already_on');
  assert.equal(L.parseListPage((await w.call('adminListBrands', {})).body).rows[0].chip, 'active');
});

// ── [PROVISIONAL] against the contract fake ──────────────────────────────────────────────────────────────────────────────
test('[PROVISIONAL] delete: only a never-activated draft; replay is idempotent; a non-admin gets 403', () => {
  const f = makeContractFake();
  f.seed.brand({ id: 'bv', name: 'Brasas del Valle', branches: [{ rid: 'bv_c', name: 'Centro', lifecycle: 'draft' }] });
  f.seed.brand({ id: 'cm', name: 'Casa Mía', activation: 'off', ever_activated: true, branches: [{ rid: 'cm_l', name: 'Lomas', lifecycle: 'inactive' }] });
  assert.equal(L.classify(f.call('adminDeleteDraftBrand', { body: { brand_id: 'cm', op_id: 'd1', expected_generation: 1 } })).code, 'ever_activated');
  const del = { brand_id: 'bv', op_id: 'd2', expected_generation: 1 };
  assert.equal(L.classify(f.call('adminDeleteDraftBrand', { body: del })).kind, 'committed');
  assert.equal(L.classify(f.call('adminDeleteDraftBrand', { body: del })).kind, 'committed', 'the same op_id replays the outcome');
  f.seed.as('uMerchant');
  assert.equal(L.classify(f.call('adminListBrands')).kind, 'forbidden');
});

test('rename: name checks, the exact body, where-rows (the brand adds its branches), the publication states', () => {
  assert.equal(L.renameError('  ', 'Centro'), 'name_required');
  assert.equal(L.renameError('x'.repeat(61), 'Centro'), 'name_long', 'a branch: 60');
  assert.equal(L.renameError('x'.repeat(61), 'Pizzería', 'brand'), null, 'a brand allows 80 (5f S3)');
  assert.equal(L.renameError('x'.repeat(81), 'Pizzería', 'brand'), 'name_long');
  assert.equal(L.RENAME_COPY.name_long('brand'), 'Usá hasta 80 caracteres.');
  assert.equal(L.renameError(' Centro ', 'Centro'), 'same', 'trimmed, then compared: no change is not a save');
  assert.equal(L.renameError('Centro Histórico', 'Centro'), null);
  assert.deepEqual(L.renameBody({ opId: 'o', kind: 'branch', id: 'r', name: ' Centro Histórico ', expected: 3 }), { op_id: 'o', kind: 'branch', id: 'r', name: 'Centro Histórico', expected: 3 });
  assert.equal(L.whereRows('branch').length, 4);
  assert.deepEqual(L.whereRows('brand', ['Centro', 'Col. Trejo']).at(-1), ['store', 'Sus 2 sucursales', 'Centro · Col. Trejo']);
  assert.equal(L.renameStatus('deferred').cls, 'lav');
  assert.match(L.renameStatus('published', Date.UTC(2026, 11, 1, 22, 7)).title, /^Publicado · mar 1 dic, 4:07 p\. m\.$/);
  assert.deepEqual(L.publishedAt({ brand: { projection: { published: true, at: 5 } }, branches: [] }), { at: 5 });
  assert.deepEqual(L.publishedAt({ brand: { projection: { published: true } }, branches: [] }), { at: null }, '`at` may be absent');
  assert.equal(L.publishedAt({ brand: { projection: { published: false } }, branches: [] }), null, 'published:false is not published');
  assert.equal(L.publishedAt({ brand: {}, branches: [] }), null);
  assert.equal(L.renameStatus('published', null).title, 'Publicado', 'no time when `at` is absent');
});

test('5f S1 (77d805fa4): a retired row carries only { rid, lifecycle, name } and its name may be null; it is skipped, never a parse failure', () => {
  const d = L.parseDetail({ brand: { brand_id: 'b', name: 'B', chip: 'draft', generation: 0 }, branches: [{ rid: 'r0', lifecycle: 'retired', name: null }, { rid: 'r1', lifecycle: 'draft', name: 'Centro', draft_token: 't', config: null }], team: { owners: 0, managers: 0, people: 0 } });
  assert.ok(d, 'the detail still parses');
  assert.deepEqual(d.branches.map((b) => b.rid), ['r1']);
  assert.equal(L.parseDetail({ brand: { name: 'B' }, branches: [{ rid: 'r1', lifecycle: 'draft', name: null }] }), null, 'a live row without a name is still refused');
});

test('16b (SBS 12-16): the invite note closes on the date\'s own «a. m.» / «p. m.» — never «m..»', () => {
  const at = Date.UTC(2026, 11, 16, 18);
  for (const inv of [{ status: 'sent', sent_at: at }, { status: 'accepted', accepted_at: at }]) {
    const n = L.inviteNote(inv); assert.ok(n.includes(L.dateText(at)), n); assert.ok(!n.includes('..'), n);
  }
  assert.ok(L.inviteNote({ status: 'sent', sent_at: at }).endsWith('m. Será dueño cuando la acepte con ese correo verificado.'));
});
