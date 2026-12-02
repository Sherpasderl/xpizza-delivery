'use strict';
// THE driver contact resolver (#436 P2-6): a driver's phone + name for a customer-facing read (§P V-7). Sources, in order:
//   1. the APPROVED onboarding profile — driver_accounts/{uid}/profile { name, phone } (submitDriverProfile writes it; approveDriver keeps
//      it; only once onboarding_state is 'active');
//   2. the established legacy record — drivers/{uid} { name, phone } (the dispatcher-maintained driver node; grandfathered accounts carry
//      no profile).
// Never the invitation's top-level fields (driver_accounts/{uid}.phone / .name are what the INVITE typed, not what the driver submitted).
const str = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null);
async function driverContact(db, uid) {
  const [acct, drv] = await Promise.all([db.ref(`driver_accounts/${uid}`).once('value').then((s) => s.val()), db.ref(`drivers/${uid}`).once('value').then((s) => s.val())]);
  const prof = acct && acct.onboarding_state === 'active' && acct.profile && typeof acct.profile === 'object' ? acct.profile : null;
  const phone = (prof && str(prof.phone)) || (drv && str(drv.phone)) || null;
  const name = (prof && str(prof.name)) || (drv && str(drv.name)) || null;
  return phone ? { phone, name } : null;
}
module.exports = { driverContact };
