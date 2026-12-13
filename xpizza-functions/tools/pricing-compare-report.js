#!/usr/bin/env node
'use strict';
// B5 (PLAN-5f-B5-pricing-keying r1 §5, r2, r4 §5) — the EVIDENCE REPORT for commit B: counts the `pricing_mode_compare` events
// commit A logs and says, per restaurant, whether the comparison gate is met. OWNER-RUN, READ-ONLY: it reads a log export from
// a FILE and prints counts only. It talks to no service.
//
//   1. export (read-only; the project is explicit):
//        gcloud logging read 'textPayload:"pricing_mode_compare"' --project xpizza-delivery --freshness=14d --format=json > /tmp/pmc.json
//   2. node tools/pricing-compare-report.js --file /tmp/pmc.json --rid <rid> [--rid <rid> …] [--since 2026-12-10T00:00:00Z]
//
// THE GATE, per restaurant named with --rid (every one of them must pass):
//   · ≥ 200 DISTINCT order ids with class `placement` and outcome `equal`;
//   · of those, ≥ 20 with extras, and ≥ 10 that stored a recipe AND have extras;
//   · those placements SPAN ≥ 3 days, first to last (r0 §2 «the minimums AND ≥ 3 days»; Codex #738 P2-8) — a burst of orders
//     in one afternoon is not the observation window, whatever --since says. An event with no timestamp adds nothing to the span;
//   · 0 `mismatch` in ANY class (placement, quote, refusal, replay);
//   · `failed` and `skipped` are counted per class and printed: each must be explained before commit B (the tool does not
//     pass or fail on them — a person does).
// A replay never counts (it is its own class), and an order id is counted once however many events carry it.
// Exit code 0 = every named restaurant meets the gate, 3 = not, 2 = bad arguments.
const MIN = Object.freeze({ placements: 200, extras: 20, recipe_extras: 10, span_ms: 3 * 24 * 3600 * 1000 });
const CLASSES = ['placement', 'quote', 'refusal', 'replay'];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// one exported entry (a gcloud JSON entry, or a raw log line) ⇒ { at, event } | null
function parseEntry(entry) {
  const text = typeof entry === 'string' ? entry : (isObj(entry) ? (typeof entry.textPayload === 'string' ? entry.textPayload : (isObj(entry.jsonPayload) && typeof entry.jsonPayload.message === 'string' ? entry.jsonPayload.message : null)) : null);
  if (typeof text !== 'string') return null;
  const i = text.indexOf('pricing_mode_compare'); if (i < 0) return null;
  const j = text.indexOf('{', i); if (j < 0) return null;
  let event; try { event = JSON.parse(text.slice(j)); } catch (_) { return null; }
  if (!isObj(event) || typeof event.rid !== 'string' || !CLASSES.includes(event.class) || typeof event.outcome !== 'string') return null;
  const at = isObj(entry) && typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
  return { at, event };
}
function parseExport(raw) {
  const t = String(raw).trim();
  if (t.startsWith('[')) return JSON.parse(t);
  return t.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return l; } });   // one JSON entry or one raw line per line
}

