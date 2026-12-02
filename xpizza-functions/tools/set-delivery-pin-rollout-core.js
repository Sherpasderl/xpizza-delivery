'use strict';
// The owner's delivery-PIN rollout CLI — the pure parts (arguments, report lines). The stage move itself is delivery-pin-admin.js
// setRolloutCore (ONE transaction; refuses a move that would leave the current selector outside the new stage).
const PC = require('../delivery-pin-config');

// argv (after node + script) → { stage, canary_rids, apply } | { error }
function parseArgs(argv) {
  const out = { stage: null, canary_rids: {}, apply: false };
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i]; let v = null;
    if (a.startsWith('--') && a.includes('=')) { v = a.slice(a.indexOf('=') + 1); a = a.slice(0, a.indexOf('=')); }
    const take = () => { if (v !== null) return v; i += 1; return argv[i]; };
    if (seen.has(a)) return { error: `${a} given twice` };
    seen.add(a);
    if (a === '--project') { take(); continue; }   // read by tools/require-project.js
    if (a === '--apply') { if (v !== null) return { error: '--apply takes no value' }; out.apply = true; continue; }
    if (a === '--stage') { out.stage = take(); continue; }
    if (a === '--canary') {
      const raw = take();
      if (typeof raw !== 'string' || !raw) return { error: '--canary needs a comma-separated list of restaurant ids' };
      const ids = raw.split(',').map((x) => x.trim()).filter(Boolean);
      out.canary_rids = Object.fromEntries(ids.map((r) => [r, true]));
      if (!ids.length || Object.keys(out.canary_rids).length !== ids.length || !PC.okRidMap(out.canary_rids)) return { error: '--canary must be distinct, well-formed restaurant ids' };
      continue;
    }
    return { error: `unknown argument ${a}` };
  }
  if (!PC.STAGES.includes(out.stage)) return { error: `--stage must be one of ${PC.STAGES.join(' | ')}` };
  if (out.stage !== 'canary_ok' && Object.keys(out.canary_rids).length) return { error: '--canary is only for --stage canary_ok' };
  if (out.stage === 'canary_ok' && !Object.keys(out.canary_rids).length) return { error: '--stage canary_ok needs --canary' };
  return out;
}

// The lines the CLI prints for a result: names and counts only (rule 23).
function report(result) {
  if (result.ok) return [`stage ${result.stage} · canary restaurants ${result.canary_count} · enforce_all ${result.selector.enforce_all} · enforced restaurants ${result.selector.enforce_rids_count} · rev ${result.rev}${result.applied ? ' (written)' : ' (current; nothing written)'}`];
  if (result.error === 'selector_outside_stage') return [`REFUSED selector_outside_stage — enforcement is on outside the new stage. Clear it first through setDeliveryPinConfig:${result.enforce_all ? ' enforce_all=false;' : ''}${result.outside.length ? ` remove from enforce_rids: ${result.outside.join(', ')}` : ''}`];
  if (result.error === 'bad_canary' && result.unknown) return [`REFUSED bad_canary — not registered restaurants: ${result.unknown.join(', ')}`];
  if (result.error === 'bad_selector') return [`REFUSED bad_selector — the stored selector is malformed or names unregistered restaurants${result.unknown && result.unknown.length ? `: ${result.unknown.join(', ')}` : ''}. Fix it through setDeliveryPinConfig first.`];
  return [`REFUSED ${result.error}`];
}

module.exports = { parseArgs, report };
