'use strict';
// PAYOUTS S2 — the payee map log, the payee record revisions, the owner gate and the CLI body (runCli), on the honest RTDB model. Every
// entry is written by the REAL appenders (tools/payout-payee-core.js) and read back; every stored node must survive the Admin SDK's
// serialization unchanged (test/_rtdb-serialize — Codex #452 #1/#2). Time is the SERVER's (an injected server clock — the laptop clock is
// never consulted; Codex #452 #4). Run: node tools/payout-payee.test.js
const assert = require('assert');
const { makeHonestDb } = require('../_honest-rtdb-model');
const { rtdb } = require('../test/_rtdb-serialize');
const MAP = require('../ledger/payee-map');
const REC = require('../ledger/payee-record');
const CORE = require('./payout-payee-core');
const { payoutOwner } = require('./payout-owner-gate');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
// a rejection that must satisfy pred — failing with THIS message (assert.rejects drops a custom message when a validator returns false)
const rejectsWith = async (fn, pred, msg) => { let e = null; try { await fn(); } catch (x) { e = x; } assert.ok(e && (pred instanceof RegExp ? pred.test(e.message) : pred(e)), msg); };
async function cell(label, fn) { try { await fn(); } catch (e) { console.error(`  ✗ ${label}`); throw e; } ok(label); }
const T0 = Date.UTC(2026, 11, 1, 12); const DAY = 86400000; const H = 3600000; const OWNER = 'owner@example.com';
const RECORD = (over = {}) => ({ razon_social: 'Pizzas del Norte S. de R.L.', rtn: '08011999123456', address: 'Col. Palmira, Tegucigalpa', billing_email: 'facturas@example.com',
  bank: { bank_name: 'Banco Ejemplo', account_type: 'ahorro', account_number: '200012345678', holder: 'Pizzas del Norte S. de R.L.' }, ...over });
const fixedPoint = (v, why) => assert.deepStrictEqual(rtdb(v), v, `🔴 ${why}: the stored node survives the SDK's serialization unchanged`);
// a db whose server clock is `t` (the model's own clock resolves {'.sv':'timestamp'})
// LEGACY-DATA (owner 12-08 «a branch never changes company»): a second payee for one rid, in the EXACT shape appendMap stores, written
// directly because the writer now refuses it — the readers must still treat such a log fail-closed
const legacyMap = (db, key, e, t) => db.setAt(`${MAP.NODE}/${key}`, { ...e, recorded_at: t, actor: OWNER });
const world = (t0 = T0) => { const c = { t: t0 }; const db = makeHonestDb({}, { now: () => c.t }); return { c, db, now: () => c.t }; };

