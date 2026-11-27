'use strict';
// §P the owner-checked private read (PLAN-capp-v6-gaps-r4 §P; V-6 PIN + V-7 driver contact). ONE endpoint, getOrderPrivate (GET,
// no-store): { pin?, driver?: { phone, name, epoch } } for ONE order, to its OWNER only — never on order_tracking (public) and never on
// orders/ (driver-readable).
//   owner   a member: x-firebase-id-token (member-auth: verified customer, not tombstoned) AND orders/{oid}.customer_uid === uid;
//           a guest: x-capp-order-key — order_guest_keys/{sha256(key)} = { order_id, phone_hash, exp } for THIS order, unexpired, the order
//           still unclaimed (customer_uid null). The public tracking_token authorizes nothing.
//   pin     from placement until terminal (delivery-pin ensurePin: the stored record; a lost issue is recovered from the snapshot)
//   driver  only while the order is between assigned and terminal, from the CURRENT delivery task owner, only if that driver's
//           drivers/{uid}/contact_consent === true; returned WITH the tracker's mx.epoch (the client binds the phone to it)
// Every refusal is ONE 404 (no oracle). Logs carry codes only. deps = { verifyIdToken, getDatabase, now? }
const crypto = require('crypto');
const DP = require('./delivery-pin');
const MA = require('./member-auth');
const FINAL = require('./sweep-pending').HEAL_TERMINAL_STATUSES;

const GUEST_KEY_TTL_MS = 24 * 60 * 60 * 1000;   // a hard cap from PLACEMENT, never extended by recovery
const OID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KEY_RE = /^[0-9a-f]{64}$/;
const keyHash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');

// minted at placement for a capp guest order (returned ONCE); the server keeps only the hash
async function mintGuestKey(db, { orderId, phoneHash, placedAt }) {
  const key = crypto.randomBytes(32).toString('hex');
  await db.ref(`order_guest_keys/${keyHash(key)}`).set({ order_id: orderId, phone_hash: phoneHash, exp: placedAt + GUEST_KEY_TTL_MS });
  return key;
}
// terminal / a member claim / a recovery re-mint: every key of the order goes (by the server-only order_id index)
async function revokeGuestKeys(db, orderId) {
  const rows = (await db.ref('order_guest_keys').orderByChild('order_id').equalTo(orderId).once('value')).val() || {};
  await Promise.all(Object.keys(rows).map((h) => db.ref(`order_guest_keys/${h}`).remove()));
  return Object.keys(rows).length;
}

async function ownerOf(db, req, orderId, order, { verifyIdToken, now }) {
  const tok = req.get('x-firebase-id-token');
  if (tok) {
    const a = await MA.memberUidOf(db, tok, verifyIdToken);
    return !!a.uid && order.customer_uid === a.uid;
  }
  const key = req.get('x-capp-order-key');
  if (typeof key !== 'string' || !KEY_RE.test(key)) return false;
  const rec = (await db.ref(`order_guest_keys/${keyHash(key)}`).once('value')).val();
  return !!rec && rec.order_id === orderId && typeof rec.exp === 'number' && now < rec.exp && order.customer_uid == null;
}

// V-7 (#436 P1-4): the phone of the CURRENT delivery task owner, only with that driver's consent, and only when the tracker agrees on who
// the owner is (mx.owner_tag = tagOf(that uid)); the assignment is re-read AFTER the reads — a reassignment in between ⇒ no phone (never
// A's phone with B's epoch)
async function driverOf(db, orderId, order) {
  if (!['accepted', 'preparing', 'ready', 'out_for_delivery'].includes(order.status) || typeof order.tracking_token !== 'string') return null;
  const taskOwner = async () => { const t = (await db.ref(`tasks/${orderId}_delivery`).once('value')).val(); return t && typeof t.assigned_driver_id === 'string' && (t.status === 'accepted' || t.status === 'in_progress') ? t.assigned_driver_id : null; };
  const uid = await taskOwner();
  if (!uid) return null;
  const [consent, contact, mx] = await Promise.all([
    db.ref(`drivers/${uid}/contact_consent`).once('value').then((s) => s.val()),
    require('./driver-contact').driverContact(db, uid),
    db.ref(`order_tracking/${order.tracking_token}/mx`).once('value').then((s) => s.val()),
  ]);
  if (consent !== true || !contact || !mx || typeof mx.epoch !== 'number') return null;
  if (mx.owner_tag !== require('./tracking/tag').tagOf(process.env.MAKE_SECRET, uid)) return null;   // the tracker and the task disagree
  if ((await taskOwner()) !== uid) return null;                                                     // reassigned while we read
  return { phone: contact.phone, name: contact.name, epoch: mx.epoch };
}

