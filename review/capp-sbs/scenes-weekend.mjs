// `--set weekend` (advisor 12-14): the weekend_only gate, the approved mirror of v6's pickup-only gate (:1851 / :1815) — never checked
// before, so every frame is new (rule 15). At 360 and 390, light + dark, on a scheduling bundle (the gate's two actions: the wider case):
//   · the gate card: the decided sentence «{Plato} solo se vende viernes, sábado y domingo.» (the last two words glued, 16b) + [Quitar del pedido][Elegir otro horario] on one row or v6's clean stack (ruling A)
//   · the CTA «Quitá los platos de viernes a domingo» (option A) on ONE line — the advisor's fit proof — and the shared 16b probe over both
// INJECTIONS (the fit360 / arrival sets' proven member-cash path): createOrder ⇒ the server's 400 weekend_only for the FIRST line the app
// sent, from the REAL gate (customer-app/test/weekend-refusal.mjs: menu-pricing weekendOnlyViolation + index.js's literal; PROVISIONAL
// until B12b FINAL); getMyProfile = the real addr fixture's empty book. Nothing else is served: an unmapped request fails the run.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEMBER_SEED, memberExtra, chainExtra } from './fixtures.mjs';
import { pinSet, homeReady, GEO } from './scenes-s2.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';
import { weekendRefusal } from '../../customer-app/test/weekend-refusal.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROFILE = JSON.parse(readFileSync(path.join(ROOT, 'customer-app/fixtures/addr/addr.json'), 'utf8')).scenarios.profile_empty;
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
const base = (req, u) => {
  if (u.host.endsWith('cloudfunctions.net') && req.method === 'GET' && u.pathname.endsWith('/getMyProfile')) return json(PROFILE.body, PROFILE.status);
  if (u.host.endsWith('cloudfunctions.net') && req.method === 'POST' && u.pathname.endsWith('/createOrder')) {
    let b = null; try { b = JSON.parse(req.postData || 'null'); } catch (_) { b = null; }
    const first = b && Array.isArray(b.items) && b.items[0];
    if (first && typeof first.name === 'string') { const r = weekendRefusal(first.name); return json(r.json, r.status); }
  }
  return null;
};
const fx = () => ({ extra: chainExtra(base, memberExtra({ favorites: 'read_empty' })) });
const click = (sel) => ({ run: `(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) throw new Error('no ' + ${JSON.stringify(sel)}); b.click(); })()` });
const openStore = [homeReady, { run: `(document.querySelector('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="x_pizza"]') || document.querySelector('.rlist .rcard[data-rid="x_pizza"]')).click()` },
  { until: 'document.querySelector(".sinfo, #top .info")', ms: 20000 }, { wait: 500 }];
const addTwo = [{ run: `(() => { const b = [...document.querySelectorAll('.icards .qty-add-btn, .content .row .qty-add-btn')].filter((x) => !x.disabled).slice(0, 2); b.forEach((x) => x.click()); return b.length; })()` }, { wait: 400 }];
const pinQuoted = [...pinSet.filter((st) => !(st.until && st.until.includes('#cta'))), { until: '/Total\\s*L\\s*[1-9]/.test(document.querySelector(".flow").innerText)', ms: 15000 }, { wait: 400 }];
const toCheckout = [...openStore, ...addTwo, { run: `document.getElementById('cart-bar').click()` }, { wait: 300 }, click('#layer [data-act="checkout"]'),
  { until: 'document.querySelector(".flow")', ms: 15000 }, ...pinQuoted];
const refused = [click('[data-act="pay"][data-val="cash"]'), { wait: 300 }, { until: 'document.querySelector("#cta:not([disabled])")', ms: 15000 }, click('#cta'), { wait: 800 },
  { run: `(() => { const g = document.querySelector('#layer [data-act="placing-go"]'); if (g) g.click(); })()` },
  { until: 'document.querySelector(".gate [data-act=\\"rm-wk\\"]")', ms: 20000 },
  { run: `(() => { const fl = document.querySelector('.flow'), g = document.querySelector('.gate'); fl.scrollTop += g.getBoundingClientRect().top - fl.getBoundingClientRect().top - 72; return true; })()` }, { wait: 400 }];
