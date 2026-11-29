// The 16b fit probe's ORPHAN / BROKEN-word measure (slot-owed 11-18): the in-page FIT script run in a JSDOM page whose line boxes are
// SCRIPTED (JSDOM has no layout) — each word's rects come from a fixed line plan, as Chrome's Range.getClientRects reports them.
// The Chrome positive control is the slot's: the same scenes on main (orphans found) and on fix/capp-text-fit (none).
// Run: node --test review/capp-sbs/fit.probe.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIT, fit16b, clickSignin, SIGNIN_BTN } from './scenes-owed2.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { JSDOM } = createRequire(path.join(ROOT, 'xpizza-functions/x.js'))('jsdom');
// plan: per word (document order) the line(s) it is drawn on — [2] one line; [1, 2] a word split from line 1 onto line 2
const page = (html, plan) => {
  const { window: w } = new JSDOM(`<!doctype html><body><div id="r">${html}</div></body>`, { runScripts: 'outside-only' });
  // a range's boxes = the planned line(s) of each word it covers (a whole text node — the probe's own line count — covers several)
  const tw = w.document.createTreeWalker(w.document.getElementById('r'), 4), words = []; for (let n = tw.nextNode(); n; n = tw.nextNode()) words.push(...(n.textContent.match(/\S+/g) || []));   // per text node, as FIT
  const at = new Map(words.map((x, k) => [x, plan[k]]));
  assert.equal(plan.length, words.length, 'premise: one plan entry per word'); assert.equal(at.size, words.length, 'premise: the fixture\'s words are distinct');
  const box = (top) => ({ top, bottom: top + 18, left: 0, right: 40, width: 40, height: 18 });
  w.Range.prototype.getClientRects = function () { return (this.toString().match(/\S+/g) || []).flatMap((x) => (at.get(x) || []).map((l) => (typeof l === 'object' ? { ...box(l.l * 20), right: l.r } : box(l * 20)))); };   // {l, r}: a box ending at r px
  w.Element.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 1000, left: 0, right: 300, width: 300, height: 1000 });
  w.Element.prototype.getClientRects = () => [box(0)];
  return w;
};
const measure = (html, plan) => { const w = page(html, plan); return w.eval(FIT('#r')).find((x) => x.cls === 'sub'); };   // (its arrays are the page realm's: spread before deepEqual)

test('FIT: «…la próxima / vez.» is an ORPHAN; a balanced 2-word last line is not', () => {
  const t = '<p class="sub">Guardá tus datos y pedí más rápido la próxima vez.</p>';
  const o = measure(t, [[0], [0], [0], [0], [0], [0], [0], [0], [0], [1]]);
  assert.equal(o.orphan, true, '🔴 FIT-ORPHAN: one word alone on the last drawn line');
  assert.equal(o.lastLine, 'vez.');
  assert.equal(measure(t, [[0], [0], [0], [0], [0], [1], [1], [1], [1], [1]]).orphan, false, 'a 5-word last line is no orphan');
  assert.equal(measure(t, [[0], [0], [0], [0], [0], [0], [0], [0], [0], [0]]).orphan, false, 'one line is no orphan');
});

test('FIT: the number split at its hyphen («+504 9612-» / «3344.») is a BROKEN word, measured through the inline <b>', () => {
  const t = '<p class="sub">Te lo enviamos por WhatsApp al <b>+504 9612-3344</b>.</p>';
  const o = measure(t, [[0], [0], [0], [0], [0], [0], [0], [0, 1], [1]]);
  assert.deepEqual([...o.broken], ['9612-3344'], '🔴 FIT-BROKEN: a word drawn on two lines');
  assert.deepEqual([...measure(t, [[0], [0], [0], [0], [0], [0], [1], [1], [1]]).broken], [], 'the whole number moved down: nothing broken');
});

test('fit16b FAILS the scene on an orphan and on a broken word (the gate: orphan count 0)', () => {
  const row = (x) => ({ probe: [{ text: 'a', cls: 'sub', clipped: false, lines: 2, orphan: false, broken: [], ...x }] });
  assert.doesNotThrow(() => fit16b(row({})));
  assert.throws(() => fit16b(row({ orphan: true, lastLine: 'vez.' })), /orphaned last word/, '🔴 FIT-GATE: an orphan fails 16b');
  assert.throws(() => fit16b(row({ broken: ['9612-3344'] })), /split across lines/, '🔴 FIT-GATE: a split word fails 16b');
});

