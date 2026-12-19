'use strict';
// 5f push limits (PLAN-5f-push-limits-server r1; owner-approved mockup 4DrgH6X6, Sherpa only) — adminGetPushPolicy / adminSetPushPolicy:
// the Sherpa-admin read and save of the offer-notification limits. Every cell goes through the REAL wrapper (admin/endpoint.js), the
// REAL gate, the REAL audit (intent, proof, record, sweep) and the REAL setter (marketing/push-policy.js writePushPolicy) on the
// faithful RTDB double; the customer's side is the REAL getCustomerPushPrefs.
//   PL-DEFAULT   never saved ⇒ the defaults, version 0          PL-SAVE      0 → the commit time, ONE committed record, the proof in the same write
//   PL-EDIT      a newer version                                        PL-STALE     two admins: the loser gets the winner's view, nothing written
//   PL-REPEAT    a lost answer, the same save again ⇒ stale     PL-BOUNDS    every validator refusal at its field; the edges accepted
//   PL-BODY      a malformed request ⇒ 400, nothing attempted   PL-GATE      a merchant / no token ⇒ refused, nothing changed
//   PL-DAMAGED   a damaged setting: no figures; an integer version never overwrites it; the repair does, a whole one refuses it
//   PL-TOTAL     total damage: the repaired version is one no earlier read can hold — the tab that read v1 gets stale
//   PL-VOIDED    an attempt the sweep closed writes nothing; what it leaves on a never-saved setting still reads as the defaults
//   PL-PRUNED    the proof pruned a day later: the setting, its version and the customer's limits are unchanged
//   PL-CAPP      the customer's limits follow a save; a damaged setting ⇒ 503 as before
//   PL-PRIVACY   no uid and no name in any answer or in the stored setting
//   PL-LEGACY    the setter without the new inputs behaves as before
//   PL-SWEEP-SCALAR  a scalar damaged setting stays damaged through the sweep's fence and its prune (Codex #935 P2-1)
//   PL-UNSET-SHAPES  only absent or a void-only bookkeeping map is «never saved»; every other shape is damaged (Codex #935 P2-2)
//   PL-OVERFLOW      every version is max(commit time, previous + 1): a huge legacy version saves and stays readable; same-ms saves stay ordered (Codex #935/#936)
//   PL-SWEEP-GARBAGE bookkeeping that is not a map stays damaged through the sweep's fence (Codex #936 P2-1)
// Run: node admin/admin-push.test.js
const assert = require('assert');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
const { withQueries, verifyIdToken, req, clone, quiet, NOW } = require('../test/_activation-world');
const { adminEndpoint } = require('./endpoint');
const AUDIT = require('./audit');
const PUSH = require('./push-writes');
const PP = require('../marketing/push-policy');
const CP = require('../customer-push');

