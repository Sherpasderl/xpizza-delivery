// 16b text-fit defect fix (`--set fit16b`; advisor 12-12, found by the C-8A whole-screen probe): the WHOLE screen measured — home (every
// rail, «La casa recomienda» included) and both stores' menus — at 390 and 360, light and dark. Rule 16b is functional: a scene FAILS on
// any clipped, orphaned, split or overflowing text under #app (FIT / fit16b, the harness's own measure). Run on the base package
// (BEFORE: the defects listed) and on the fix (AFTER: none). No mockup frame: a defect fix, no new design.
import { homeReady, GEO } from './scenes-s2.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';

// RAIL DISH NAMES and the last-word rule (advisor ruling A, 12-12): a rail card (.dcard / .card) is ~143 px wide, so a three-word name
// («Sichuan Spicy Wonton») puts ONE word on a line whichever way it splits — a normal two-line title, nothing cut, prices aligned (viewed
// by the advisor). Those elements are EXEMPT from the last-word rule ONLY; clipped / split / overflowing stay enforced for them, and every
// other text (descriptions included) keeps the last-word rule. They are told apart exactly: the probe tags them with a class no CSS
// matches (no layout change) for the measure, then removes it.
const RAIL_NM = '.dcard .nm, .card .nm', TAG = 'fit16b-railname';
const PROBE = `(() => { const tagged = [...document.querySelectorAll(${JSON.stringify(RAIL_NM)})]; tagged.forEach((e) => e.classList.add(${JSON.stringify(TAG)}));
  try { return { fit: ${FIT('#app')}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
    rail: [...document.querySelectorAll('.dcard .nm')].map((e) => ({ t: e.textContent, h: Math.round(e.getBoundingClientRect().height) })), tagged: tagged.length,
    railClip: tagged.filter((e) => e.getClientRects().length && e.scrollHeight > e.clientHeight + 1).map((e) => ({ t: e.textContent.slice(0, 60), sh: e.scrollHeight, ch: e.clientHeight })) }; }
  finally { tagged.forEach((e) => e.classList.remove(${JSON.stringify(TAG)})); } })()`;
const need = (c, m) => { if (!c) throw new Error(`fit16b: ${m}`); };
const V = (row) => { const p = row.probe; need(p.hs <= 0, `the page scrolls sideways by ${p.hs}px`);
  const hs = [...new Set((p.rail || []).map((x) => x.h))]; need(hs.length <= 1, `rail names of unequal height ${JSON.stringify(hs)} (cards misaligned)`);
  const rail = (x) => String(x.cls || '').split(/\s+/).includes(TAG);
  need(p.tagged > 0, 'premise: the rail names were tagged for the measure');
  // Codex #803: FIT sees horizontal clipping only (and drops word boxes below the box) — a name hiding a THIRD line under its 2-line
  // clamp must fail BEFORE the exemption touches it: content taller than the box = vertically clipped
  need(!(p.railClip || []).length, `16b: a rail name is vertically clipped (a hidden line) — ${(p.railClip || []).map((x) => `«${x.t}» ${x.sh}>${x.ch}`).join(', ')}`);
  // the exemption: a rail name's lone last word only — the same entry still fails fit16b on clip / split / overflow
  fit16b({ ...row, probe: { ...p, fit: p.fit.map((x) => (rail(x) && x.orphan ? { ...x, orphan: false, railOrphan: true } : x)) } }); };
const toHome = [homeReady, { wait: 600 }];
const toStore = (rid) => [homeReady, { run: `document.querySelector('.rlist .rcard[data-rid="${rid}"]').click()` },
  { until: 'document.querySelector("#top .info .facts")', ms: 20000 }, { wait: 800 }];
const sc = (name, width, steps) => ({ name, width, height: 844, geo: GEO, steps, probe: PROBE, verify: V, themes: ['light', 'dark'], note: 'whole-screen 16b (no mockup: a defect fix)' });

// the hand-back crops (advisor 12-12): the target scrolled to mid-screen — the home «La casa recomienda» rail and one menu description
const mid = (js) => ({ run: `(() => { const e = ${js}; if (!e) throw new Error('crop: no target'); e.scrollIntoView({ block: 'center' }); })()` });
const RAIL = `document.querySelector('.hsec[aria-label="La casa recomienda"], .hsec:has(.dcard)')`;
const DESC = `[...document.querySelectorAll('.ds')].find((e) => /Pancetta, creamy vodka/.test(e.textContent))`;
const crop = (name, width, steps) => ({ ...sc(name, width, steps), note: 'crop for the hand-back (whole-screen 16b too)' });
export const FIT16B_CROPS = [crop('CROP-rail-390', 390, [...toHome, mid(RAIL), { wait: 500 }]), crop('CROP-desc-xp-360', 360, [...toStore('x_pizza'), mid(DESC), { wait: 500 }])];
// the NEGATIVE CONTROL (Codex #803): a planted name too long for two lines in a home rail card must FAIL at the vertical-clip check
const LONG = 'Sweet Corn & Calabrian Chili with Smoked Mozzarella and Basil Oil';
const CTRL = { ...sc('CTRL-rail-3line-390', 390, [...toHome, { run: `(() => { const e = document.querySelector('.dcard .nm'); if (!e) throw new Error('ctrl: no rail name'); e.textContent = ${JSON.stringify(LONG)}; })()` }, { wait: 300 }]),
  themes: ['light'], note: 'negative control: a planted 3-line rail name must fail (vertical clip)',
  verify: (row) => { let msg = ''; try { V(row); } catch (e) { msg = String(e.message); } need(/vertically clipped/.test(msg) && msg.includes(LONG.slice(0, 30)), `negative control: the planted 3-line name was not caught (${msg || 'passed'})`); } };
export const FIT16B_SCENES = [CTRL, ...FIT16B_CROPS, ...[390, 360].flatMap((w) => [
  sc(`FIT-home-${w}`, w, toHome), sc(`FIT-store-xp-${w}`, w, toStore('x_pizza')), sc(`FIT-store-lm-${w}`, w, toStore('la_musa')),
])];
