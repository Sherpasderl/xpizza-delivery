// Checkout arrival window — THE PROMISE-WINDOW CONTRACT FAKE, produced by 2f's REAL pure modules (wt-readiness-promise, slice 1a) —
// never hand-written (rule 29). The server is not in this base yet, so this generator runs against an extracted tree of that commit:
//   git -C <2f worktree> archive <sha> xpizza-functions | tar -x -C <dir>;  ln -s <this repo>/xpizza-functions/node_modules <dir>/xpizza-functions/node_modules
//   node customer-app/fixtures/arrival/gen-arrival.mjs <dir>/xpizza-functions <full sha>
// Real pieces: handlePromiseQuote (→ computePromiseInputs → ready-time-predict → computeWindow; the token signed by promise-quote over
// quote-token's HMAC), resolvePromisedWindow (the placement writers' shared «stored == shown» step), computeWindow.
// Fake dependencies (the slice-1a index.js adapter supplies the real ones): the clock, the secret, the readers (no trained model ⇒ the
// predictor's own cold start; a fixed kitchen load; a fixed drive), minSamples / coldStartMin / allowanceMs.
// QUOTE scenarios = the handler's raw return (the HTTP body, WIRE §1b). PLACEMENT + TRACKING scenarios are PROVISIONAL (2f 12-13): the window
// VALUE is the real resolver's / computeWindow's, the record SHAPE is WIRE §2/§3 — regenerated from the real writers (create-order-build /
// materialize / the display re-write) at slice-1a FINAL.
import { createRequire } from 'node:module';
import { writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FN = process.argv[2], SHA = process.argv[3];
if (!FN || !/^[0-9a-f]{40}$/.test(SHA || '')) throw new Error('usage: gen-arrival.mjs <extracted xpizza-functions> <full commit sha>');
const require = createRequire(join(FN, 'x.js'));
const { handlePromiseQuote } = require('./promise-quote-endpoint.js');
const { resolvePromisedWindow } = require('./resolve-promised-window.js');
const { computeWindow } = require('./promise-window.js');
const blob = (rel) => { const b = readFileSync(join(FN, rel)); return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex'); };   // = git hash-object

const MIN = 60000, TZ = -360;   // Tegucigalpa (UTC−6): the served schedule's tz_offset_min the capp formats with
const local = (y, mo, d, h, m) => Date.UTC(y, mo - 1, d, h, m) - TZ * MIN;
const NOW = local(2026, 12, 15, 19, 6);          // Tue 15 Dec, 7:06 p.m. — the delivery quote lands on 7:40 – 7:55 p.m. (mockup frame 1)
const SLOT = local(2026, 12, 16, 17, 0);         // tomorrow 5:00 p.m. (frames 8, 9)
const SECRET = 'fixture-promise-secret-not-a-real-key';
const ORDER = { restaurant: 'r_fixture', branch: 'b_fixture', destination: { lat: 14.0723, lng: -87.1921 }, itemCount: 2 };

const deps = (over = {}) => ({
  now: NOW, promiseSecret: SECRET, minSamples: 5, coldStartMin: 20, allowanceMs: 8 * MIN,
  readModel: async () => null, readKitchenLoad: async () => 2, readDrive: async () => 10 * MIN, ...over,
});
const orderish = (mode, slotMs = null) => ({ ...ORDER, mode, slotMs, ...(mode === 'pickup' ? { destination: null } : {}) });

const quotes = {
  delivery_asap: [deps(), orderish('delivery')],
  pickup_asap: [deps(), orderish('pickup')],
  delivery_scheduled: [deps(), orderish('delivery', SLOT)],
  pickup_scheduled: [deps(), orderish('pickup', SLOT)],
  notime_prep: [deps({ readModel: async () => { throw new Error('down'); }, readKitchenLoad: async () => { throw new Error('down'); } }), orderish('delivery')],
  notime_drive: [deps({ readDrive: async () => null }), orderish('delivery')],
};
const out = { generated_by: 'customer-app/fixtures/arrival/gen-arrival.mjs', source_sha: SHA, tz_offset_min: TZ, now: NOW, slot: SLOT,
  source_blobs: Object.fromEntries(['promise-quote-endpoint.js', 'promise-inputs.js', 'promise-window.js', 'promise-quote.js', 'quote-token.js', 'resolve-promised-window.js', 'ready-time-predict.js', 'ready-time-features.js'].map((f) => [f, blob(f)])),
  quote: {}, placement: {}, tracking: {} };
for (const [k, [d, o]] of Object.entries(quotes)) out.quote[k] = { mode: o.mode, slot: o.slotMs, body: await handlePromiseQuote(d, o) };

// PLACEMENT (PROVISIONAL): the writer verifies the snapshotted token (or recomputes) — resolvePromisedWindow — and stores it under the mode's field
const field = (mode) => (mode === 'pickup' ? 'promised_ready_window' : 'promised_window');
const record = (mode, w) => { const v = w && w.lo != null && w.hi != null ? { lo: w.lo, hi: w.hi } : null; return { [field(mode)]: v, [`${field(mode)}_reason`]: v ? null : w.reason }; };
for (const [k, [d, o]] of Object.entries(quotes)) {
  const r = await resolvePromisedWindow({ ...d, now: NOW + 2 * MIN }, o, out.quote[k].body.promise_token);
  out.placement[k] = { mode: o.mode, source: r.source, body: record(o.mode, r.window) };
}

// TRACKING (PROVISIONAL): order_tracking at placement (display = promised); late = the display re-written at kitchen-ready with the
// same formula (prep done, drive + allowance from the ready instant) ending after the promise; tightened = re-written at pickup
const P = out.placement.delivery_asap.body.promised_window;
const readyLate = computeWindow({ nowMs: local(2026, 12, 15, 19, 41), mode: 'delivery', prepMs: 0, driveMs: 10 * MIN, allowanceMs: 8 * MIN });
const atPickup = computeWindow({ nowMs: local(2026, 12, 15, 19, 30), mode: 'delivery', prepMs: 0, driveMs: 10 * MIN, allowanceMs: 0 });
const win = (w) => ({ lo: w.lo, hi: w.hi });
// RTDB never stores a null (a null write DELETES the key): every tracking record is the record AS STORED and AS STREAMED (Codex #865 P2-4,
// rule 29) — a no-time order carries only its *_reason, never `promised_window: null`
const stored = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, stored(x)])) : v);
const rtdb = (t) => Object.fromEntries(Object.entries(t).map(([k, x]) => [k, { ...x, rec: stored(x.rec) }]));
out.tracking = rtdb({
  delivery_placed: { mode: 'delivery', rec: { promised_window: P, promised_window_reason: null, display_window: P } },
  delivery_late: { mode: 'delivery', rec: { promised_window: P, promised_window_reason: null, display_window: win(readyLate) } },
  delivery_tightened: { mode: 'delivery', rec: { promised_window: P, promised_window_reason: null, display_window: win(atPickup) } },
  delivery_notime: { mode: 'delivery', rec: { ...out.placement.notime_prep.body, display_window: null } },
  pickup_placed: { mode: 'pickup', rec: { ...out.placement.pickup_asap.body, display_window: out.placement.pickup_asap.body.promised_ready_window } },
  delivery_scheduled: { mode: 'delivery', rec: { ...out.placement.delivery_scheduled.body, display_window: out.placement.delivery_scheduled.body.promised_window } },
  // placed with no time (no promise, only its reason), then the display re-write at pickup lands a live estimate (Codex #865 P2-4)
  delivery_notime_estimate: { mode: 'delivery', rec: { ...out.placement.notime_prep.body, display_window: win(atPickup) } },
});
const HERE = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(HERE, 'arrival.json'), JSON.stringify(out, null, 1) + '\n');
console.log('arrival.json:', Object.keys(out.quote).length, 'quotes ·', Object.keys(out.placement).length, 'placements ·', Object.keys(out.tracking).length, 'tracking');
