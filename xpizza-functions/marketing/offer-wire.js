'use strict';
// PLAN-5f-marketing-price r0 (APPROVED 2026-11-14) §1.5 / §1.7 — the price path's marketing READS and the `dq` every site threads.
//   withOffer(...) returns the request's envío `dq` with the order's offer on it — `{ ...dq, ctx, offer }` — so the ONE object the quote,
//   both recorded-total sites (DW.withDelivery + offer-price foodBreakdown) and the gate (DW.gateExtra) already pass carries the offer
//   too. No offer ⇒ the SAME `dq` object (OFF / no candidate / a reward / a legacy form ⇒ byte-identical).
// Reads (rule 7):
//   · platform_config/marketing: per-instance cache ≤ 60 s (3a Q9, ruled); an unreadable config ⇒ OFF and NOT cached.
//   · marketing_brand/{brandId}/live/{rid} (3a's ONE brand root, c4538460a): ONE read; quotes cached per instance ≤ 60 s, placement reads
//     FRESH (Q6: a pause is honoured at once). The brand by marketing/brand-of (brand-model brandIdOf — the writer's own rule; cached
//     60 s, quotes and placements alike: a branch's brand does not move); no brand ⇒ no mirror read, no offer (fail closed).
//   · no usage / cap read (offers v1, owner 11-15: no caps; marketing/offer-usage.js is kept for v2, unreferenced).
//   · a card retry of an EXISTING order reuses the offer frozen on it (orders/{id}/offer, one point read, only when offers are on):
//     the order's economics are fixed at its first placement, never re-priced by a later mirror (promo §10 «frozen economics»).
// Scope (5f ruling, reported): offers apply to SHERPA APP orders only — the legacy order forms are frozen (rule 40) and show no offer.
// A failure anywhere ⇒ no offer (full price, logged with a code only); at placement the gate then answers offer_changed if the quote
// had one — never an order refused by a marketing outage, never a discount on a guess.
const CFG = require('./config');
const AC = require('./audience-core');
const AR = require('./audience-read');
const OP = require('./offer-price');
const P = require('../delivery/delivery-pricing');

const TTL_MS = 60000;
let cfgCache = null;                 // { at, v }
const liveCache = new Map();         // `${brandId}/live/${rid}` → { at, v }
const BO = require('./brand-of');
const fresh = (c, nowMs) => !!c && nowMs >= c.at && nowMs - c.at < TTL_MS;
const codeOf = (e) => (e && e.code != null ? String(e.code).slice(0, 40) : 'unknown');

async function configOf(db, nowMs) {
  if (fresh(cfgCache, nowMs)) return cfgCache.v;
  const v = await CFG.readMarketingConfig(db);
  if (v && !v.unavailable) cfgCache = { at: nowMs, v };
  return v;
}
async function mirrorOf(db, rid, nowMs, { cached }) {
  const brand = await BO.brandOf(db, rid, { nowMs, cached: true });
  if (!brand) return null;                                   // an unresolvable brand: no offer (never a guessed key)
  const key = `${brand}/live/${rid}`;
  const c = liveCache.get(key);
  if (cached && fresh(c, nowMs)) return c.v;
  const v = (await db.ref(`marketing_brand/${key}`).once('value')).val();
  liveCache.set(key, { at: nowMs, v });
  return v;
}

// The offer frozen on a stored order → a server offer ctx (the stored record is server-written; its shape is still checked).
function storedOfferOf(o) {
  if (!o || typeof o !== 'object' || o.funded_by !== 'restaurant' || typeof o.offer_id !== 'string' || !OP.TYPES_PRICED.includes(o.type) || typeof o.name !== 'string') return null;
  const ints = ['rev', 'discount_cents', 'waived_envio_cents'].every((k) => Number.isSafeInteger(o[k]) && o[k] >= 0);
  if (!ints || o.rev < 1 || o.discount_cents % 100 !== 0 || (o.discount_cents === 0 && o.waived_envio_cents === 0)) return null;
  // an audience offer was priced only for its own kind (offer-price savingOf): both present and equal, or both absent ('all' / pre-audience)
  const aud = 'audience' in o || 'audience_kind' in o;
  if (aud && !((o.audience === 'new' || o.audience === 'returning') && o.audience_kind === o.audience)) return null;
  if (o.type === 'nuevos' && o.audience !== 'new') return null;
  return OP.mintStored({ offer_id: o.offer_id, rev: o.rev, type: o.type, name: o.name, discount_cents: o.discount_cents, waived_envio_cents: o.waived_envio_cents, ...(aud ? { audience: o.audience, audience_kind: o.audience_kind } : {}) });
}

