'use strict';
// H1a C-3/C-4 — device pairing, revocation and heartbeat.
//   pairDevice:   pairing gate ON (A1 sets it only after F2(c) narrowed the rules) + an owner/manager of the location →
//                 a fresh Auth user (server-chosen uid hh_{rid}_{rand}), the registry row, and a custom token carrying ONLY
//                 {handheld:true, rid}. A request that tries to choose the uid or claims is refused. PRECONDITION (advisor,
//                 prep base): the location has a valid identity.prep_default_min, so a paired device always has a base.
//                 H1c (codex H1c-server r3): every pairing takes a server-issued, strictly increasing pair_gen from ONE counter
//                 transaction (platform_config/handheld_pair_gen) and stores it on the row — the authoritative order of pairings
//                 that push registration fences on (never a client value, never a clock).
//   revokeDevice: never gated. The target must ALREADY be a kind:'handheld' row under the authorized rid — otherwise not-found,
//                 with no Auth call and no row created. Steps in order, each idempotent, so a retry recovers a partial failure:
//                 revoked:true (immediate denial via the registry + the F2 rule clause) → disable the user → revoke tokens.
//   heartbeat:    a registered, unrevoked device stamps last_seen (feeds the dispatch "dispositivo sin conexión" notice only).
const V = require('./merchant-validate');
const { pairingEnabled } = require('./merchant-gate');
const { authorizeHandheld, authorizeManager } = require('./merchant-scope');
const M = require('../access/membership');

const AUTH_CODE = { unauthenticated: 'unauthenticated', forbidden: 'permission-denied', unavailable: 'unavailable' };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function onlyKeys(data, allowed, HttpsError) {
  if (!isObj(data)) throw new HttpsError('invalid-argument', 'bad request');
  const extra = Object.keys(data).filter((k) => !allowed.includes(k));
  if (extra.length) throw new HttpsError('invalid-argument', `unexpected fields: ${extra.sort().join(', ')}`);
}
async function asManager({ db, resolveBrand, HttpsError, authorizeManager: authz = authorizeManager }, auth, rid) {   // authz: the membership cutover compare runs the legacy gate through the SAME core
  const a = await authz(db, auth, rid, { resolveBrand });
  if (!a.ok) throw new HttpsError(AUTH_CODE[a.code] || 'permission-denied', a.code);
  return a.uid;
}

// the next pairing generation. null-first safe: a null read proposes 1 and RTDB re-runs with the real value when the counter exists.
// A malformed counter is never "repaired" by restarting (that would re-issue generations): it aborts, and pairing is refused. Safe
// integers only: an exhausted counter (MAX_SAFE_INTEGER) refuses BEFORE incrementing, so a generation is never imprecise or repeated.
const nextPairGen = (cur) => (cur === null ? 1 : Number.isSafeInteger(cur) && cur >= 1 && cur < Number.MAX_SAFE_INTEGER ? cur + 1 : undefined);

// the registry of a branch whose brand was deleted: shut for good (the rid is retired). The one fact pairing commits against.
const registryClosed = (node) => isObj(node) && node._closed === true;
const CLOSED_REGISTRY = Object.freeze({ _closed: true });

async function pairDevice(deps, auth, data) {
  const { db, adminAuth, HttpsError, now, randomId } = deps;
  onlyKeys(data, ['rid', 'label'], HttpsError);
  const rid = V.vRid(data.rid); const label = V.vLabel(data.label);
  if (!rid || !label) throw new HttpsError('invalid-argument', 'bad rid/label');
  if (!(await pairingEnabled(db))) throw new HttpsError('failed-precondition', 'not_enabled');
  const by = await asManager(deps, auth, rid);
  let base;
  try { base = V.vPrepBase((await db.ref(`restaurants/${rid}/identity/prep_default_min`).once('value')).val()); } catch (_) { throw new HttpsError('unavailable', 'identity unreadable'); }
  if (base === null) throw new HttpsError('failed-precondition', 'no_prep_base');
  const uid = `hh_${rid}_${randomId()}`;
  let pairGen = null; let g;
  try { g = await db.ref('platform_config/handheld_pair_gen').transaction((cur) => { pairGen = nextPairGen(cur); return pairGen; }); }
  catch (_) { throw new HttpsError('unavailable', 'pair generation unavailable'); }
  if (!g || !g.committed || !Number.isInteger(pairGen) || g.snapshot.val() !== pairGen) throw new HttpsError('unavailable', 'pair generation unavailable');
  await adminAuth.createUser({ uid });
  // THE registration commit (B13 S5b, Codex #925): ONE transaction on the branch's registry, which a brand delete SHUTS first
  // (`_closed`, branches/brand-delete-effects.js closeDevices) before it flags the brand closing, and only later scans. So a
  // pairing either lands before the door and is revoked by the delete's scan, or meets the door: no row, the Auth user it created
  // is deleted, and no token is ever issued. DECLARED LIMIT (owner 2026-12-17): if that deleteUser fails, the Auth user stays —
  // with no registry row and no token it opens nothing.
  const row = { kind: 'handheld', label, paired_at: now(), paired_by: by, revoked: false, pair_gen: pairGen };
  let reg;
  try { reg = await db.ref(`restaurants/${rid}/handhelds`).transaction((cur) => (registryClosed(cur) ? undefined : { ...(isObj(cur) ? cur : {}), [uid]: row })); }
  catch (_) { throw new HttpsError('unavailable', 'registry unavailable'); }   // outcome unknown: nothing is deleted, no token is issued
  if (!reg || reg.committed !== true) {
    try { await adminAuth.deleteUser(uid); } catch (_) { /* a row-less, token-less Auth user opens nothing */ }
    throw new HttpsError('failed-precondition', 'brand_closing');
  }
  const custom_token = await adminAuth.createCustomToken(uid, { handheld: true, rid });
  return { uid, custom_token };
}

