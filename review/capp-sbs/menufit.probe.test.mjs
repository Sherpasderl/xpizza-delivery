// MENU-FIT (16b follow-up) — Codex #552: the verify can't pass vacuously. Planted REDs, in memory: (1) VERTICAL clipping (a partial line,
// more than the clamp's two lines, hidden text with no clamp) fails while the approved 2-line clamp («…») passes; (2) the coverage —
// every description measured, none empty / missing, found by class MEMBERSHIP (the probe run in a JSDOM page); + the viewport and Figtree.
// Run: node --test review/capp-sbs/menufit.probe.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { menuFitVerify, dsFit, MENU_FIT_PROBE } from './scenes-launch.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { JSDOM } = createRequire(path.join(ROOT, 'xpizza-functions/x.js'))('jsdom');
const D = (o = {}) => ({ text: 'Salsa de tomate, mozzarella y albahaca fresca', cls: 'ds', w: 200, h: 40, sw: 200, cw: 200, sh: 40, ch: 40, lh: 20, clamp: '2', free: 40, inHost: true, ...o });
const FACES = [{ family: 'Figtree', weight: '300 900', status: 'loaded' }, { family: 'Figtree Fallback', weight: '400 550', status: 'loaded' }];
const ROW = (o = {}, ds = [D(), D(), D()]) => ({ probe: { n: ds.length, ds, vw: 1280, vh: 900, fontsStatus: 'loaded', faces: FACES, dsWeight: '400', dsFont: 'Figtree, "Figtree Fallback", sans-serif', hs: 0, ...o } });
const fails = (row, re) => assert.throws(() => menuFitVerify(row, 1280, 900), re);

test('MENU-FIT GREEN: two whole lines, one line, and the approved 2-line clamp hiding the rest («…») all pass', () => {
  menuFitVerify(ROW(), 1280, 900);
  menuFitVerify(ROW({}, [D({ ch: 20, h: 20, sh: 20 }), D(), D({ sh: 80, free: 80 })]), 1280, 900);
});
test('MENU-FIT RED 1 (Codex #552 #1): VERTICAL clipping fails — a partial line, three lines, hidden text with no clamp', () => {
  fails(ROW({}, [D(), D(), D({ ch: 10, h: 10, sh: 40 })]), /clipped/);                     // the #552 geometry: scrollHeight 40, clientHeight 10
  fails(ROW({}, [D(), D(), D({ ch: 30, h: 30, sh: 30 })]), /clipped/);                     // a partial line (1.5 lines)
  fails(ROW({}, [D(), D(), D({ ch: 60, h: 60, sh: 60 })]), /clipped/);                     // three lines: past the clamp's two
  fails(ROW({}, [D(), D(), D({ sh: 80, clamp: '' })]), /clipped/);                          // hidden text with no clamp (no «…»)
  fails(ROW({}, [D(), D(), D({ inHost: false })]), /clipped/);                              // runs out of its card
  fails(ROW({}, [D(), D(), D({ sw: 260 })]), /clipped/);                                    // sideways (the original guard)
});
test('MENU-FIT RED 2 (Codex #552 #2): coverage — every description measured, nonempty, complete', () => {
  fails(ROW({ n: 3 }, []), /every description measured/);                                  // ds:3, fit empty
  fails(ROW({ n: 3, ds: undefined }), /every description measured/);                         // fit missing
  fails(ROW({ n: 4 }, [D(), D(), D()]), /every description measured/);                       // one of four unmeasured
  fails(ROW({ n: 0 }, []), /every description measured/);                                    // nothing drawn
  fails(ROW({}, [D(), D(), D({ text: '' })]), /clipped/);                                    // an empty measurement
  fails(ROW({}, [D(), D(), D({ w: 0, h: 0 })]), /clipped/);                                  // a zero box
  fails(ROW({}, [D(), D(), D({ lh: NaN })]), /clipped/);                                     // no line height
});
test('MENU-FIT (Codex #552 #3): the viewport and the face are asserted', () => {
  fails(ROW({ vw: 1270 }), /viewport/); fails(ROW({ vh: 880 }), /viewport/);
  fails(ROW({ faces: [] }), /Figtree/); fails(ROW({ dsFont: '"Figtree Fallback", sans-serif' }), /Figtree/);
});
test('MENU-FIT probe (Codex #552 #2): descriptions are found by class MEMBERSHIP — «ds highlighted» is counted AND measured, so it can\'t escape', () => {
  const { window: w } = new JSDOM('<!doctype html><body><div class="card"><p class="ds">A b c</p></div><div class="card"><p class="ds highlighted">D e f</p></div><div class="card"><p class="dsx">not one</p></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const p = w.eval(MENU_FIT_PROBE);
  assert.equal(p.n, 2, '🔴 MF-CLASS: both descriptions counted (membership), the look-alike class not');
  assert.equal(p.ds.length, 2); assert.equal(p.ds[1].cls, 'ds highlighted', '🔴 MF-CLASS: the extra-class description is measured');
  assert.equal(dsFit(p.ds[1]), false, 'JSDOM has no layout: an unmeasured box is never «fit»');
});
test('MENU-FIT RED 3 (Codex #567 #1): hidden text passes ONLY when the 2-line clamp is what hides it (clamp off ⇒ full height) and two whole lines show', () => {
  fails(ROW({}, [D(), D(), D({ sh: 40, ch: 20, h: 20, lh: 20, free: 20 })]), /clipped/);    // Codex's row: a one-line height cut hides line 2
  fails(ROW({}, [D(), D(), D({ sh: 80, free: 40 })]), /clipped/);                            // clamp declared but not what cuts (a height cut: clamp off, still 40)
  fails(ROW({}, [D(), D(), D({ sh: 80, free: 60 })]), /clipped/);                            // something besides the clamp also hides text
  fails(ROW({}, [D(), D(), D({ sh: 80, free: undefined })]), /clipped/);                     // never measured with the clamp off
  menuFitVerify(ROW({}, [D(), D(), D({ sh: 80, free: 80 })]), 1280, 900);                    // control: the approved clamp («…»), two whole lines
});
test('MENU-FIT RED 4 (Codex #567 #2): an EXACT, loaded Figtree face covering the description weight — «Figtree Fallback» is not Figtree', () => {
  fails(ROW({ faces: [{ family: 'Figtree Fallback', weight: '400 550', status: 'loaded' }] }), /Figtree/);   // Codex's probe: only the fallback loaded
  fails(ROW({ faces: [{ family: 'Figtree', weight: '300 900', status: 'unloaded' }] }), /Figtree/);           // declared, never loaded
  fails(ROW({ faces: FACES, dsWeight: '950' }), /Figtree/);                                                  // the description weight has no Figtree face
  fails(ROW({ fontsStatus: 'loading' }), /Figtree/);
  fails(ROW({ faces: undefined }), /Figtree/);
  menuFitVerify(ROW({ faces: [{ family: '"Figtree"', weight: '300 900', status: 'loaded' }] }), 1280, 900);   // control: a quoted family is still exact
});