// the envío waiver on the request's ctx — or the ctx already waived (a grandfathered checkout's stored ctx) — or CANNOT (no waiver possible)
const CANNOT = Symbol('cannot');
function waivedCtx(ctx, offer) {
  if (!(offer.waived_envio_cents > 0)) return ctx;
  if (P.isServerDeliveryCtx(ctx) && ctx.delivery_discount_funder === 'restaurant' && ctx.promo_discount_cents === offer.waived_envio_cents) return ctx;
  const w = P.withDeliveryDiscount(ctx, offer.waived_envio_cents, 'restaurant');
  return w !== ctx ? w : CANNOT;
}

/* offer-audience (PLAN-5f-offer-audience r4.1 §3) — the placement's audience EVIDENCE, from the request's quote token (verified here, never
   believed raw): 'valid' = a fresh token that signed aud (its kind, selection, codes and customer); 'expired' = an expired SIGNED token that
   carried aud (quote-token expired_aud); 'bad' = a valid token whose aud is not a well-formed block; 'none' = anything else (no token /
   malformed / forged / aud-less) ⇒ kind none, today's paths. */
function placementAudOf(token, secret, nowMs) {
  if (typeof token !== 'string' || !token) return { state: 'none' };   // no usable key ⇒ the verifier answers key_unavailable ⇒ 'none' below (never 'valid': PLAN-quote-token-secret r3 §2.4)
  const v = require('../quote-token').verifyQuoteToken(token, secret, nowMs);
  if (v.ok) {
    if (!('aud' in v.payload)) return { state: 'none' };
    return AC.audShapeOk(v.payload.aud) ? { state: 'valid', aud: v.payload.aud, customer_id: v.payload.customer_id == null ? null : v.payload.customer_id } : { state: 'bad' };
  }
  return v.reason === 'expired' && 'expired_aud' in v ? { state: 'expired' } : { state: 'none' };
}
const OFFER_CHANGED = Object.freeze({ refusal: 'offer_changed', httpStatus: 409 });
const selOf = (o) => (o ? { offer_id: o.offer_id, rev: o.rev, discount_cents: o.discount_cents } : null);
const sameSel = (a, b) => (a === null || b === null ? a === b : a.offer_id === b.offer_id && a.rev === b.rev && a.discount_cents === b.discount_cents);
// is the rid's mirror audience-exposed (≥ 1 'new' / 'returning' entry — a nuevos is 'new')? Only then does a quote resolve anyone.
const exposedOf = (live) => !!live && typeof live === 'object' && Object.values(live).some((e) => e && (e.audience === 'new' || e.audience === 'returning'));