async function revokeDevice(deps, auth, data) {
  const { db, adminAuth, HttpsError, now } = deps;
  onlyKeys(data, ['rid', 'uid'], HttpsError);
  const rid = V.vRid(data.rid);
  const uid = typeof data.uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(data.uid) ? data.uid : null;
  if (!rid || !uid) throw new HttpsError('invalid-argument', 'bad rid/uid');
  const by = await asManager(deps, auth, rid);
  let row;
  try { row = (await db.ref(`restaurants/${rid}/handhelds/${uid}`).once('value')).val(); } catch (_) { throw new HttpsError('unavailable', 'registry unreadable'); }
  if (!isObj(row) || row.kind !== 'handheld') throw new HttpsError('not-found', 'no such handheld at this location');
  await revokeRow({ db, adminAuth }, rid, uid, row, by, now());
  return { ok: true, uid };
}
// THE revocation of one registered handheld row, by whoever was authorized to do it (the manager above; the platform when a brand
// that never opened is deleted — branches/brand-delete-effects.js). Steps in order, each idempotent.
async function revokeRow({ db, adminAuth }, rid, uid, row, by, at) {
  if (row.revoked !== true) await db.ref(`restaurants/${rid}/handhelds/${uid}`).update({ revoked: true, revoked_at: at, revoked_by: by });
  await adminAuth.updateUser(uid, { disabled: true });
  await adminAuth.revokeRefreshTokens(uid);
}

async function heartbeat(deps, auth, data) {
  const { db, resolveBrand, HttpsError, now } = deps;
  const rid = V.vRid(data && data.rid);
  if (!rid) throw new HttpsError('invalid-argument', 'bad rid');
  const a = await authorizeHandheld(db, auth, rid, { resolveBrand });
  if (!a.ok) throw new HttpsError(AUTH_CODE[a.code] || 'permission-denied', a.code);
  await db.ref(`restaurants/${rid}/handhelds/${a.uid}`).update({ last_seen: now() });
  return { ok: true };
}

// merchantMyLocations (advisor O-2; PLAN-portal-membership r3 §4.2) — the EXACT H1 array over the ONE "my locations": the
// PAIRING-ELIGIBLE locations (state member + device.pair capability) — retired locations never enter the picker. Ordered by
// brand then rid (today's order). member_of discovers, the forward grants authorize. Devices and customers are refused; a read
// failure is `unavailable`.
async function myLocations(deps, auth, _data) {
  const { db, HttpsError } = deps;
  if (!auth || !auth.uid) throw new HttpsError('unauthenticated', 'sign in');
  const t = auth.token || {};
  if (t.customer === true || t.handheld === true) throw new HttpsError('permission-denied', 'forbidden');
  const val = async (p) => (await db.ref(p).once('value')).val();
  const out = [];
  try {
    const locs = await M.myLocations({ db }, { uid: auth.uid, token: t });
    for (const l of locs) {
      if ((l.state !== 'member' && l.state !== 'staged') || !l.caps.includes('device.pair')) continue;   // O1b T1: a staged branch pairs before opening
      const name = await val(`restaurants/${l.rid}/identity/location_name`);
      const base = V.vPrepBase(await val(`restaurants/${l.rid}/identity/prep_default_min`));
      out.push({ rid: l.rid, brand_id: l.brand_id, location_name: typeof name === 'string' ? name : null, prep_default_min: base });
    }
  } catch (_) { throw new HttpsError('unavailable', 'locations unreadable'); }
  return out.sort((a, z) => (a.brand_id < z.brand_id ? -1 : a.brand_id > z.brand_id ? 1 : a.rid < z.rid ? -1 : a.rid > z.rid ? 1 : 0));
}

module.exports = { registryClosed, CLOSED_REGISTRY, revokeRow, pairDevice, revokeDevice, heartbeat, myLocations };
