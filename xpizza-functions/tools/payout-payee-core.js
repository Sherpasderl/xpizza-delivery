'use strict';
// PAYOUTS S2 — the core of the owner's payee CLI (tools/payout-payee.js is only its project guard + real dependencies). Two commands, both
// APPEND-ONLY, both re-planned INSIDE their transaction (so «never retro», «a real change» and the next key hold at the write):
//   map  --rid <rid> --payee <p_… | none> --from <ISO; no zone = Honduras time>   → ledger_settings/payees/log/{eNNNNNN}
//   rev  --payee <p_…> --file <record.json>                                       → ledger_settings/payees/records/{payee}/revs/{rNNNNNN}
// The record is read from a local JSON file (never the command line: the bank account and RTN stay out of shell history). Time is the
// SERVER's (`.info/serverTimeOffset`), never this laptop's clock (Codex #452 #4). Every refusal and every printed line is value-free:
// codes, keys and counts — never an email, RTN, account or argument (Codex #452 #8).
const fs = require('fs');
const MAP = require('../ledger/payee-map');
const REC = require('../ledger/payee-record');
const { parseEffectiveFrom } = require('./set-driver-rate-core');   // one source: Honduras-time ISO parsing with calendar-overflow refusal
const { payoutOwner } = require('./payout-owner-gate');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// the owner's next step for a refusal that is a RULE, not a typo (value-free)
const GUIDANCE = { onboard_as_new_restaurant: 'a branch never changes company: onboard it as a new restaurant' };
const refusedLines = (codes, err) => { err(`payout-payee: REFUSED — ${codes.join(',')}`); for (const c of codes) if (GUIDANCE[c]) err(`payout-payee: ${GUIDANCE[c]}`); };
const refused = (codes) => Object.assign(new Error(`refused: ${codes.join(',')}`), { code: 'refused', codes });

// argv (without node + script) → { cmd: 'map', rid, payee, from, apply } | { cmd: 'rev', payee, record, apply } | { error: code }
function parseArgs(argv, { readFile = (p) => fs.readFileSync(p, 'utf8') } = {}) {
  const [cmd, ...rest] = argv;
  if (cmd !== 'map' && cmd !== 'rev') return { error: 'bad_command' };
  const known = cmd === 'map' ? new Set(['--project', '--rid', '--payee', '--from', '--apply']) : new Set(['--project', '--payee', '--file', '--apply']);
  const v = {}; let apply = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]; const eq = a.indexOf('='); const name = eq > 0 ? a.slice(0, eq) : a;
    if (!known.has(name)) return { error: 'unknown_argument' };
    if (name === '--apply') { if (eq > 0) return { error: 'apply_takes_no_value' }; apply = true; continue; }
    const val = eq > 0 ? a.slice(eq + 1) : rest[++i];
    if (val === undefined) return { error: 'missing_value' };
    v[name] = val;
  }
  if (cmd === 'map') {
    if (v['--rid'] === undefined || v['--payee'] === undefined || v['--from'] === undefined) return { error: 'map_needs_rid_payee_from' };
    const from = parseEffectiveFrom(v['--from']);
    if (from === null) return { error: 'bad_from' };
    return { cmd, rid: v['--rid'], payee: v['--payee'] === 'none' ? null : v['--payee'], from, apply };
  }
  if (v['--payee'] === undefined || !MAP.PAYEE_RE.test(v['--payee'])) return { error: 'bad_payee' };
  if (v['--file'] === undefined) return { error: 'rev_needs_file' };
  let record;
  try { record = JSON.parse(readFile(v['--file'])); } catch (_) { return { error: 'file_not_json' }; }
  return { cmd, payee: v['--payee'], record, apply };
}

// every STATED project value (argv --project / --project=, and the project environment variables) is a well-formed Google Cloud project
// id BEFORE tools/require-project.js runs — that shared guard echoes what it is given, so a pasted secret or a stray value must be refused
// here, with a code (Codex #456 #8). ⇒ null | 'bad_project' | 'project_guard_refused (project_mismatch)'
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
function statedProjectsOk(argv, env = process.env) {
  const vals = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--project') vals.push(argv[i + 1]);
    else if (argv[i].startsWith('--project=')) vals.push(argv[i].slice('--project='.length));
  }
  for (const k of ['GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT']) if (env[k] !== undefined) vals.push(env[k]);
  // a missing or EMPTY value carries nothing to leak: the shared guard refuses it with its own project_guard_refused (catalog/project-guard
  // spawns every CLI with an empty project variable) — only a NON-EMPTY malformed value is refused here
  if (!vals.every((v) => v === undefined || v === '' || (typeof v === 'string' && PROJECT_ID_RE.test(v)))) return 'bad_project';
  // a WELL-FORMED value that is not the repo's own project (a pasted token that happens to fit the shape), or two stated values that
  // disagree, would reach the shared guard's MISMATCH message, which echoes them: refuse it here with a code (Codex #524 #4). The repo's
  // project comes from the same .firebaserc the guard reads; an unreadable one is left to the guard (its message carries no stated value)
  let expected; try { expected = require('./require-project').expectedProject(); } catch (_) { return null; }
  return vals.every((v) => v === undefined || v === '' || v === expected) ? null : 'project_guard_refused (project_mismatch)';   // the shared guard's own marker (catalog/project-guard: a project refusal is exit 2 + project_guard_refused), without the echo
}

