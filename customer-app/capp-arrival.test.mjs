// Checkout arrival window (owner 12-13; mockup GgaCRCbiV2bBRx6VDczuGe approved with its 4 recs; server contract 2f WIRE-promise-window
// §1–§7, the handler's NESTED quote shape ruled by the advisor 12-13). Units on the pure module capp-arrival.js: the ONE place the capp
// reads the server's window. The readers' inputs here are the WIRE shapes; the real-writer fixtures (gen from 2f's pure modules) land
// with capp-arrival-fixtures cells once 2f sends the request shape (rule 29).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const A = require('./capp-arrival.js');
const MIN = 60000, TZ = -360;   // Tegucigalpa, UTC−6 (the served schedule's tz_offset_min)
// a local Tegucigalpa instant → epoch ms
const at = (y, mo, d, h, m) => Date.UTC(y, mo - 1, d, h, m) - TZ * MIN;
const NOW = at(2026, 12, 15, 19, 12);   // Tue 15 Dec, 7:12 p.m.
const W = { lo: at(2026, 12, 15, 19, 40), hi: at(2026, 12, 15, 19, 55) };

test('ARR-1 the range: «7:40 – 7:55 p.m.» (one period); across noon both periods; local to the served zone, not the device', () => {
  assert.equal(A.rangeText(W, TZ), '7:40 – 7:55 p.m.', '🔴 the v6 line, «p.m.» once');
  assert.equal(A.rangeText({ lo: at(2026, 12, 15, 11, 50), hi: at(2026, 12, 15, 12, 5) }, TZ), '11:50 a.m. – 12:05 p.m.', 'across noon');
  assert.equal(A.rangeText({ lo: at(2026, 12, 15, 0, 5), hi: at(2026, 12, 15, 0, 20) }, TZ), '12:05 – 12:20 a.m.', 'after midnight: 12, not 0');
  assert.equal(A.rangeText(W, 0), '1:40 – 1:55 a.m.', 'the zone is the parameter (UTC here), never the device clock');
  assert.equal(A.rangeText(null, TZ), null);
  assert.equal(A.rangeText(W, undefined), null, '🔴 no served zone ⇒ no text (never a guessed zone)');
});

test('ARR-2 the window: finite lo < hi only; anything else is no-time', () => {
  assert.deepEqual(A.win(W), W);
  for (const bad of [null, undefined, {}, { lo: W.lo }, { lo: W.hi, hi: W.lo }, { lo: W.lo, hi: W.lo }, { lo: '1', hi: '2' }, { lo: NaN, hi: W.hi }, { lo: W.lo, hi: Infinity }]) {
    assert.equal(A.win(bad), null, `🔴 ${JSON.stringify(bad)} ⇒ no-time`);
  }
  assert.deepEqual(Object.keys(A.win({ ...W, reason: null, extra: 1 })).sort(), ['hi', 'lo'], 'only lo / hi are carried');
});

test('ARR-3 readQuote: the nested handler shape { display_window {lo,hi,reason}, promise_token, exp }; any reason ⇒ no-time and no token', () => {
  const q = A.readQuote({ display_window: { ...W, reason: null }, promise_token: 'tok.sig', exp: NOW + 15 * MIN });
  assert.deepEqual(q, { win: W, token: 'tok.sig' });
  const nt = A.readQuote({ display_window: { lo: null, hi: null, reason: 'no_prep' }, promise_token: null, exp: null });
  assert.deepEqual(nt, { win: null, token: null }, '🔴 no-time');
  assert.deepEqual(A.readQuote({ display_window: { ...W, reason: 'no_drive' }, promise_token: 'tok.sig' }), { win: null, token: null }, '🔴 a reason beside numbers is still no-time (the customer never sees a half-trusted time)');
  assert.deepEqual(A.readQuote({ display_window: W, promise_token: 42 }), { win: W, token: null }, 'a non-string token is not kept');
  assert.deepEqual(A.readQuote({ display_window: W, promise_token: '' }), { win: W, token: null });
  for (const bad of [null, undefined, 'x', {}, { lo: W.lo, hi: W.hi, token: 't' }]) {
    assert.deepEqual(A.readQuote(bad), { win: null, token: null }, `unreadable ${JSON.stringify(bad)} ⇒ no-time (the flat WIRE §1 table is NOT the shape)`);
  }
});

