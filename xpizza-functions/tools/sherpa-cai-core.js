'use strict';
// PAYOUTS S8 — the core of the owner's CAI activation CLI (tools/sherpa-cai.js is only its project guard + real dependencies). ONE
// command, APPEND-ONLY, re-planned INSIDE the issuer node's transaction (fiscal/sherpa-issuer.js planActivation), so an activation and
// an issue never interleave:
//   activate --type <factura|nc> --cv <vNNN> --file <version.json>   → fiscal/sherpa/issuer/types/{type}/versions/{cv} + one activation
// The version is read from a local JSON file { cai, prefix, range_start, range_end, fecha_limite, issuer: { razon_social, rtn, address } }
// (never the command line). The expiry check uses the SERVER's clock (payout-payee-core serverClock). Every refusal and printed line is
// value-free: codes, keys and counts — never a CAI, RTN, range or argument.
const fs = require('fs');
const ISS = require('../fiscal/sherpa-issuer');
const { serverClock } = require('./payout-payee-core');
const { payoutOwner } = require('./payout-owner-gate');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// advisor #533 / #537: Sherpa stops issuing 7 days before a CAI's fecha_limite, so the owner is warned (value-free) while the ACTIVE range has
// ≤ 14 days left
const EXPIRY_WARN_DAYS = 14;
const daysLeft = (fechaLimite, today) => Math.round((Date.parse(`${fechaLimite}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
const refused = (codes) => Object.assign(new Error(`refused: ${codes.join(',')}`), { code: 'refused', codes });

// argv (without node + script) → { cmd: 'activate', docType, cv, version, apply } | { error: code }
function parseArgs(argv, { readFile = (p) => fs.readFileSync(p, 'utf8') } = {}) {
  const [cmd, ...rest] = argv;
  if (cmd !== 'activate') return { error: 'bad_command' };
  const known = new Set(['--project', '--type', '--cv', '--file', '--apply']);
  const v = {}; let apply = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]; const eq = a.indexOf('='); const name = eq > 0 ? a.slice(0, eq) : a;
    if (!known.has(name)) return { error: 'unknown_argument' };
    if (name === '--apply') { if (eq > 0) return { error: 'apply_takes_no_value' }; apply = true; continue; }
    const val = eq > 0 ? a.slice(eq + 1) : rest[++i];
    if (val === undefined) return { error: 'missing_value' };
    v[name] = val;
  }
  if (v['--type'] === undefined || v['--cv'] === undefined || v['--file'] === undefined) return { error: 'activate_needs_type_cv_file' };
  if (!ISS.DOC_TYPES.includes(v['--type'])) return { error: 'bad_type' };
  if (!ISS.CV_RE.test(v['--cv'])) return { error: 'bad_cv' };
  let version;
  try { version = JSON.parse(readFile(v['--file'])); } catch (_) { return { error: 'file_not_json' }; }
  return { cmd, docType: v['--type'], cv: v['--cv'], version, apply };
}

// activate ONE version ⇒ { cv, superseded } | throws refused(codes). A refusal on the UNCACHED first call (cur === null) returns null so
// RTDB re-runs with the real node (never a local abort on a guess); the outcome is set on every pass; the server clock is read on every
// pass. SUCCESS is decided from the COMMITTED result — the transaction committed and its snapshot holds OUR version and OUR appended
// activation (Codex #524 #3) — never from a later read, so a newer activation landing right after ours reports `superseded`, not a
// refusal. Serialized with every issuer operation on this client (fiscal/sherpa-issuer.js serial).
function activate(db, { docType, cv, version }, actor, serverNow) {
  return ISS.serial(db, async () => {
    let out = null;
    const res = await db.ref(ISS.NODE).transaction((cur) => {
      const plan = ISS.planActivation(cur, { docType, cv, version, actor, today: ISS.hnDate(serverNow()) });
      if (plan.refusals.length) { out = { refusals: plan.refusals }; return cur === null ? null : undefined; }
      out = { key: plan.key }; return plan.node;
    });
    if (!out || out.refusals || !res.committed) throw refused((out && out.refusals) || ['not_committed']);
    const node = res.snapshot.val();
    const t = isObj(node) && isObj(node.types) && isObj(node.types[docType]) ? node.types[docType] : {};
    const mine = isObj(t.activations) && isObj(t.activations[out.key]) && t.activations[out.key].cv === cv && t.activations[out.key].actor === actor;
    if (!mine || !(isObj(t.versions) && isObj(t.versions[cv]))) throw refused(['not_committed']);
    const now = ISS.activeOf((await db.ref(ISS.NODE).get()).val(), docType);
    return { cv, superseded: !now || now.cv !== cv, active: now };
  });
}

// the CLI body, dependencies injected ⇒ the exit code. Order: arguments (pure) → the VERIFIED owner → only then a client.
async function runCli({ argv, resolvePrincipalInfo, getDb, serverNow = null, out = console.log, err = console.error, owners = undefined, readFile }) {
  const req = parseArgs(argv, readFile ? { readFile } : {});
  if (req.error) { err(`sherpa-cai: REFUSED — ${req.error}`); return 2; }
  const gate = payoutOwner(await resolvePrincipalInfo(), owners);
  if (gate.refusal) { err(`sherpa-cai: REFUSED — ${gate.refusal}`); return 2; }
  const db = getDb();
  const clockFor = async () => serverNow || serverClock(db);
  try {
    const node = (await db.ref(ISS.NODE).once('value')).val();
    const plan = ISS.planActivation(node, { docType: req.docType, cv: req.cv, version: req.version, actor: gate.actor, today: ISS.hnDate((await clockFor())()) });
    const t = isObj(node) && isObj(node.types) && isObj(node.types[req.docType]) ? node.types[req.docType] : {};
    out(`sherpa-cai activate ${req.apply ? 'APPLY' : 'DRY RUN'} — ${req.docType}: ${Object.keys(isObj(t.versions) ? t.versions : {}).length} versions, ${Object.keys(isObj(t.activations) ? t.activations : {}).length} activations`);
    if (plan.refusals.length) { err(`sherpa-cai: REFUSED — ${plan.refusals.join(',')}`); return 1; }
    const warn = (act, now) => { const d = act && daysLeft(act.version.fecha_limite, ISS.hnDate(now)); if (Number.isInteger(d) && d >= 0 && d <= EXPIRY_WARN_DAYS) out(`sherpa-cai: WARNING — the active ${req.docType} range expires in ${d} days (Sherpa stops issuing 7 days before it; activate the next range now)`); };
    if (!req.apply) { out(`(dry run — would add ${req.docType} ${req.cv} and activate it; nothing written; add --apply)`); warn(ISS.activeOf(plan.node, req.docType), (await clockFor())()); return 0; }
    const r = await activate(db, req, gate.actor, await clockFor());
    out(`sherpa-cai: ${req.docType} ${req.cv} added and activated (actor recorded)`);
    if (r.superseded) out('sherpa-cai: NOTE — a later activation is now active (yours is committed and kept in the history)');
    warn(r.active, (await clockFor())());
    return 0;
  } catch (e) {
    err(`sherpa-cai: ${e && e.code === 'refused' ? `REFUSED — ${e.codes.join(',')}` : 'FAILED'}`);
    return 1;
  }
}

module.exports = { parseArgs, activate, runCli };