test('FIT: a nowrap run spilling past its block (the number at 360 px) is OVERFLOW, even on one line — and fit16b fails it (Codex #142)', () => {
  const t = '<p class="sub">Te lo enviamos por WhatsApp al <b>+504 9612-3344</b>.</p>';
  const o = measure(t, [[1], [1], [1], [1], [1], [1], [{ l: 1, r: 280 }], [{ l: 1, r: 330 }], [{ l: 1, r: 336 }]]);
  assert.deepEqual([...o.overflow], ['9612-3344', '.'], '🔴 FIT-OVERFLOW: words past the block\'s right edge (300 px)');
  assert.deepEqual([...measure(t, [[0], [0], [0], [0], [0], [0], [1], [1], [1]]).overflow], [], 'inside the box: no overflow');
  assert.throws(() => fit16b({ probe: [{ text: 'a', cls: 'sub', clipped: false, lines: 1, orphan: false, broken: [], overflow: ['9612-3344'] }] }), /runs past its box/, '🔴 FIT-GATE: overflow fails 16b');
});

// slot 11-18 (the 1440-light sign-in race): the step clicks ONLY the resolved guest's live button — capp-home's unresolved card draws a
// hidden <span class="primary" aria-hidden> placeholder (the real markup, both states, copied from accountGuestHtml)
test('SI step: the placeholder <span> of an UNRESOLVED guest card is refused loudly; the resolved card\'s BUTTON is clicked', () => {
  const card = (known) => `<div class="guestcard"${known ? '' : ' style="visibility:hidden" aria-hidden="true"'}><h2>Tu cuenta</h2>${known ? '<button class="primary" data-act="signin" data-ctx="account">Entrá o creá tu cuenta</button>' : '<span class="primary" aria-hidden="true">Entrá o creá tu cuenta</span>'}</div>`;
  const run = (html) => { const { window: w } = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only' }); let n = 0; const b = w.document.querySelector('.guestcard .primary'); b.addEventListener('click', () => { n++; }); try { w.eval(clickSignin.run); return { ok: true, n }; } catch (e) { return { ok: false, n, msg: String(e && e.message) }; } };
  const ph = run(card(false));
  assert.equal(ph.ok, false, '🔴 SI-BTN: the unresolved placeholder is refused (never a silent click on nothing)'); assert.equal(ph.n, 0); assert.match(ph.msg, /not the live BUTTON/);
  const live = run(card(true));
  assert.deepEqual([live.ok, live.n], [true, 1], 'the resolved guest\'s button is clicked once');
  assert.equal(new JSDOM(`<!doctype html><body>${card(false)}</body>`).window.document.querySelector(SIGNIN_BTN), null, '🔴 SI-BTN: the wait selector never matches the placeholder');
});

// slot 11-22 (DIR3 page-sand-390, advisor ruling 3): the phone tab bar's labels are screen-reader-only (capp.css .tabbar button>span:
// position:absolute; 1px box; overflow:hidden; clip:rect(0 0 0 0)) — never drawn, so never «clipped» text. A visible label that IS clipped
// still fails: the skip is by the hidden pattern, never by «clipped»
test('FIT: a screen-reader-only label (clip rect(0 0 0 0), or the 1px box) is not measured; a REAL visible clipped label still fails 16b', () => {
  const html = '<nav><button><span class="sr" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap">Pedidos</span></button>'
    + '<button><span class="sr1" style="position:absolute;width:1px;height:1px;overflow:hidden;white-space:nowrap">Cuenta</span></button>'
    + '<span class="lab" style="overflow:hidden;white-space:nowrap">Entregar</span></nav>';
  const w = page(html, [[0], [0], [0]]);
  Object.defineProperty(w.HTMLElement.prototype, 'scrollWidth', { get: () => 120 }); Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get: () => 60 });   // every box clipped
  const f = [...w.eval(FIT('#r'))].map((x) => ({ ...x }));
  assert.deepEqual(f.map((x) => [x.cls, x.clipped]), [['lab', true]], '🔴 FIT-SRONLY: the visually-hidden labels are skipped; the visible one is measured (clipped)');
  assert.throws(() => fit16b({ probe: f }), /clipped — «Entregar»/, '🔴 FIT-SRONLY: a real visible clipped label still fails 16b');
});