function makeOrderPrivate(deps) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const NOT_FOUND = { ok: false, reason: 'not_found' };
  async function getOrderPrivate(req, res) {
    res.set('Cache-Control', 'no-store');
    try {
      if (req.method !== 'GET') return res.status(405).json({ ok: false });
      const oid = req.query && req.query.order_id;
      if (typeof oid !== 'string' || !OID_RE.test(oid)) return res.status(404).json(NOT_FOUND);
      const db = deps.getDatabase(); const t = now();
      const order = (await db.ref(`orders/${oid}`).once('value')).val();
      if (!order || FINAL.has(order.status) || !(await ownerOf(db, req, oid, order, { verifyIdToken: deps.verifyIdToken, now: t }))) { console.log('getOrderPrivate: 404'); return res.status(404).json(NOT_FOUND); }
      const [pinRec, driver] = await Promise.all([DP.ensurePin(db, oid, t), driverOf(db, oid, order)]);
      const out = { ok: true };
      if (pinRec && typeof pinRec.pin === 'string') out.pin = pinRec.pin;
      if (driver) out.driver = driver;
      return res.status(200).json(out);
    } catch (e) { console.error('getOrderPrivate: failed', e && e.code ? e.code : 'error'); return res.status(500).json({ ok: false }); }
  }
  return { getOrderPrivate };
}
// the PLACEMENT response's private fields (advisor 11-27: mirroring signup_grant; additive, only when applicable): { pin? } for a capp
// delivery PIN order (issued here if the placement path has not — the SDK finish), { order_key? } for a capp GUEST order, minted ONLY when
// the order has no key yet (returned ONCE: a lost first response recovers through recoverOrderAccess's re-mint). Every other order: {}
// with ZERO reads. Never throws (a failure leaves the fields out; the PIN is still recovered at read time).
async function placementFields(db, { orderId, record, mode, guest = null, now }) {
  const out = {};
  try {
    const snap = require('./ledger/alloc-snapshot').snapshotOf(record, mode);
    const cappDelivery = !!snap && !!snap.evidence && snap.evidence.client_deployment === DP.CAPP_DEPLOYMENT && snap.order_type === 'delivery';
    if (!cappDelivery && !(guest && typeof guest.phone_hash === 'string')) return out;   // every other order: ZERO reads
    // #436 P1-2: nothing private on a terminal / ever-cancelled / absent order (an SDK outcome:expired, a cancel racing the finish)
    const ord = (await require('./lib/rtdb-gate').afterGets(db.ref(`orders/${orderId}`), (r) => r.once('value'))).val();
    if (!ord || FINAL.has(ord.status) || ord.cancelled_at != null) return out;
    if (cappDelivery) {
      const d = await DP.decideOnce(db, orderId, snap, (await DP.readPinConfig(db)).cfg, now);
      const rec = d && d.required ? await DP.issuePinIfAbsent(db, orderId, { owner_uid: record && typeof record.customer_uid === 'string' ? record.customer_uid : null, now }) : null;
      if (rec && typeof rec.pin === 'string') out.pin = rec.pin;   // null when the post-check found the order terminal
    }
    if (guest && typeof guest.phone_hash === 'string') {
      const has = (await db.ref('order_guest_keys').orderByChild('order_id').equalTo(orderId).limitToFirst(1).once('value')).exists();
      if (!has) out.order_key = await mintGuestKey(db, { orderId, phoneHash: guest.phone_hash, placedAt: record && typeof record.created_at === 'number' ? record.created_at : now });
    }
  } catch (e) { try { console.error('placementFields: failed', e && e.code ? e.code : 'error'); } catch (_) { /* never blocks */ } }
  return out;
}
// #436 P2-7: every response carrying a private field (pin / order_key) is no-store — set at the response boundary, only when present
function noStore(res, fields) { if (fields && Object.keys(fields).length && res && typeof res.set === 'function') res.set('Cache-Control', 'no-store'); return fields; }
module.exports = { noStore, placementFields, GUEST_KEY_TTL_MS, keyHash, mintGuestKey, revokeGuestKeys, makeOrderPrivate };
