// C-8 Part A «Cierra en N min» (`--set c8a`; BUILD-capp-C8-r4 §3A, owner Q-clock YES 12-09): MK-1's frames 1b (the home card) and 2e
// (the menu header) — never checked before — at 390 beside the mockup's own frame, and at 360 for fit; light and dark (rule 16b / 16c
// explicit: one line, nothing clipped / orphaned / overflowing, no second line added). The directory is the committed s7a2 fixture (the
// REAL handler at 5f D-9); its `server_now` is laid by the harness exactly where the handler lays it (fixtures.mjs router). The server
// instant is x_pizza's closing on the run's pinned day minus 20 min (+10 s so N stays 20 while the scene runs) while the DEVICE clock
// stays at the pin (6:30 p.m.): the card can only read «Cierra en 20 min» from the server clock. A 120 ms round trip (a network's).
// The MK-1 frames draw a routed brand («Jardines del Valle»); only the closing fact is compared — the brand card is Part B.
import { directoryScenario, sbsNow } from './fixtures.mjs';
import { homeReady, GEO } from './scenes-s2.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';

const MK = 'MOCKUP-capp-multilocation-brand.html';
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
// x_pizza's closing on the pinned day, from the SERVED schedule (device-local, as capp-home / capp-ui read the hours)
const CLOSE = (() => {
  const x = directoryScenario('complete').body.restaurants.find((r) => r.restaurant_id === 'x_pizza');
  const d = new Date(sbsNow()), h = x.schedule.hours[DAYS[d.getDay()]];
  if (!h || !h.open) throw new Error('c8a: x_pizza is closed on the pinned day');
  const [hh, mm] = h.end.split(':').map(Number); d.setHours(hh, mm, 0, 0);
  if (d.getTime() <= sbsNow()) throw new Error('c8a: the pin is after x_pizza\'s closing');
  return d.getTime();
})();
const CLOSE_TXT = (() => { const d = new Date(CLOSE); const h = d.getHours() % 12 || 12, m = String(d.getMinutes()).padStart(2, '0'); return `${h}:${m} ${d.getHours() < 12 ? 'a' : 'p'}.m.`; })();
const fx = () => { const t0 = Date.now(); return { serverAt: () => CLOSE - 20 * 60000 + 10000 + (Date.now() - t0), dirDelay: 120 }; };
const need = (c, m) => { if (!c) throw new Error(`c8a: ${m}`); };
const lines = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || !e.getClientRects().length) return null; const r = document.createRange(); r.selectNodeContents(e);
  // one line = boxes that overlap vertically (the 8 px status dot sits mid-line: its top is never the text's top — a top-match counted it as a line)
  const t = []; for (const b of r.getClientRects()) { if (b.width < 1 || b.height < 1) continue; const c = (b.top + b.bottom) / 2, l = t.find((x) => c >= x.top && c <= x.bottom);
    if (l) { l.top = Math.min(l.top, b.top); l.bottom = Math.max(l.bottom, b.bottom); } else t.push({ top: b.top, bottom: b.bottom }); } return t.length; })()`;
const face = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const c = getComputedStyle(e); const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
  return { text: e.textContent, weight: c.fontWeight, color: c.color, ink }; })()`;
const CARD = '.rlist .rcard[data-rid="x_pizza"] .meta';
// 16b FAILS on C-8's own surface (the list card / the store header block); the whole screen is measured too (fitAll) and REPORTED —
// the rail's clamped dish names and the menu's description orphans pre-date C-8 (its only CSS is `.facts .soon`) and go to the advisor
const PROBE = (root) => `(() => ({ fit: ${FIT(root)}, fitAll: ${FIT('#app')}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
  card: (document.querySelector(${JSON.stringify(CARD)}) || {}).textContent || null, cardLines: ${lines(CARD)}, cardSoon: ${face(CARD + ' b.soon')},
  facts: (document.querySelector('#top .info .facts .full') || {}).textContent || null, factsLines: ${lines('#top .info .facts .full')}, factsSoon: ${face('#top .info .facts b.soon')} }))()`;