const PROBE = `(() => { const g = document.querySelector('.gate'), cta = document.getElementById('cta'); if (!g || !cta) return { gate: !!g, cta: !!cta };
  const tops = (el) => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].filter((x) => x.width >= 1).map((x) => Math.round(x.top))).size; };
  const btns = [...g.querySelectorAll('button')], bt = btns.map((b) => Math.round(b.getBoundingClientRect().top)), R = btns.map((b) => b.getBoundingClientRect());
  const row2 = g.querySelector('.row2'), rowGap = parseFloat(getComputedStyle(row2).rowGap);
  const stack = R.length === 2 && R[1].top >= R[0].bottom - 0.5 ? { gap: Math.round((R[1].top - R[0].bottom) * 10) / 10, left: Math.round(Math.abs(R[1].left - R[0].left) * 10) / 10, rowGap } : null;
  return { gate: true, cta: true, title: g.querySelector('b').textContent, acts: btns.map((b) => b.textContent), actsOneRow: new Set(bt).size === 1, stack,
    actLines: btns.map(tops), ctaText: cta.textContent.trim(), ctaLines: tops(cta), ctaDisabled: cta.disabled, layer: document.getElementById('layer').innerHTML === '',
    fit: [...${FIT('.gate')}, ...${FIT('#cta')}] }; })()`;
const scene = (width) => ({ name: `WK-gate-${width}`, width, height: width === 390 ? 844 : 780, seed: MEMBER_SEED(), themes: ['light', 'dark'], geo: GEO,
  fixtures: fx, probe: PROBE, note: `weekend_only gate at ${width} (never checked: the approved pickup-only mirror; CTA option A)`,
  injections: 'MEMBER cash + createOrder ⇒ the REAL weekend gate\'s 400 for the first line sent (PROVISIONAL) + the empty book',
  steps: [...toCheckout, ...refused],
  verify: (row) => { const p = row.probe;
    if (!p.gate || !p.cta) throw new Error('premise: the gate and the CTA');
    if (!/^\S.* solo se vende viernes, sábado y\u00a0domingo\.$/.test(p.title)) throw new Error(`the sentence: «${p.title}»`);
    if (JSON.stringify(p.acts) !== JSON.stringify(['Quitar del pedido', 'Elegir otro horario'])) throw new Error(`the actions: ${JSON.stringify(p.acts)}`);
    if (p.ctaText !== 'Quitá los platos de viernes a domingo' || !p.ctaDisabled) throw new Error(`the CTA: «${p.ctaText}» disabled=${p.ctaDisabled}`);
    if (p.ctaLines !== 1) throw new Error(`16b: the CTA runs over ${p.ctaLines} lines`);
    // advisor ruling A (12-14, rule 14): v6's `.gate .row2{flex-wrap:wrap}` as drawn — ONE row, or a clean stack: each pill on one line,
    // the second pill directly under the first (same left edge), spaced by the row's own gap (no overlap, no stray spacing)
    if (p.actLines.some((n) => n !== 1)) throw new Error(`16b: an action's label wraps (lines ${p.actLines})`);
    if (!p.actsOneRow && !(p.stack && Math.abs(p.stack.gap - p.stack.rowGap) <= 1 && p.stack.left <= 1)) throw new Error(`16b: the actions neither share a row nor stack cleanly (${JSON.stringify(p.stack)})`);
    if (!p.layer) throw new Error('no sheet expected: the gate state');
    fit16b({ ...row, probe: { fit: p.fit } }, []); } });
export const WEEKEND_SCENES = [scene(360), scene(390)];