test('ARR-4 readPlaced: delivery reads promised_window, pickup promised_ready_window; a *_reason ⇒ no-time', () => {
  const r = { promised_window: W, promised_window_reason: null, promised_ready_window: null, promised_ready_window_reason: 'no_prep' };
  assert.deepEqual(A.readPlaced(r, 'delivery'), W, '🔴 delivery');
  assert.equal(A.readPlaced(r, 'pickup'), null, '🔴 pickup reads ITS field (here no-time)');
  assert.deepEqual(A.readPlaced({ promised_ready_window: W, promised_ready_window_reason: null }, 'pickup'), W);
  assert.equal(A.readPlaced({ promised_ready_window: W }, 'delivery'), null, '🔴 delivery never borrows the pickup field');
  assert.equal(A.readPlaced({ promised_window: W, promised_window_reason: 'no_drive' }, 'delivery'), null, 'a reason wins');
  assert.equal(A.readPlaced(null, 'delivery'), null);
  assert.equal(A.readPlaced({ promised_window: W }, 'other'), null, 'an unknown mode ⇒ no-time');
});

test('ARR-5 readTracking: promised fixed, display separate; late = display.hi > promised.hi; no display ⇒ the promise', () => {
  const later = { lo: W.lo + 15 * MIN, hi: W.hi + 15 * MIN }, tighter = { lo: W.lo + 5 * MIN, hi: W.hi - 5 * MIN };
  assert.equal(A.readTracking({ promised_window: W, display_window: { lo: W.lo + MIN, hi: W.hi } }, 'delivery').late, false, '🔴 equal hi is NOT late (strictly greater)');
  assert.deepEqual(A.readTracking({ promised_window: W, display_window: W }, 'delivery'), { promised: W, display: W, late: false }, 'at placement');
  assert.deepEqual(A.readTracking({ promised_window: W, display_window: tighter }, 'delivery'), { promised: W, display: tighter, late: false }, 'tightened: on time');
  assert.deepEqual(A.readTracking({ promised_window: W, display_window: later }, 'delivery'), { promised: W, display: later, late: true }, '🔴 late');
  assert.deepEqual(A.readTracking({ promised_window: W }, 'delivery'), { promised: W, display: W, late: false }, 'a legacy / pre-display record shows the promise');
  assert.deepEqual(A.readTracking({ promised_ready_window: W, display_window: later }, 'pickup'), { promised: W, display: later, late: true }, 'pickup reads its promise');
  assert.deepEqual(A.readTracking({ promised_window: null, promised_window_reason: 'no_prep', display_window: W }, 'delivery'), { promised: null, display: W, late: false }, 'no promise: the live window shows, never «late»');
  assert.deepEqual(A.readTracking({}, 'delivery'), { promised: null, display: null, late: false }, 'legacy order: unknown');
  assert.deepEqual(A.readTracking(null, 'delivery'), { promised: null, display: null, late: false });
});

