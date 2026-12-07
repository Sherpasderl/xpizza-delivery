'use strict';
// PAYOUTS S10 (PLAN-payouts-s10-FINAL §6, release step) — the owner's READ-ONLY count before S10 goes live: the Sherpa admins
// (platform_admins/{uid} === true) who can decide a dispute, i.e. pass the SAME independence predicate decideDispute enforces
// (payouts/dispute-core.js independentOf: NO driver_accounts/{uid} and NO drivers/{uid}; a failed read counts as NOT independent).
// Counts only — never a uid, an email or a name. It must be ≥ 1; 0 is an OWNER decision before launch, never a code change.
// Gate order (as every owner payout CLI): the explicit --project (tools/require-project.js) FIRST in the CLI shell, then the arguments
// (pure), then the VERIFIED owner (tools/payout-owner-gate.js), and only then a client. Dry by nature: it writes nothing.
const { payoutOwner } = require('./payout-owner-gate');
const { independentOf } = require('../payouts/dispute-core');

const KNOWN = new Set(['--project']);
function parseArgs(argv) {
  const a = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < a.length; i++) {
    if (!KNOWN.has(a[i])) return { error: 'unknown_argument' };
    if (a[i] === '--project') { if (typeof a[i + 1] !== 'string' || !a[i + 1] || a[i + 1].startsWith('--')) return { error: 'bad_project' }; i += 1; }
  }
  return {};
}

// ⇒ exit code. out / err print codes and counts only
async function runCountCli({ argv, resolvePrincipalInfo, getDb, owners = undefined, out = console.log, err = console.error }) {
  const req = parseArgs(argv);
  if (req.error) { err(`dispute-admin-count: REFUSED — ${req.error}`); return 2; }
  const gate = payoutOwner(await resolvePrincipalInfo(), owners);
  if (gate.refusal) { err(`dispute-admin-count: REFUSED — ${gate.refusal}`); return 2; }
  const db = getDb();
  let admins;
  try { admins = (await db.ref('platform_admins').once('value')).val(); } catch (_) { err('dispute-admin-count: FAILED — unavailable'); return 1; }
  const uids = Object.entries(admins && typeof admins === 'object' ? admins : {}).filter(([, v]) => v === true).map(([k]) => k);
  let independent = 0;
  for (const uid of uids) if (await independentOf(db, uid)) independent += 1;
  out(`dispute-admin-count — platform admins ${uids.length} · able to decide disputes (no driver record) ${independent}`);
  if (independent < 1) { err('dispute-admin-count: NO_INDEPENDENT_ADMIN — an owner decision is needed before S10 goes live'); return 1; }
  return 0;
}

module.exports = { parseArgs, runCountCli };
