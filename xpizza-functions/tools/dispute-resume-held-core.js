'use strict';
// PAYOUTS S10 (advisor ruling 12-05, Q3) — the OWNER's resume of HELD dispute inits (a completion that failed twice: init_held_since, one
// alert dispute_init_held_{id} naming this CLI). DRY RUN by default: lists how many are held (and a short id prefix each — a dispute id is a
// hash, never PII). --apply resumes each through the SAME completion path the open and the repair use (payouts/dispute-core.js finishOpen:
// bind/reconcile the photo, then the guarded completion transaction) — no second path. A row already completed is 'not_needed': a second
// --apply is a no-op. The verified owner is recorded on the resumed row (init_resumed { by, at }).
// Gate order (as every owner payout CLI): the explicit --project FIRST in the CLI shell, then the arguments (pure), then the VERIFIED
// owner (tools/payout-owner-gate.js), and only then a client. Output is codes and counts only.
const { payoutOwner } = require('./payout-owner-gate');
const DC = require('../payouts/dispute-core');
const DM = require('../payouts/dispute-model');

const PAGE = 25;
const KNOWN = new Set(['--project', '--apply']);
function parseArgs(argv) {
  const a = Array.isArray(argv) ? argv : [];
  let apply = false;
  for (let i = 0; i < a.length; i++) {
    if (!KNOWN.has(a[i])) return { error: 'unknown_argument' };
    if (a[i] === '--apply') { if (apply) return { error: 'duplicate_argument' }; apply = true; }
    if (a[i] === '--project') { if (typeof a[i + 1] !== 'string' || !a[i + 1] || a[i + 1].startsWith('--')) return { error: 'bad_project' }; i += 1; }
  }
  return { apply };
}

// ⇒ exit code. getDb() / getStore() / getClock(db) are called ONLY after the gate
async function runResumeCli({ argv, resolvePrincipalInfo, getDb, getStore, getClock, owners = undefined, out = console.log, err = console.error }) {
  const req = parseArgs(argv);
  if (req.error) { err(`dispute-resume-held: REFUSED — ${req.error}`); return 2; }
  const gate = payoutOwner(await resolvePrincipalInfo(), owners);
  if (gate.refusal) { err(`dispute-resume-held: REFUSED — ${gate.refusal}`); return 2; }
  const db = getDb();
  let held;
  try { held = (await db.ref(DM.ROOT).orderByChild('init_held_since').startAt(1).limitToFirst(PAGE).once('value')).val(); } catch (_) { err('dispute-resume-held: FAILED — unavailable'); return 1; }
  const ids = Object.keys(held && typeof held === 'object' ? held : {}).sort();
  out(`dispute-resume-held — held ${ids.length}${ids.length === PAGE ? '+ (first page)' : ''}${ids.length ? `: ${ids.map((x) => x.slice(0, 8)).join(' ')}` : ''}`);
  if (!req.apply) { out('dispute-resume-held: DRY RUN — nothing changed (re-run with --apply)'); return 0; }
  const deps = { db, store: getStore(), clock: await getClock(db), resumedBy: gate.actor };
  const tally = { completed: 0, not_needed: 0, failed: 0 };
  for (const id of ids) {
    try { const r = await DC.finishOpen(deps, id); tally[r === 'completed' ? 'completed' : 'not_needed'] += 1; } catch (_) { tally.failed += 1; }
  }
  out(`dispute-resume-held: APPLIED — completed ${tally.completed} · not needed ${tally.not_needed} · failed ${tally.failed}`);
  return tally.failed ? 1 : 0;
}

module.exports = { parseArgs, runResumeCli, PAGE };
