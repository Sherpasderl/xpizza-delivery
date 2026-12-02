'use strict';
// V-7 driver phone census — the PURE core of tools/driver-phone-census.js (owner-run, read-only). For every driver uid (the union of
// driver_accounts and drivers) it takes the contact source the customer read uses (driver-contact.js contactSource — the SAME rule)
// and classes the STORED phone by the platform's wire-contract classes (tools/phone-census-core.js classify). COUNTS ONLY: the
// output never carries a phone, its digits, a name or a uid.
//   aggregate({ accounts, drivers }) → { drivers_total, no_phone, by_source: { profile | legacy: { with_phone, normalize, dont, classes } }, totals }
//     normalize = phone/e164.js toE164 succeeds (what the customer app will be given); dont = stored but served as NO contact.
//     classes['accept:bare8'] = the 8-digit numbers with no country code (the owner's decision A / B / C is about these).
//   parseArgs(argv) → { ok } | { ok: false, error }   (--project is require-project's; anything else is refused)
const { contactSource } = require('../driver-contact');
const { toE164 } = require('../phone/e164');
const { classify } = require('./phone-census-core');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function aggregate({ accounts, drivers }) {
  const A = isObj(accounts) ? accounts : {}; const D = isObj(drivers) ? drivers : {};
  const blank = () => ({ with_phone: 0, normalize: 0, dont: 0, classes: {} });
  const by = { profile: blank(), legacy: blank() }; let noPhone = 0;
  const uids = new Set([...Object.keys(A), ...Object.keys(D)]);
  for (const uid of uids) {
    const c = contactSource(isObj(A[uid]) ? A[uid] : null, isObj(D[uid]) ? D[uid] : null);
    if (!c.source) { noPhone++; continue; }
    const b = by[c.source]; b.with_phone++;
    if (toE164(c.phone)) b.normalize++; else b.dont++;
    const k = classify(c.phone); b.classes[k] = (b.classes[k] || 0) + 1;
  }
  const sum = (k) => by.profile[k] + by.legacy[k];
  return { drivers_total: uids.size, no_phone: noPhone, by_source: by, totals: { with_phone: sum('with_phone'), normalize: sum('normalize'), dont: sum('dont') } };
}

function parseArgs(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project') { i++; continue; }
    if (a.startsWith('--project=')) continue;
    return { ok: false, error: 'unknown argument (only --project <id> is accepted)' };   // FIXED text: what was typed is never repeated (it may be a phone)
  }
  return { ok: true };
}

module.exports = { aggregate, parseArgs };