// the SERVER's clock for ONE decision (Codex #452 #4 → #457 #4): RTDB's measured offset is read ONCE per clock and the time then
// advances by MONOTONIC elapsed time (performance.now) — never by re-reading the wall clock, so a laptop clock stepped forward or back
// after the capture changes nothing. runCli builds one for the dry-run plan and another immediately before the append. The guard that
// holds for payouts is the reader's (ledger/payee-map.js readEntry ignores an entry that does not take effect after it was recorded);
// this clock only makes the CLI refuse early.
const { performance } = require('perf_hooks');
async function serverClock(db, { wall = Date.now, mono = () => performance.now() } = {}) {
  const off = (await db.ref('.info/serverTimeOffset').once('value')).val();
  const start = wall() + (Number.isFinite(off) ? off : 0); const t0 = mono();
  return () => start + Math.max(0, Math.round(mono() - t0));
}

// append ONE map entry ⇒ { key } | throws refused(codes). The plan runs INSIDE the transaction with the server clock; a refusal on the
// UNCACHED first call (cur === null) returns null so RTDB re-runs with the real node (Codex #452 #3) — never a local abort on a guess.
async function appendMap(db, { rid, payee, from }, actor, serverNow) {
  let out = null;
  const res = await db.ref(MAP.NODE).transaction((cur) => {
    const log = isObj(cur) ? cur : {};
    const { stored, refusals } = MAP.planEntry(log, { rid, payee, from }, serverNow());
    if (refusals.length) { out = { refusals }; return cur === null ? null : undefined; }
    const key = MAP.nextKey(log); out = { key };
    return { ...log, [key]: { ...stored, recorded_at: { '.sv': 'timestamp' }, actor } };
  });
  if (!out || out.refusals || !res.committed) throw refused((out && out.refusals) || ['not_committed']);
  // the stored relation: the entry takes effect AFTER the server recorded it (so no seal can have read that time already)
  const back = MAP.readEntry((await db.ref(`${MAP.NODE}/${out.key}`).once('value')).val());
  if (!back || !(back.from > back.recorded_at)) throw refused(['recorded_after_from']);
  return { key: out.key };
}

// append ONE payee revision ⇒ { key } | throws refused(codes) (the same uncached-null rule)
async function appendRev(db, payee, record, actor) {
  if (!MAP.PAYEE_RE.test(payee)) throw refused(['bad_payee']);
  let out = null;
  const res = await db.ref(`${REC.NODE}/${payee}/revs`).transaction((cur) => {
    const { key, refusals } = REC.planRev(cur, record);
    if (refusals.length) { out = { refusals }; return cur === null ? null : undefined; }
    out = { key };
    return { ...(isObj(cur) ? cur : {}), [key]: { ...record, recorded_at: { '.sv': 'timestamp' }, actor } };
  });
  if (!out || out.refusals || !res.committed) throw refused((out && out.refusals) || ['not_committed']);
  return { key: out.key };
}

// the CLI body, dependencies injected (the bin passes the real ones): ⇒ the exit code. Order: arguments (pure) → the VERIFIED owner →
// only then a client. Prints keys, counts and codes only.
async function runCli({ argv, resolvePrincipalInfo, getDb, serverNow = null, out = console.log, err = console.error, owners = undefined, readFile }) {
  const req = parseArgs(argv, readFile ? { readFile } : {});
  if (req.error) { err(`payout-payee: REFUSED — ${req.error}`); return 2; }
  const gate = payoutOwner(await resolvePrincipalInfo(), owners);
  if (gate.refusal) { err(`payout-payee: REFUSED — ${gate.refusal}`); return 2; }
  const db = getDb();
  const clockFor = async () => serverNow || serverClock(db);   // a FRESH server clock per decision
  try {
    if (req.cmd === 'map') {
      const log = (await db.ref(MAP.NODE).once('value')).val();
      const { refusals } = MAP.planEntry(log, req, (await clockFor())());
      out(`payout-payee map ${req.apply ? 'APPLY' : 'DRY RUN'} — ${MAP.entriesOf(log).length} log entries`);
      if (refusals.length) { refusedLines(refusals, err); return 1; }
      if (!req.apply) { out('(dry run — nothing written; add --apply)'); return 0; }
      const { key } = await appendMap(db, req, gate.actor, await clockFor());
      out(`payout-payee: appended ${MAP.NODE}/${key} (actor recorded)`);
      return 0;
    }
    const revs = (await db.ref(`${REC.NODE}/${req.payee}/revs`).once('value')).val();
    const { key, refusals } = REC.planRev(revs, req.record);
    out(`payout-payee rev ${req.apply ? 'APPLY' : 'DRY RUN'} — ${REC.revsOf(revs).length} existing revisions`);
    if (refusals.length) { err(`payout-payee: REFUSED — ${refusals.join(',')}`); return 1; }
    if (!req.apply) { out(`(dry run — would write revision ${key}; nothing written; add --apply)`); return 0; }
    const w = await appendRev(db, req.payee, req.record, gate.actor);
    out(`payout-payee: appended revision ${w.key} (actor recorded)`);
    return 0;
  } catch (e) {
    if (e && e.code === 'refused') refusedLines(e.codes, err); else err('payout-payee: FAILED');
    return 1;
  }
}

module.exports = { parseArgs, statedProjectsOk, serverClock, appendMap, appendRev, runCli };