test('ARR-6 lines(): the mockup copy — checkout «Llega hoy» / «Listo hoy»; order «Llega» / «Listo»; tomorrow «mañana»; no-time «Hora por confirmar»', () => {
  const tom = { lo: at(2026, 12, 16, 17, 0), hi: at(2026, 12, 16, 17, 30) };
  const o = (where, mode, w) => A.lines(w, { where, mode, nowMs: NOW, tzOffsetMin: TZ });
  assert.deepEqual(o('checkout', 'delivery', W), { lead: 'Llega hoy', range: '7:40 – 7:55 p.m.', none: false, inline: 'Llega hoy 7:40 – 7:55 p.m.' }, '🔴 frame 1');
  assert.deepEqual(o('checkout', 'pickup', W), { lead: 'Listo hoy', range: '7:40 – 7:55 p.m.', none: false, inline: 'Listo hoy 7:40 – 7:55 p.m.' }, '🔴 frame 2');
  assert.deepEqual(o('order', 'delivery', W), { lead: 'Llega', range: '7:40 – 7:55 p.m.', none: false, inline: 'Llega 7:40 – 7:55 p.m.' }, '🔴 frame 3 (today: no day word)');
  assert.deepEqual(o('order', 'pickup', W), { lead: 'Listo', range: '7:40 – 7:55 p.m.', none: false, inline: 'Listo 7:40 – 7:55 p.m.' }, 'frame 4');
  assert.deepEqual(o('order', 'delivery', tom), { lead: 'Llega mañana', range: '5:00 – 5:30 p.m.', none: false, inline: 'Llega mañana 5:00 – 5:30 p.m.' }, '🔴 frame 9');
  assert.deepEqual(o('checkout', 'delivery', tom), { lead: 'Llega mañana', range: '5:00 – 5:30 p.m.', none: false, inline: 'Llega mañana 5:00 – 5:30 p.m.' });
  assert.deepEqual(o('order', 'delivery', null), { lead: null, range: null, none: true, text: 'Hora por confirmar' }, '🔴 frame 7');
  assert.deepEqual(A.lines(W, { where: 'order', mode: 'delivery', nowMs: NOW }), { lead: null, range: null, none: true, text: 'Hora por confirmar' }, 'no zone ⇒ no time (never guessed)');
  const late11 = { lo: at(2026, 12, 15, 23, 50), hi: at(2026, 12, 16, 0, 5) };
  assert.equal(o('order', 'delivery', late11).lead, 'Llega', 'the day is the window START\'s');
  const sat = { lo: at(2026, 12, 19, 13, 0), hi: at(2026, 12, 19, 13, 30) };
  assert.deepEqual(o('order', 'delivery', sat), { lead: 'Llega sáb 19 dic', range: '1:00 – 1:30 p.m.', none: false, inline: 'Llega sáb 19 dic · 1:00 – 1:30 p.m.' }, '🔴 beyond tomorrow: v6\'s date token + « · » (advisor 12-13)');
  assert.equal(o('checkout', 'pickup', sat).inline, 'Listo sáb 19 dic · 1:00 – 1:30 p.m.');
});

test('ARR-7 the late note: «Va un poco tarde. Antes: <promised>» only when late', () => {
  const later = { lo: W.lo + 15 * MIN, hi: W.hi + 15 * MIN };
  assert.equal(A.lateNote(A.readTracking({ promised_window: W, display_window: later }, 'delivery'), TZ), 'Va un poco tarde. Antes: 7:40 – 7:55 p.m.', '🔴 frame 6');
  assert.equal(A.lateNote(A.readTracking({ promised_window: W, display_window: W }, 'delivery'), TZ), null);
  assert.equal(A.lateNote(A.readTracking({ promised_window: W, display_window: later }, 'delivery'), undefined), null, 'no zone ⇒ no note');
});