(async () => {
  // ── OWNER-GATE (r2 §4.3): a verified HUMAN account in the reviewed allowlist, else a value-free refusal ──
  await cell('OWNER-GATE: a listed user-token account ⇒ its actor (case-insensitive); service account, impersonated *.gserviceaccount.com, emulator, empty list, unlisted ⇒ a CODE (no email echoed)', async () => {
    assert.deepStrictEqual(payoutOwner({ email: 'Owner@Example.com', source: 'user_token' }, [OWNER]), { actor: OWNER }, '🔴 OWNER-GATE: the listed owner');
    for (const [code, info, list] of [
      ['not_a_human_account', { email: 'fn@xpizza-delivery.iam.gserviceaccount.com', source: 'service_account' }, [OWNER]],
      ['not_a_human_account', { email: 'fn@xpizza-delivery.iam.gserviceaccount.com', source: 'user_token' }, ['fn@xpizza-delivery.iam.gserviceaccount.com']],
      ['no_verified_email', { email: 'emulator (no credential)', source: 'emulator' }, [OWNER]],
      ['no_owner_listed', { email: OWNER, source: 'user_token' }, []],
      ['not_a_listed_owner', { email: 'someone@example.com', source: 'user_token' }, [OWNER]],
      ['no_verified_email', { email: '', source: 'user_token' }, [OWNER]],
    ]) assert.deepStrictEqual(payoutOwner(info, list), { refusal: code }, `🔴 OWNER-GATE: ${code}`);
    assert.deepStrictEqual(payoutOwner({ email: OWNER, source: 'user_token' }), { refusal: 'no_owner_listed' }, '🔴 OWNER-GATE: the shipped tools/payout-owners.json is EMPTY');
  });

  // ── MAP (r2 §1.2, r3 R2; advisor 11-28): greatest effective from, retirement, never retro by the SERVER clock, a seal cut ──
  await cell('MAP-APPEND: the REAL appender writes { rid, payee, from, recorded_at = SERVER time, actor } at log/e000001, e000002, … (never integer keys); payeeAt resolves the latest effective from (the second payee is LEGACY-DATA: the writer now refuses it, owner 12-08)', async () => {
    const { c, db, now } = world();
    assert.deepStrictEqual(await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + DAY }, OWNER, now), { key: 'e000001' });
    c.t = T0 + 2 * DAY;
    await rejectsWith(() => CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_pizzas_sa', from: T0 + 10 * DAY }, OWNER, now), (e) => e.codes.join() === 'onboard_as_new_restaurant', '🔴 MAP-APPEND: a branch never changes company');
    legacyMap(db, 'e000002', { rid: 'x_pizza', payee: 'p_pizzas_sa', from: T0 + 10 * DAY }, c.t);
    assert.deepStrictEqual(await CORE.appendMap(db, { rid: 'x_pizza_2', payee: 'p_pizzas_sa', from: T0 + 11 * DAY }, OWNER, now), { key: 'e000003' }, 'the next key follows the log');
    const log = db.getAt(MAP.NODE); fixedPoint(log, 'MAP-APPEND');
    assert.deepStrictEqual(log.e000001, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + DAY, recorded_at: T0, actor: OWNER });
    assert.strictEqual(MAP.payeeAt(log, 'x_pizza', T0), null, 'before the first from: no payee');
    assert.deepStrictEqual(MAP.payeeAt(log, 'x_pizza', T0 + 5 * DAY), { payee: 'p_xpizza', key: 'e000001' });
    assert.deepStrictEqual(MAP.payeeAt(log, 'x_pizza', T0 + 10 * DAY), { payee: 'p_pizzas_sa', key: 'e000002' }, '🔴 MAP-APPEND: the later entry takes over — never two payees at one instant');
    // the SDK's view of the log is the log (the reader works on what RTDB returns, not on what was written)
    assert.deepStrictEqual(MAP.payeeAt(rtdb(log), 'x_pizza', T0 + 5 * DAY), { payee: 'p_xpizza', key: 'e000001' }, '🔴 MAP-APPEND: through the SDK serialization');
  });
  await cell('MAP-UNCACHED: the first (uncached) transaction call sees null — a retirement plans as «no change» there, so it returns null and RTDB re-runs on the REAL log (never a local abort); the retirement IS written', async () => {
    const { db, now } = world();
    await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + DAY }, OWNER, now);
    assert.deepStrictEqual(MAP.planEntry(null, { rid: 'x_pizza', payee: null, from: T0 + 9 * DAY }, T0).refusals, ['no_change'], 'premise: on null the retirement looks like no change');
    const got = await CORE.appendMap(db, { rid: 'x_pizza', payee: null, from: T0 + 9 * DAY }, OWNER, now).catch((e) => ({ refused: e.codes }));
    assert.deepStrictEqual(got, { key: 'e000002' }, '🔴 MAP-UNCACHED: re-planned on the real node');
    const { db: empty, now: n2 } = world();
    await rejectsWith(() => CORE.appendMap(empty, { rid: 'x_pizza', payee: null, from: T0 + 9 * DAY }, OWNER, n2), (e) => e.codes.join() === 'no_change', 'a genuinely empty log: still refused');
    assert.strictEqual(empty.getAt(MAP.NODE), null, 'and nothing written');
  });
  await cell('MAP-RETIRE: payee none is STORED as { retired: true } (RTDB keeps no null) and ENDS the mapping — through the SDK serialization', async () => {
    const { db, now } = world();
    await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + DAY }, OWNER, now);
    await CORE.appendMap(db, { rid: 'x_pizza', payee: null, from: T0 + 30 * DAY }, OWNER, now);
    const log = db.getAt(MAP.NODE); fixedPoint(log, 'MAP-RETIRE');
    assert.deepStrictEqual(log.e000002, { rid: 'x_pizza', retired: true, from: T0 + 30 * DAY, recorded_at: T0, actor: OWNER }, '🔴 MAP-RETIRE: the stored retirement');
    assert.strictEqual(MAP.payeeAt(rtdb(log), 'x_pizza', T0 + 31 * DAY), null, '🔴 MAP-RETIRE: the retirement ends the mapping');
    assert.deepStrictEqual(MAP.payeeAt(rtdb(log), 'x_pizza', T0 + 29 * DAY), { payee: 'p_xpizza', key: 'e000001' }, 'before it, the payee holds');
  });
  await cell('MAP-CLOCK: «never retro» is judged by the SERVER clock + 1 h — a from that is future by a fast LAPTOP but within an hour of the server ⇒ refused at the write; the stored from is always after its recorded_at', async () => {
    const { c, db, now } = world();
    const from = T0 + 30 * 60000;   // 30 min after the server's now
    await rejectsWith(() => CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from }, OWNER, now), (e) => e.codes.join() === 'retro', '🔴 MAP-CLOCK: within the lead');
    // a skewed laptop (2 h behind the server) is irrelevant: only the server clock is passed in
    const laptop = () => c.t - 2 * H;
    assert.deepStrictEqual(MAP.planEntry(null, { rid: 'x_pizza', payee: 'p_xpizza', from }, laptop()).refusals, [], 'premise: the laptop clock would have allowed it');
    // the dry run passed on the server clock, then the owner waited at the prompt: re-planned AT the write
    const later = T0 + 2 * H;
    assert.deepStrictEqual(MAP.planEntry(null, { rid: 'x_pizza', payee: 'p_xpizza', from: later }, T0).refusals, [], 'premise: the dry run passes');
    c.t = later - 30 * 60000;
    await rejectsWith(() => CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: later }, OWNER, now), (e) => e.codes.join() === 'retro', '🔴 MAP-CLOCK: re-planned inside the transaction');
    c.t = T0;
    await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: later }, OWNER, now);
    const e = MAP.entriesOf(db.getAt(MAP.NODE))[0];
    assert.ok(e.from > e.recorded_at, '🔴 MAP-CLOCK: from after recorded_at');
    // serverClock reads RTDB's measured offset (the laptop's error), never the bare local clock
    const fake = { ref: (p) => ({ once: async () => ({ val: () => (p === '.info/serverTimeOffset' ? 2 * H : null) }) }) };
    const sc = await CORE.serverClock(fake); const d = sc() - Date.now();
    assert.ok(d >= 2 * H - 50 && d <= 2 * H + 50, '🔴 MAP-CLOCK: serverClock applies .info/serverTimeOffset');
  });
  await cell('MAP-RULES: no change, the same instant, a bad rid / payee / time, more than 366 days ahead ⇒ refused with a CODE, nothing written', async () => {
    const { db, now } = world();
    await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + DAY }, OWNER, now);
    const before = JSON.stringify(db.getAt(MAP.NODE));
    for (const [code, e] of [['no_change', { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + 2 * DAY }], ['same_instant', { rid: 'x_pizza', payee: 'p_otro', from: T0 + DAY }],
      ['bad_rid', { rid: 'X Pizza', payee: 'p_x', from: T0 + DAY }], ['bad_payee', { rid: 'x_pizza', payee: 'xpizza', from: T0 + DAY }], ['too_far_ahead', { rid: 'x_pizza', payee: 'p_otro', from: T0 + 400 * DAY }]])
      await rejectsWith(() => CORE.appendMap(db, e, OWNER, now), (x) => x.codes.includes(code), `🔴 MAP-RULES: ${code}`);
    assert.strictEqual(JSON.stringify(db.getAt(MAP.NODE)), before, '🔴 MAP-RULES: nothing written');
  });
  await cell('MAP-SEAL: a seal reads only entries recorded BEFORE its cut — an entry recorded after the seal never changes what it resolved', async () => {
    const { c, db, now } = world();
    await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + DAY }, OWNER, now);
    const sealedAt = T0 + 3 * DAY; c.t = sealedAt + 1;
    legacyMap(db, 'e000002', { rid: 'x_pizza', payee: 'p_pizzas_sa', from: sealedAt + 2 * H }, c.t);   // LEGACY-DATA: the writer refuses a second payee (owner 12-08)
    const log = rtdb(db.getAt(MAP.NODE));
    assert.deepStrictEqual(MAP.payeeAt(log, 'x_pizza', sealedAt + 3 * H, { before: sealedAt }), { payee: 'p_xpizza', key: 'e000001' }, '🔴 MAP-SEAL: the seal\'s view is fixed');
    assert.deepStrictEqual(MAP.payeeAt(log, 'x_pizza', sealedAt + 3 * H), { payee: 'p_pizzas_sa', key: 'e000002' }, 'the live view sees the new entry');
  });

  // ── FOR-LIFE (owner 12-08: «A branch cannot be represented by another company» ⇒ onboard it as a new restaurant) ──
  await cell('MAP-FOR-LIFE: a rid that EVER named a payee never names another — a re-map, a re-map after a retirement, a re-map BEFORE a scheduled entry ⇒ onboard_as_new_restaurant, nothing written; a retirement, a reopen to the SAME payee and a new rid stay allowed', async () => {
    const { c, db, now } = world();
    await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + DAY }, OWNER, now);
    const refusedRemap = async (e, why) => { const before = JSON.stringify(db.getAt(MAP.NODE));
      await rejectsWith(() => CORE.appendMap(db, e, OWNER, now), (x) => x.codes.join() === 'onboard_as_new_restaurant', `🔴 MAP-FOR-LIFE: ${why}`);
      assert.strictEqual(JSON.stringify(db.getAt(MAP.NODE)), before, `🔴 MAP-FOR-LIFE: ${why} ⇒ nothing written`); };
    await refusedRemap({ rid: 'x_pizza', payee: 'p_otro', from: T0 + 10 * DAY }, 'a re-map');
    assert.deepStrictEqual(await CORE.appendMap(db, { rid: 'x_pizza', payee: null, from: T0 + 20 * DAY }, OWNER, now), { key: 'e000002' }, 'a retirement stays allowed');
    await refusedRemap({ rid: 'x_pizza', payee: 'p_otro', from: T0 + 30 * DAY }, 'a re-map after the retirement');
    assert.deepStrictEqual(await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + 40 * DAY }, OWNER, now), { key: 'e000003' }, 'a reopen to the SAME payee stays allowed');
    // a SCHEDULED first entry (effective later) already binds the rid: a different payee effective BEFORE it is refused too
    await CORE.appendMap(db, { rid: 'tb_centro', payee: 'p_tb', from: T0 + 50 * DAY }, OWNER, now);
    await refusedRemap({ rid: 'tb_centro', payee: 'p_otro', from: T0 + 5 * DAY }, 'a re-map before a scheduled entry');
    assert.deepStrictEqual(await CORE.appendMap(db, { rid: 'tb_norte', payee: 'p_otro', from: T0 + 5 * DAY }, OWNER, now), { key: 'e000005' }, 'a NEW rid for the other payee stays allowed');
    c.t += H;
    assert.deepStrictEqual(MAP.planEntry(rtdb(db.getAt(MAP.NODE)), { rid: 'x_pizza', payee: 'p_otro', from: c.t + 10 * DAY }, c.t).refusals, ['onboard_as_new_restaurant'], '🔴 MAP-FOR-LIFE: the pure plan, through the SDK view');
  });
  await cell('MAP-FOR-LIFE-CLI: the dry run of a re-map prints the CODE and the guidance line «a branch never changes company: onboard it as a new restaurant» — value-free (no rid, no payee)', async () => {
    const { db, now } = world();
    await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + DAY }, OWNER, now);
    const lines = [];
    const code = await CORE.runCli({ argv: ['map', '--rid', 'x_pizza', '--payee', 'p_otro', '--from', '2027-01-15T00:00'], resolvePrincipalInfo: async () => ({ email: OWNER, source: 'user_token' }), owners: [OWNER],
      getDb: () => db, serverNow: now, out: (l) => lines.push(l), err: (l) => lines.push(`ERR ${l}`) });
    assert.strictEqual(code, 1, '🔴 MAP-FOR-LIFE-CLI: exit 1');
    assert.ok(lines.includes('ERR payout-payee: REFUSED — onboard_as_new_restaurant'), '🔴 MAP-FOR-LIFE-CLI: the code');
    assert.ok(lines.includes('ERR payout-payee: a branch never changes company: onboard it as a new restaurant'), '🔴 MAP-FOR-LIFE-CLI: the guidance line');
    assert.ok(!lines.join('\n').includes('x_pizza') && !lines.join('\n').includes('p_otro'), '🔴 MAP-FOR-LIFE-CLI: value-free');
  });
  await cell('REC-RTN-FOR-LIFE: a revision that CHANGES the RTN ⇒ rtn_change_onboard_as_new, nothing written; razón social, address, billing email and bank stay editable (owner CLI only)', async () => {
    const { db } = world();
    await CORE.appendRev(db, 'p_xpizza', RECORD(), OWNER);
    await CORE.appendRev(db, 'p_xpizza', RECORD({ razon_social: 'Pizzas del Norte S.A.', address: 'Blvd. Morazán', billing_email: 'otro@example.com', bank: { ...RECORD().bank, account_number: '300012345678' } }), OWNER);
    const before = JSON.stringify(db.getAt(REC.NODE));
    await rejectsWith(() => CORE.appendRev(db, 'p_xpizza', RECORD({ rtn: '08011999654321' }), OWNER), (e) => e.codes.join() === 'rtn_change_onboard_as_new', '🔴 REC-RTN-FOR-LIFE: an RTN change');
    assert.strictEqual(JSON.stringify(db.getAt(REC.NODE)), before, '🔴 REC-RTN-FOR-LIFE: nothing written');
    assert.deepStrictEqual(REC.planRev(rtdb(db.getAt(`${REC.NODE}/p_xpizza/revs`)), RECORD({ rtn: '08011999654321' })).refusals, ['rtn_change_onboard_as_new'], '🔴 REC-RTN-FOR-LIFE: the pure plan');
    assert.deepStrictEqual(REC.planRev(null, RECORD({ rtn: '08011999654321' })).refusals, [], 'a FIRST revision takes any valid RTN');
  });

  // ── REC (r2 §1.2, r4 §3.2): append-only revisions under r-keys; strings only; masked on the way out ──
  await cell('REC-APPEND: the REAL appender writes r000001, then r000002 for a correction (r000001 kept byte-for-byte, a fixed point of the SDK serialization); the same record again ⇒ no_change', async () => {
    const { db } = world();
    assert.deepStrictEqual(await CORE.appendRev(db, 'p_xpizza', RECORD(), OWNER), { key: 'r000001' });
    const r1 = JSON.stringify(db.getAt(`${REC.NODE}/p_xpizza/revs/r000001`));
    assert.deepStrictEqual(await CORE.appendRev(db, 'p_xpizza', RECORD({ address: 'Blvd. Morazán, Tegucigalpa' }), OWNER), { key: 'r000002' });
    const revs = db.getAt(`${REC.NODE}/p_xpizza/revs`); fixedPoint(revs, 'REC-APPEND');
    assert.strictEqual(JSON.stringify(revs.r000001), r1, '🔴 REC-APPEND: revision 1 is never changed');
    assert.deepStrictEqual(revs.r000002, { ...RECORD({ address: 'Blvd. Morazán, Tegucigalpa' }), recorded_at: T0, actor: OWNER });
    await rejectsWith(() => CORE.appendRev(db, 'p_xpizza', RECORD({ address: 'Blvd. Morazán, Tegucigalpa' }), OWNER), (e) => e.codes.join() === 'no_change', '🔴 REC-APPEND: no change');
    assert.strictEqual(REC.currentRev(rtdb(revs)).key, 'r000002', 'the current revision through the SDK view');
  });
  await cell('REC-SHAPE: a NUMERIC rtn or account (the regex alone would pass it), a bad email / account type, a missing or extra field, outer spaces ⇒ refused with a CODE through the REAL appender, nothing written', async () => {
    const { db } = world();
    for (const [code, r] of [['rtn', RECORD({ rtn: 80119991234567 })], ['bank', RECORD({ bank: { ...RECORD().bank, account_number: 200012345678 } })], ['rtn', RECORD({ rtn: '0801-1999-12345' })],
      ['billing_email', RECORD({ billing_email: 'facturas' })], ['bank', RECORD({ bank: { ...RECORD().bank, account_type: 'corriente' } })], ['fields', (() => { const x = RECORD(); delete x.address; return x; })()],
      ['fields', RECORD({ phone: '1' })], ['razon_social', RECORD({ razon_social: ' Pizzas ' })], ['bank_fields', RECORD({ bank: { ...RECORD().bank, swift: 'X' } })]])
      await rejectsWith(() => CORE.appendRev(db, 'p_xpizza', r, OWNER), (e) => e.codes.join() === code, `🔴 REC-SHAPE: ${code}`);
    assert.strictEqual(db.getAt(REC.NODE), null, '🔴 REC-SHAPE: nothing written');
  });
  await cell('REC-MASK: what leaves the server carries the account\'s last 4 only (S11\'s ONE masking function)', async () => {
    const m = REC.masked({ ...RECORD(), recorded_at: T0, actor: OWNER });
    assert.deepStrictEqual(m.bank, { bank_name: 'Banco Ejemplo', account_type: 'ahorro', account_last4: '5678', holder: 'Pizzas del Norte S. de R.L.' }, '🔴 REC-MASK');
    assert.ok(!JSON.stringify(m).includes('200012345678') && !('actor' in m) && !('recorded_at' in m), '🔴 REC-MASK: no full account, no actor');
  });

  // ── CLI (runCli): the real body with injected deps; every stdout/stderr line is value-free (Codex #452 #8) ──
  const SECRETS = [OWNER, '08011999123456', '200012345678', 'Pizzas del Norte', 'facturas@example.com', 'someone@example.com'];
  const run = async (argv, { info = { email: OWNER, source: 'user_token' }, owners = [OWNER], w = world() } = {}) => {
    const lines = []; const code = await CORE.runCli({ argv, resolvePrincipalInfo: async () => info, getDb: () => w.db, serverNow: w.now, out: (l) => lines.push(`OUT ${l}`), err: (l) => lines.push(`ERR ${l}`), owners, readFile: () => JSON.stringify(RECORD()) });
    for (const s of SECRETS) assert.ok(!lines.join('\n').includes(s), `🔴 CLI-QUIET: «${argv[0]}» printed a value it must not`);
    return { code, lines, w };
  };
  await cell('CLI-QUIET: runCli\'s map / rev dry runs, applies and refusals (unknown flag, bad from, a service account, an unlisted owner, a retro from, an invalid record) print keys, counts and CODES only — never an email, RTN, account, name or argument', async () => {
    const dry = await run(['map', '--rid', 'x_pizza', '--payee', 'p_xpizza', '--from', '2026-12-09']);
    assert.strictEqual(dry.code, 0); assert.strictEqual(dry.w.db.getAt(MAP.NODE), null, 'a dry run writes nothing');
    const ap = await run(['map', '--rid', 'x_pizza', '--payee', 'p_xpizza', '--from', '2026-12-09', '--apply']);
    assert.strictEqual(ap.code, 0); assert.ok(ap.lines.some((l) => /appended .*e000001/.test(l)), 'the apply names the key');
    assert.strictEqual((await run(['rev', '--payee', 'p_xpizza', '--file', 'rec.json', '--apply'])).code, 0);
    for (const [why, argv, opt, want] of [['an unknown flag', ['map', '--account', '200012345678'], {}, 2], ['a bad from', ['map', '--rid', 'x_pizza', '--payee', 'p_x', '--from', 'mañana'], {}, 2],
      ['a service account', ['map', '--rid', 'x_pizza', '--payee', 'p_x', '--from', '2026-12-09'], { info: { email: 'fn@x.iam.gserviceaccount.com', source: 'service_account' } }, 2],
      ['an unlisted owner', ['map', '--rid', 'x_pizza', '--payee', 'p_x', '--from', '2026-12-09'], { info: { email: 'someone@example.com', source: 'user_token' } }, 2],
      ['a retro from', ['map', '--rid', 'x_pizza', '--payee', 'p_x', '--from', '2026-11-30', '--apply'], {}, 1]]) {
      const r = await run(argv, opt);
      assert.strictEqual(r.code, want, `🔴 CLI-QUIET: ${why} ⇒ exit ${want}`); assert.ok(r.lines.some((l) => /^ERR payout-payee: REFUSED — [a-z_,]+$/.test(l)), `🔴 CLI-QUIET: ${why} ⇒ a code`);
    }
    const lines = []; const code = await CORE.runCli({ argv: ['rev', '--payee', 'p_xpizza', '--file', 'r.json'], resolvePrincipalInfo: async () => ({ email: OWNER, source: 'user_token' }), getDb: () => world().db, serverNow: () => T0, out: (l) => lines.push(l), err: (l) => lines.push(l), owners: [OWNER], readFile: () => JSON.stringify(RECORD({ rtn: '123' })) });
    assert.strictEqual(code, 1); assert.ok(lines.includes('payout-payee: REFUSED — rtn') && !lines.join().includes('123'), '🔴 CLI-QUIET: an invalid record ⇒ its field code, not its value');
  });
  await cell('CLI-ORDER: a refused owner never reaches a client (getDb is not called)', async () => {
    let opened = false;
    const code = await CORE.runCli({ argv: ['map', '--rid', 'x_pizza', '--payee', 'p_x', '--from', '2026-12-09'], resolvePrincipalInfo: async () => ({ email: 'emulator (no credential)', source: 'emulator' }), getDb: () => { opened = true; return world().db; }, out: () => {}, err: () => {}, owners: [OWNER] });
    assert.strictEqual(code, 2); assert.strictEqual(opened, false, '🔴 CLI-ORDER: no client before the owner gate');
  });

  await cell('MAP-BACKWARD: the clock is the server offset captured ONCE + monotonic elapsed — the wall clock advanced and then stepped back after the capture changes nothing; a retro from is still refused BEFORE storing; each clock reads the offset fresh', async () => {
    const off = 5 * 60000; let wall = T0 - off; let mono = 1000; let reads = 0;
    const fake = { ref: (p) => ({ once: async () => { if (p === '.info/serverTimeOffset') reads++; return { val: () => (p === '.info/serverTimeOffset' ? off : null) }; } }) };
    const clock = await CORE.serverClock(fake, { wall: () => wall, mono: () => mono });
    assert.strictEqual(clock(), T0, 'premise: the server time at capture');
    wall += 6 * H; mono += 10 * 60000;   // the wall clock jumps ahead 6 h while 10 min really pass
    assert.strictEqual(clock(), T0 + 10 * 60000, '🔴 MAP-BACKWARD: elapsed time, not the wall clock');
    wall -= 9 * H;                       // … and then steps back 9 h
    assert.strictEqual(clock(), T0 + 10 * 60000, '🔴 MAP-BACKWARD: a step back changes nothing');
    const { db } = world();
    await rejectsWith(() => CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + 40 * 60000 }, OWNER, clock), (e) => e.codes.join() === 'retro', '🔴 MAP-BACKWARD: within the lead ⇒ retro');
    assert.strictEqual(db.getAt(MAP.NODE), null, '🔴 MAP-BACKWARD: refused BEFORE storing');
    await CORE.serverClock(fake); assert.strictEqual(reads, 2, 'each clock reads the offset fresh');
  });
  await cell('MAP-LATE: a DELAYED commit (from = T+1h planned at T, committed at T+2h) is stored — but every reader IGNORES it (from ≤ recorded_at), so it can never move a payout; the CLI reports recorded_after_from', async () => {
    const { c, db } = world();
    await CORE.appendMap(db, { rid: 'x_pizza', payee: 'p_xpizza', from: T0 + DAY }, OWNER, () => c.t);
    const stale = () => T0;              // the plan's clock says T …
    c.t = T0 + DAY + 2 * H;              // … but the commit lands after the new entry's from
    await rejectsWith(() => CORE.appendMap(db, { rid: 'x_pizza', payee: null, from: T0 + DAY + H }, OWNER, stale)   /* a retirement: a re-map is refused outright (owner 12-08) */, (e) => e.codes.join() === 'recorded_after_from', '🔴 MAP-LATE: reported after the fact');
    const log = db.getAt(MAP.NODE);
    assert.deepStrictEqual(Object.keys(log).sort(), ['e000001', 'e000002'], 'premise: the late entry IS stored (append-only)');
    assert.strictEqual(MAP.readEntry(log.e000002), null, '🔴 MAP-LATE: the reader ignores it');
    assert.deepStrictEqual(MAP.payeeAt(log, 'x_pizza', T0 + DAY + 3 * H), { payee: 'p_xpizza', key: 'e000001' }, '🔴 MAP-LATE: the payout still resolves to the entry in effect');
    assert.deepStrictEqual(MAP.payeeAt(log, 'x_pizza', T0 + DAY + 3 * H, { before: T0 + 9 * DAY }), { payee: 'p_xpizza', key: 'e000001' }, '🔴 MAP-LATE: … for any later seal too');
  });
  await cell('CLI-EXEC: the REAL executable — a malformed --project (here a pasted secret) or a project variable is refused with a CODE before the shared project guard can echo it; a well-formed run under the emulator ends at the owner gate; no stdout/stderr ever carries a secret or an argument value', async () => {
    const { spawnSync } = require('child_process'); const path = require('path');
    const bin = path.join(__dirname, 'payout-payee.js');
    const env0 = { ...process.env }; for (const k of ['FORCE_COLOR', 'NODE_OPTIONS', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'FIREBASE_DATABASE_EMULATOR_HOST']) delete env0[k];
    const exec = (args, env = {}) => { const r = spawnSync(process.execPath, [bin, ...args], { env: { ...env0, ...env }, encoding: 'utf8', timeout: 20000 }); return { code: r.status, text: `${r.stdout}\n${r.stderr}` }; };
    for (const [why, args, env] of [['a pasted secret as --project', ['map', '--project', '200012345678', '--rid', 'x_pizza', '--payee', 'p_x', '--from', '2026-12-09'], {}],
      ['--project= form', ['map', '--project=owner@example.com'], {}], ['a project variable', ['map', '--project', 'xpizza-delivery'], { GOOGLE_CLOUD_PROJECT: 'facturas@example.com' }]]) {
      const r = exec(args, env);
      assert.strictEqual(r.code, 2, `🔴 CLI-EXEC: ${why} ⇒ exit 2`);
      assert.ok(/payout-payee: REFUSED — bad_project/.test(r.text), `🔴 CLI-EXEC: ${why} ⇒ the bad_project code`);
      for (const sec of SECRETS) assert.ok(!r.text.includes(sec), `🔴 CLI-EXEC: ${why} printed a value it must not`);
    }
    const r = exec(['map', '--project', 'xpizza-delivery', '--rid', 'x_pizza', '--payee', 'p_xpizza', '--from', '2026-12-09'], { FIREBASE_DATABASE_EMULATOR_HOST: '127.0.0.1:1' });
    assert.notStrictEqual(r.code, 0, '🔴 CLI-EXEC: the emulator principal never writes');
    for (const sec of SECRETS) assert.ok(!r.text.includes(sec), '🔴 CLI-EXEC: the guarded run printed a value it must not');
  });

  console.log(`\npayout-payee: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\npayout-payee: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
