// C-3 «Tarjetas guardadas» (`--set c3`; PLAN-capp-C3-card-removal-r2 §5.5): every frame of MOCKUP-capp-card-removal v2 (owner-approved
// 11-24) — never checked before — at 390 and 1280, light and dark, beside the mockup's own frame. The member's cards are served by the
// REAL server (customer-app/test/real-sdk-server.mjs: the HTTP wrappers + cores, the cards written by the real completeVault, the expiry by
// the real markExpired) on the TIP under test — never a hand-made body. The bundle is packaged with the `cards` flag through
// review/capp-sbs/pack-cards.cjs (a TEST gate: CARDS_GATE stays null in the tree). Rule 16b is functional: every scene measures its text
// and FAILS on clipped / orphaned / overflowing text, and on the lines the mockup's notes state (the title one line, frame 5 no orphan).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEMBER_SEED, memberExtra, memberToken, sbsNow } from './fixtures.mjs';
import { homeReady, GEO } from './scenes-s2.mjs';
import { tab } from './scenes.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';
import { addrFx } from './scenes-owed.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..', '..');
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
const MK = 'MOCKUP-capp-card-removal.html';
const VISA = { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2028 }, MC = { brand: 'mastercard', last4: '8810', exp_month: 3, exp_year: 2027 }, OLD = { brand: 'visa', last4: '1881', exp_month: 10, exp_year: 2026 };
// the world: u_ana's cards through the REAL vault writer, oldest first (the server lists newest last_used_at first); `expired` ⇒ markExpired
async function world(cards, expired = []) {
  const { realSdkServer } = await import(path.join(ROOT, 'customer-app/test/real-sdk-server.mjs'));
  const clock = { t: sbsNow() - 3600e3 }, real = realSdkServer({ clock, members: { [memberToken()]: 'u_ana' } });
  for (const [d, tok] of [...cards].reverse()) { clock.t += 1000; await real.saveCard('u_ana', d, tok); }
  for (const tok of expired) await real.expire('u_ana', tok);
  clock.t = sbsNow();
  return real;
}
// mode: 'list' (the real handlers) · 'read-fail' (listCards 500) · 'read-hold' (listCards held) · 'rm-hold' (removeCard held 9 s) · 'rm-fail' (removeCard 500)
const cardsFx = (cards, expired, mode = 'list') => () => {
  // the member boot reads the book (getMyProfile): answered by fixtures/addr's real profile, as scenes-owed2's profileFx
  const base = memberExtra({ favorites: 'read_empty' }), prof = addrFx().extra; let W = null;
  const real = () => W || (W = world(cards, expired));
  return { extra: (req, u) => {
    if (u.host.endsWith('cloudfunctions.net') && (u.pathname.endsWith('/listCards') || u.pathname.endsWith('/removeCard'))) {
      const name = u.pathname.endsWith('/listCards') ? 'listCards' : 'removeCard';
      if (name === 'listCards' && mode === 'read-fail') return json({ error: 'internal' }, 500);
      if (name === 'listCards' && mode === 'read-hold') return { ...json({ cards: [] }), delay: 60000 };
      if (name === 'removeCard' && mode === 'rm-fail') return json({ error: 'internal' }, 500);
      const hdr = Object.entries(req.headers || {}).find(([k]) => k.toLowerCase() === 'authorization');
      let body = null; try { body = req.postData ? JSON.parse(req.postData) : null; } catch (_) { body = null; }
      return real().then((r) => r.callHandler(name, req.method, { authorization: hdr ? hdr[1] : undefined }, body)).then((x) => ({ ...json(x.json, x.status), ...(name === 'removeCard' && mode === 'rm-hold' ? { delay: 9000 } : {}) }));
    }
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyProfile') && req.method === 'GET') return prof(req, u);
    return base(req, u); } };
};
const vclick = (sel) => ({ run: `(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length); if (!b) throw new Error('no visible ' + ${JSON.stringify(sel)}); b.click(); })()` });
const toCuenta = [homeReady, ...tab('account'), { until: 'document.querySelector("[data-act=cards]")', ms: 15000 }, { wait: 400 }];
const toList = [...toCuenta, vclick('[data-act="cards"]'), { until: 'document.querySelector(".cards-step") && !document.querySelector(".cards-step .note.aload")', ms: 15000 }, { wait: 400 }];
const toSheet = [...toList, vclick('.saved-cards [data-act="card-rm"]'), { until: 'document.querySelector("#layer [aria-label=\'Quitar tarjeta\']")', ms: 8000 }, { wait: 400 }];
const confirm = vclick('#layer [data-act="card-rm-confirm"]');
// the mockup's own frame (light = the first figure, dark = the second), sized as the phone (390 × 844)
const mock = (id) => (theme) => ({ file: MK, label: `card-removal v2 ${id} · ${theme}`, vw: 1400, vh: 1100,
  clip: `(() => { const sec = document.getElementById(${JSON.stringify(id)}); if (!sec) throw new Error('no frame ${id}');
  const fig = sec.querySelectorAll('.pair figure.mk')[${theme === 'dark' ? 1 : 0}]; if (!fig) throw new Error('no ${theme} figure in ${id}');
  const d = fig.querySelector('.device'), fr = fig.querySelector('.device .frame'); d.style.padding = '0'; d.style.borderRadius = '0'; d.style.boxShadow = 'none'; d.style.width = '390px'; d.style.height = '844px'; fr.style.borderRadius = '0'; fr.scrollIntoView();
  const r = fr.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
// the probe: the step's rows, the sheet, the toast, the lines of the texts the mockup's notes name, and 16b over the whole app
const lines = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || !e.getClientRects().length) return null; const r = document.createRange(); r.selectNodeContents(e);
  const t = []; for (const b of r.getClientRects()) if (b.width >= 1 && !t.some((y) => Math.abs(y - b.top) < 4)) t.push(b.top); return t.length; })()`;
const PROBE = `(() => ({ fit: ${FIT('#app')}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
  h1: (document.querySelector('.cards-step .topbar h1') || document.querySelector('.flowbar h1') || {}).textContent || null,
  rows: [...document.querySelectorAll('.saved-cards .urow')].map((r) => ({ label: r.querySelector('.t b').textContent, sub: r.querySelector('.t span').textContent, dim: r.classList.contains('dim'),
    act: r.querySelector('[data-act=card-rm]').disabled, ovf: r.scrollWidth > r.clientWidth + 1 })),
  cuenta: [...document.querySelectorAll('.rows .rowbtn')].map((b) => b.querySelector('.t').firstChild.textContent),
  title: (document.querySelector('#cardrm-h') || {}).textContent || null, focusH: !!document.activeElement && document.activeElement.id === 'cardrm-h', ringH: (() => { const e = document.querySelector('#cardrm-h'); return e ? e.matches(':focus-visible') : null; })(), titleLines: ${lines('#cardrm-h')}, h1Lines: ${lines('.cards-step .topbar h1')},
  pill: (() => { const p = document.querySelector('#layer [data-act=card-rm-confirm]'); return p ? { text: p.textContent.trim(), busy: p.getAttribute('aria-busy'), dis: p.disabled } : null; })(),
  err: (document.querySelector('#layer .errsheet .err span') || {}).textContent || null, errLines: ${lines('#layer .errsheet .err span')},
  toast: (() => { const t = document.querySelector('#toast'); return t && t.classList.contains('on') ? t.textContent : null; })(), toastLines: ${lines('#toast.on')},
  empty: (document.querySelector('.cards-step .empty b') || {}).textContent || null, sand: (document.querySelector('.cards-step .sandline.act span') || {}).textContent || null,
  load: (document.querySelector('.cards-step .note.aload') || {}).textContent || null }))()`;
const need = (c, m) => { if (!c) throw new Error(`c3: ${m}`); };
const V = (fn) => (row) => { const p = row.probe; need(p.hs <= 0, `the page scrolls sideways by ${p.hs}px`); need(!(p.rows || []).some((r) => r.ovf), 'a card row overflows'); fn(p); fit16b(row); };
const sc = (name, width, fx, steps, verify, frameId, note) => ({ name, width, height: width >= 1024 ? 900 : 844, seed: MEMBER_SEED(), geo: GEO, fixtures: fx, steps, probe: PROBE, verify: V(verify),
  themes: ['light', 'dark'], ...(frameId && width < 1024 ? { mock: mock(frameId) } : {}), note: note || (width >= 1024 ? 'desktop: no mockup frame — 16b fit + density' : '') });
const TWO = [[VISA, 'tok_v'], [MC, 'tok_m']];
const f1 = (p) => { const i = p.cuenta.indexOf('Direcciones'); need(i >= 0 && p.cuenta[i + 1] === 'Tarjetas guardadas', `frame 1: the row after Direcciones (${p.cuenta.join(' · ')})`); };
const f2 = (p) => { need(p.h1 === 'Tarjetas guardadas' && p.h1Lines === 1, 'frame 2: the title, one line'); need(p.rows.map((r) => r.label).join('|') === 'Visa ···· 4242|Mastercard ···· 8810', `frame 2: rows ${JSON.stringify(p.rows)}`); need(p.rows.every((r) => !r.act), 'frame 2: «Quitar» live'); };
const f2b = (p) => { const o = p.rows.find((r) => /1881/.test(r.label)); need(o && o.dim && o.sub === 'Venció en 10/26' && !o.act, `frame 2b: the expired row ${JSON.stringify(o)}`); };
const f3 = (p) => { need(p.title === '¿Quitar la tarjeta ···· 4242?' && p.titleLines === 1, `frame 3: the title on one line (${p.title}, ${p.titleLines})`); need(p.pill && p.pill.text === 'Quitar tarjeta' && !p.pill.dis, 'frame 3: the pill'); };
const f4a = (p) => { need(p.pill && p.pill.text === 'Quitando…' && p.pill.busy === 'true' && p.pill.dis, `frame 4a: the busy pill ${JSON.stringify(p.pill)}`); };
const f4b = (p) => { need(!p.title && p.toast === 'Tarjeta quitada.' && p.toastLines === 1, `frame 4b: the toast (${p.toast})`); need(p.rows.map((r) => r.label).join('|') === 'Mastercard ···· 8810', 'frame 4b: the row gone'); };
// C-3 (advisor 11-25): the sheet's heading takes focus (Codex #408 P2) — with a REAL pointer tap (CDP press/release, never el.click()) the
// browser's :focus-visible heuristic draws NO ring on it (a keyboard user would get one)
const fRing = (p) => { f3(p); need(p.focusH, 'ring: focus is on the sheet heading (#cardrm-h)'); need(p.ringH === false, `ring: a pointer-opened sheet draws a focus ring on its heading (:focus-visible = ${p.ringH})`); };
const f5 = (p) => { need(p.empty === 'Todavía no guardaste ninguna tarjeta', 'frame 5: the empty state'); };
const f6 = (p) => { need(p.err === 'No pudimos quitar la tarjeta. Probá de nuevo.' && p.errLines === 1, `frame 6: the error line (${p.err}, ${p.errLines} lines)`); need(p.pill && !p.pill.dis, 'frame 6: the pill live'); };
const f6b = (p) => { need(p.sand === 'No pudimos cargar tus tarjetas.' && !p.empty, 'frame 6b: the failed read (never frame 5)'); };
const fl = (p) => { need(p.load === 'Cargando tus tarjetas…' && !p.empty, 'loading: the line (never frame 5)'); };
const ALL = (w) => [
  sc(`C3-f1-${w}`, w, cardsFx(TWO, []), toCuenta, f1, 'f1'),
  sc(`C3-f2-${w}`, w, cardsFx(TWO, []), toList, f2, 'f2'),
  sc(`C3-f2b-${w}`, w, cardsFx([[VISA, 'tok_v'], [OLD, 'tok_o']], ['tok_o']), toList, f2b, 'f2b', 'the server marks 10/26 expired (the real markExpired)'),
  sc(`C3-f3-${w}`, w, cardsFx(TWO, []), toSheet, f3, 'f3'),
  sc(`C3-ring-${w}`, w, cardsFx(TWO, []), [...toList, { tap: '.saved-cards [data-act="card-rm"]' }, { until: 'document.querySelector("#layer [aria-label=\'Quitar tarjeta\']")', ms: 8000 }, { wait: 400 }], fRing, 'f3', 'opened with a REAL pointer tap: focus on the heading, no ring'),
  sc(`C3-f4a-${w}`, w, cardsFx(TWO, [], 'rm-hold'), [...toSheet, confirm, { until: 'document.querySelector("#layer .primary.danger.busy")', ms: 5000 }, { wait: 300 }], f4a, 'f4a'),
  sc(`C3-f4b-${w}`, w, cardsFx(TWO, []), [...toSheet, confirm, { until: 'document.querySelector("#toast.on")', ms: 10000 }, { wait: 300 }], f4b, 'f4b'),
  sc(`C3-f5-${w}`, w, cardsFx([], []), toList, f5, 'f5'),
  sc(`C3-f6-${w}`, w, cardsFx(TWO, [], 'rm-fail'), [...toSheet, confirm, { until: 'document.querySelector("#layer .errsheet .err")', ms: 10000 }, { wait: 300 }], f6, 'f6'),
  sc(`C3-f6b-${w}`, w, cardsFx(TWO, [], 'read-fail'), toList, f6b, 'f6b'),
  sc(`C3-load-${w}`, w, cardsFx(TWO, [], 'read-hold'), [...toCuenta, vclick('[data-act="cards"]'), { until: 'document.querySelector(".cards-step .note.aload")', ms: 8000 }, { wait: 300 }], fl, null, 'loading: not drawn in the mockup (the «Direcciones» line, one word changed) — 16b fit only'),
];
export const C3_SCENES = [...ALL(390), ...ALL(1280)];
