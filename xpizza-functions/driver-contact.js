'use strict';
// THE driver contact resolver (#436 P2-6): a driver's phone + name for a customer-facing read (§P V-7). Sources, in order:
//   1. the APPROVED onboarding profile — driver_accounts/{uid}/profile { name, phone } (submitDriverProfile writes it; approveDriver keeps
//      it; only once onboarding_state is 'active');
//   2. the established legacy record — drivers/{uid} { name, phone } (the dispatcher-maintained driver node; grandfathered accounts carry
//      no profile).
// The phone leaves in E.164 (advisor 2026-11-30, V-7 call / WhatsApp): the chosen source's phone through phone/e164.js toE164. One that
// cannot be normalized without guessing a country ⇒ NO contact (the client shows none) — never a guess, and never the OTHER source's
// phone in its place (the source order above decides whose number it is; normalization only decides whether it can be dialled).
// Never the invitation's top-level fields (driver_accounts/{uid}.phone / .name are what the INVITE typed, not what the driver submitted).
const { toE164 } = require('./phone/e164');
const str = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
// PURE: which record a driver's contact comes from, and the phone AS STORED — { source: 'profile' | 'legacy' | null, phone, name }.
// The one source rule; tools/driver-phone-census-core.js counts with it, so the census and the read can never disagree.
function contactSource(acct, drv) {
  const prof = acct && acct.onboarding_state === 'active' && acct.profile && typeof acct.profile === 'object' ? acct.profile : null;
  const fromProfile = prof && str(prof.phone); const fromLegacy = drv && typeof drv === 'object' && str(drv.phone);
  const name = (prof && str(prof.name)) || (drv && typeof drv === 'object' && str(drv.name)) || null;
  return { source: fromProfile ? 'profile' : fromLegacy ? 'legacy' : null, phone: fromProfile || fromLegacy || null, name };
}
async function driverContact(db, uid) {
  const [acct, drv] = await Promise.all([db.ref(`driver_accounts/${uid}`).once('value').then((s) => s.val()), db.ref(`drivers/${uid}`).once('value').then((s) => s.val())]);
  const c = contactSource(acct, drv);
  const phone = toE164(c.phone);
  return phone ? { phone, name: c.name } : null;
}
module.exports = { driverContact, contactSource };
