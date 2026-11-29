'use strict';
// CONVERGENCE §1 — the owner CLI's testable core (tools/platform-config-admin.js). DRY RUN unless --apply. Names + states only.
//   seed     <rid>  BREAK-GLASS (plan §0): the founding restaurant's legacy fields → the portal source, ONLY if NO source exists
//                   (an existing source is REFUSED — never an overwrite; a non-founding rid has no legacy seed ⇒ refused)
//   generate <rid>  portal source → projection (the generator; dry run = the drift state it would resolve)
//   drift    <rid>|--all   read-only drift states
//   shadow   <rid>         READ-ONLY (B1 activation kit, r9 §3 evidence): per KNOWN section, does what the READER returns (the
//                   projection, through the B1 reader) equal what that restaurant's consumers use TODAY (its legacy values)?
//                   → equal | differs per section; never a value. The gate before ANY consumer switches to the plane.
// ARGUMENTS ARE STRICT (the record-evidence-boundary `--rid=` lesson): `--rid <id>` in the SPACE form only; `--rid=…`, a missing rid,
// an unknown flag or a second subcommand ⇒ exit 2 — never a silent fan-out across restaurants. `--all` is accepted by drift only.
const SRC = require('./source');
const G = require('./generate');
const D = require('./drift');
const L = require('./legacy-seed');

const SUBS = new Set(['seed', 'generate', 'drift', 'shadow']);
function parseArgs(argv) {
  const a = argv.slice();
  const refuse = (why) => ({ ok: false, why });
  const sub = a.shift();
  if (!SUBS.has(sub)) return refuse('usage: <seed|generate|drift> --project <id> (--rid <rid> | --all) [--apply]');
  const out = { sub, rid: null, all: false, apply: false };
  while (a.length) {
    const t = a.shift();
    if (t === '--apply') out.apply = true;
    else if (t === '--all') out.all = true;
    else if (t === '--project') { if (!a.length || a[0].startsWith('--')) return refuse('--project needs a value'); a.shift(); }
    else if (t === '--rid') { if (!a.length || a[0].startsWith('--')) return refuse('--rid needs a value'); out.rid = a.shift(); }
    else if (t.startsWith('--rid=') || t.startsWith('--project=')) return refuse(`use the space form, not ${t.split('=')[0]}=…`);
    else return refuse(`unknown argument ${t}`);
  }
  if (out.sub === 'shadow' && out.all) return refuse('shadow takes one --rid');
  if (out.all && (out.sub !== 'drift' || out.rid)) return refuse('--all is drift-only and excludes --rid');
  if (!out.all && (!out.rid || !SRC.RID_RE.test(out.rid))) return refuse('--rid <rid> is required');
  if ((out.sub === 'drift' || out.sub === 'shadow') && out.apply) return refuse(`${out.sub} is read-only`);
  return { ok: true, ...out };
}

async function seed({ fs, apply, now }, rid) {
  const fields = L.legacyFieldsFor(rid);
  if (!fields) return { rid, state: 'refused_no_legacy_seed' };
  if (await SRC.readPlatformSource(fs, rid).catch(() => 'invalid')) return { rid, state: 'refused_source_exists' };
  if (!apply) return { rid, state: 'would_seed' };
  const r = await SRC.writePlatformSource(fs, rid, fields, { expectedVersion: null, by: 'break-glass:seed', now });
  return { rid, state: 'seeded', version: r.version };
}
async function generate({ fs, db, apply, now }, rid) {
  if (!apply) return { rid, state: (await D.checkDrift({ fs, db }, rid)).state };
  const r = await G.generatePlatformConfig({ fs, db, now }, rid);
  return { rid, state: r.outcome, ...(r.source_version ? { source_version: r.source_version } : {}) };
}

// shadow: the reader's sections vs today's legacy values (names + states only). A restaurant without a legacy baseline has nothing to
// shadow against (its consumers read only the plane) ⇒ 'no_legacy_baseline'.
async function shadow({ db, reader }, rid) {
  const legacy = L.legacyFieldsFor(rid);
  if (!legacy) return { rid, state: 'no_legacy_baseline' };
  const r = await reader.read(db, rid);
  if (!r.ok) return { rid, state: `reader_${r.reason}` };
  const { canonical } = require('./projection'); const S = require('./schema');
  const sections = Object.fromEntries(S.SECTIONS.map((k) => [k, canonical(r.fields[k]) === canonical(legacy[k]) ? 'equal' : 'differs']));
  return { rid, state: Object.values(sections).every((v) => v === 'equal') ? 'shadow_equal' : 'shadow_differs', sections, source_version: r.source_version };
}

// the CLI's exit decision (tools/platform-config-admin.js uses it): a state that is not a clean outcome fails the run
const FAIL_STATE_RE = /refused|conflict|stale|drift|invalid|orphan|differs|reader_|no_legacy/;
const isFailState = (state) => FAIL_STATE_RE.test(String(state));
const exitCode = (results) => (results.some((r) => isFailState(r && r.state)) ? 1 : 0);

module.exports = { parseArgs, seed, generate, shadow, isFailState, exitCode };
