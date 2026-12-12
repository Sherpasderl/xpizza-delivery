// 16b text-fit defect fix (`--set fit16b`; advisor 12-12, found by the C-8A whole-screen probe): the WHOLE screen measured — home (every
// rail, «La casa recomienda» included) and both stores' menus — at 390 and 360, light and dark. Rule 16b is functional: a scene FAILS on
// any clipped, orphaned, split or overflowing text under #app (FIT / fit16b, the harness's own measure). Run on the base package
// (BEFORE: the defects listed) and on the fix (AFTER: none). No mockup frame: a defect fix, no new design.
import { homeReady, GEO } from './scenes-s2.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';

const PROBE = `(() => ({ fit: ${FIT('#app')}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
  rail: [...document.querySelectorAll('.dcard .nm')].map((e) => ({ t: e.textContent, h: Math.round(e.getBoundingClientRect().height) })) }))()`;
const need = (c, m) => { if (!c) throw new Error(`fit16b: ${m}`); };
const V = (row) => { const p = row.probe; need(p.hs <= 0, `the page scrolls sideways by ${p.hs}px`);
  const hs = [...new Set((p.rail || []).map((x) => x.h))]; need(hs.length <= 1, `rail names of unequal height ${JSON.stringify(hs)} (cards misaligned)`); fit16b(row); };
const toHome = [homeReady, { wait: 600 }];
const toStore = (rid) => [homeReady, { run: `document.querySelector('.rlist .rcard[data-rid="${rid}"]').click()` },
  { until: 'document.querySelector("#top .info .facts")', ms: 20000 }, { wait: 800 }];
const sc = (name, width, steps) => ({ name, width, height: 844, geo: GEO, steps, probe: PROBE, verify: V, themes: ['light', 'dark'], note: 'whole-screen 16b (no mockup: a defect fix)' });

export const FIT16B_SCENES = [390, 360].flatMap((w) => [
  sc(`FIT-home-${w}`, w, toHome), sc(`FIT-store-xp-${w}`, w, toStore('x_pizza')), sc(`FIT-store-lm-${w}`, w, toStore('la_musa')),
]);