test('ARR-8 the promise store: a token is attached ONLY for the key it was quoted for; cached-first display with a max age; never decodes the token', () => {
  let t = 1000; const S = A.createPromiseStore({ now: () => t, maxAgeMs: 10 * MIN });
  const base = { restaurantId: 'r1', destination: 'd1', mode: 'delivery', slot: null, cartSig: 'c2' };
  const k1 = A.keyOf(base), k2 = A.keyOf({ ...base, cartSig: 'c3' });
  assert.notEqual(k1, k2, 'the cart is in the key (the server binds the exact item count it derives from the cart)');
  assert.notEqual(A.keyOf({ ...base, restaurantId: 'r2' }), k1, 'the restaurant is in the key');
  assert.notEqual(A.keyOf({ ...base, destination: 'd2' }), k1);
  assert.notEqual(A.keyOf({ ...base, mode: 'pickup' }), k1);
  assert.notEqual(A.keyOf({ ...base, slot: 5 }), k1);
  assert.equal(A.keyOf({ ...base, slot: undefined }), k1, 'ASAP: undefined and null are one slot');
  assert.equal(A.keyOf({ ...base, destination: null }), null, 'delivery with no destination ⇒ no key');
  assert.notEqual(A.keyOf({ ...base, mode: 'pickup', destination: null }), null, '🔴 pickup sends destination null (2f §1a) and still quotes');
  assert.equal(A.keyOf({ ...base, mode: 'pickup', destination: 'd1' }), A.keyOf({ ...base, mode: 'pickup', destination: null }), 'pickup ignores the destination');
  assert.equal(A.keyOf({ ...base, cartSig: '' }), null, 'no cart ⇒ no key');
  assert.equal(A.keyOf({ ...base, restaurantId: null }), null, 'no restaurant ⇒ no key');
  assert.equal(S.cached(k1), undefined, 'cold ⇒ undefined (the line keeps its height, empty — never «Hora por confirmar»)');
  S.put(k1, { win: W, token: 'T1' });
  assert.deepEqual(S.cached(k1), { win: W }, 'warm');
  const body = { a: 1 };
  assert.equal(S.attach(body, k2), false, '🔴 another key ⇒ nothing attached');
  assert.deepEqual(body, { a: 1 }, '🔴 the body is untouched on a mismatch');
  assert.equal(S.attach(body, k1), true);
  assert.deepEqual(body, { a: 1, promise_token: 'T1' }, '🔴 attached as promise_token');
  S.put(k1, { win: null, token: null });
  assert.deepEqual(S.cached(k1), { win: null }, 'a no-time quote is a real answer (shows «Hora por confirmar»)');
  const b2 = {}; assert.equal(S.attach(b2, k1), false, '🔴 no token after a no-time quote — the old token is gone');
  assert.deepEqual(b2, {});
  S.put(k1, { win: W, token: 'T2' }); t += 10 * MIN;
  assert.deepEqual(S.cached(k1), { win: W }, 'at the max age: still shown');
  t += 1;
  assert.equal(S.cached(k1), undefined, '🔴 older than the max age ⇒ cold (refresh), never a stale time');
  assert.equal(S.attach({}, k1), true, 'the TOKEN is still sent: the server alone judges expiry (expired ⇒ recompute)');
  S.put(k2, { win: W, token: 'T3' });
  // Codex #865 P2-3 (replaces «one live token at a time»): each key keeps ITS token — back on k1 the k1 token rides, never k2's
  const b3 = {}; assert.equal(S.attach(b3, k1), true); assert.equal(b3.promise_token, 'T2', '🔴 a token per key: k1 keeps T2 after k2\'s quote');
  const b4 = {}; S.attach(b4, k2); assert.equal(b4.promise_token, 'T3', 'k2 sends its own');
  assert.deepEqual(S.cached(k2), { win: W });
  t += 1; S.put(k1, { win: W, token: 'T4' }); t += 1;
  assert.deepEqual(S.cached(k2), { win: W }, 'the DISPLAY cache keeps each key (switching back to an address paints at once)');
  for (let i = 0; i < 20; i++) S.put(A.keyOf({ ...base, destination: `x${i}` }), { win: W, token: 't' });
  assert.equal(S.size() <= A.CACHE_MAX, true, 'bounded');
});

// ── the REAL writers' fixture (fixtures/arrival/gen-arrival.mjs over 2f's pure modules at the pinned SHA; rule 29). Placement + tracking
// are PROVISIONAL (record shape per WIRE §2/§3) until slice-1a FINAL re-pins them from the real index.js writers.
const FX = JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures/arrival/arrival.json', import.meta.url), 'utf8'));
const show = (w, mode, where) => { const l = A.lines(w, { where, mode, nowMs: FX.now, tzOffsetMin: FX.tz_offset_min }); return l.none ? l.text : l.inline; };

test('ARR-9 premise: the fixture is the real handler\'s, pinned (40-hex source sha, the module blobs); a token iff a window', () => {
  assert.match(FX.source_sha, /^[0-9a-f]{40}$/);
  assert.ok(FX.source_blobs['promise-quote-endpoint.js'] && FX.source_blobs['resolve-promised-window.js']);
  for (const [k, v] of Object.entries(FX.quote)) {
    assert.deepEqual(Object.keys(v.body).sort(), ['display_window', 'exp', 'promise_token'], `${k}: the nested handler shape (WIRE §1b)`);
    const has = v.body.display_window.reason == null;
    assert.equal(typeof v.body.promise_token === 'string', has, `${k}: a token iff a window`);
  }
});

