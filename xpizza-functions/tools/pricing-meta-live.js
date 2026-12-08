#!/usr/bin/env node
'use strict';
// B5 (PLAN-5f-B5-pricing-keying r5 §2, r6 §1, r7 A1) — the activation gate's node, platform_config/pricing_meta.
// OWNER-RUN. Reads by default; writes only with --apply. Prints PRESENCE and COUNTS only — never a value, an id or a time.
//
//   node tools/pricing-meta-live.js --project xpizza-delivery --status              live? floor stamped? (read-only)
//   node tools/pricing-meta-live.js --project xpizza-delivery --open-activations    RELEASE GATE before deploying the revision
//                                                                                   that admits: how many activation operations
//                                                                                   are open (must be 0) (read-only)
//   node tools/pricing-meta-live.js --project xpizza-delivery --set [--apply]       allow activations (after the migration)
//   node tools/pricing-meta-live.js --project xpizza-delivery --revoke [--apply]    FIRST step of any rollback below this revision
//
// --revoke is ONE transaction on the node (branches/pricing-admit.js): the database orders it against every admission. Its own
// result answers the rollback question at that instant:
//   floor stamped  ⇒ an activation was admitted — the rollback is REFUSED, permanently (exit 3);
//   no floor       ⇒ no activation was or can now be admitted — wait one operation lease as margin, run --status again, and
//                    only then roll back.
// Without --apply, --set and --revoke write NOTHING and say what they would do.
// Exit: 0 = done / the gate passes · 3 = the gate does not pass (open activations; a stamped floor on --revoke) · 2 = bad arguments.
const PA = require('../branches/pricing-admit');

const ACTIVATION_KINDS = new Set(['activate', 'activate_brand']);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const yn = (b) => (b ? 'yes' : 'no');

// PURE over a database handle. ⇒ { ok, action, live, floor, written, [open], pass }
async function run({ db, action, apply = false }) {
  if (!['status', 'open-activations', 'set', 'revoke'].includes(action)) return { ok: false, refused: 'bad_arguments', detail: 'one of --status | --open-activations | --set | --revoke' };
  if (action === 'open-activations') {
    const ops = (await db.ref('brand_ops').once('value')).val();
    const open = Object.values(isObj(ops) ? ops : {}).filter((o) => isObj(o) && ACTIVATION_KINDS.has(o.kind)).length;
    return { ok: true, action, open, written: false, pass: open === 0 };
  }
  if (action === 'status' || !apply) { const s = await PA.read(db); return { ok: true, action, ...s, written: false, dryRun: action !== 'status', pass: true }; }
  const s = action === 'set' ? await PA.setLive(db) : await PA.revoke(db);
  return { ok: true, action, ...s, written: true, pass: action === 'set' ? s.live === true : (s.live === false && s.floor === false) };
}

function describe(r) {
  if (r.action === 'open-activations') return `pricing-meta-live: ${r.open} activation operation(s) open — the gate ${r.pass ? 'PASSES' : 'DOES NOT PASS (finish or resume them first)'}`;
  const state = `live ${yn(r.live)} · floor ${r.floor ? 'STAMPED' : 'absent'}`;
  if (r.action === 'status') return `pricing-meta-live: ${state}`;
  if (r.dryRun) return `pricing-meta-live: DRY RUN — would ${r.action === 'set' ? 'set live' : 'revoke live'}; now: ${state}. Nothing was written. Re-run with --apply.`;
  if (r.action === 'set') return `pricing-meta-live: set — ${state}`;
  return `pricing-meta-live: revoked — ${state}. ${r.floor ? 'An activation was admitted: a rollback below this revision is REFUSED, permanently.' : 'No activation was admitted. Wait one operation lease, run --status again, then the rollback may proceed.'}`;
}

module.exports = { run, describe, ACTIVATION_KINDS };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const action = ['status', 'open-activations', 'set', 'revoke'].filter((a) => argv.includes(`--${a}`));
  const { requireProject } = require('./require-project');
  const PROJECT_ID = requireProject({ requireFlag: true });
  if (action.length !== 1) { console.error('pricing-meta-live: REFUSED — bad_arguments: exactly one of --status | --open-activations | --set | --revoke'); process.exit(2); }
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  run({ db: admin.database(), action: action[0], apply: argv.includes('--apply') })
    .then((r) => { console.log(describe(r)); process.exit(r.pass ? 0 : 3); })
    .catch((e) => { console.error(`pricing-meta-live: FAILED — ${String((e && e.code) || (e && e.message) || 'error').split(':')[0].slice(0, 60)}`); process.exit(1); });
}