let n = 0; const fails = [];
let finished = false;
process.on('exit', (code) => { if (!finished && code === 0) { console.log(`admin-push: the run ended before its last cell (${n} passed)`); process.exitCode = 1; } });
async function cell(label, fn) { try { await fn(label.split(':')[0]); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label.split(':')[0]}: ${e.message}`); } }

const NODE = PP.PATH;
const EP = Object.fromEntries(Object.values(PUSH.ENDPOINTS).map((e) => [e.name, adminEndpoint(e)]));
const POL = (o = {}) => ({ promo_daily_max: 2, promo_weekly_max: 5, quiet_from: 1260, quiet_to: 480, ...o });
const CUST = 'u_' + 'c'.repeat(24);
const AUDIT_ROOTS = ['admin_audit', 'admin_audit_outbox', 'admin_audit_last', 'admin_audit_done'];

function world() {
  const db = withQueries(fakeRtdb({ platform_admins: { tbadmin: true },
    platform_config: { legal: { terms_url: 'https://sherpa.hn/t', privacy_url: 'https://sherpa.hn/p', terms_version: 't1', privacy_version: 'p1', promos_copy_version: 'c1' } },
    user_profiles: { [CUST]: { phone: '50499990000', phone_hash: 'ph_c', created_at: 1, last_login: 1 } } }, { strict: true }));
  let k = 0;
  const w = { db, T: NOW };
  w.tick = (ms = 1) => { w.T += ms; return w.T; };
  w.call = (name, body, t = 't_admin', at = w.tick()) => EP[name]({ db, verifyIdToken, now: () => at, newAuditKey: () => `key${String(++k).padStart(17, '0')}` }, req(t, body));
  w.get = (t) => w.call('adminGetPushPolicy', {}, t);
  w.set = (expected, policy, t, at) => w.call('adminSetPushPolicy', { expected_version: expected, policy }, t, at);
  w.lastKey = () => `key${String(k).padStart(17, '0')}`;
  w.sweep = (at) => AUDIT.sweepAudit({ db, fs: null, now: () => at });
  w.records = () => Object.values(db.get(`admin_audit/${AUDIT.monthOf(NOW)}`) || {}).filter((r) => r.op === 'adminSetPushPolicy');
  w.outcomes = () => w.records().map((r) => r.outcome).sort();
  w.node = () => clone(db.get(NODE));
  w.rest = () => { const all = clone(db.get('') || {}); for (const r of AUDIT_ROOTS) delete all[r]; return all; };   // everything but the audit bookkeeping
  // the customer's side: the REAL endpoint, the limiter stub as strict as customer-push.test.js's
  const h = CP.makeCustomerPush({ getDatabase: () => db, getAuth: () => ({ verifyIdToken: async (t) => { if (t !== 'id-c') throw new Error('bad token'); return { uid: CUST, customer: true }; } }), now: () => w.T,
    checkRateLimit: async (_db, bucket, key, policy) => { assert.ok(policy && policy.windowMs > 0 && policy.max > 0, `${bucket}: an explicit limiter policy`); return { allowed: true }; } });
  w.customer = async () => {
    const headers = { 'x-firebase-id-token': 'id-c' };
    const rq = { method: 'GET', query: { context: 'platform' }, headers, get: (x) => headers[String(x).toLowerCase()] };
    const res = { set() { return res; }, status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
    await quiet(() => h.getCustomerPushPrefs(rq, res)); return res;
  };
  return w;
}
const DEFAULT_VIEW = { ok: true, state: 'default', version: 0, policy: { ...PP.DEFAULTS }, bounds: clone(PP.BOUNDS), updated_at: null };
const saved = (version, policy, at) => ({ ok: true, state: 'saved', version, policy, bounds: clone(PP.BOUNDS), updated_at: at });

(async () => {
  await cell('PL-DEFAULT: never saved ⇒ the defaults at version 0, and nothing is written by reading', async (L) => {
    const w = world(); const before = clone(w.db.get(''));
    const r = await w.get();
    assert.deepStrictEqual([r.status, r.body], [200, DEFAULT_VIEW], `${L}: the default view: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(clone(w.db.get('')), before, `${L}: a read writes nothing (no intent, no record)`);
    assert.strictEqual((await EP.adminGetPushPolicy({ db: w.db, verifyIdToken, now: () => w.tick() }, req('t_admin', {}, 'GET'))).status, 405, `${L}: POST only`);
  });

  await cell('PL-SAVE: the first save ⇒ the commit time as its version, ONE committed record, the proof written with the setting', async (L) => {
    const w = world(); const at = w.tick();
    const r = await w.set(0, POL(), 't_admin', at);
    assert.deepStrictEqual([r.status, r.body], [200, saved(at, POL(), at)], `${L}: the save answers the committed setting: ${JSON.stringify(r.body)}`);
    const node = w.node();
    assert.deepStrictEqual({ ...node, audit_keys: undefined }, { v: at, ...POL(), by: 'sherpa-admin', at, audit_keys: undefined }, `${L}: the stored setting: ${JSON.stringify(node)}`);
    assert.deepStrictEqual(node.audit_keys, { [w.lastKey()]: { prior_rev: 0, new_rev: at } }, `${L}: the proof rides the same write: ${JSON.stringify(node.audit_keys)}`);
    assert.deepStrictEqual(w.outcomes(), ['committed'], `${L}: one committed record`);
    const rec = w.records()[0];
    assert.deepStrictEqual([rec.actor_uid, rec.target, rec.prior_rev, rec.new_rev, rec.summary], ['tbadmin', { platform: true }, 0, at, { repair: false, expected_version: 0 }], `${L}: the record names the actor, the platform target and the versions: ${JSON.stringify(rec)}`);
    assert.strictEqual(w.db.get('admin_audit_outbox'), null, `${L}: no intent left open`);
    assert.deepStrictEqual((await w.get()).body, saved(at, POL(), at), `${L}: the read shows what was saved`);
  });

  await cell('PL-EDIT: a second save on the version read ⇒ a newer version, two committed records', async (L) => {
    const w = world(); const v1 = (await w.set(0, POL())).body.version;
    const at = w.tick(); const next = POL({ promo_daily_max: 3, promo_weekly_max: 10, quiet_from: 1320, quiet_to: 420 });
    const r = await w.set(v1, next, 't_admin', at);
    assert.deepStrictEqual([r.status, r.body], [200, saved(at, next, at)], `${L}: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(w.outcomes(), ['committed', 'committed'], `${L}: two committed records`);
    assert.strictEqual(Object.keys(w.node().audit_keys).length, 2, `${L}: the first save's proof is kept beside the second's`);
  });

  await cell('PL-STALE: two admins on the same version — the second gets the winner\'s setting and writes nothing', async (L) => {
    const w = world(); const v1 = (await w.set(0, POL())).body.version;
    const at = w.tick(); const won = POL({ promo_daily_max: 1 });
    assert.strictEqual((await w.set(v1, won, 't_admin', at)).status, 200, `${L}: premise — the first admin saved`);
    const before = w.rest();
    const r = await w.set(v1, POL({ promo_daily_max: 3 }));
    assert.deepStrictEqual([r.status, r.body], [409, { error: 'stale', current: saved(at, won, at) }], `${L}: stale, with the current setting: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(w.rest(), before, `${L}: the loser wrote nothing`);
    assert.deepStrictEqual(w.outcomes(), ['committed', 'committed', 'refused:stale'], `${L}: the refusal is recorded`);
    const first = await world().set(3, POL());
    assert.deepStrictEqual([first.status, first.body], [409, { error: 'stale', current: DEFAULT_VIEW }], `${L}: a version nobody saved, on a never-saved setting ⇒ stale with the defaults: ${JSON.stringify(first.body)}`);
  });

  await cell('PL-REPEAT: the answer was lost and the same save is sent again ⇒ stale — it never applies twice', async (L) => {
    const w = world(); const at = w.tick();
    assert.strictEqual((await w.set(0, POL(), 't_admin', at)).status, 200, `${L}: premise — saved`);
    const again = await w.set(0, POL());
    assert.deepStrictEqual([again.status, again.body], [409, { error: 'stale', current: saved(at, POL(), at) }], `${L}: the repeat is stale and shows the saved setting: ${JSON.stringify(again.body)}`);
    assert.deepStrictEqual([w.node().v, w.outcomes()], [at, ['committed', 'refused:stale']], `${L}: still the first version, ONE committed record`);
  });

  await cell('PL-BOUNDS: every refusal of the validator, at its field, nothing written — and the edges of the bounds accepted', async (L) => {
    const BAD = [
      ['daily above 3', POL({ promo_daily_max: 4, promo_weekly_max: 10 }), 'promo_daily_max', 'out_of_bounds'],
      ['daily negative', POL({ promo_daily_max: -1 }), 'promo_daily_max', 'out_of_bounds'],
      ['daily not whole', POL({ promo_daily_max: 1.5 }), 'promo_daily_max', 'out_of_bounds'],
      ['weekly above 10', POL({ promo_weekly_max: 11 }), 'promo_weekly_max', 'out_of_bounds'],
      ['weekly below daily', POL({ promo_daily_max: 3, promo_weekly_max: 2 }), 'promo_weekly_max', 'below_daily'],
      ['from past the day', POL({ quiet_from: 1440 }), 'quiet_from', 'out_of_bounds'],
      ['to a string', POL({ quiet_to: '480' }), 'quiet_to', 'out_of_bounds'],
      ['window of 0 h', POL({ quiet_from: 600, quiet_to: 600 }), 'quiet_to', 'quiet_window'],
      ['window under 6 h', POL({ quiet_from: 1380, quiet_to: 180 }), 'quiet_to', 'quiet_window'],
      ['window over 14 h', POL({ quiet_from: 1200, quiet_to: 601 }), 'quiet_to', 'quiet_window'],
      ['a missing field', { promo_daily_max: 1, promo_weekly_max: 3, quiet_from: 1260 }, 'policy', 'bad_shape'],
      ['an extra field', { ...POL(), by: 'me' }, 'policy', 'bad_shape'],
    ];
    for (const [label, policy, field, reason] of BAD) {
      const w = world(); await w.set(0, POL()); const before = w.rest();
      const r = await w.set(1, policy);
      assert.deepStrictEqual([r.status, r.body], [400, { error: 'policy_invalid', field, reason }], `${L} [${label}]: refused at its field: ${JSON.stringify(r.body)}`);
      assert.deepStrictEqual(w.rest(), before, `${L} [${label}]: nothing written`);
      assert.deepStrictEqual(w.outcomes(), ['committed', 'refused:policy_invalid'], `${L} [${label}]: the refusal is recorded`);
    }
    for (const [label, policy] of [['all zero, 6 h', { promo_daily_max: 0, promo_weekly_max: 0, quiet_from: 0, quiet_to: 360 }], ['3 and 10, 14 h', { promo_daily_max: 3, promo_weekly_max: 10, quiet_from: 0, quiet_to: 840 }], ['6 h across midnight', { promo_daily_max: 3, promo_weekly_max: 3, quiet_from: 1439, quiet_to: 359 }]]) {
      const r = await world().set(0, policy);
      assert.deepStrictEqual([r.status, r.body.policy], [200, policy], `${L} [${label}]: an edge of the bounds is accepted: ${JSON.stringify(r.body)}`);
    }
  });

  await cell('PL-BODY: a malformed request ⇒ 400 bad_request before anything is attempted', async (L) => {
    const w = world(); const before = clone(w.db.get(''));
    const BODIES = [{}, { expected_version: 0 }, { policy: POL() }, { expected_version: -1, policy: POL() }, { expected_version: 1.5, policy: POL() }, { expected_version: '1', policy: POL() }, { expected_version: null, policy: POL() },
      { expected_version: 0, policy: 'x' }, { expected_version: 0, policy: [1] }, { expected_version: 0, policy: POL(), extra: 1 }];
    for (const body of BODIES) assert.deepStrictEqual([(await w.call('adminSetPushPolicy', body)).status, clone(w.db.get(''))], [400, before], `${L}: ${JSON.stringify(body)} ⇒ 400, no intent, nothing written`);
    assert.strictEqual((await w.call('adminGetPushPolicy', { x: 1 })).status, 400, `${L}: the read takes an empty body only`);
  });

  await cell('PL-GATE: a merchant or a caller with no token is refused by the admin gate — nothing read back, nothing changed', async (L) => {
    const w = world(); await w.set(0, POL()); const before = clone(w.db.get(''));
    for (const [t, status] of [['t_merchant', 403], [null, 401], ['t_unknown', 401]]) {
      const g = await quiet(() => w.get(t)); const s = await quiet(() => w.set(1, POL({ promo_daily_max: 3 }), t));
      assert.deepStrictEqual([g.status, s.status], [status, status], `${L} [${t}]: read and save refused: ${JSON.stringify([g.body, s.body])}`);
      assert.ok(!JSON.stringify([g.body, s.body]).includes('promo_daily_max'), `${L} [${t}]: no figure in a refusal`);
    }
    assert.deepStrictEqual(clone(w.db.get('')), before, `${L}: nothing changed, no intent opened`);
  });

  await cell('PL-DAMAGED: a damaged setting shows no figures; a version number never overwrites it; the repair does — and a whole setting refuses a repair', async (L) => {
    const w = world(); await w.set(0, POL());
    await w.db.ref(`${NODE}/quiet_to`).set(1260);   // damaged: the window is 0 h (its version is still readable)
    const view = await w.get();
    assert.deepStrictEqual([view.status, view.body], [200, { ok: true, state: 'damaged', bounds: clone(PP.BOUNDS) }], `${L}: the damaged view carries no figure: ${JSON.stringify(view.body)}`);
    const before = w.rest();
    const blind = await w.set(1, POL());
    assert.deepStrictEqual([blind.status, blind.body, w.rest()], [409, { error: 'damaged' }, before], `${L}: a version number does not overwrite a damaged setting: ${JSON.stringify(blind.body)}`);
    const at = w.tick(); const fixed = POL({ promo_daily_max: 1, promo_weekly_max: 3 });
    const rep = await w.set('damaged', fixed, 't_admin', at);
    assert.deepStrictEqual([rep.status, rep.body], [200, saved(at, fixed, at)], `${L}: the repair replaces it, its version the commit time: ${JSON.stringify(rep.body)}`);
    assert.deepStrictEqual(w.records().filter((r) => r.outcome === 'committed').map((r) => r.summary), [{ repair: false, expected_version: 0 }, { repair: true }], `${L}: the record says it was a repair`);
    const old = await w.set(1, POL());
    assert.deepStrictEqual([old.status, old.body.error, w.node().v], [409, 'stale', at], `${L}: the tab that read version 1 before the damage is stale after the repair`);
    const whole = await w.set('damaged', POL());
    assert.deepStrictEqual([whole.status, whole.body, w.node().v], [409, { error: 'stale', current: saved(at, fixed, at) }, at], `${L}: a whole setting refuses a repair: ${JSON.stringify(whole.body)}`);
    const never = await world().set('damaged', POL());
    assert.deepStrictEqual([never.status, never.body], [409, { error: 'stale', current: DEFAULT_VIEW }], `${L}: a never-saved setting refuses a repair: ${JSON.stringify(never.body)}`);
  });

  await cell('PL-TOTAL: after total damage the repaired version is one no earlier read can hold — the tab that read version 1 gets stale', async (L) => {
    for (const garbage of ['garbage', { v: 'x', promo_daily_max: 9 }, { promo_daily_max: 1 }, 7]) {
      const w = world(); await w.set(0, POL());   // a tab holds version 1
      await w.db.ref(NODE).set(garbage);
      assert.strictEqual((await w.get()).body.state, 'damaged', `${L} [${JSON.stringify(garbage)}]: premise — damaged`);
      const at = w.tick();
      const rep = await w.set('damaged', POL({ promo_daily_max: 3 }), 't_admin', at);
      assert.deepStrictEqual([rep.status, rep.body], [200, saved(at, POL({ promo_daily_max: 3 }), at)], `${L} [${JSON.stringify(garbage)}]: repaired at the commit's server time: ${JSON.stringify(rep.body)}`);
      const before = w.rest();
      for (const held of [1, 0, 2]) {
        const tab = await w.set(held, POL({ promo_daily_max: 0 }));
        assert.deepStrictEqual([tab.status, tab.body.error, w.rest()], [409, 'stale', before], `${L} [${JSON.stringify(garbage)}]: a tab holding version ${held} is stale, nothing written: ${JSON.stringify(tab.body)}`);
      }
      const next = await w.set(at, POL(), 't_admin', at);   // in the same millisecond as the repair
      assert.deepStrictEqual([next.status, next.body.version], [200, at + 1], `${L} [${JSON.stringify(garbage)}]: the next save counts on from it`);
    }
  });

  await cell('PL-VOIDED: an attempt the sweep closed writes nothing — and what it leaves on a never-saved setting still reads as the defaults', async (L) => {
    const w = world(); const at = w.tick();
    w.db.hooks[NODE] = async () => { await w.sweep(at + AUDIT.SWEEP_AFTER_MS + 1); };   // the sweep closes the attempt between its intent and its write
    const r = await w.set(0, POL(), 't_admin', at);
    assert.deepStrictEqual([r.status, r.body], [503, { error: 'audit_voided', retryable: true }], `${L}: the closed attempt answers a retryable outage: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(w.node(), { audit_keys: { [w.lastKey()]: 'void' } }, `${L}: nothing but the sweep's mark is stored: ${JSON.stringify(w.node())}`);
    assert.deepStrictEqual(w.outcomes(), ['refused:not_committed'], `${L}: one refused record, none committed: ${JSON.stringify(w.outcomes())}`);
    assert.deepStrictEqual((await w.get()).body, DEFAULT_VIEW, `${L}: the admin still sees the defaults`);
    const c = await w.customer();
    assert.deepStrictEqual([c.code, c.body.limits], [200, { ...PP.DEFAULTS }], `${L}: the customer still gets the default limits: ${JSON.stringify(c.body)}`);
    assert.deepStrictEqual(await PP.readPushPolicy(w.db), { ...PP.DEFAULTS }, `${L}: the policy in force is the defaults`);
    const retry = await w.set(0, POL());
    assert.deepStrictEqual([retry.status, retry.body.version === retry.body.updated_at, w.outcomes()], [200, true, ['committed', 'refused:not_committed']], `${L}: the retry saves at its commit time: ${JSON.stringify(retry.body)}`);
    // the same on a saved setting: the mark is added, the setting stays
    const at2 = w.tick();
    w.db.hooks[NODE] = async () => { await w.sweep(at2 + AUDIT.SWEEP_AFTER_MS + 1); };
    const r2 = await w.set(retry.body.version, POL({ promo_daily_max: 0 }), 't_admin', at2);
    assert.deepStrictEqual([r2.status, w.node().v, w.node().promo_daily_max], [503, retry.body.version, 2], `${L}: a closed attempt on a saved setting changes none of it`);
  });

  await cell('PL-PRUNED: a day later the sweep prunes the proof — the setting, its version and the customer\'s limits are unchanged', async (L) => {
    const w = world(); const at = w.tick();
    await w.set(0, POL(), 't_admin', at);
    await w.sweep(at + AUDIT.PRUNE_AFTER_MS + 60 * 1000);
    assert.deepStrictEqual(w.node(), { v: at, ...POL(), by: 'sherpa-admin', at }, `${L}: premise — the proof is pruned, the setting whole: ${JSON.stringify(w.node())}`);
    assert.deepStrictEqual((await w.get()).body, saved(at, POL(), at), `${L}: the read is unchanged`);
    assert.deepStrictEqual((await w.customer()).body.limits, POL(), `${L}: the customer's limits are unchanged`);
    const again = await w.set(0, POL());
    assert.deepStrictEqual([again.status, w.records().filter((r) => r.outcome === 'committed').length], [409, 1], `${L}: the first save repeated after pruning is still stale — ONE committed record`);
  });

  await cell('PL-CAPP: the customer\'s limits follow a save; a damaged setting ⇒ 503, as before', async (L) => {
    const w = world();
    assert.deepStrictEqual((await w.customer()).body.limits, { ...PP.DEFAULTS }, `${L}: never saved ⇒ the defaults`);
    await w.set(0, POL());
    const c = await w.customer();
    assert.deepStrictEqual([c.code, c.body.limits], [200, POL()], `${L}: the saved limits, exactly the four fields: ${JSON.stringify(c.body)}`);
    await w.db.ref(`${NODE}/promo_daily_max`).set(9);
    assert.strictEqual((await w.customer()).code, 503, `${L}: a damaged setting ⇒ no limits (fail closed)`);
    await w.set('damaged', POL({ promo_daily_max: 0, promo_weekly_max: 0 }));
    assert.deepStrictEqual((await w.customer()).body.limits, POL({ promo_daily_max: 0, promo_weekly_max: 0 }), `${L}: the repair is what the customer gets`);
  });

  await cell('PL-PRIVACY: no uid and no name in any answer or in the stored setting — the actor lives in the audit record only', async (L) => {
    const w = world();
    const answers = [await w.get(), await w.set(0, POL()), await w.get(), await w.set(0, POL()), await w.set(1, POL({ promo_daily_max: 9 }))];
    const text = JSON.stringify([answers.map((a) => a.body), w.node()]);
    for (const secret of ['tbadmin', 'Daniel']) assert.ok(!text.includes(secret), `${L}: «${secret}» appears in an answer or in the setting`);
    assert.strictEqual(w.node().by, 'sherpa-admin', `${L}: the setting names a role`);
    assert.ok(w.records().every((r) => r.actor_uid === 'tbadmin'), `${L}: every record names the actor`);
  });

  await cell('PL-LEGACY: the setter without the new inputs behaves as before, and keeps the audit marks it finds', async (L) => {
    const w = world(); const v1 = (await w.set(0, POL())).body.version;
    const keys = w.node().audit_keys;
    assert.deepStrictEqual(await PP.writePushPolicy(w.db, { expected: v1, policy: POL({ promo_daily_max: 1 }), actor: 'cli:op', now: 7 }), { ok: true, version: v1 + 1 }, `${L}: the CLI's answer keeps its shape; a clock behind the version still counts on`);
    assert.deepStrictEqual(w.node(), { v: v1 + 1, ...POL({ promo_daily_max: 1 }), by: 'cli:op', at: 7, audit_keys: keys }, `${L}: its write keeps the audit marks: ${JSON.stringify(w.node())}`);
    assert.deepStrictEqual(await PP.writePushPolicy(w.db, { expected: 1, policy: POL(), actor: 'cli:op', now: 8 }), { ok: false, reason: 'conflict' }, `${L}: a stale version ⇒ conflict`);
    await w.db.ref(NODE).set('garbage');
    assert.deepStrictEqual(await PP.writePushPolicy(w.db, { expected: 0, policy: POL(), actor: 'cli:op', now: 9 }), { ok: false, reason: 'current_malformed' }, `${L}: a damaged setting ⇒ current_malformed`);
  });

  await cell('PL-SWEEP-SCALAR: a setting damaged into a plain value, then a save the sweep closes — it stays damaged through the fence and the prune, and the record stays refused', async (L) => {
    const w = world(); await w.db.ref(NODE).set(7);
    const at = w.tick();
    w.db.hooks[NODE] = async () => { await w.sweep(at + AUDIT.SWEEP_AFTER_MS + 1); };   // the sweep closes the repair between its intent and its write
    const r = await w.set('damaged', POL(), 't_admin', at);
    assert.deepStrictEqual([r.status, r.body.error], [503, 'audit_voided'], `${L}: the closed repair writes nothing: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(w.node(), { audit_keys: { [w.lastKey()]: 'void' }, prior_value: 7 }, `${L}: the fence keeps the damaged value beside it: ${JSON.stringify(w.node())}`);
    assert.deepStrictEqual([(await w.get()).body.state, (await w.customer()).code, await PP.readPushPolicy(w.db)], ['damaged', 503, null], `${L}: still damaged for the admin, the customer and the sender`);
    assert.deepStrictEqual(w.outcomes(), ['refused:not_committed'], `${L}: the record is refused`);
    await w.sweep(at + AUDIT.SWEEP_AFTER_MS + 1 + AUDIT.PRUNE_AFTER_MS + 60 * 1000);   // a day after the sweep closed it
    assert.deepStrictEqual([w.node(), (await w.get()).body.state, (await w.customer()).code], [{ prior_value: 7 }, 'damaged', 503], `${L}: after the prune it is still damaged: ${JSON.stringify(w.node())}`);
    const at2 = w.tick();
    const fix = await w.set('damaged', POL(), 't_admin', at2);
    assert.deepStrictEqual([fix.status, fix.body, w.outcomes()], [200, saved(at2, POL(), at2), ['committed', 'refused:not_committed']], `${L}: the repair then works: ${JSON.stringify(fix.body)}`);
    assert.ok(!('prior_value' in w.node()), `${L}: the repaired setting drops the old value`);
  });

  await cell('PL-UNSET-SHAPES: only absent, or a map of the sweep\'s void marks alone, is «never saved» — every other shape is damaged, and a version-0 save never lands on it', async (L) => {
    const KEY = 'key00000000000000099';
    const SHAPES = [
      ['bookkeeping that is not a map', { audit_keys: 'garbage' }, 'damaged'],
      ['a committed proof, no fields', { audit_keys: { [KEY]: { prior_rev: 0, new_rev: 1 } } }, 'damaged'],
      ['a void and a committed proof', { audit_keys: { [KEY]: 'void', key00000000000000098: { prior_rev: 1, new_rev: 2 } } }, 'damaged'],
      ['a void beside a kept value', { audit_keys: { [KEY]: 'void' }, prior_value: 7 }, 'damaged'],
      ['a void with a mark that is not void', { audit_keys: { [KEY]: 'void', key00000000000000098: true } }, 'damaged'],
      ['void marks alone', { audit_keys: { [KEY]: 'void', key00000000000000098: 'void' } }, 'default'],
    ];
    for (const [label, node, state] of SHAPES) {
      const w = world(); await w.db.ref(NODE).set(node); const before = w.rest();
      assert.deepStrictEqual([(await w.get()).body.state, (await w.customer()).code], [state, state === 'damaged' ? 503 : 200], `${L} [${label}]: read as ${state}`);
      const s0 = await w.set(0, POL());
      if (state === 'damaged') assert.deepStrictEqual([s0.status, s0.body, w.rest()], [409, { error: 'damaged' }, before], `${L} [${label}]: a version-0 save does not land on it: ${JSON.stringify(s0.body)}`);
      else assert.deepStrictEqual([s0.status, s0.body.version === s0.body.updated_at], [200, true], `${L} [${label}]: a version-0 save is the first save: ${JSON.stringify(s0.body)}`);
    }
    // the real path to the proof-only shape: a save, then its fields lost
    const w = world(); await w.set(0, POL());
    for (const k of ['v', 'promo_daily_max', 'promo_weekly_max', 'quiet_from', 'quiet_to', 'by', 'at']) await w.db.ref(`${NODE}/${k}`).remove();
    assert.deepStrictEqual([Object.keys(w.node()), (await w.get()).body.state, (await w.customer()).code, (await w.set(0, POL())).status], [['audit_keys'], 'damaged', 503, 409], `${L}: a saved setting that lost its fields is damaged, not «never saved»`);
  });

  await cell('PL-OVERFLOW: every version is max(the commit time, the previous one + 1) — a huge legacy version saves and stays readable, saves in one millisecond stay ordered, the stale check holds', async (L) => {
    const MAX = Number.MAX_SAFE_INTEGER;
    const w = world(); await w.db.ref(NODE).set({ v: MAX - 1, ...POL(), by: 'cli:op', at: 1 });
    assert.deepStrictEqual([(await w.get()).body.state, (await w.customer()).code], ['saved', 200], `${L}: a policy at a huge legacy version is still saved`);
    const a1 = w.tick();
    const s1 = await w.set(MAX - 1, POL({ promo_daily_max: 3 }), 't_admin', a1);
    assert.deepStrictEqual([s1.status, s1.body.version, (await w.get()).body.state, (await w.customer()).code], [200, MAX, 'saved', 200], `${L}: a save from it ⇒ the next version, readable: ${JSON.stringify(s1.body)}`);
    const a2 = w.tick();
    const s2 = await w.set(MAX, POL({ promo_daily_max: 0 }), 't_admin', a2);
    assert.deepStrictEqual([s2.status, s2.body.version, (await w.get()).body.state, (await w.customer()).code], [200, a2, 'saved', 200], `${L}: a save from the largest version takes the commit time, readable: ${JSON.stringify(s2.body)}`);
    for (const held of [MAX - 1, MAX]) assert.deepStrictEqual((await w.set(held, POL())).body.error, 'stale', `${L}: a tab holding ${held} is stale`);
    const r = world(); await r.db.ref(NODE).set({ v: MAX, quiet_to: 99 });
    const a3 = r.tick();
    assert.deepStrictEqual((await r.set('damaged', POL(), 't_admin', a3)).body, saved(a3, POL(), a3), `${L}: the repair of a damaged node at the largest version takes the commit time`);
    const m = world(); const t = m.tick();
    const m1 = await m.set(0, POL(), 't_admin', t); const m2 = await m.set(m1.body.version, POL({ promo_daily_max: 1 }), 't_admin', t); const m3 = await m.set(m2.body.version, POL({ promo_daily_max: 3 }), 't_admin', t);
    assert.deepStrictEqual([m1.body.version, m2.body.version, m3.body.version], [t, t + 1, t + 2], `${L}: two saves in the same millisecond stay ordered`);
    assert.deepStrictEqual((await m.set(m1.body.version, POL())).body.error, 'stale', `${L}: the stale check still holds`);
    const w3 = world(); await w3.set(0, POL()); await w3.db.ref(`${NODE}/quiet_to`).set(1260);
    const at3 = w3.tick();
    assert.deepStrictEqual((await w3.set('damaged', POL(), 't_admin', at3)).body.version, at3, `${L}: a repair with a readable version takes the commit time`);
  });

  await cell('PL-SWEEP-GARBAGE: bookkeeping that is not a map, then a save the sweep closes — it stays damaged, the customer gets 503, a version-0 save is refused', async (L) => {
    const w = world(); await w.db.ref(NODE).set({ audit_keys: 'garbage' });
    const at = w.tick();
    w.db.hooks[NODE] = async () => { await w.sweep(at + AUDIT.SWEEP_AFTER_MS + 1); };
    const r = await w.set('damaged', POL(), 't_admin', at);
    assert.deepStrictEqual([r.status, r.body.error], [503, 'audit_voided'], `${L}: the closed repair writes nothing: ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(w.node(), { audit_keys: { [w.lastKey()]: 'void' }, prior_value: { audit_keys: 'garbage' } }, `${L}: the fence keeps the whole old node: ${JSON.stringify(w.node())}`);
    const before = w.rest();
    assert.deepStrictEqual([(await w.get()).body.state, (await w.customer()).code, (await w.set(0, POL())).body, w.rest()], ['damaged', 503, { error: 'damaged' }, before], `${L}: still damaged; a version-0 save refused, nothing written`);
  });

  finished = true;
  if (fails.length) { console.log(`admin-push: ${fails.length} FAILED — ${fails.join(' | ')}`); process.exitCode = 1; } else console.log(`admin-push: OK (${n})`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