test('ARR-10 the real quotes read as the mockup\'s checkout lines (frames 1, 2, 7, 8)', () => {
  const q = (k) => show(A.readQuote(FX.quote[k].body).win, FX.quote[k].mode, 'checkout');
  assert.equal(q('delivery_asap'), 'Llega hoy 7:40 – 7:55 p.m.', '🔴 frame 1');
  assert.match(q('pickup_asap'), /^Listo hoy \d{1,2}:\d{2} – \d{1,2}:\d{2} p\.m\.$/, 'frame 2 (the value is the real prep\'s)');
  assert.equal(q('delivery_scheduled'), 'Llega mañana 5:00 – 5:30 p.m.', '🔴 frame 8 — the server\'s 30-min slot window, never drawn by the phone');
  assert.equal(q('pickup_scheduled'), 'Listo mañana 5:00 – 5:30 p.m.');
  assert.equal(q('notime_prep'), 'Hora por confirmar', '🔴 frame 7');
  assert.equal(q('notime_drive'), 'Hora por confirmar');
  for (const k of ['notime_prep', 'notime_drive']) assert.equal(A.readQuote(FX.quote[k].body).token, null, `${k}: no token to send`);
});

test('ARR-11 placement (PROVISIONAL shape): the window stored is the window quoted; «Pedido recibido» reads it (frames 3, 4, 9)', () => {
  for (const k of ['delivery_asap', 'pickup_asap', 'delivery_scheduled', 'pickup_scheduled']) {
    const p = FX.placement[k];
    assert.equal(p.source, 'token', `${k}: the writer verified the snapshotted token`);
    assert.deepEqual(A.readPlaced(p.body, p.mode), A.readQuote(FX.quote[k].body).win, `🔴 ${k}: stored == shown`);
  }
  assert.equal(show(A.readPlaced(FX.placement.delivery_asap.body, 'delivery'), 'delivery', 'order'), 'Llega 7:40 – 7:55 p.m.', '🔴 frame 3');
  assert.equal(show(A.readPlaced(FX.placement.delivery_scheduled.body, 'delivery'), 'delivery', 'order'), 'Llega mañana 5:00 – 5:30 p.m.', 'frame 9');
  assert.equal(show(A.readPlaced(FX.placement.notime_prep.body, 'delivery'), 'delivery', 'order'), 'Hora por confirmar');
  assert.equal(A.readPlaced(FX.placement.pickup_asap.body, 'delivery'), null, 'a pickup reply never reads as delivery');
});

test('ARR-12 tracking (PROVISIONAL shape): on time / tightened / late (frame 6) / no time', () => {
  const t = (k) => A.readTracking(FX.tracking[k].rec, FX.tracking[k].mode);
  assert.equal(t('delivery_placed').late, false);
  assert.equal(t('delivery_tightened').late, false, 'tightened is on time');
  const late = t('delivery_late');
  assert.equal(late.late, true, '🔴 the kitchen-ready re-write ends after the promise');
  assert.equal(show(late.display, 'delivery', 'order'), 'Llega 7:55 – 8:10 p.m.', '🔴 frame 6: the new window');
  assert.equal(A.lateNote(late, FX.tz_offset_min), 'Va un poco tarde. Antes: 7:40 – 7:55 p.m.', '🔴 frame 6: the note');
  assert.equal(show(t('delivery_notime').display, 'delivery', 'order'), 'Hora por confirmar');
  assert.equal(A.lateNote(t('delivery_notime'), FX.tz_offset_min), null);
  assert.match(show(t('pickup_placed').display, 'pickup', 'order'), /^Listo \d/);
  assert.equal(show(t('delivery_scheduled').display, 'delivery', 'order'), 'Llega mañana 5:00 – 5:30 p.m.');
});