const soonFace = (f, where) => { need(f && f.text === 'Cierra en 20 min', `${where}: the soon fact ${JSON.stringify(f)}`); need(Number(f.weight) === 600, `${where}: weight ${f.weight}, MK-1 says 600`); };
const V = (fn) => (row) => { const p = row.probe; const all = (p.fitAll || []).filter((x) => x.clipped || x.orphan); if (all.length) console.log(`c8a REPORT (whole screen, pre-dates C-8): ${all.map((x) => `«${x.text}»${x.orphan ? ` orphan «${x.lastLine}»` : ' clipped'}`).join(' · ')}`); need(p.hs <= 0, `the page scrolls sideways by ${p.hs}px`); fn(p); fit16b(row); };
const f1b = (p) => {
  need(/^\s*Abierto · Cierra en 20 min · /.test(p.card || ''), `1b: the card line «${p.card}»`); need(!/cierra \d/.test(p.card), `1b: the clock time is replaced, not kept (${p.card})`);
  need(p.cardLines === 1, `1b: the card line on ONE line (${p.cardLines})`); soonFace(p.cardSoon, '1b');
};
const f2e = (p) => {
  need(/^\s*Abierto · Cierra en 20 min\s*$/.test(p.facts || ''), `2e: the status line «${p.facts}»`); need(p.factsLines === 1, `2e: the status line on ONE line (${p.factsLines})`); soonFace(p.factsSoon, '2e');
};
const mock = (variant) => (theme) => ({ file: MK, label: `MK-1 ${variant === 'home' ? '1b' : '2e'} · ${theme}`, vw: 1400, vh: 1100,
  clip: `(() => { document.documentElement.dataset.theme = ${JSON.stringify(theme)}; const a = document.querySelector('.app[data-screen="${variant}"][data-variant="soon"]'); if (!a) throw new Error('no MK-1 soon frame (${variant})');
  const b = a.closest('.screenbox'); b.style.borderRadius = '0'; b.style.boxShadow = 'none'; b.scrollIntoView();
  const r = b.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const toHome = [homeReady, { until: `(document.querySelector(${JSON.stringify(CARD)}) || {}).textContent && /Cierra en/.test(document.querySelector(${JSON.stringify(CARD)}).textContent)`, ms: 20000 },
  { run: `document.querySelector('.rlist .rcard[data-rid="x_pizza"]').scrollIntoView({ block: 'center' })` }, { wait: 500 }];   // 1b is the list card (below the fold), not the Destacados rail
const toStore = [...toHome, { run: `document.querySelector('.rlist .rcard[data-rid="x_pizza"]').click()` },
  { until: `(document.querySelector('#top .info .facts') || {}).textContent && /Cierra en/.test(document.querySelector('#top .info .facts').textContent)`, ms: 20000 }, { wait: 500 }];
const ROOT = { home: '.rlist .rcard[data-rid="x_pizza"]', store: '#top .info' };
const sc = (name, width, steps, verify, variant) => ({ name, width, height: 844, geo: GEO, fixtures: fx, steps, probe: PROBE(ROOT[variant]), verify: V(verify), themes: ['light', 'dark'],
  ...(width === 390 ? { mock: mock(variant) } : {}), note: `x_pizza closes ${CLOSE_TXT} on the pinned day; server time = 20 min before (the device clock at the pin)${width === 390 ? '' : ' · 360: fit only (MK-1 draws 390)'}` });

export const C8A_SCENES = [
  sc('C8A-1b-home-390', 390, toHome, f1b, 'home'), sc('C8A-1b-home-360', 360, toHome, f1b, 'home'),
  sc('C8A-2e-store-390', 390, toStore, f2e, 'store'), sc('C8A-2e-store-360', 360, toStore, f2e, 'store'),
];