async function withOffer({ db, rid, items, tables, baseTotalL, dq, reward = null, app = false, orderId = null, nowMs = Date.now(), placement = false, log = console,
  audience = null, placementAud = null, placingUid = null }) {
  if (reward || !app) return dq;
  if (dq && dq.refusal) return dq;                       // a refused envío answers first, untouched
  // offer-audience: an EXPIRED token that signed aud never grants its discount and never falls into grace — refused (requote) whatever
  // the program's state now (it keys on the token); a valid token with a malformed aud likewise. Scope = FRESH placements: a replay of a
  // stored order and a grandfathered live checkout keep their economics (plan r4.1 §3) — so judged after those two below.
  const pa = placement && placementAud ? placementAud : { state: 'none' };
  const stale = pa.state === 'expired' || pa.state === 'bad';
  // v1 (owner 11-15; Codex REVISE #1 P1): a restaurant envío waiver is never honoured — a live card checkout grandfathered at a STORED one
  // is not resumed at its old total: refused offer_changed before any acquire (no reuse, nothing charged or refunded; the client re-quotes)
  if (dq && dq.grandfathered && dq.ctx && dq.ctx.delivery_discount_funder === 'restaurant') return { refusal: 'offer_changed', httpStatus: 409 };
  try {
    const cfg = await configOf(db, nowMs);
    if (!cfg || cfg.offers_enabled !== true) return stale && !(dq && dq.grandfathered) ? OFFER_CHANGED : dq;   // a LIVE checkout keeps its economics (Codex #103 #5): only a fresh placement is judged stale
    const ctx = dq && dq.ctx ? dq.ctx : null;
    let offer = null;
    if (placement && orderId) offer = storedOfferOf((await require('../lib/rtdb-gate').afterGets(db.ref(`orders/${orderId}/offer`), (r) => r.once('value'))).val());
    if (offer) { const c0 = waivedCtx(ctx, offer); return c0 === CANNOT ? dq : { ...(dq || {}), ctx: c0, offer }; }   // a replay keeps its frozen economics (no audience re-check)
    if (dq && dq.grandfathered) return dq;               // a live issued checkout priced with no offer stays without one
    if (stale) return OFFER_CHANGED;
    const live = await mirrorOf(db, rid, nowMs, { cached: !placement });
    // offer-audience: the customer's KIND — at the quote resolved (only when the program is ON and the mirror is audience-exposed: else +0);
    // at placement the SIGNED kind (never re-classified), bound to the placing customer
    let kind = 'none'; let aud = null; let audUid = null;
    if (!placement && audience && CFG.audienceEnabled(cfg) && exposedOf(live)) {
      const uid = await audience.member();
      const r = uid ? await AR.resolveAudience(db, { uid, rid, key: audience.key(), nowMs, log }) : { kind: 'none', ids: null };
      kind = r.kind; aud = { kind, sel: null, ids: kind === 'none' ? null : r.ids }; audUid = uid || null;   // the verified member whatever the kind: their own placement binds
    }
    if (pa.state === 'valid') {
      if (pa.customer_id !== (placingUid || null)) return OFFER_CHANGED;   // r4 P1: the signed customer must be the placing one (A → B, member → guest)
      kind = pa.aud.kind;
    }
    offer = OP.offerFor({ cfg, live, nowMs, items, rid, tables, baseTotalL, deliveryContext: ctx, reward, kind });   // offers v1: no caps, no usage read
    let c = ctx;
    if (offer) { c = waivedCtx(ctx, offer); if (c === CANNOT) offer = null; }   // never half an offer
    if (pa.state === 'valid' && !sameSel(selOf(offer), pa.aud.sel)) return OFFER_CHANGED;   // a replaced / larger / appearing / vanished offer: requote, even when lower
    const audFields = aud ? { aud: { ...aud, sel: selOf(offer) }, aud_uid: audUid } : pa.state === 'valid' && pa.aud.ids ? { audience_ids: pa.aud.ids } : {};
    if (!offer) {
      // a QUOTE with no offer may name the next one (capp Slice A, advisor 11-14): only its minimum unmet
      if (placement || !dq || typeof dq !== 'object') return Object.keys(audFields).length ? { ...(dq || {}), ...audFields } : dq;
      const n = OP.nextOfferFor({ cfg, live: await mirrorOf(db, rid, nowMs, { cached: true }), nowMs, items, rid, tables, baseTotalL, deliveryContext: ctx, reward, kind });
      return n || Object.keys(audFields).length ? { ...dq, ...(n ? { offer_next: n.shown } : {}), ...audFields } : dq;
    }
    return { ...(dq || {}), ctx: c, offer, ...audFields };
  } catch (e) {
    try { log.warn('marketing_offer_unavailable', JSON.stringify({ rid, code: codeOf(e) })); } catch (_) {}
    return dq;
  }
}

const offerOf = (dq) => (dq && OP.isServerOfferCtx(dq.offer) ? dq.offer : null);
const _resetCaches = () => { cfgCache = null; liveCache.clear(); BO._reset(); };   // tests only

module.exports = { withOffer, offerOf, storedOfferOf, placementAudOf, TTL_MS, _resetCaches };
