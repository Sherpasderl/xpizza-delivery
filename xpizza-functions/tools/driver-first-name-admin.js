'use strict';
// PLAN-3a-capp-member-reads (5) R2.9 #12 — the core of the OWNER's rider first-name backfill (tools/driver-first-name.js). Pure over an
// injected RTDB handle and output sinks, so it is unit-testable; the CLI adds only the project guard, the admin client and the file read.
//   INPUT: a JSON FILE the owner creates — { "<driver uid>": "<first name>", … } — NEVER argv (no names or uids in the shell history or
//   the process list).
//   OUTPUT: COUNTS ONLY — planned / unchanged / conflicts / invalid (and written / verified on --apply). An entry needing attention is
//   named by its 1-based POSITION in the file, never by uid or name.
//   ABSENT-FILL ONLY: a driver whose driver_accounts/<uid>/first_name is absent gets the normalized name; an EQUAL value is unchanged; a
//   DIFFERENT existing value is a CONFLICT (preserved; exit 1 — setDriverFirstName is the deliberate way to replace one). A uid with no
//   driver_accounts record, a malformed uid or a name the ONE rule (driver-first-name.normFirstName) refuses is INVALID (exit 1).
//   --apply writes each planned path by a create-only transaction (a value that appeared since the plan is a conflict, never overwritten)
//   and reads it back.
const { normFirstName } = require('../driver-first-name');

const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// → { exit, planned:[{uid, name}], counts, attention:[positions] } — reads each driver_accounts record once
async function planFirstNames(rtdb, entries) {
  const counts = { planned: 0, unchanged: 0, conflicts: 0, invalid: 0 }; const planned = []; const attention = [];
  for (let i = 0; i < entries.length; i++) {
    const [uid, raw] = entries[i]; const pos = i + 1;
    const name = normFirstName(raw);
    if (typeof uid !== 'string' || !UID_RE.test(uid) || !name) { counts.invalid += 1; attention.push({ pos, why: 'invalid' }); continue; }
    const rec = (await rtdb.ref(`driver_accounts/${uid}`).once('value')).val();
    if (!rec || typeof rec !== 'object') { counts.invalid += 1; attention.push({ pos, why: 'no driver_accounts record' }); continue; }
    const cur = rec.first_name;
    if (cur === undefined || cur === null) { counts.planned += 1; planned.push({ uid, name }); }
    else if (cur === name) counts.unchanged += 1;
    else { counts.conflicts += 1; attention.push({ pos, why: 'conflict (a different name is stored — preserved)' }); }
  }
  return { planned, counts, attention, exit: counts.conflicts || counts.invalid ? 1 : 0 };
}

// create-only writes + read-back → { written, verified, conflicts }
async function applyFirstNames(rtdb, planned) {
  let written = 0, verified = 0, conflicts = 0;
  for (const { uid, name } of planned) {
    const tx = await rtdb.ref(`driver_accounts/${uid}/first_name`).transaction((cur) => (cur === null || cur === undefined ? name : undefined));
    if (!(tx && tx.committed)) { conflicts += 1; continue; }
    written += 1;
    if ((await rtdb.ref(`driver_accounts/${uid}/first_name`).once('value')).val() === name) verified += 1;
  }
  return { written, verified, conflicts };
}

// the whole run → the exit code; out / err receive count lines only
async function runFirstNames({ rtdb, inputText, apply, project, out, err }) {
  let obj;
  try { obj = JSON.parse(inputText); } catch (_) { err('driver-first-name: REFUSED — the input file is not JSON'); return 2; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { err('driver-first-name: REFUSED — the input must be an object { "<uid>": "<first name>" }'); return 2; }
  const entries = Object.entries(obj);
  const plan = await planFirstNames(rtdb, entries);
  const c = plan.counts;
  out(`driver-first-name ${apply ? 'APPLY' : 'DRY RUN'} — project ${project}: entries ${entries.length} · planned ${c.planned} · unchanged ${c.unchanged} · conflicts ${c.conflicts} · invalid ${c.invalid}`);
  for (const a of plan.attention) err(`  entry #${a.pos}: ${a.why}`);
  if (plan.exit) { err('driver-first-name: nothing written — fix the entries above (by position) and re-run'); return plan.exit; }
  if (!apply) { out('(dry run — nothing written; add --apply)'); return 0; }
  const r = await applyFirstNames(rtdb, plan.planned);
  out(`driver-first-name: written ${r.written} · verified ${r.verified}${r.conflicts ? ` · conflicts ${r.conflicts} (appeared since the plan — preserved)` : ''}`);
  return r.conflicts || r.verified !== r.written ? 1 : 0;
}

module.exports = { planFirstNames, applyFirstNames, runFirstNames, UID_RE };
