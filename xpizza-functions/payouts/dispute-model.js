'use strict';
// PAYOUTS S10 (PLAN-payouts-s10-FINAL §2.1, §2.2; Appendix B 4) — the dispute MODEL: the pieces both the merchant Pagos reads
// (payouts/pagos-core.js: the `charge` field + `review_bound`) and the disputes core (payouts/dispute-core.js) use. ONE source of:
//   · the dispute id (flat, deterministic: sha256('dispute:v1:' + payee + ':' + charge_id));
//   · the charge's MONEY conditions over a VERIFIED bundle (family reversal, rp(delta) < 0, the order attributed to an admitted rid);
//   · the 14-day window;
//   · the DELIVERY-EVIDENCE predicate (the ONE §2.1 table, used by openDispute AND review_bound — Appendix B 4: never a second predicate).
// No requires of pagos-core (it requires this module).
const crypto = require('crypto');
const SC = require('../ledger/seal-core');

const ROOT = 'disputes';
const UPLOADS = 'dispute_uploads';
const DAY = 24 * 3600 * 1000;
const WINDOW_MS = 14 * DAY;                          // §2.1: acceptance ≤ chain[W].committed_at + 14 d (inclusive)
const FULFILLED = new Set(['delivered', 'completed']);
const CHARGE_RE = /^[0-9a-f]{32}$/;                  // a journal id (projector idOf: sha256 hex, 32)
const DISPUTE_RE = /^[0-9a-f]{64}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

const disputeIdOf = (payee, chargeId) => crypto.createHash('sha256').update(`dispute:v1:${payee}:${chargeId}`).digest('hex');

// the charge `chargeId` of a VERIFIED bundle under the admitted rids ⇒ { charge_id, order_id, rid, amount_cents } | null
//   amount = −delta.food (a reversal is a SALE family: its restaurant side IS the food, seal-core SALE_FAMILIES) — never the live order
function chargeOf(b, chargeId, rids) {
  if (typeof chargeId !== 'string' || !CHARGE_RE.test(chargeId)) return null;
  const apps = isObj(b) && isObj(b.applications) ? b.applications : {};
  if (!Object.prototype.hasOwnProperty.call(apps, chargeId)) return null;
  const a = apps[chargeId];
  if (!isObj(a) || a.family !== 'reversal' || !isObj(a.delta)) return null;
  if (!(SC.rpOf(a.delta) < 0)) return null;
  if (typeof a.order_id !== 'string' || !a.order_id || typeof a.rid !== 'string' || !rids.has(a.rid)) return null;
  const food = a.delta.food;
  if (!Number.isSafeInteger(food) || food >= 0) return null;
  return { charge_id: chargeId, order_id: a.order_id, rid: a.rid, amount_cents: -food };
}

// the window's last instant (inclusive) from the chain entry, or null when the entry carries no commit time (never guessed)
const disputableUntil = (entry) => (isObj(entry) && Number.isSafeInteger(entry.committed_at) ? entry.committed_at + WINDOW_MS : null);

// THE §2.1 table: { stamp, status } ⇒ 'ok' | 'review'. Present stamp + delivered/completed ⇒ ok; anything else ⇒ review. Never a refusal.
function eligibilityOf({ stamp, status }) {
  return typeof stamp === 'string' && stamp !== '' && FULFILLED.has(status) ? 'ok' : 'review';
}
// the ONE delivery-evidence read: two leaves (the locked stamp + the live status), never the order node
async function readDeliveryEvidence(db, orderId) {
  const [s, st] = await Promise.all([db.ref(`orders/${orderId}/delivered_by_uid`).once('value'), db.ref(`orders/${orderId}/status`).once('value')]);
  return { stamp: s.val(), status: st.val() };
}

module.exports = { ROOT, UPLOADS, DAY, WINDOW_MS, CHARGE_RE, DISPUTE_RE, disputeIdOf, chargeOf, disputableUntil, eligibilityOf, readDeliveryEvidence };