// PURE ⇒ { rids: { [rid]: { placements, with_extras, with_recipe_extras, mismatch: {class: n}, failed: {…}, skipped: {…}, pass } }, unparsed, before_since }
function summarize(entries, { rids, sinceMs = null }) {
  const out = {}; let unparsed = 0; let beforeSince = 0;
  const blank = () => Object.fromEntries(CLASSES.map((c) => [c, 0]));
  for (const rid of rids) out[rid] = { orders: new Map(), noId: 0, mismatch: blank(), failed: blank(), skipped: blank(), first: null, last: null };
  for (const entry of entries) {
    const p = parseEntry(entry);
    if (!p) { unparsed += 1; continue; }
    if (sinceMs != null && !(p.at >= sinceMs)) { beforeSince += 1; continue; }   // an entry with no timestamp is never inside a window
    const r = out[p.event.rid]; if (!r) continue;
    const e = p.event;
    if (e.outcome === 'mismatch' || e.outcome === 'failed' || e.outcome === 'skipped') { r[e.outcome][e.class] += 1; continue; }
    if (e.outcome !== 'equal' || e.class !== 'placement') continue;
    if (typeof e.order_id !== 'string' || !e.order_id) { r.noId += 1; continue; }   // cannot be de-duplicated ⇒ never counted
    const cur = r.orders.get(e.order_id) || { extras: false, recipe_extras: false };
    r.orders.set(e.order_id, { extras: cur.extras || e.extras === true, recipe_extras: cur.recipe_extras || (e.extras === true && e.recipe === true) });
    if (Number.isFinite(p.at)) { r.first = r.first == null ? p.at : Math.min(r.first, p.at); r.last = r.last == null ? p.at : Math.max(r.last, p.at); }   // the window the counted placements actually cover
  }
  const res = {};
  for (const rid of rids) {
    const r = out[rid]; const vals = [...r.orders.values()];
    const row = { placements: vals.length, with_extras: vals.filter((v) => v.extras).length, with_recipe_extras: vals.filter((v) => v.recipe_extras).length,
      placements_without_order_id: r.noId, mismatch: r.mismatch, failed: r.failed, skipped: r.skipped, span_ms: r.first == null ? 0 : r.last - r.first };
    const mismatches = CLASSES.reduce((a, c) => a + r.mismatch[c], 0);
    row.pass = row.placements >= MIN.placements && row.with_extras >= MIN.extras && row.with_recipe_extras >= MIN.recipe_extras && row.span_ms >= MIN.span_ms && mismatches === 0;
    row.to_explain = CLASSES.reduce((a, c) => a + r.failed[c] + r.skipped[c], 0);
    res[rid] = row;
  }
  return { rids: res, unparsed, before_since: beforeSince, pass: rids.length > 0 && rids.every((rid) => res[rid].pass) };
}
const perClass = (o) => CLASSES.map((c) => `${c} ${o[c]}`).join(', ');
function describe(rid, r) {
  return [`${rid}  ${r.pass ? 'MEETS the gate' : 'DOES NOT meet the gate'}`,
    `    placements compared equal (distinct orders)   ${r.placements} / ${MIN.placements}`,
    `    … with extras                                 ${r.with_extras} / ${MIN.extras}`,
    `    … with a stored recipe and extras             ${r.with_recipe_extras} / ${MIN.recipe_extras}`,
    `    window those placements span (days)           ${(r.span_ms / 86400000).toFixed(1)} / ${(MIN.span_ms / 86400000).toFixed(0)}`,
    `    mismatches (must be 0)                        ${perClass(r.mismatch)}`,
    `    failed  (explain each before commit B)        ${perClass(r.failed)}`,
    `    skipped (explain each before commit B)        ${perClass(r.skipped)}`,
    ...(r.placements_without_order_id ? [`    placements with no order id (not counted)     ${r.placements_without_order_id}`] : [])].join('\n');
}

module.exports = { MIN, parseEntry, parseExport, summarize, describe };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const all = (k) => argv.map((a, i) => (a === k ? argv[i + 1] : null)).filter((x) => typeof x === 'string' && x && !x.startsWith('--'));
  const file = all('--file')[0]; const rids = all('--rid'); const since = all('--since')[0];
  const sinceMs = since ? Date.parse(since) : null;
  if (!file || rids.length === 0 || (since && !Number.isFinite(sinceMs))) { console.error('pricing-compare-report: REFUSED — --file <export> and at least one --rid <rid> are required; --since is an ISO time'); process.exit(2); }
  let entries; try { entries = parseExport(require('fs').readFileSync(file, 'utf8')); } catch (e) { console.error('pricing-compare-report: REFUSED — the file is not a log export'); process.exit(2); }
  const s = summarize(entries, { rids, sinceMs });
  for (const rid of rids) console.log(describe(rid, s.rids[rid]));
  console.log(`\npricing-compare-report: ${entries.length} entries read, ${s.unparsed} not comparison events${sinceMs == null ? '' : `, ${s.before_since} before --since`}. The gate ${s.pass ? 'IS MET' : 'IS NOT MET'} for ${rids.join(', ')}.`);
  process.exit(s.pass ? 0 : 3);
}