// ── flag-OFF equivalence (advisor 12-14, after a slot-B miss reached code that runs with the flag OFF): with no promise in the context the
// order screen's pure renderer is BYTE-IDENTICAL to the lane's base (1402a9a81) for every status × mode × scheduled — the base's own
// capp-order.js (and its own dependencies) loaded from git, same inputs
// AW_BASE → 6a3999356 (asm20: base + fit360's approved title glue; arrival adds nothing with the flag OFF). fit360's ONLY customer-app/
// source change vs 1402a9a81 is capp-order.js's noOrphan glue (4 lines); the rest of its range is tests.
const AW_BASE = '6a39993561e0cdc7b05d3ef16c8fc6e2dd4d6d78';
test('AW-OFF-1 flag OFF: CappOrder.orderHtml is byte-identical to the base for every status, mode and scheduled state', async () => {
  const { join, dirname } = await import('node:path'), { fileURLToPath } = await import('node:url'), { refLoader } = await import('./test/ref-require.mjs');
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const TIP = require('./capp-order.js'), BASE = refLoader(ROOT, AW_BASE).require('customer-app/capp-order.js');
  const lines = [{ n: 1, name: 'Plato', total: 100 }];
  let n = 0;
  for (const mode of ['delivery', 'pickup']) for (const status of ['new', 'preparing', 'ready', 'out', 'arriving', 'delivered', 'collected', 'cancelled']) for (const scheduled of [false, true]) {
    const o = { mode, status, storeName: 'Tienda', display_number: 12, driver: 'Marvin', addr: 'Col. Centro', windowText: '7:40 – 7:55 p. m.', lines, fee: 45, pay: 'cash',
      scheduled, scheduledFor: scheduled ? Date.UTC(2026, 11, 16, 23) : null, whenText: scheduled ? 'mañana · 5:00 – 5:30 p. m.' : 'Lo antes posible' };
    const c = { entry: 'app', now: Date.UTC(2026, 11, 15, 18), helpOk: false, shareOk: true };
    // CANCEL-ORPHAN (advisor 12-14): the glued «el\u00a0reembolso» is the one intended change since AW_BASE — required where the base draws
    // the refund line, mapped back before the byte comparison
    // CANCEL-CASH (OWNER 12-14): o.pay is cash here, so a cancelled order drops the base's whole refund status row — required (exactly
    // one) and removed from the base before the comparison
    const ROW = '<div class="statusrow"><div class="st"><div class="ssub" style="margin-top:0">Si pagaste por adelantado, te contactaremos sobre el reembolso</div></div></div>', base0 = BASE.orderHtml(o, c);
    if (status === 'cancelled') assert.equal(base0.split(ROW).length - 1, scheduled ? 0 : 1, `CANCEL-CASH: the base draws the refund row once, none while scheduled (it renders as «new») (${mode}${scheduled ? ' · scheduled' : ''})`);
    // COLLECTED-ROW (12-14): no fixture has doneAt, so a collected base draws the empty row — required once (none while scheduled), removed
    const EMPTY = '<div class="statusrow"><div class="st"><div class="ssub" style="margin-top:0"></div></div></div>';
    if (status === 'collected') assert.equal(base0.split(EMPTY).length - 1, scheduled ? 0 : 1, `COLLECTED-ROW: the base draws the empty row once, none while scheduled (${mode}${scheduled ? ' · scheduled' : ''})`);
    const tip = TIP.orderHtml(o, c), base = status === 'cancelled' ? base0.split(ROW).join('') : status === 'collected' ? base0.split(EMPTY).join('') : base0, G = 'sobre el\u00a0reembolso';
    assert.equal(tip.split(G).length - 1, base.split('sobre el reembolso').length - 1, `CANCEL-ORPHAN: the glue exactly where the base has the refund line (${mode} · ${status})`);
    assert.equal(tip.split(G).join('sobre el reembolso'), base, `🔴 AW-OFF-1: ${mode} · ${status}${scheduled ? ' · scheduled' : ''}`);
    n++;
  }
  assert.equal(n, 32, 'premise: every combination rendered');
});
