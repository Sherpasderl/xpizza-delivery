// THE OWED SLOT, part 2 (advisor 11-14, `--set owed2`): the never-checked screens of the capp line — PUSH (MOCKUP-capp-push r1:
// the soft card, the opted-in line + toast, the Cuenta row, «Notificaciones» on / both / denied), rule 11's arrival windows (aeb489237),
// the website sign-in (3fa2c82a2), «Direcciones» (b) — the member row + «Cambiar» (84d5f3f13) — and offers Slice A (cabc529f9 /
// 35b6bcd3b). Overlaid by the slot script onto an extraction of EACH target tip; a scene's fixtures are read only when it runs.
// Rule 16b (owner 11-12) is a FUNCTIONAL check here: every scene measures its own text (FIT) and FAILS on clipped text, and on the line
// counts the approved mockup's annotations state (push: «one line each at 390 and 360»).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as MODULE from 'node:module';
import { MEMBER_SEED, memberExtra, memberToken, s2Extra, chainExtra, PROV } from './fixtures.mjs';
import { homeReady, click, toCheckout, scrollEnd, GEO, place, pinSet } from './scenes-s2.mjs';
import { frame, v6, pairPhone, openStore, addTwo, toCheckoutPhone, toCheckoutDesk, tab } from './scenes.mjs';
import { addrFx, bookReady, toCheckoutBook, v6Member } from './scenes-owed.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..', '..');
const readText = (rel) => { const f = path.join(ROOT, rel); if (!fs.existsSync(f)) throw new Error(`owed2: ${rel} is not on this tip (run the scene on its branch)`); return fs.readFileSync(f, 'utf8'); };
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
// rule 16b, measured in the page (as scenes-owed.mjs FIT): every visible text box under `root` — clipped, and the line count of its OWN
// text nodes (a child element's text — a row title's subtitle span — is that child's, never the parent's)
const FIT = (root) => `(() => { const R = document.querySelector(${JSON.stringify(root)}); if (!R) throw new Error('no ${root}');
  const lines = (el) => { const tops = [], box = el.getBoundingClientRect(); for (const n of el.childNodes) { if (n.nodeType !== 3 || !n.textContent.trim()) continue; const r = document.createRange(); r.selectNodeContents(n); for (const b of r.getClientRects()) { if (b.width < 1 || b.top >= box.bottom - 1) continue;   /* a line a clamp hides is not drawn */ if (!tops.some((t) => Math.abs(t - b.top) < 4)) tops.push(b.top); } } return tops.length; };
  /* 16b slot-owed 11-18: a BLOCK's whole text (its inline children too) — orphan = its last drawn line holds ONE word; broken = a word split
     across lines (a phone number at its hyphen). Each word belongs to the line of its last box; a clamp's hidden lines are not drawn. */
  const wrap = (el) => { const box = el.getBoundingClientRect(), W = [], tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) { for (const m of n.textContent.matchAll(/\\S+/g)) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
      const rs = [...r.getClientRects()].filter((b) => b.width >= 1 && b.top < box.bottom - 1), tops = rs.map((b) => b.top); if (tops.length) W.push({ w: m[0], tops, right: Math.max(...rs.map((b) => b.right)) }); } }
    const L = []; for (const x of W) { const t = x.tops[x.tops.length - 1]; if (!L.some((y) => Math.abs(y - t) < 4)) L.push(t); }
    const overflow = W.filter((x) => x.right > box.right + 0.5).map((x) => x.w);   /* Codex #142: a nowrap run spilling past its block */
    if (L.length < 2) return { orphan: false, broken: [], overflow }; const last = Math.max(...L), onLast = W.filter((x) => Math.abs(x.tops[x.tops.length - 1] - last) < 4);
    return { overflow, orphan: onLast.length === 1, lastLine: onLast.map((x) => x.w).join(' ').slice(0, 40), broken: W.filter((x) => x.tops.some((t) => Math.abs(t - x.tops[0]) >= 4)).map((x) => x.w) }; };
  /* slot 11-22 (advisor ruling 3): a screen-reader-only label (itself or an ancestor under the root: clip rect(0 0 0 0), or the 1px box with
     overflow hidden — the tab bar's labels) is never drawn, so never 16b text; a visible clipped label is still measured */
  const srOnly = (el) => { for (let e = el; e && e !== R; e = e.parentElement) { const c = getComputedStyle(e);
    if (/^rect\\(\\s*0(px)?[\\s,]+0(px)?[\\s,]+0(px)?[\\s,]+0(px)?\\s*\\)$/.test(c.clip) || (c.width === '1px' && c.height === '1px' && c.overflow === 'hidden')) return true; } return false; };
  const out = []; for (const el of R.querySelectorAll('*')) { if (!el.childNodes.length || [...el.childNodes].every((n) => n.nodeType !== 3 || !n.textContent.trim())) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || !el.getClientRects().length || srOnly(el)) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    out.push({ text: own.slice(0, 60), cls: el.className && String(el.className).slice(0, 40), clipped: el.scrollWidth > el.clientWidth + 1 && cs.overflow !== 'visible', lines: lines(el), ...(cs.display.startsWith('inline') ? {} : wrap(el)) }); }
  return out; })()`;
// the 16b verdict: nothing clipped; every text in `oneLine` (exact own text) renders on ONE line
const fit16b = (row, oneLine = []) => {
  const f = (row.probe && row.probe.fit) || row.probe;
  if (!Array.isArray(f) || !f.length) throw new Error('16b: no text measured');
  const clipped = f.filter((x) => x.clipped); if (clipped.length) throw new Error(`16b: clipped — ${clipped.map((x) => `«${x.text}»`).join(', ')}`);
  const orph = f.filter((x) => x.orphan); if (orph.length) throw new Error(`16b: orphaned last word — ${orph.map((x) => `«${x.text}» ends «${x.lastLine}»`).join(', ')}`);
  const ovf = f.filter((x) => x.overflow && x.overflow.length); if (ovf.length) throw new Error(`16b: text runs past its box — ${ovf.map((x) => `«${x.text}»: ${x.overflow.join(' ')}`).join(', ')}`);
  const brk = f.filter((x) => x.broken && x.broken.length); if (brk.length) throw new Error(`16b: a word split across lines — ${brk.map((x) => x.broken.join(' ')).join(', ')}`);
  for (const t of oneLine) { const x = f.find((y) => y.text.replace(/\u00a0/g, ' ') === t);   /* 16b slot 11-23: the app glues a sub-line's last two words (U+00A0); the visible text is the same */ if (!x) throw new Error(`16b: «${t}» is not drawn`); if (x.lines !== 1) throw new Error(`16b: «${t}» runs ${x.lines} lines (one line at this width)`); }
};

// ═══ PUSH (feat/capp-push; MOCKUP-capp-push r1, owner-approved 11-14) ═══
// INJECTIONS (stated on every row): NATIVE — runtime mode 'native' (the push UI is the installed app's only; sbs.mjs's per-page patch,
// the bundle packaged with sdkPay + push); BRIDGE — a Capacitor bridge before any page script: getPlatform 'android' and
// Plugins.PushNotifications = the test fake of @capacitor/push-notifications 8.1.1 (customer-app/test/fake-push-plugin.mjs, sha-pinned
// to the published definitions by capp-push.test PUSH-PIN — never laxer than the plugin); the OS's answer is the fake's `onRequest`.
// SERVER — 3a's REAL customer-push.js at 472177443, APPROVED (refLoader: the module + its require closure from ONE sha, git in SBS_REPO) over
// 3a's own strict RTDB double; the harness's ONE member token → u_ana. Fresh server state per theme (the fixtures factory).
const PUSH_REF = '4721774431f6c93dd51b7bf3d523e4ac791dc126';
let PUSH_MODS = null;
const pushMods = () => PUSH_MODS || (PUSH_MODS = (async () => {
  const { refLoader } = await import(path.join(ROOT, 'customer-app/test/ref-require.mjs'));
  const L = refLoader(process.env.SBS_REPO || path.join(os.homedir(), 'Downloads/xpizza-capp-d4'), PUSH_REF);
  return { CP: L.require('xpizza-functions/customer-push.js'), fakeRtdb: L.require('xpizza-functions/test/_fake-rtdb-sdk.js').fakeRtdb };
})());
const PUSH_EPS = new Set(['registerCustomerPushToken', 'unregisterCustomerPushToken', 'setCustomerPushPrefs', 'getCustomerPushPrefs']);
function pushServer() {
  let H = null;
  const handlers = () => H || (H = pushMods().then(({ CP, fakeRtdb }) => {
    const db = fakeRtdb({ user_profiles: { u_ana: { phone: '50496123344', phone_hash: 'ph_sbs', created_at: 1, last_login: 1 } } }, { strict: true });
    // the ID token is verified exactly as the app sends it: the run's ONE member token ⇒ u_ana; anything else is refused (401)
    const auth = { verifyIdToken: async (t) => { if (t !== memberToken()) throw new Error('bad token'); return { uid: 'u_ana', customer: true }; } };
    return CP.makeCustomerPush({ getDatabase: () => db, getAuth: () => auth, now: () => Date.now(), checkRateLimit: async () => ({ allowed: true }) });
  }));
  return (req, u) => {
    if (!u.host.endsWith('cloudfunctions.net')) return null;
    const ep = u.pathname.split('/').pop(); if (!PUSH_EPS.has(ep)) return null;
    return handlers().then(async (h) => {
      const headers = Object.fromEntries(Object.entries(req.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
      const body = req.postData ? JSON.parse(req.postData) : undefined;
      const rq = { method: req.method, query: Object.fromEntries(u.searchParams), body, headers, get: (x) => headers[String(x).toLowerCase()] };
      const res = { code: 200, body: null, set() { return res; }, status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
      const e = console.error; console.error = () => {}; try { await h[ep](rq, res); } finally { console.error = e; }
      return json(res.body, res.code);
    });
  };
}
// the bridge: the fake plugin's OWN source (its `export`s made page-local), then window.Capacitor — before any app script
const BRIDGE = (o) => `(() => { ${readText('customer-app/test/fake-push-plugin.mjs').replace(/^export /gm, '')}
  const f = createFakePushPlugin(${JSON.stringify(o)}); self.Capacitor = { getPlatform: () => 'android', Plugins: { PushNotifications: f.plugin } }; self.__pushFake = f; })();`;
const PUSH_INJ = 'NATIVE (runtime mode) + BRIDGE (Capacitor: the fake push plugin) + SERVER (3a 472177443 real handlers)';
// the mockup frame by its caption («F2a · Light»): the device unbezeled at 390×844 CSS px, the frame clipped (the mockup is fixed-theme
// per frame: a frame pairs only with the scene's SAME theme)
const PUSHMOCK = 'MOCKUP-capp-push.html';
const pxFrame = (cap) => ({ file: PUSHMOCK, label: `push r1 ${cap}`, vw: 1400, vh: 1100,
  clip: `(() => { const b = [...document.querySelectorAll('figure.fr figcaption b')].find((x) => x.textContent.trim() === ${JSON.stringify(cap)}); if (!b) throw new Error('no push frame ${cap}');
  const f = b.closest('figure'), d = f.querySelector('.device'), fr = f.querySelector('.device .frame'); if (!d || !fr) throw new Error('no device in ${cap}');
  d.style.width = '390px'; d.style.height = '844px'; d.style.maxWidth = 'none'; fr.scrollIntoView();
  const r = fr.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const pxMock = (light, dark) => (theme) => { const c = theme === 'dark' ? dark : light; return c ? pxFrame(c) : null; };
// the member's placed order («Pedido recibido», status new) — the S2 card placement (the member's in-app card checkout), its tracking
// node by the REAL create-order writer (fixtures.mjs s2Extra)
// slot 11-23: r3's address book reads getMyProfile at boot — answered by the addr fixture (the real writer's shape), as the capped PERF scenes
const profileFx = () => { const A = addrFx().extra; return (req, u) => (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyProfile') && req.method === 'GET' ? A(req, u) : undefined); };
const pushFx = () => ({ extra: chainExtra(pushServer(), profileFx(), memberExtra({ favorites: 'read_empty' }), s2Extra({ place: 'placed', view: 'plain', status: 'new' })) });
const toPedidoRecibido = [...toCheckout, ...place, { wait: 2600 }, { until: 'document.querySelector(".mk-title") && /Pedido recibido/.test(document.querySelector(".mk-title").textContent)', ms: 20000 },
  { until: 'document.querySelector(".mk-num")', ms: 10000 }, { wait: 500 }];
const toNotifs = [homeReady, click('.tabbar [data-tab="account"]'), { until: 'document.querySelector("[data-act=sub-notifs]")', ms: 15000 }, { wait: 300 }, click('[data-act="sub-notifs"]'),
  { until: 'document.querySelector(".topbar h1") && document.querySelector(".topbar h1").textContent === "Notificaciones"', ms: 10000 }, { wait: 600 }];
// Codex r1 P2-6: the switches are inert until the visit's reads land — wait for a LIVE switch before the tap
const flip = (k) => [{ until: `document.querySelector('.switch[data-k="${k}"]') && !document.querySelector('.switch[data-k="${k}"][aria-disabled="true"]')`, ms: 15000 }, click(`.switch[data-k="${k}"]`), { until: `document.querySelector('.switch[data-k="${k}"]').getAttribute('aria-checked') === 'true' && !document.querySelector('.switch[data-k="${k}"][aria-disabled="true"]')`, ms: 15000 }, { wait: 400 }];
const backToCuenta = [click('[data-act="notifs-back"]'), { until: 'document.querySelector("[data-act=sub-notifs]")', ms: 10000 }, { wait: 400 }];
const ASK_PROBE = `(() => { const c = document.querySelector('.mk-sheet .px-ask'); if (!c) throw new Error('no soft card');
  const prev = c.previousElementSibling; return { under: !!prev && prev.classList.contains('mk-status'), title: c.querySelector('.t b').textContent, line: (document.querySelector('.mk-num span') || {}).textContent, fit: ${FIT('.mk-sheet')} }; })()`;
const askVerify = (row) => { const p = row.probe;
  if (!p.under) throw new Error('push F1: the card is not right under the status line');
  if (p.title !== '¿Te avisamos cómo va tu pedido?') throw new Error(`push F1: «${p.title}»`);
  if (p.line !== '· Te avisamos por WhatsApp') throw new Error(`push F1: the line before opt-in reads «${p.line}»`);
  fit16b(row, ['¿Te avisamos cómo va tu pedido?', 'Activar avisos', 'Ahora no']); };
const ON_PROBE = `(() => ({ card: !!document.querySelector('.px-ask'), toast: (document.querySelector('#toast.on') || {}).textContent || null, line: (document.querySelector('.mk-num span') || {}).textContent, fit: ${FIT('.mk-sheet')} }))()`;
const onVerify = (row) => { const p = row.probe;
  if (p.card) throw new Error('push F1d: the card is still drawn');
  if (p.toast !== 'Avisos activados') throw new Error(`push F1d: the toast reads «${p.toast}»`);
  if (p.line !== '· Te avisamos con una notificación') throw new Error(`push F1d: the line reads «${p.line}»`);
  fit16b(row, ['· Te avisamos con una notificación']); };
const ROW_PROBE = `(() => { const b = document.querySelector('[data-act="sub-notifs"]'); if (!b) throw new Error('no Notificaciones row');
  const rows = [...document.querySelectorAll('.flow .rows .rowbtn')].map((r) => (r.querySelector('.t') || r).childNodes[0].textContent.trim());
  return { after: rows[rows.indexOf('Notificaciones') - 1], sub: b.querySelector('.t span').textContent, fit: ${FIT('.flow .rows')} }; })()`;
const rowVerify = (sub) => (row) => { const p = row.probe;
  if (p.after !== 'Direcciones') throw new Error(`push F4: the row follows «${p.after}», not Direcciones`);
  if (p.sub.replace(/\u00a0/g, ' ') !== sub) throw new Error(`push F4: the subtitle reads «${p.sub}» (want «${sub}»)`);   // 16b 11-23: the U+00A0 glue reads as a space
  fit16b(row, ['Notificaciones', sub]); };
const SCREEN_PROBE = `(() => ({ sw: [...document.querySelectorAll('.scroller .switch')].map((s) => [s.dataset.k || null, s.getAttribute('aria-checked'), s.getAttribute('aria-disabled')]),
  quiet: document.querySelector('.px-quiet') ? document.querySelector('.px-quiet .t b').textContent : null, fit: ${FIT('.scroller')} }))()`;
// MOCKUP-capp-notificaciones 2b (owner 11-16): the screen grouped by topic — the switches in order [pedidos (push), promociones (push),
// «Por correo y WhatsApp» (G7's consent: data-act promos, no data-k)]; every label one line at 390 / 360 (rule 16b)
const NT_LINES = ['Pedidos', 'Ofertas', 'En tu teléfono', 'Cuando cambie el estado', 'Por WhatsApp', 'Siempre activo: es como te avisamos', 'Promociones de los restaurantes', 'Por correo y WhatsApp', 'A tu correo y a tu WhatsApp'];
const screenVerify = (want, quiet = null) => (row) => { const p = row.probe;
  if (JSON.stringify(p.sw) !== JSON.stringify(want)) throw new Error(`push F2: switches ${JSON.stringify(p.sw)} (want ${JSON.stringify(want)})`);
  if (p.quiet !== quiet) throw new Error(`push F2: the denied card ${p.quiet ? `«${p.quiet}»` : 'absent'}${quiet ? ` (want «${quiet}»)` : ' (want none)'}`);
  fit16b(row, [...NT_LINES, ...(quiet ? ['Avisos apagados', 'Activalos en Ajustes del teléfono.'] : [])]); };
const NOTIF = 'MOCKUP-capp-notificaciones.html';
const px = (name, width, o) => ({ name, width, height: 844, seed: MEMBER_SEED(), native: true, themes: ['light', 'dark'], geo: GEO, fixtures: pushFx, injections: PUSH_INJ, ...o,
  preboot: () => BRIDGE(o.os || { permission: 'prompt', onRequest: 'granted' }) });
const PUSH_SCENES = [
  // F1a (dark only — the mockup draws the card on dark): the card under the status line, card A, no sub-line
  px('PX-ask-390', 390, { steps: [...toPedidoRecibido, { until: 'document.querySelector(".px-ask")', ms: 10000 }], probe: ASK_PROBE, verify: askVerify, mock: pxMock(null, 'F1a · Dark') }),
  px('PX-ask-360', 360, { steps: [...toPedidoRecibido, { until: 'document.querySelector(".px-ask")', ms: 10000 }], probe: ASK_PROBE, verify: askVerify, mock: null, note: '360: no mockup frame — 16b fit only' }),
  // F1d (light only): «Activar avisos» ⇒ the OS grants (the fake's onRequest) ⇒ 3a registers ⇒ the toast + the line; the card gone
  px('PX-on-390', 390, { steps: [...toPedidoRecibido, { until: 'document.querySelector(".px-ask")', ms: 10000 }, click('.px-ask [data-act="push-on"]'), { until: '!document.querySelector(".px-ask") && document.querySelector("#toast.on")', ms: 15000 }, { wait: 300 }],
    probe: ON_PROBE, verify: onVerify, mock: pxMock('F1d · Light', null), settle: 200 }),
  px('PX-on-360', 360, { steps: [...toPedidoRecibido, { until: 'document.querySelector(".px-ask")', ms: 10000 }, click('.px-ask [data-act="push-on"]'), { until: '!document.querySelector(".px-ask") && document.querySelector("#toast.on")', ms: 15000 }, { wait: 300 }],
    probe: ON_PROBE, verify: onVerify, mock: null, settle: 200, note: '360: no mockup frame — 16b fit only' }),
  // 2b frame 1 (owner 11-16): the ONE «Notificaciones» row after opting in through the screen (the consent is on ⇒ «Pedidos y ofertas»)
  px('PX-row-390', 390, { os: { permission: 'granted' }, steps: [...toNotifs, ...flip('pedidos'), ...backToCuenta], probe: ROW_PROBE, verify: rowVerify('Pedidos y ofertas'), mock: (t) => grpFrame(NOTIF, 'f1')(t), note: 'the app keeps the approved «Direcciones» row (C-6a); frame 1 predates it' }),
  px('PX-row-360', 360, { os: { permission: 'granted' }, steps: [...toNotifs, ...flip('pedidos'), ...flip('promociones'), ...backToCuenta], probe: ROW_PROBE, verify: rowVerify('Pedidos y ofertas'), mock: null, note: '360: 16b fit only' }),
  // 2b frame 2b: pedidos on, the phone offers off, the consent on. ONE string differs by advisor ruling 11-16: the phone «Ofertas»
  // sub-line keeps the push-offers consent text «Promociones de los restaurantes» (the frame drew «Avisos de la app»)
  px('PX-screen-on-390', 390, { os: { permission: 'granted' }, steps: [...toNotifs, ...flip('pedidos')], probe: SCREEN_PROBE, verify: screenVerify([['pedidos', 'true', null], ['promociones', 'false', null], [null, 'true', null]]), mock: (t) => grpFrame(NOTIF, 'f2b')(t), note: 'consent text kept, advisor 11-16 (the phone «Ofertas» sub-line)' }),
  px('PX-screen-both-390', 390, { os: { permission: 'granted' }, steps: [...toNotifs, ...flip('pedidos'), ...flip('promociones')], probe: SCREEN_PROBE, verify: screenVerify([['pedidos', 'true', null], ['promociones', 'true', null], [null, 'true', null]]), mock: null, note: 'every switch on: no frame — 16b fit only' }),
  px('PX-screen-360', 360, { os: { permission: 'granted' }, steps: [...toNotifs, ...flip('pedidos'), ...flip('promociones')], probe: SCREEN_PROBE, verify: screenVerify([['pedidos', 'true', null], ['promociones', 'true', null], [null, 'true', null]]), mock: null, note: '360: 16b fit only' }),
  // 2b frame 3: the OS denied ⇒ the quiet card, ONLY the phone rows off + inert (spans: no data-k); the consent switch stays live
  px('PX-denied-390', 390, { os: { permission: 'denied' }, steps: [...toNotifs, { until: 'document.querySelector(".px-quiet")', ms: 10000 }], probe: SCREEN_PROBE,
    verify: screenVerify([[null, 'false', 'true'], [null, 'false', 'true'], [null, 'true', null]], 'Avisos apagados'), mock: (t) => grpFrame(NOTIF, 'f3')(t), note: 'consent text kept, advisor 11-16' }),
  px('PX-denied-360', 360, { os: { permission: 'denied' }, steps: [...toNotifs, { until: 'document.querySelector(".px-quiet")', ms: 10000 }], probe: SCREEN_PROBE,
    verify: screenVerify([[null, 'false', 'true'], [null, 'false', 'true'], [null, 'true', null]], 'Avisos apagados'), mock: null, note: '360: 16b fit only' }),
];

const lightOnly = (m) => (theme) => (theme === 'light' ? m : null);
const both = (m) => () => m;

// ═══ RULE 11 (aeb489237, on the r20 line = the feat/capp-push tip): every customer-facing time is an ARRIVAL WINDOW ═══
// the probe: the surface's own text — no «≈», no lone «N min» (a number + min NOT closing an «a–b» window), at least one window
// sel: a CSS selector LIST (the first match is the surface)
const R11_PROBE = (sel, more) => `(() => { const R = document.querySelector(${JSON.stringify(sel)}); if (!R) throw new Error('no rule-11 surface ${sel}');
  const t = R.innerText; return { approx: /≈/.test(t), lone: (t.match(/(^|[^–\\d])\\d+\\s*min\\b/g) || []).map((x) => x.trim()), windows: t.match(/\\d+–\\d+\\s*min/g) || [], fit: [...${FIT(sel)}${more ? `, ...${FIT(more)}` : ''}] }; })()`;   /* more: the desk dish cards (16b slot-owed 11-18) */
const r11Verify = (row) => { const p = row.probe;
  if (p.approx) throw new Error('rule 11: an «≈» time is drawn');
  if (p.lone.length) throw new Error(`rule 11: a lone time — ${p.lone.join(', ')}`);
  if (!p.windows.length) throw new Error('rule 11: no arrival window drawn on the surface');
  fit16b(row); };
const R11_SCENES = [
  { name: 'R11-store-phone-390', width: 390, height: 844, steps: openStore('x_pizza'), probe: R11_PROBE('.sinfo, #top .info'), verify: r11Verify, themes: ['light', 'dark'], mock: lightOnly(pairPhone('r1')), note: 'D-3 r3 r1 draws «30–45 min»' },
  { name: 'R11-store-desk-1440', width: 1440, height: 900, steps: openStore('x_pizza'), probe: R11_PROBE('#top .info, .sinfo', '.icards'), verify: r11Verify, themes: ['light', 'dark'], mock: lightOnly(frame('r1')) },
  { name: 'R11-checkout-asap-390', width: 390, height: 844, steps: [...openStore('x_pizza'), ...addTwo, ...toCheckoutPhone], probe: R11_PROBE('.flow .opts'), verify: r11Verify, themes: ['light', 'dark'],
    mock: both(v6('Checkout invitado (X. Pizza)')), note: 'RECORDED deviation (aeb489237, advisor): v6 draws «≈ 35 min»; the app draws the window' },
  { name: 'R11-home-pickup-390', width: 390, height: 844, steps: [homeReady, click('[data-act="filter"][data-val="pickup"]'), { until: '/Listo en/.test(document.body.innerText)', ms: 15000 }, { wait: 500 }],
    probe: R11_PROBE('.hsec[aria-label="Destacados"], .rlist'), verify: r11Verify, themes: ['light', 'dark'], mock: null, note: 'Inicio under «Pickup»: «Listo en a–b min» (no v6 frame for the filtered state) — 16b + contrast' },
];

// ═══ THE WEBSITE SIGN-IN (3fa2c82a2; the web bundle WITH signup — the app's own sheet, phone + WhatsApp code) ═══
// INJECTION: requestOtp answered with the server's success literal { ok: true, cooldown: 30 } ONLY for the exact body the client sends
// (phone + context 'platform', no other key — the handler's own validation); anything else is unmapped (fails the run). No code is sent.
const SI_INJ = 'OTP: requestOtp → the success literal for the exact client body';
const otpFx = () => ({ extra: (req, u) => {
  if (!u.host.endsWith('cloudfunctions.net') || !u.pathname.endsWith('/requestOtp') || req.method !== 'POST') return null;
  let b = null; try { b = JSON.parse(req.postData || 'null'); } catch (_) { b = null; }
  if (!b || Object.keys(b).sort().join() !== 'context,phone' || b.context !== 'platform' || typeof b.phone !== 'string') return null;
  return json({ ok: true, cooldown: 30 }); } });
// a grouped mockup (MOCKUP-capp-member-cuenta): <section id> → its LIGHT (0) / DARK (1) figure's device, unbezeled at 390×844
const grpFrame = (file, id) => (theme) => ({ file, label: `${file.replace('MOCKUP-capp-', '').replace('.html', '')} ${id} · ${theme}`, vw: 1400, vh: 1100,
  clip: `(() => { const sec = document.getElementById(${JSON.stringify(id)}); if (!sec) throw new Error('no frame ${id}');
  const fig = sec.querySelectorAll('.pair figure.mk')[${theme === 'dark' ? 1 : 0}]; if (!fig) throw new Error('no ${theme} figure in ${id}');
  const d = fig.querySelector('.device'), fr = fig.querySelector('.device .frame'); d.style.padding = '0'; d.style.borderRadius = '0'; d.style.boxShadow = 'none'; d.style.width = '390px'; d.style.height = '844px'; fr.style.borderRadius = '0'; fr.scrollIntoView();
  const r = fr.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
// slot 11-18 (diagnosed, advisor-closed as a harness race): while auth is UNRESOLVED the guest card draws a hidden PLACEHOLDER
// <span class="primary" aria-hidden> (capp-home accountGuestHtml, no pop-in) — «.guestcard .primary» matched it on a cold load and the
// script click opened nothing (the 1440-light timeouts). Wait for the resolved guest's real BUTTON; the click step refuses anything else.
const SIGNIN_BTN = '.guestcard button.primary[data-act="signin"]';
const clickSignin = { run: `(() => { const b = document.querySelector('.guestcard .primary'); if (!b || b.tagName !== 'BUTTON' || b.dataset.act !== 'signin' || b.closest('[aria-hidden="true"]')) throw new Error('sign-in: the guest card primary is not the live BUTTON (auth unresolved?)'); b.click(); })()` };   // reads what the OLD selector finds — the placeholder is refused, never clicked
const toSignin = [homeReady, ...tab('account'), { until: `document.querySelector(${JSON.stringify(SIGNIN_BTN)})`, ms: 15000 }, clickSignin, { until: 'document.querySelector("#su-host.open #su-phone")', ms: 15000 }, { wait: 500 }];
const toCode = [...toSignin, { run: `(() => { const e = document.querySelector('#su-phone'); e.value = '96123344'; e.dispatchEvent(new Event('input', { bubbles: true })); })()` }, { wait: 200 },
  click('#su-host [data-su="phone-go"]'), { until: 'document.querySelector(\'#su-host [data-su-otp="0"]\')', ms: 15000 }, { wait: 500 }];
const siVerify = (pane) => (row) => { const p = row.probe; if (!Array.isArray(p) || !p.some((x) => x.text)) throw new Error(`sign-in ${pane}: nothing drawn`); fit16b(row); };
const SI_SCENES = [
  { name: 'SI-web-signin-390', width: 390, height: 844, fixtures: otpFx, steps: toSignin, probe: FIT('#su-host'), verify: siVerify('phone'), themes: ['light', 'dark'], mock: grpFrame('MOCKUP-capp-member-cuenta.html', 'b0'), injections: SI_INJ },
  { name: 'SI-web-signin-1440', width: 1440, height: 900, fixtures: otpFx, steps: toSignin, probe: FIT('#su-host'), verify: siVerify('phone'), themes: ['light', 'dark'], mock: null, injections: SI_INJ, note: 'the desk sheet: no approved desktop frame — 16b + contrast' },
  { name: 'SI-web-code-390', width: 390, height: 844, fixtures: otpFx, steps: toCode, probe: FIT('#su-host'), verify: siVerify('code'), themes: ['light', 'dark'], mock: null, injections: SI_INJ, note: 'the code pane: no member-flow frame (guest-checkout f2 is the guest variant) — 16b + contrast' },
  { name: 'SI-web-code-1440', width: 1440, height: 900, fixtures: otpFx, steps: toCode, probe: FIT('#su-host'), verify: siVerify('code'), themes: ['light', 'dark'], mock: null, injections: SI_INJ },
];
SI_SCENES.push(...SI_SCENES.filter((s) => s.width === 390).map((s) => ({ ...s, name: s.name.replace('-390', '-360'), width: 360, height: 780, mock: null, note: 'Codex #142 (slot 11-18): 360 px — the nowrap number / the balanced lines never overflow; 16b + contrast' })));

// ═══ «DIRECCIONES» (b) (84d5f3f13, feat/capp-direcciones): v6 :1845's MEMBER row + «Cambiar» → «Entregar en» over the checkout ═══
const DIRB_PROBE = `(() => { const r = [...document.querySelectorAll('.flow .urow')].find((x) => x.querySelector('[data-addr]')); if (!r) throw new Error('no member address row');
  return { line: r.querySelector('[data-addr]').textContent, sub: (r.querySelector('.t > span') || {}).textContent, act: (r.querySelector('[data-act="co-addr"]') || {}).textContent, guestPin: !!document.querySelector('.flow .urow[data-act="pin"]'), fit: ${FIT('.flow')} }; })()`;
const dirbVerify = (row) => { const p = row.probe;
  if (p.act !== 'Cambiar') throw new Error(`(b): the row's action reads «${p.act}»`);
  if (!/ · /.test(p.line)) throw new Error(`(b): the row reads «${p.line}» (want «{label} · {detected}»)`);
  if (!['Pin confirmado', 'Tocá el mapa para ajustar el pin'].includes(p.sub)) throw new Error(`(b): the pin line reads «${p.sub}»`);
  if (p.guestPin) throw new Error('(b): the guest pin button is drawn for a member');
  fit16b(row, [p.line]); };
const PICK_PROBE = `(() => ({ rows: [...document.querySelectorAll('#layer [data-act="addr-use"]')].map((b) => [b.classList.contains('on'), b.textContent.trim().slice(0, 60)]), fit: ${FIT('#layer')} }))()`;
const pickVerify = (row) => { const p = row.probe; if (!p.rows.length) throw new Error('(b): «Entregar en» has no saved rows'); const on = p.rows.filter((r) => r[0]); if (on.length !== 1 || !p.rows[0][0]) throw new Error(`(b): want ONE row in use (.on), first as v6 draws it — ${JSON.stringify(p.rows)}`); fit16b(row); };
const DIRB_SCENES = [
  { name: 'OW-dir-member-row-390', width: 390, height: 844, seed: MEMBER_SEED(), geo: GEO, fixtures: addrFx, steps: [bookReady, ...toCheckoutBook], probe: DIRB_PROBE, verify: dirbVerify, themes: ['light', 'dark'],
    mock: both(v6Member('Checkout con cuenta (La Musa, premio)')), note: 'RECORDED deviation (advisor): never v6\'s «Pin en el restaurante» for a saved address' },
  { name: 'OW-dir-cambiar-390', width: 390, height: 844, seed: MEMBER_SEED(), geo: GEO, fixtures: addrFx, steps: [bookReady, ...toCheckoutBook, click('[data-act="co-addr"]'), { until: 'document.querySelector("#layer [data-act=addr-use]")', ms: 10000 }, { wait: 500 }],
    probe: PICK_PROBE, verify: pickVerify, themes: ['light', 'dark'], mock: both(v6Member('Inicio', 'document.querySelector(\'[data-act="addr"]\').click();')), note: 'the host\'s ONE renderer (v6 :2181-2183) over the checkout' },
];

// ═══ OFFERS SLICE A (cabc529f9 + 35b6bcd3b, feat/capp-offers-ui) ═══
// The cart = the fixture's (customer-app/fixtures/offer-quote/cart.json: 2× Carnivora, the capp's REAL quote items); the quote = 5f
// f992c28a7's REAL quoteOrder responses for exactly that cart (offer-quote.json scenarios); the store's `offers` decoration = 3a
// c5bbce740's REAL selectOffers over the fixture's live raw offers at their recorded now (refLoader, git in SBS_REPO).
const OFFERS_REF = 'c5bbce7400b01f2fe10eeb23b9f716f7718e89dc';   // refLoader takes the FULL sha
// the decorated x_pizza envelopes, built ONCE at load and ONLY on a tree that carries the fixture (the router's menuOverride is
// synchronous): { [live key]: envelope with menu.offers = 3a's selectOffers(raw, its recorded now) }
const OFFERS_ENV = await (async () => {
  const f = path.join(ROOT, 'customer-app/fixtures/offer-quote/offer-quote.json'); if (!fs.existsSync(f)) return null;
  const Q = JSON.parse(fs.readFileSync(f, 'utf8'));
  const { refLoader } = await import(path.join(ROOT, 'customer-app/test/ref-require.mjs'));
  const SO = refLoader(process.env.SBS_REPO || path.join(os.homedir(), 'Downloads/xpizza-capp-d4'), OFFERS_REF).require('xpizza-functions/catalog/offers-serve.js');
  const out = {};
  for (const [k, lv] of Object.entries(Q.live)) { const env = JSON.parse(JSON.stringify(PROV.x_pizza.envelope)); env.menu.offers = SO.selectOffers({ on: true, live: lv.raw }, lv.now_ms);   // the memo's read: { on, live: marketing_live/{rid} } (readOffers; as capp-ui.test offersEnv)
    if (!env.menu.offers.length) throw new Error(`offers: 3a's selectOffers served none for ${k}`); out[k] = env; }
  return { Q, out };
})();
// changed: the placement is refused with 5f's REAL 409 offer_changed (fixtures/offer-changed, the GATE form — applyConfirmedNetGate,
// cash + card), the order_id echoing the request's (the server's own); every quote AFTER it answers `changed` (the offer gone ⇒ a higher Total)
const offerFx = (scenario, live, changed = null) => () => {
  if (!OFFERS_ENV) throw new Error('offers: customer-app/fixtures/offer-quote is not on this tip (run on feat/capp-offers-ui)');
  const body = OFFERS_ENV.Q.scenarios[scenario], after = changed ? OFFERS_ENV.Q.scenarios[changed] : null; if (!body || (changed && !after)) throw new Error(`offers: no scenario ${scenario} / ${changed}`);
  const OC = changed ? JSON.parse(readText('customer-app/fixtures/offer-changed/offer-changed.json')).scenarios.gate : null;
  let refused = false;
  return { quote: false, menuOverride: (rid) => (rid === 'x_pizza' && live ? { envelope: OFFERS_ENV.out[live], etag: '"sbs-offers"' } : null),
    extra: (req, u) => {
      if (!u.host.endsWith('cloudfunctions.net') || req.method !== 'POST') return null;
      if (u.pathname.endsWith('/quoteOrder')) return json({ ...JSON.parse(JSON.stringify(refused ? after : body)), quote_token: refused ? 'qt_sbs_offers_2' : 'qt_sbs_offers' });
      if (OC && (u.pathname.endsWith('/chargeOnlineOrder') || u.pathname.endsWith('/createOrder'))) {
        let b = null; try { b = JSON.parse(req.postData || 'null'); } catch (_) { b = null; }
        if (!b || typeof b.order_id !== 'string' || refused) return null;   // ONE refusal, for a well-formed placement (anything else fails the run)
        refused = true; return json({ ...OC.body, order_id: b.order_id }, OC.status);
      }
      return null; } };
};
// the fixture cart's dish (cart.json items[0].name), twice through its own «+» (as scenes-owed addMain)
// the shopper's location through the REAL writer (Inicio's address sheet capp-shell-ui.js:1821 → capp-home.js:434 loc-use → :1824-1825 softask → loc-allow → geolocate → setLoc): the store's
// offers quote needs a quotable flow (a confirmed seed pin, capp-ui.js:954/1113), exactly as a shopper who shared it
const locShare = [homeReady, click('[data-act="addr"]'), { until: 'document.querySelector("[data-act=loc-use]")', ms: 10000 }, { wait: 300 }, click('[data-act="loc-use"]'), { until: 'document.querySelector("[data-act=loc-allow]")', ms: 10000 }, { wait: 300 }, click('[data-act="loc-allow"]'),
  { until: '!!localStorage.getItem("capp:guest_loc")', ms: 10000 }, { until: '!document.querySelector("#toast.on")', ms: 8000 }];
const addCart = [{ run: `(() => { const n = ${JSON.stringify('Carnivora')}; const r = [...document.querySelectorAll('[id^="dish-"]')].find((x) => (x.querySelector('.nm') || {}).textContent === n);
  if (!r) throw new Error('premise: ' + n + ' on the menu'); const b = r.querySelector('[data-act="inc"]'); if (!b) throw new Error('premise: its «+»'); b.click(); })()` }, { wait: 400 },
  { run: `(() => { const r = [...document.querySelectorAll('[id^="dish-"]')].find((x) => (x.querySelector('.nm') || {}).textContent === 'Carnivora'); const b = r && r.querySelector('[data-act="inc"]'); if (!b) throw new Error('premise: the second «+»'); b.click(); })()` }, { wait: 600 }];
// marketing-offers / calm-vs-loud: <section class="frame-sec"> by its number; calm-vs-loud's variant A
const offFrame = (file, n, variantA = false) => ({ file, label: `${file.replace('MOCKUP-capp-', '').replace('.html', '')} ${n}${variantA ? ' A' : ''}`, vw: 1500, vh: 1100,
  clip: `(() => { const sec = [...document.querySelectorAll('section.frame-sec')].find((x) => (x.querySelector('h2 .n') || {}).textContent === ${JSON.stringify(String(n))}); if (!sec) throw new Error('no frame ${n}');
  const host = ${variantA ? `(sec.querySelector('.variant .vlabel.a') || {}).closest ? sec.querySelector('.variant .vlabel.a').closest('.variant') : null` : 'sec'}; if (!host) throw new Error('no variant A in ${n}');
  const d = host.querySelector('.device'), fr = host.querySelector('.device .frame'); d.style.padding = '0'; d.style.borderRadius = '0'; d.style.boxShadow = 'none'; d.style.width = '390px'; d.style.height = '844px'; fr.style.borderRadius = '0'; fr.scrollIntoView();
  const r = fr.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const DISC_PROBE = (root) => `(() => { const R = document.querySelector(${JSON.stringify(root)}); if (!R) throw new Error('no ${root}'); const t = R.innerText;
  const row = (lbl) => { const c = [...R.querySelectorAll('div, li, p')].filter((e) => e.textContent.trim().startsWith(lbl) && /L\\s?\\d/.test(e.textContent)).sort((a, b) => a.textContent.length - b.textContent.length)[0];
    return c ? c.textContent.replace(/\\s+/g, ' ').trim() : null; };   // a flex row's spans are separate lines in innerText — the row's own text
  return { disc: row('Descuento'), envio: row('Envío'), fit: ${FIT(root)} }; })()`;
const discVerify = (want) => (row) => { const p = row.probe; if (want === 'disc' && !(p.disc && /2 por 1/.test(p.disc))) throw new Error(`5 A: the Descuento row reads «${p.disc}»`);
  if (want === 'envio' && !(p.envio && /Gratis/.test(p.envio))) throw new Error(`envío offer: the Envío row reads «${p.envio}» (want the struck fee + «Gratis»)`); fit16b(row); };
const NUDGE_PROBE = `(() => { const n = document.getElementById('offer-nudge'); if (!n) throw new Error('no nudge slot'); return { on: n.classList.contains('on'), text: n.textContent.trim(), fit: ${FIT('#offer-nudge')} }; })()`;
const nudgeVerify = (re) => (row) => { const p = row.probe; if (!p.on || !re.test(p.text)) throw new Error(`3 A: the line reads «${p.text}» (on ${p.on})`); fit16b(row, [p.text]); };
const OF_SCENES = [
  { name: 'OF-disc-checkout-390', width: 390, height: 844, fixtures: offerFx('BOGO_DEL', 'BOGO'), geo: GEO, steps: [...openStore('x_pizza'), ...addCart, ...toCheckoutPhone, ...scrollEnd], probe: DISC_PROBE('.flow'), verify: discVerify('disc'), themes: ['light', 'dark'],
    mock: lightOnly(offFrame('MOCKUP-capp-marketing-offers.html', 'Frame 1')), injections: 'QUOTE: 5f f992c28a7 BOGO_DEL · OFFERS: 3a c5bbce740 selectOffers', note: 'the mockup\'s cart is Margherita + Pepperoni; the fixture\'s is 2× Carnivora' },
  { name: 'OF-disc-checkout-1440', width: 1440, height: 900, fixtures: offerFx('BOGO_DEL', 'BOGO'), geo: GEO, steps: [...openStore('x_pizza'), ...addCart, ...toCheckoutDesk], probe: DISC_PROBE('.flow'), verify: discVerify('disc'), themes: ['light', 'dark'], mock: null,
    injections: 'QUOTE: 5f BOGO_DEL · OFFERS: 3a selectOffers', note: 'desk: 16b + contrast' },
  // OF-envio-checkout-390 DROPPED (advisor 11-18): the server never prices an envío offer while the owner's 11-15 hold stands
  // (xpizza-functions/marketing/offer-price.js:36), so its «Envío gratis» is a state no customer can reach (rule 10). Back with the v2 offer.
  { name: 'OF-nudge-under-390', width: 390, height: 844, fixtures: offerFx('UNDER_DEL', 'LPS_UNDER'), geo: GEO, steps: [...locShare, ...openStore('x_pizza'), ...addCart, { until: 'document.querySelector("#offer-nudge.on")', ms: 15000 }, { wait: 400 }], probe: NUDGE_PROBE, verify: nudgeVerify(/^Agregá L /), themes: ['light', 'dark'],
    mock: lightOnly(offFrame('MOCKUP-capp-offers-calm-vs-loud.html', '3', true)), injections: 'QUOTE: 5f UNDER_DEL · OFFERS: 3a selectOffers (LPS_UNDER)' },
  { name: 'OF-nudge-met-390', width: 390, height: 844, fixtures: offerFx('BOGO_DEL', 'BOGO'), geo: GEO, steps: [...locShare, ...openStore('x_pizza'), ...addCart, { until: 'document.querySelector("#offer-nudge.on")', ms: 15000 }, { wait: 400 }], probe: NUDGE_PROBE, verify: nudgeVerify(/^Ahorrás /), themes: ['light', 'dark'],
    mock: null, injections: 'QUOTE: 5f BOGO_DEL · OFFERS: 3a selectOffers (BOGO)', note: 'the «met» line: calm-vs-loud 3 draws it under the La Musa frame — 16b + contrast' },
];
OF_SCENES.push(...OF_SCENES.filter((s) => s.width === 390 && /^OF-disc-checkout/.test(s.name)).map((s) => ({ ...s, name: s.name.replace('-390', '-360'), width: 360, height: 780, mock: null, note: 'Codex #142 (slot 11-18): 360 px — the nowrap number / the balanced lines never overflow; 16b + contrast' })));

// frame 4 (marketing-offers): the member's CARD placement (the web «online» tender) refused offer_changed ⇒ «Entrega & Pago»
// re-quotes ⇒ the HIGHER Total asks «Confirmar» / «Volver» (the sheet only for a higher re-quoted Total)
const OC_PROBE = `(() => { const e = document.querySelector('#layer .errsheet'); if (!e) throw new Error('no offer-changed sheet');
  return { title: (e.querySelector('h2') || {}).textContent, body: (e.querySelector('p') || {}).textContent, acts: [...e.querySelectorAll('.acts button')].map((b) => [b.dataset.act, b.textContent.trim()]), fit: ${FIT('#layer')} }; })()`;
const ocVerify = (row) => { const p = row.probe;
  if (!p.acts.some((a) => a[0] === 'oc-confirm') || !p.acts.some((a) => a[0] === 'lclose')) throw new Error(`frame 4: the actions are ${JSON.stringify(p.acts)}`);
  if (!/L\s?740/.test(p.body || '')) throw new Error(`frame 4: the sheet does not state the re-quoted Total L 740 («${p.body}»)`);
  fit16b(row); };
OF_SCENES.push({ name: 'OF-offer-changed-390', width: 390, height: 844, seed: MEMBER_SEED(), geo: GEO, fixtures: () => { const o = offerFx('BOGO_DEL', 'BOGO', 'OFF_DEL')(); return { ...o, extra: chainExtra(o.extra, memberExtra({ favorites: 'read_empty' })) }; },
  steps: [...openStore('x_pizza'), ...addCart, ...toCheckoutPhone, click('[data-act="pay"][data-val="online"]'), { wait: 400 }, ...pinSet, { until: 'document.querySelector("#cta:not([disabled])")', ms: 15000 }, click('#cta'),
    { until: 'document.querySelector("[data-act=tip-place]")', ms: 10000 }, { wait: 300 }, click('[data-act="tip-place"]'), { wait: 800 },
    { run: `(() => { const g = document.querySelector('#layer [data-act="placing-go"]'); if (g) g.click(); })()` },
    { until: 'document.querySelector("#layer .errsheet [data-act=oc-confirm]")', ms: 20000 }, { wait: 500 }],
  probe: OC_PROBE, verify: ocVerify, themes: ['light', 'dark'], mock: lightOnly(offFrame('MOCKUP-capp-marketing-offers.html', 'Frame 4')),
  injections: 'QUOTE: 5f BOGO_DEL then OFF_DEL · PLACEMENT: 5f\'s REAL 409 offer_changed (gate form) · OFFERS: 3a selectOffers', note: 'a never-checked screen (rule 15); the web card tender' });

// ═══ THE TWO PHONE PICKERS (feat/capp-picker-served 54cb6d23c; PLAN-capp-picker-served-countries r1, advisor 11-16) ═══
// The served list: the REAL capp-phone.js served() of THIS tree, fed by the REAL synced phone-countries.js (the node branch requires it)
// — never a hand-written list. Both pickers must draw exactly those rows, in that order, HN first and selected (+ rule 16b, contrast).
// The bundle is packaged WITH intlPhone (the pickers exist only under it). Mockups: the approved frames drew 10 rows (Panamá, Belice);
// the build draws 8 by owner decision 11-16 — that 2-row delta is the expected diff, not a defect.
const PK_SERVED = MODULE.createRequire(path.join(ROOT, 'customer-app', 'x.js'))('./capp-phone.js').served().map((c) => `${c.name} +${c.cc}`);
const PK_PROBE = (root, rows) => `(() => ({ fit: ${FIT(root)}, rows: [...document.querySelectorAll(${JSON.stringify(rows)})].map((b) => ({ t: [...b.querySelectorAll('.nm, .code')].map((x) => x.textContent.trim()).join(' '), on: b.classList.contains('on') })) }))()`;
const pkVerify = (where) => (row) => { const p = row.probe || {}; const got = (p.rows || []).map((x) => x.t);
  if (JSON.stringify(got) !== JSON.stringify(PK_SERVED)) throw new Error(`${where}: rows ${JSON.stringify(got)} ≠ served ${JSON.stringify(PK_SERVED)}`);
  const on = (p.rows || []).filter((x) => x.on).map((x) => x.t); if (on.join() !== PK_SERVED[0]) throw new Error(`${where}: selected ${JSON.stringify(on)} ≠ the default ${PK_SERVED[0]}`);
  fit16b(row, PK_SERVED.map((t) => t.replace(/ \+\d+$/, ''))); };
// MOCKUP-intl-phone-picker frame 5 (the checkout country sheet): the n-th .frame (0 light, 1 dark) of the section headed «5 · …», its .fr
const pickerF5 = (theme) => ({ file: 'MOCKUP-intl-phone-picker.html', label: `intl-phone-picker frame 5 · ${theme}`, vw: 1400, vh: 1100,
  clip: `(() => { const h = [...document.querySelectorAll('.sec-h h3')].find((x) => x.textContent.trim().startsWith('5 ·')); if (!h) throw new Error('no frame 5');
  const fs = h.closest('.sec-h').nextElementSibling; const f = fs && fs.querySelectorAll(':scope > .frame')[${theme === 'dark' ? 1 : 0}]; if (!f) throw new Error('no ${theme} frame 5');
  const d = f.querySelector('.device .fr') || f.querySelector('.device'); d.scrollIntoView(); const r = d.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const toSuCountry = [...toSignin, click('#su-host [data-su="cc"]'), { until: 'document.querySelectorAll("#su-host .clist .crow").length', ms: 10000 }, { wait: 500 }];
const toCoCountry = [...openStore('x_pizza'), ...addTwo, ...toCheckoutPhone, click('.flow [data-act="cc"]'), { until: 'document.querySelectorAll("#layer .crow").length', ms: 10000 }, { wait: 500 }];
const PK_SCENES = [
  { name: 'PK-signup-country-390', width: 390, height: 844, fixtures: otpFx, steps: toSuCountry, probe: PK_PROBE('#su-host', '#su-host .clist .crow'), verify: pkVerify('signup pane'), themes: ['light', 'dark'], mock: grpFrame('MOCKUP-capp-member-cuenta.html', 'bb'), note: 'the sign-in sheet\'s country pane (Cuenta part B (b)) — 8 served rows vs the frame\'s 10' },
  { name: 'PK-checkout-country-390', width: 390, height: 844, steps: toCoCountry, probe: PK_PROBE('#layer', '#layer .crow'), verify: pkVerify('checkout sheet'), themes: ['light', 'dark'], mock: pickerF5, note: 'the guest checkout «País del número» sheet (picker frame 5) — 8 served rows vs the frame\'s 10' },
];
// ═══ NOTIFICACIONES on the WEB (2b, advisor 11-16: a strict subset — no phone rows, no permission card; no frame of its own) ═══
const NT_WEB_PROBE = `(() => ({ phone: !!document.querySelector('[data-act="push-pref"], .switch[data-k]'), quiet: !!document.querySelector('.px-quiet'),
  heads: [...document.querySelectorAll('.scroller .gh')].map((h) => h.textContent),
  align: [...document.querySelectorAll('.scroller .gh')].map((h) => { const r = h.nextElementSibling, a = h.getBoundingClientRect(), b = r ? r.getBoundingClientRect() : null;
    return b && Math.abs(a.left - b.left) <= 1 && Math.abs(a.width - b.width) <= 1 ? 'ok' : '«' + h.textContent + '» at ' + a.left.toFixed(1) + '+' + a.width.toFixed(1) + ' vs rows ' + (b ? b.left.toFixed(1) + '+' + b.width.toFixed(1) : 'none'); }), sw: [...document.querySelectorAll('.scroller .switch')].map((s) => [s.dataset.act || null, s.getAttribute('aria-checked'), s.getAttribute('aria-disabled')]),
  fit: ${FIT('.scroller')} }))()`;
// each group heading shares its rows' column (left edge + width, to 1 px): at 1440 the rows are the 720-px desk column
const ntWebVerify = (row) => { const p = row.probe;
  if (p.phone || p.quiet) throw new Error(`notifs web: phone rows ${p.phone} / permission card ${p.quiet} (want neither)`);
  if (JSON.stringify(p.heads) !== JSON.stringify(['Pedidos', 'Ofertas'])) throw new Error(`notifs web: groups ${JSON.stringify(p.heads)}`);
  const off = p.align.filter((x) => x !== 'ok'); if (off.length) throw new Error(`notifs web: a group heading is off its rows' column: ${off.join('; ')}`);
  if (JSON.stringify(p.sw) !== JSON.stringify([['promos', 'true', null]])) throw new Error(`notifs web: switches ${JSON.stringify(p.sw)} (want the consent only, on)`);
  fit16b(row, ['Pedidos', 'Ofertas', 'Por WhatsApp', 'Siempre activo: es como te avisamos', 'Por correo y WhatsApp', 'A tu correo y a tu WhatsApp']); };
const toNotifsWeb = [homeReady, { run: `(() => { const b = [...document.querySelectorAll('[data-act="tab"][data-tab="account"]')].find((x) => x.getClientRects().length); if (!b) throw new Error('no visible account tab'); b.click(); })()` },
  { until: 'document.querySelector("[data-act=sub-notifs]")', ms: 15000 }, { wait: 300 }, click('[data-act="sub-notifs"]'), { until: 'document.querySelector("[data-row=promos] .switch")', ms: 10000 }, { wait: 400 }];
const NT_SCENES = [390, 1440].map((w) => ({ name: `NT-web-notifs-${w}`, width: w, height: w === 390 ? 844 : 900, seed: MEMBER_SEED(), fixtures: () => ({ extra: memberExtra({ favorites: 'read_empty' }) }),
  steps: toNotifsWeb, probe: NT_WEB_PROBE, verify: ntWebVerify, themes: ['light', 'dark'], mock: null, note: 'the web member (no app push): 2b minus the phone rows — advisor 11-16, no frame' }));
// ═══ PICKUP CARD ONLY (owner 11-16; MOCKUP-capp-pickup-card-only, advisor rulings 11-16) + EXTRA REMOVED (G2; OWNER-APPROVED
//     MOCKUP-capp-extra-removed, owner 11-16 final copy). No frame is wired for the pixel diff (the two mockups draw annotated crops):
//     each scene asserts its strings + rule 16b, and the frames are compared BY EYE at the review.
// the words of each line box of an element's text (a word's first-character rect top) — a stranded last word is a 16b defect
const LINE_WORDS = `(el) => { const out = []; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const t = n.textContent; const re = /\\S+/g; let m;
  while ((m = re.exec(t))) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + 1); const top = Math.round(r.getClientRects()[0].top); let L = out.find((x) => Math.abs(x.top - top) < 4); if (!L) out.push(L = { top, words: [] }); L.words.push(m[0]); } }
  return out.sort((a, b) => a.top - b.top).map((x) => x.words.join(' ')); }`;
const toPickupMember = [...openStore('x_pizza'), ...addTwo, { run: `document.getElementById('cart-bar').click()` }, { wait: 300 }, click('#layer [data-act="checkout"]'),
  { until: 'document.querySelector(".flow .col-a")', ms: 15000 }, click('[data-act="type"][data-val="pickup"]'), { until: 'document.querySelector(\'[aria-label="Pago"] .paynote\')', ms: 10000 }, { wait: 400 },
  { run: `(() => { const f = document.getElementById('flow'); const p = document.querySelector('[aria-label="Pago"]'); f.scrollTop = p.offsetTop - 120; })()` }, { wait: 300 }];   // the checkout's OWN scroller (never the page)
const PKP_PROBE = `(() => ({ opts: [...document.querySelectorAll('[aria-label="Pago"] [data-act="pay"]')].map((b) => [b.dataset.val, b.getAttribute('aria-pressed')]),
  note: (document.querySelector('[aria-label="Pago"] .paynote') || {}).textContent || null, cta: (document.getElementById('cta') || {}).textContent || null, fit: ${FIT('[aria-label="Pago"]')} }))()`;
const pkpVerify = (row) => { const p = row.probe;
  if (JSON.stringify(p.opts) !== JSON.stringify([['online', 'true']])) throw new Error(`pickup: options ${JSON.stringify(p.opts)} (want the card alone, selected)`);
  if (p.note !== 'Para recoger se paga con tarjeta.') throw new Error(`pickup: the line «${p.note}»`);
  if (!/^Pagar · L /.test(String(p.cta || '').trim())) throw new Error(`pickup: the CTA «${p.cta}»`);
  fit16b(row, ['Pagar en línea', 'Para recoger se paga con tarjeta.']); };
const GUEST_SEED = () => `(() => { localStorage.clear(); return true; })()`;
const BEN_PROBE = `(() => ({ li: [...document.querySelectorAll('.guestcard li')].map((l) => l.textContent.trim()), fit: ${FIT('.guestcard')} }))()`;
const benVerify = (row) => { const p = row.probe;
  if (p.li[0] !== 'Opción de pago en efectivo y tarjeta') throw new Error(`benefit: «${p.li[0]}»`);
  fit16b(row, ['Opción de pago en efectivo y tarjeta', 'Recompensas, promos y envío gratis']); };
// the extra-removed cart: the REAL x_pizza envelope served WITHOUT one extra (as getPublicMenu serves it once the restaurant deletes it),
// the cart saved while it existed (xn = its stored name; none ⇒ the A fallback); optionally the dish renamed long (the 16b stress)
const XP = PROV.x_pizza.envelope.menu;
const TRIM_DISH = XP.dishes.find((d) => d.name === 'Carnivora'), TRIM_EX = (() => { const e = XP.extras.find((x) => x.name === 'Salsa Roja'); return e && String(e.extra_id); })();
const trimEnv = (rename) => { const env = JSON.parse(JSON.stringify(PROV.x_pizza.envelope)); env.menu.extras = env.menu.extras.filter((e) => String(e.extra_id) !== TRIM_EX);
  if (rename) for (const d of env.menu.dishes) if (d.dish_id === TRIM_DISH.dish_id) d.name = rename; return env; };
const trimSeed = ({ name, gone = false }) => () => `(() => { localStorage.clear();
  const lines = [{ key: ${JSON.stringify(String(TRIM_DISH.dish_id))}, qty: 1, ex: [{ ${JSON.stringify(TRIM_EX)}: 1 }], added: 1${name ? `, xn: { ${JSON.stringify(TRIM_EX)}: ${JSON.stringify(name)} }` : ''} }${gone ? ", { key: 'GONE_DISH', qty: 1, ex: [{}], added: 2 }" : ''}];
  localStorage.setItem('capp:x_pizza:cart', JSON.stringify({ v: 2, lines, rid: 'x_pizza', mode: 'delivery' })); return true; })()`;
const trimFx = (rename) => () => ({ menuOverride: (rid) => (rid === 'x_pizza' ? { envelope: trimEnv(rename), etag: '"sbs-trim"' } : null) });
const toTrimCart = [...openStore('x_pizza'), { until: 'document.getElementById("cart-bar")', ms: 15000 }, { wait: 400 }, { run: `document.getElementById('cart-bar').click()` },
  { until: 'document.querySelector("#layer .cartnote")', ms: 10000 }, { wait: 500 }];
const TRIM_PROBE = `(() => { const LW = ${LINE_WORDS}; return { notes: [...document.querySelectorAll('#layer .cartnote')].map((n) => n.textContent.trim()),
  lines: [...document.querySelectorAll('#layer .cartnote .cn-l, #layer .cartnote > span:not(:has(.cn-l))')].map((el) => LW(el)), fit: ${FIT('#layer')} }; })()`;
const trimVerify = (want) => (row) => { const p = row.probe;
  if (JSON.stringify(p.notes) !== JSON.stringify(want)) throw new Error(`trim: notes ${JSON.stringify(p.notes)} (want ${JSON.stringify(want)})`);
  for (const L of p.lines) { if (L.length > 2) throw new Error(`trim 16b: a note runs ${L.length} lines: ${JSON.stringify(L)}`);
    if (L.length === 2 && L[1].split(' ').length < 2) throw new Error(`trim 16b: a stranded last word: ${JSON.stringify(L)}`);
    // owner 11-16: «one sentence per line where it fits» — a sentence end inside a line that goes on is a mid-line sentence join
    for (const ln of L.slice(0, -1).concat(L.length > 1 ? [] : [])) { const w = ln.split(' '); if (w.slice(0, -1).some((x) => /\.$/.test(x))) throw new Error(`trim 16b: two sentences share a line: ${JSON.stringify(L)}`); } }
  fit16b(row); };
const B = (x, d) => `${x} ya no está disponible. Actualizamos tu ${d}.`, A = (d) => `Un extra de tu ${d} ya no está disponible. Lo quitamos del pedido.`;
const PKX_SCENES = [
  { name: 'PKX-pickup-pago-390', width: 390, height: 844, seed: MEMBER_SEED(), geo: GEO, fixtures: () => ({ extra: memberExtra({ favorites: 'read_empty' }) }), steps: toPickupMember, probe: PKP_PROBE, verify: pkpVerify,
    themes: ['light', 'dark'], mock: null, note: 'MOCKUP-capp-pickup-card-only frame 1 — by eye (the mockup draws annotated crops)' },
  { name: 'PKX-guest-benefit-390', width: 390, height: 844, seed: GUEST_SEED(), steps: [homeReady, ...tab('account'), { until: 'document.querySelector(".guestcard li")', ms: 10000 }, { wait: 300 }],
    probe: BEN_PROBE, verify: benVerify, themes: ['light', 'dark'], mock: null, note: 'callout (a): «Opción de pago en efectivo y tarjeta», owner final' },
  /* item 6 (slot 11-18): the focus ring on a sheet's open is the HARNESS's scripted click — a falsifying pair on the same cart: opened by
     el.click() a :focus-visible element exists (the ring the 11-18 shots drew); opened by a REAL pointer tap, none (what a customer sees) */
  ...[['script', true], ['tap', false]].map(([how, ring]) => ({ name: `PKX-trim-B-390-${how}`, width: 390, height: 844, seed: trimSeed({ name: 'Salsa Roja' })(), fixtures: trimFx(null),
    steps: [...toTrimCart.slice(0, -5), { until: 'document.getElementById("cart-bar")', ms: 15000 }, { wait: 400 }, how === 'tap' ? { tap: '#cart-bar' } : { run: `document.getElementById('cart-bar').click()` },
      { until: 'document.querySelector("#layer .cartnote")', ms: 10000 }, { wait: 500 }],
    probe: `(() => ({ ring: !!document.querySelector(':focus-visible'), on: document.activeElement && (document.activeElement.getAttribute('aria-label') || document.activeElement.className || document.activeElement.tagName) }))()`,
    verify: (row) => { if (row.probe.ring !== ring) throw new Error(`item 6 (${how}): a :focus-visible element ${row.probe.ring ? 'IS' : 'is NOT'} drawn (on «${row.probe.on}») — expected ${ring ? 'one' : 'none'}`); },
    themes: ['light'], mock: null, note: `item 6: the cart opened by ${how === 'tap' ? 'a real pointer tap' : 'a scripted el.click()'} — focus ring ${ring ? 'expected (the harness artifact)' : 'absent'}` })),
  { name: 'PKX-trim-B-390', width: 390, height: 844, seed: trimSeed({ name: 'Salsa Roja' })(), fixtures: trimFx(null), steps: toTrimCart, probe: TRIM_PROBE,
    verify: trimVerify([B('Salsa Roja', 'Carnivora')]), themes: ['light', 'dark'], mock: null, note: 'MOCKUP-capp-extra-removed variant B — by eye' },
  { name: 'PKX-trim-A-390', width: 390, height: 844, seed: trimSeed({})(), fixtures: trimFx(null), steps: toTrimCart, probe: TRIM_PROBE,
    verify: trimVerify([A('Carnivora')]), themes: ['light', 'dark'], mock: null, note: 'variant A (no stored name)' },
  { name: 'PKX-trim-long-390', width: 390, height: 844, seed: trimSeed({ name: 'Orilla rellena de queso' })(), fixtures: trimFx('Carnívora Suprema'), steps: toTrimCart, probe: TRIM_PROBE,
    verify: trimVerify([B('Orilla rellena de queso', 'Carnívora Suprema')]), themes: ['light', 'dark'], mock: null, note: 'the long-name stress (owner 11-16): text-wrap: pretty' },
  { name: 'PKX-trim-stack-390', width: 390, height: 844, seed: trimSeed({ name: 'Salsa Roja', gone: true })(), fixtures: trimFx(null), steps: toTrimCart, probe: TRIM_PROBE,
    verify: trimVerify(['1 plato ya no está disponible', B('Salsa Roja', 'Carnivora')]), themes: ['light', 'dark'], mock: null, note: 'stacked with the dish-gone pill' },
];
if (!TRIM_DISH || !TRIM_EX) throw new Error('owed2 PKX: the x_pizza envelope lacks Carnivora / Salsa Roja');
// ═══ PAY LABELS (owner 11-17; MOCKUP-capp-pay-labels r0, fix/capp-pay-labels): the «Pago» rows' bold label in ink (it inherited the .txt
// wrapper's muted grey), «Recomendado» the accent at 11 px; the sub-lines stay muted 13 px. Measured in Chrome's own cascade (resolved
// colours), + 16b fit and «Recomendado» on the label's line. Phone scenes pair with the mockup's «After» crop of the same theme. ═══
const PLMOCK = 'MOCKUP-capp-pay-labels.html';
const plFrame = (tag) => (theme) => ({ file: PLMOCK, label: `pay-labels r0 ${tag} · After · ${theme === 'dark' ? 'Dark' : 'Light'}`, vw: 1400, vh: 1100,
  clip: `(() => { const want = ${JSON.stringify(tag)} + ' · After · ' + ${JSON.stringify(theme === 'dark' ? 'Dark' : 'Light')};
  const l = [...document.querySelectorAll('figure.mk .lbl')].find((x) => x.textContent.trim() === want); if (!l) throw new Error('no pay-labels frame ' + want);
  const fr = l.closest('figure').querySelector('.device .frame'); fr.scrollIntoView(); const r = fr.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const openPay = [{ run: `(() => { const b = document.querySelector('[aria-label="Pago"] [data-act="showpay"]'); if (b) b.click(); return true; })()` },
  { until: 'document.querySelector(\'[aria-label="Pago"] .optrow\')', ms: 10000 }, { wait: 400 },
  { run: `(() => { const f = document.getElementById('flow'), p = document.querySelector('[aria-label="Pago"]'); if (f && f.scrollHeight > f.clientHeight) f.scrollTop = p.offsetTop - 120; return true; })()` }, { wait: 300 }];
const toPayPhone = [...openStore('x_pizza'), ...addTwo, { run: `document.getElementById('cart-bar').click()` }, { wait: 300 }, click('#layer [data-act="checkout"]'),
  { until: 'document.querySelector(".flow .col-a")', ms: 15000 }];
const toPayDesk = [...openStore('x_pizza'), ...addTwo, ...toCheckoutDesk];
const toPickup = [click('[data-act="type"][data-val="pickup"]'), { until: 'document.querySelector(\'[aria-label="Pago"] .paynote\')', ms: 10000 }, { wait: 300 }];
const PL_PROBE = `(() => { const cs = (e) => (e ? getComputedStyle(e) : null);
  const opts = [...document.querySelectorAll('[aria-label="Pago"] .opt')].map((o) => { const b = o.querySelector('.txt b'), rec = o.querySelector('.txt .rec'), sub = o.querySelector('.txt > span');
    const top = (n) => { const r = document.createRange(); r.selectNodeContents(n); return Math.round(r.getClientRects()[0].top); };
    return { val: o.dataset.val, row: cs(o).color, label: cs(b).color, labelPx: cs(b).fontSize, sub: cs(sub).color, subPx: cs(sub).fontSize,
      rec: rec ? [cs(rec).color, cs(rec).fontSize, Math.abs(top(rec) - top(b.firstChild)) < 6] : null }; });
  return { opts, fit: ${FIT('[aria-label="Pago"]')} }; })()`;
const plVerify = (vals, oneLine) => (row) => { const o = row.probe.opts;
  if (JSON.stringify(o.map((x) => x.val)) !== JSON.stringify(vals)) throw new Error(`pay labels: rows ${JSON.stringify(o.map((x) => x.val))}`);
  for (const x of o) { if (x.label !== x.row) throw new Error(`pay labels: the ${x.val} label is ${x.label}, not the row's ink ${x.row}`);
    if (x.labelPx !== '15px' || x.subPx !== '13px') throw new Error(`pay labels: sizes ${x.labelPx} / ${x.subPx}`);
    if (x.sub === x.label) throw new Error(`pay labels: the ${x.val} sub-line is not muted`); }
  const r = o.find((x) => x.rec); if (vals.length > 1) { if (!r || r.rec[1] !== '11px' || r.rec[0] === r.sub || r.rec[0] === r.label || !r.rec[2]) throw new Error(`pay labels: «Recomendado» ${JSON.stringify(r && r.rec)}`); }
  else if (r) throw new Error('pay labels: «Recomendado» on the one pickup row');
  fit16b(row, oneLine); };
const PL_DEL = ['online', 'cash'], PL_DEL_1L = ['Pagar en línea', 'Efectivo al entregar'], PL_PK_1L = ['Pagar en línea', 'Para recoger se paga con tarjeta.'];
const plScene = (name, width, steps, vals, oneLine, mock, note) => ({ name, width, height: width > 400 ? 900 : 844, seed: MEMBER_SEED(), geo: GEO, fixtures: () => ({ extra: memberExtra({ favorites: 'read_empty' }) }),
  steps, probe: PL_PROBE, verify: plVerify(vals, oneLine), themes: ['light', 'dark'], mock, note });
const PL_SCENES = [
  plScene('PL-delivery-member-390', 390, [...toPayPhone, ...openPay], PL_DEL, PL_DEL_1L, plFrame('1'), 'MOCKUP-capp-pay-labels r0 frame 1 After (an annotated crop: by eye)'),
  plScene('PL-pickup-member-390', 390, [...toPayPhone, ...toPickup, ...openPay], ['online'], PL_PK_1L, plFrame('2'), 'MOCKUP-capp-pay-labels r0 frame 2 After (an annotated crop: by eye)'),
  plScene('PL-delivery-member-1440', 1440, [...toPayDesk, ...openPay], PL_DEL, PL_DEL_1L, null, 'desk: no mockup frame — 16b + the measured colours'),
  plScene('PL-pickup-member-1440', 1440, [...toPayDesk, ...toPickup, ...openPay], ['online'], PL_PK_1L, null, 'desk: no mockup frame — 16b + the measured colours'),
];
// ═══ LOCATION-OFF BANNER (owner 11-18: MOCKUP-capp-location-off-banner.html option A, sand + the sand hairline, on the checkout AND
// Inicio; feat/capp-location-banner) ═══ — scenes without `geo` run with the permission DENIED (the drawn «Ubicación desactivada» row).
// The probe reads the row's COMPUTED colours (the theme's sand pair + its hairline, «Activar» in sand) and its text fit; the mockup draws
// the checkout only (390 in its device frame, 1280 desktop), so Inicio is judged by the probe — the same values as the checkout's.
const LOCMK = 'MOCKUP-capp-location-off-banner.html';
const locMock = (kind) => (theme) => ({ file: LOCMK, label: `location-off A · ${kind} · ${theme}`, vw: 1600, vh: 1200,
  run: `(() => { document.querySelectorAll('.toc').forEach((e) => { e.style.display = 'none'; }); document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); })()`,
  clip: kind === 'phone'
    ? `(() => { const f = document.querySelector('[data-phone="va th-${theme}"]'); if (!f) throw new Error('no option-A phone ${theme}'); const d = f.closest('.device'); d.style.width = '410px'; d.style.height = '864px'; d.style.maxWidth = 'none'; f.scrollIntoView(); const r = f.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()`
    : `(() => { const f = document.querySelector('[data-desk="va th-${theme}"]'); if (!f) throw new Error('no option-A desk ${theme}'); document.documentElement.style.setProperty('--s', '1'); const b = f.closest('.dkbox'); b.style.width = '1280px'; b.style.height = '800px'; b.parentElement.style.width = '1280px'; f.scrollIntoView(); const r = f.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const LOC_PROBE = `(() => { const rows = [...document.querySelectorAll('.locrow')].filter((x) => x.getClientRects().length); if (rows.length !== 1) throw new Error('want ONE visible .locrow, got ' + rows.length);
  const r = rows[0], b = r.querySelector('button'), cs = getComputedStyle(r), bs = getComputedStyle(b), ic = r.querySelector('svg'), box = r.getBoundingClientRect();
  return { text: r.textContent.trim(), bg: cs.backgroundColor, color: cs.color, shadow: cs.boxShadow, btn: bs.color, btnText: b.textContent.trim(), icon: ic ? getComputedStyle(ic).color : null,
    h: Math.round(box.height), fit: ${FIT('.locrow')} }; })()`;
const SAND = { light: { bg: 'rgb(247, 238, 229)', ink: 'rgb(122, 74, 36)', line: 'rgb(230, 210, 190)' }, dark: { bg: 'rgb(43, 33, 25)', ink: 'rgb(230, 188, 147)', line: 'rgb(81, 64, 47)' } };
const locVerify = (row) => { const p = row.probe, w = SAND[row.theme];
  if (p.text !== 'Ubicación desactivadaActivar' && p.text !== 'Ubicación desactivada Activar') throw new Error(`LOC: the row reads «${p.text}» (copy unchanged: «Ubicación desactivada» + «Activar»)`);
  if (p.bg !== w.bg) throw new Error(`LOC: the fill is ${p.bg} (want sand ${w.bg})`);
  if (p.color !== w.ink || p.icon !== w.ink) throw new Error(`LOC: text ${p.color} / icon ${p.icon} (want sand ${w.ink})`);
  if (p.btn !== w.ink) throw new Error(`LOC: «Activar» is ${p.btn} (want sand ${w.ink})`);
  if (!(p.shadow.includes(w.line) && /inset/.test(p.shadow) && /\b1px\b/.test(p.shadow))) throw new Error(`LOC: the hairline is «${p.shadow}» (want inset 1px ${w.line})`);
  fit16b(row, ['Ubicación desactivada', 'Activar']); };
const locSc = (name, width, height, steps, mock) => ({ name, width, height, steps: [...steps, { until: 'document.querySelector(".locrow")', ms: 15000 }, { wait: 400 }], probe: LOC_PROBE, verify: locVerify, themes: ['light', 'dark'], ...(mock ? { mock } : {}) });
// «Usar mi ubicación actual» first shows the soft-ask (v6's explainer); its «Usar mi ubicación» asks the browser — DENIED here ⇒ the row
const toInicioDenied = [homeReady, click('[data-act="addr"]'), { until: 'document.querySelector("#layer [data-act=loc-use]")', ms: 10000 }, click('#layer [data-act="loc-use"]'),
  { until: 'document.querySelector("#layer [data-act=loc-allow]")', ms: 10000 }, click('#layer [data-act="loc-allow"]')];
const LOC_SCENES = [
  locSc('LOC-checkout-390', 390, 844, [...openStore('x_pizza'), ...addTwo, ...toCheckoutPhone], locMock('phone')),
  locSc('LOC-checkout-360', 360, 780, [...openStore('x_pizza'), ...addTwo, ...toCheckoutPhone]),
  locSc('LOC-checkout-1280', 1280, 800, [...openStore('x_pizza'), ...addTwo, ...toCheckoutDesk], locMock('desk')),
  locSc('LOC-inicio-390', 390, 844, toInicioDenied),
  locSc('LOC-inicio-360', 360, 780, toInicioDenied),
  locSc('LOC-inicio-1280', 1280, 800, toInicioDenied),
];
// ═══ DIRECCIONES r3 — CONFIRM-FIRST (owner-APPROVED PROTO-capp-direcciones-confirm-first.html; feat/capp-direcciones-r3) ═══
// The two NEW states only (the rows, sheet and page are v6's, checked in OW-dir-*): (1) a pick in flight — the spinner in the tapped
// row's right slot, every other address control aria-disabled, «en uso» unmoved; (2) a failed pick — the sand line on the list where it
// was made, «en uso» unmoved. SERVER: fixtures/addr (3a's real handlers @805a5015): the profile = profile_default_casa (Trabajo + Casa,
// Casa in use); the pick of Trabajo is HELD (use_trabajo's 200, answered after 9 s — under the app's 12 s cap; the frame is taken first)
// or REFUSED (use_trabajo_late: the real 409 stale_address; the owned re-read then serves Casa ⇒ the sand line).
// MOCK: the prototype's own state machine (window.__proto): pick() on «Trabajo» (a2), its timer cleared ⇒ frozen in flight; or the
// next pick refused and settled at once. The prototype draws 4 addresses (the fixture has 2): a recorded content diff, not a layout one.
const DIR3_TRABAJO = 'a_67588898c418';   // fixtures/addr/addr.json use_trabajo.req.id (verified by the probe: the tapped row reads «Trabajo»)
const DIR3_SAND = 'No pudimos cambiar la dirección. Probá de nuevo.';
const dir3Fx = (mode) => () => { const A = JSON.parse(readText('customer-app/fixtures/addr/addr.json')).scenarios, inner = addrFx();
  if (!A.use_trabajo || !A.use_trabajo_late || A.use_trabajo.req.id !== DIR3_TRABAJO) throw new Error('dir3: fixtures/addr is not the CAS fixture (run on feat/capp-direcciones-r3)');
  return { ...inner, extra: (req, u) => {
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/useMyAddress') && req.method === 'POST') {
      const sc = mode === 'hold' ? A.use_trabajo : A.use_trabajo_late;
      return { ...json(sc.body, sc.status), ...(mode === 'hold' ? { delay: 9000 } : {}) };
    }
    return inner.extra(req, u); } }; };
const vclick = (sel) => ({ run: `(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length); if (!b) throw new Error('no visible ' + ${JSON.stringify(sel)}); b.click(); })()` });
const dir3Settle = (root, mode) => [vclick(`${root} [data-act="addr-use"][data-id="${DIR3_TRABAJO}"]`),
  { until: mode === 'hold' ? `document.querySelector('${root} .addrspin')` : `document.querySelector('${root} .sandline')`, ms: 15000 }, { wait: 400 }];
const toDir3Page = [homeReady, bookReady, ...tab('account'), { until: 'document.querySelector("[data-act=addresses]")', ms: 8000 }, vclick('[data-act="addresses"]'),
  { until: 'document.querySelector(".addrlist [data-act=addr-use]")', ms: 8000 }];
const toDir3Inicio = [homeReady, bookReady, { wait: 400 }, vclick('[data-act="addr"]'), { until: 'document.querySelector("#layer [data-act=addr-use]")', ms: 15000 }];
const toDir3Co = [bookReady, ...toCheckoutBook, click('[data-act="co-addr"]'), { until: 'document.querySelector("#layer [data-act=addr-use]")', ms: 10000 }];
// asm13 owed (advisor 11-23): the checkout's «Cambiar» at 1280 — the desktop checkout (scenes.mjs toCheckoutDesk) of the SAME store as the
// phone route (toCheckoutBook opens la_musa), then the same priced-Total wait before «Cambiar»
const toDir3CoDesk = [bookReady, ...openStore('la_musa'), ...addTwo, ...toCheckoutDesk, { until: '/Total\\s*L\\s*[1-9]/.test(document.querySelector(".flow").innerText)', ms: 15000 },
  { wait: 400 }, click('[data-act="co-addr"]'), { until: 'document.querySelector("#layer [data-act=addr-use]")', ms: 10000 }];
// the probe: every address row (its label, in use, busy, spinner, disabled), the list's other controls (disabled?), the sand line, 16b
const DIR3_PROBE = (root) => `(() => { const R = document.querySelector(${JSON.stringify(root)}); if (!R) throw new Error('no ${root}');
  const lab = (b) => { const t = b.querySelector('.t b'); return (t ? t.textContent : [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('')).trim(); };
  const rows = [...R.querySelectorAll('[data-act="addr-use"]')].filter((b) => b.getClientRects().length).map((b) => ({ label: lab(b), on: b.classList.contains('on') || / · en uso$/.test(lab(b)),
    busy: b.getAttribute('aria-busy') === 'true', spin: !!b.querySelector('.addrspin'), dis: b.getAttribute('aria-disabled') === 'true', op: getComputedStyle(b).opacity,
    nav: b.classList.contains('navrow'), line: b.classList.contains('navrow') ? ((b.querySelector(':scope > span') || {}).textContent || '').trim() : null, ovf: b.scrollWidth > b.clientWidth + 1 }));
  // cosheet D1 (the confirm-first prototype .navrow>span{margin-left:auto}): an icon row's label sits BESIDE its icon (the inline 10px),
  // never pushed toward the middle — the px between the icon's right edge and the label text's left edge
  const gaps = [...R.querySelectorAll('.navrow[data-act="loc-use"], .navrow[data-act="addr-new"]')].filter((b) => b.getClientRects().length).map((b) => {
    const i = b.querySelector('svg'), t = [...b.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()); if (!i || !t) return [b.dataset.act, null];
    const rg = document.createRange(); rg.selectNodeContents(t); return [b.dataset.act, Math.round(rg.getBoundingClientRect().left - i.getBoundingClientRect().right)]; });
  const others = [...R.querySelectorAll('[data-act="addr-new"], [data-act="loc-use"]')].filter((b) => b.getClientRects().length).map((b) => [b.dataset.act, b.getAttribute('aria-disabled') === 'true', getComputedStyle(b).opacity]);
  const sand = [...R.querySelectorAll('.sandline')].filter((x) => x.getClientRects().length).map((x) => [x.textContent.trim(), x.getAttribute('role')]);
  return { rows, others, sand, gaps, fit: ${FIT(root)} }; })()`;
const dir3Verify = (mode) => (row) => { const p = row.probe;
  if (p.rows.length !== 2) throw new Error(`dir3: ${p.rows.length} address rows (want the fixture's 2)`);
  const on = p.rows.filter((r) => r.on); if (on.length !== 1 || !/^Casa\b/.test(on[0].label)) throw new Error(`dir3: in use = ${JSON.stringify(on)} (want Casa only — nothing switched)`);
  const spin = p.rows.filter((r) => r.spin || r.busy);
  if (mode === 'hold') {
    if (spin.length !== 1 || !spin[0].spin || !spin[0].busy || !/^Trabajo\b/.test(spin[0].label)) throw new Error(`dir3: in flight, want ONE spinner on «Trabajo» (aria-busy), got ${JSON.stringify(spin)}`);
    if (!p.rows.every((r) => r.dis) || !p.others.length || !p.others.every((o) => o[1])) throw new Error(`dir3: in flight, every other control is aria-disabled — rows ${JSON.stringify(p.rows.map((r) => r.dis))}, others ${JSON.stringify(p.others)}`);
    if (p.sand.length) throw new Error('dir3: a sand line while the pick is in flight');
    // Codex #258 P2: the COMPUTED strength in the real render — the busy row full (the prototype's [aria-busy]{opacity:1}), every other control dimmed
    const ops = [...p.rows.map((r) => [r.label, r.busy, r.op]), ...p.others.map((o) => [o[0], false, o[2]])];
    if (ops.some(([, busy, op]) => (busy ? op !== '1' : op !== '0.45'))) throw new Error(`dir3: in flight, the busy row at opacity 1 and every other control at .45 — ${JSON.stringify(ops)}`);
  } else {
    if (spin.length || p.rows.some((r) => r.dis) || p.others.some((o) => o[1])) throw new Error('dir3: after the failure the list is live again (no spinner, nothing disabled)');
    if (p.sand.length !== 1 || p.sand[0][0] !== DIR3_SAND || p.sand[0][1] !== 'status') throw new Error(`dir3: want ONE sand line «${DIR3_SAND}» (role=status), got ${JSON.stringify(p.sand)}`);
  }
  // D1: the icon rows' labels beside their icons (10px inline margin; a centred label is ~100px+ away)
  const far = (p.gaps || []).filter(([, g]) => g === null || g < 6 || g > 16); if (far.length) throw new Error(`dir3: an icon row's label is not beside its icon (px) ${JSON.stringify(far)}`);
  // D2: a sheet row keeps its address (also while it spins), and no row overflows its width (16b at 390)
  const lost = p.rows.filter((r) => r.nav && !r.line); if (lost.length) throw new Error(`dir3: a sheet row lost its address ${JSON.stringify(lost.map((r) => [r.label, r.busy]))}`);
  const ovf = p.rows.filter((r) => r.ovf); if (ovf.length) throw new Error(`dir3: a row overflows its width ${JSON.stringify(ovf.map((r) => r.label))}`);
  fit16b(row); };
const DIR3_MK = 'PROTO-capp-direcciones-confirm-first.html';
// where: 'addresses' | 'checkout' | 'home' (the sheet opened over it for 'sheet'); the phone frame sized like proto-fit (410×864 ⇒ #app 390×844)
const dir3Mock = (where, sheet, mode) => (theme) => ({ file: DIR3_MK, label: `confirm-first proto · ${where}${sheet ? ' + sheet' : ''} · ${mode} · ${theme}`, vw: 1600, vh: 1200,
  run: `(() => { const P = window.__proto; if (!P) throw new Error('no __proto'); P.S.theme = ${JSON.stringify(theme)}; P.S.lat = 'typ'; P.S.refuseNext = ${mode === 'refuse'}; P.go(${JSON.stringify(where)});
    ${sheet ? "P.S.layer = 'addr'; P.render();" : ''} P.pick('a2', ${JSON.stringify(sheet ? 'sheet' : 'addresses')}); clearTimeout(P.S.pending.timer); ${mode === 'refuse' ? 'P.settle();' : 'P.render();'}
    const d = document.querySelector('.device'); d.style.width = '410px'; d.style.height = '864px'; d.style.maxWidth = 'none'; })()`,
  clip: `(() => { const a = document.getElementById('app'); a.scrollIntoView(); const r = a.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const dir3Sc = (name, width, height, steps, root, mode, mock, note) => ({ name, width, height, seed: MEMBER_SEED(), geo: GEO, fixtures: dir3Fx(mode),
  steps: [...steps, ...dir3Settle(root, mode)], probe: DIR3_PROBE(root), verify: dir3Verify(mode), themes: ['light', 'dark'], ...(mock ? { mock } : {}), note });
// slot 11-23 (Codex #260 P2-2, the browser proof): noOrphan ALWAYS glues the last pair; a pair wider than the line breaks inside the
// word (overflow-wrap). The real writer's profile (fixtures/addr profile_default_casa) with Trabajo's details made long: a realistic pair
// that fits, and a pathological pair wider than any phone line. Want: no overflow (row or page), no clipped text, no orphan; only the
// pathological pair's own words may split.
const LONG_REAL = 'Frente al estacionamiento subterráneo', LONG_PATHO = 'Bodega Supercalifragilisticoespialidoso Internacionalizaciones';
const longFx = (details) => () => { const A = JSON.parse(readText('customer-app/fixtures/addr/addr.json')).scenarios, inner = addrFx();
  const body = JSON.parse(JSON.stringify(A.profile_default_casa.body)), t = body.addresses.find((x) => x.id === DIR3_TRABAJO);
  if (!t) throw new Error('long: no Trabajo row in profile_default_casa'); t.details = details;
  return { ...inner, extra: (req, u) => (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyProfile') && req.method === 'GET' ? json(body, 200) : inner.extra(req, u)) }; };
const LONG_PROBE = `(() => ({ fit: ${FIT('#app .addrlist')}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
  row: (() => { const r = document.querySelector('.addrlist [data-id="${DIR3_TRABAJO}"]'), b = r.getBoundingClientRect(), s = r.querySelector('.t > span'), c = s.getBoundingClientRect();
    return { sub: s.textContent, spill: Math.round(Math.max(0, c.right - b.right) * 10) / 10, sw: s.scrollWidth - s.clientWidth }; })() }))()`;
const longVerify = (details, splitOk) => (row) => { const p = row.probe, words = details.split(' '), want = words.slice(0, -1).join(' ') + ' ' + words[words.length - 1];
  if (!p.row.sub.endsWith(want)) throw new Error(`long: the sub-line «${p.row.sub}» does not end with the glued «${want}»`);
  if (p.hs > 0) throw new Error(`long: the page scrolls sideways by ${p.hs}px`);
  if (p.row.spill > 0 || p.row.sw > 0) throw new Error(`long: the sub-line spills past its row (${p.row.spill}px, scroll ${p.row.sw}px)`);
  // the declared exception (advisor ruling 11-23, 6c): ONLY the pathological scene, ONLY its own ~40-letter words — a glued pair wider than
  // the line breaks inside the word, so the word's tail may stand alone on the last line. A real address cannot hold such a word; cosmetic
  const fit = p.fit.map((x) => (splitOk && x.broken && x.broken.length && x.broken.every((w) => splitOk.includes(w)) ? { ...x, broken: [], orphan: false } : x));
  fit16b({ probe: { fit } }); };
const longSc = (name, width, details, splitOk) => ({ name, width, height: 844, seed: MEMBER_SEED(), geo: GEO, fixtures: longFx(details), steps: [...toDir3Page, { wait: 400 }],
  probe: LONG_PROBE, verify: longVerify(details, splitOk), themes: ['light', 'dark'], note: 'Codex #260: the glued pair in the real browser — no frame, the probe + 16b' });
const LONG_SCENES = ['390', '360'].flatMap((w) => [longSc(`LONG-real-${w}`, +w, LONG_REAL, null), longSc(`LONG-patho-${w}`, +w, LONG_PATHO, LONG_PATHO.split(' ').slice(1))]);
// ═══ BOOK-STATE (PLAN-capp-book-state r0, OWNER-APPROVED 11-23 — MOCKUP-capp-book-state, Q1–Q5 all (a)): a member's FIRST sign-in on
// this phone (no device copy) — the real profile fixture (fixtures/addr profile_default_casa) HELD (loading), REFUSED (unreadable), or
// SLOW (the open list fills in place once). Frames B1 / C / E1 / E2 / D of the approved mockup ═══
const BOOK_MK = 'MOCKUP-capp-book-state.html';
const bookMock = (id, i) => (theme) => ({ file: BOOK_MK, label: `book-state mockup · ${id} · ${theme}`, vw: 1320, vh: 1000,
  run: `(() => { document.documentElement.dataset.theme = 'light'; })()`,
  clip: `(() => { const f = [...document.querySelectorAll('#${id} figure.mk')][${i} + ${theme === 'dark' ? 1 : 0}]; if (!f) throw new Error('no ${id} frame');
    const d = f.querySelector('.device .frame'); d.scrollIntoView(); const r = d.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const bookFx = (mode) => () => { const A = JSON.parse(readText('customer-app/fixtures/addr/addr.json')).scenarios, inner = addrFx(), sc = A.profile_default_casa;
  return { ...inner, extra: (req, u) => {
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyProfile') && req.method === 'GET')
      return mode === 'fail' ? json({ error: 'unavailable' }, 503) : { ...json(sc.body, sc.status), delay: mode === 'hold' ? 30000 : 3500 };
    return inner.extra(req, u); } }; };
// Codex #271 / advisor 11-23: NO CLS claim. The shell re-renders a screen with innerHTML and the Layout Instability API never scores NEW
// nodes, so CLS cannot see the fill-in-place move. The honest metric: «Agregar dirección»'s position before vs after (BOOK_MARK + `move`)
const BOOK_MARK = { run: `(() => { const a = document.querySelector('.addrlist [data-act="addr-new"]'), l = document.querySelector('.addrlist .aload');
  window.__bkBefore = { addY: Math.round(a.getBoundingClientRect().top * 10) / 10, lineH: Math.round(l.getBoundingClientRect().height * 10) / 10 }; })()` };
const BOOK_PROBE = (root) => `(() => { const R = document.querySelector(${JSON.stringify(root)}); if (!R) throw new Error('no ${root}');
  const add = R.querySelector('[data-act="addr-new"]'), loc = R.querySelector('[data-act="loc-use"]'), sl = R.querySelector('.sandline.act');
  return { load: (R.querySelector('.aload') || {}).textContent || null, sand: sl ? [...sl.children].map((c) => c.textContent.trim()).join(' ') : null,   /* the line and its «Reintentar» are separate elements (no text node between them) */ rows: R.querySelectorAll('[data-act="addr-use"]').length,
    add: add ? add.getAttribute('aria-disabled') : 'none', addOp: add ? getComputedStyle(add).opacity : null, loc: loc ? loc.getAttribute('aria-disabled') : 'none',
    label: (document.querySelector('.addr-btn') || { getAttribute: () => null }).getAttribute('aria-label'),
    move: window.__bkBefore && add ? (() => { const rowsH = [...R.querySelectorAll('.addrlist [data-act="addr-use"]')].map((r) => Math.round(r.getBoundingClientRect().height * 10) / 10);
      const after = Math.round(add.getBoundingClientRect().top * 10) / 10; return { before: window.__bkBefore.addY, after, moved: Math.round((after - window.__bkBefore.addY) * 10) / 10, lineH: window.__bkBefore.lineH, rowsH }; })() : null,
    fit: ${FIT(root)} }; })()`;
const bookVerify = (want) => (row) => { const p = row.probe;
  if (want.load !== undefined && p.load !== want.load) throw new Error(`book: loading line ${JSON.stringify(p.load)} (want ${JSON.stringify(want.load)})`);
  if (want.sand !== undefined && p.sand !== want.sand) throw new Error(`book: unreadable line ${JSON.stringify(p.sand)} (want ${JSON.stringify(want.sand)})`);
  if (p.rows !== want.rows) throw new Error(`book: ${p.rows} address rows (want ${want.rows})`);
  if (p.add !== want.add) throw new Error(`book: «Agregar dirección» aria-disabled=${p.add} (want ${want.add})`);
  if (want.add === 'true' && p.addOp !== '0.45') throw new Error(`book: the waiting «Agregar dirección» is drawn at opacity ${p.addOp} (want the .45 dim)`);
  if (want.loc !== undefined && p.loc !== want.loc) throw new Error(`book: «Usar mi ubicación actual» aria-disabled=${p.loc} (want live)`);
  if (want.move) {   // advisor ruling (a) 11-23 (owner Q5: fills in place once): the ONE move, asserted and reported — never claimed away
    const m = p.move; if (!m) throw new Error('book: no position recorded before the book landed');
    const expect = Math.round((m.rowsH.reduce((x, y) => x + y, 0) - m.lineH) * 10) / 10;
    if (m.rowsH.length !== want.rows || Math.abs(m.moved - expect) > 1) throw new Error(`book: «Agregar dirección» moved ${m.moved}px (want the rows minus the loading line = ${expect}px) ${JSON.stringify(m)}`);
    row.note = `${row.note || ''} · «Agregar dirección» ${m.before}→${m.after}px: moved ${m.moved}px = ${m.rowsH.length} rows (${m.rowsH.join(' + ')}) − the loading line (${m.lineH}); (N−1) rows ≈ ${Math.round(m.rowsH.slice(1).reduce((x, y) => x + y, 0))}px`.trim(); }
  fit16b(row); };
const toBookPage = [homeReady, ...tab('account'), { until: 'document.querySelector("[data-act=addresses]")', ms: 8000 }, vclick('[data-act="addresses"]'), { until: 'document.querySelector(".addrlist")', ms: 8000 }];
const toBookSheet = [homeReady, { wait: 400 }, vclick('[data-act="addr"]'), { until: 'document.querySelector("#layer nav")', ms: 8000 }];
const BOOK_LOAD = 'Cargando tus direcciones…', BOOK_FAIL = 'No pudimos cargar tus direcciones. Reintentar';
const bookSc = (name, width, height, mode, steps, root, want, mock, note) => ({ name, width, height, seed: MEMBER_SEED(), geo: GEO, fixtures: bookFx(mode),
  steps, probe: BOOK_PROBE(root), verify: bookVerify(want), themes: ['light', 'dark'], ...(mock ? { mock } : {}), note });
const BOOK_SCENES = [
  bookSc('BOOK-pending-page-390', 390, 844, 'hold', [...toBookPage, { until: 'document.querySelector(".addrlist .aload")', ms: 8000 }, { wait: 300 }], '#app', { load: BOOK_LOAD, rows: 0, add: 'true' }, bookMock('fB', 0), 'Q1 (a) + Q2 (a): frame B1'),
  bookSc('BOOK-pending-page-1280', 1280, 800, 'hold', [...toBookPage, { until: 'document.querySelector(".addrlist .aload")', ms: 8000 }, { wait: 300 }], '#app', { load: BOOK_LOAD, rows: 0, add: 'true' }, null, 'desk: no mockup frame — the probe + 16b'),
  bookSc('BOOK-failed-page-390', 390, 844, 'fail', [...toBookPage, { until: 'document.querySelector(".sandline.act")', ms: 20000 }, { wait: 300 }], '#app', { sand: BOOK_FAIL, rows: 0, add: 'true' }, bookMock('fC', 0), 'Q3 (a): frame C'),
  bookSc('BOOK-failed-page-1280', 1280, 800, 'fail', [...toBookPage, { until: 'document.querySelector(".sandline.act")', ms: 20000 }, { wait: 300 }], '#app', { sand: BOOK_FAIL, rows: 0, add: 'true' }, null, 'desk: no mockup frame — the probe + 16b'),
  bookSc('BOOK-pending-sheet-390', 390, 844, 'hold', [...toBookSheet, { until: 'document.querySelector("#layer .aload")', ms: 8000 }, { wait: 400 }], '#layer', { load: BOOK_LOAD, rows: 0, add: 'true', loc: null }, bookMock('fE', 0), 'Q1/Q2 (a) + owner: «Usar mi ubicación actual» live — frame E1'),
  bookSc('BOOK-failed-sheet-390', 390, 844, 'fail', [...toBookSheet, { until: 'document.querySelector("#layer .sandline.act")', ms: 20000 }, { wait: 400 }], '#layer', { sand: BOOK_FAIL, rows: 0, add: 'true', loc: null }, bookMock('fE', 2), 'Q3 (a): frame E2'),
  bookSc('BOOK-resolve-page-390', 390, 844, 'slow', [...toBookPage, { until: 'document.querySelector(".addrlist .aload")', ms: 8000 }, BOOK_MARK, { until: 'document.querySelectorAll(".addrlist [data-act=addr-use]").length === 2', ms: 15000 }, { wait: 600 }], '#app',
    { load: null, sand: null, rows: 2, add: null, move: true }, bookMock('fD', 0), 'Q5 (a): the open list fills in place ONCE — frame D; «Agregar dirección»\'s one move asserted + reported (no CLS claim: innerHTML nodes are unscored)'),
];
const DIR3_SCENES = [
  dir3Sc('DIR3-page-pending-390', 390, 844, toDir3Page, '#app', 'hold', dir3Mock('addresses', false, 'hold'), 'Direcciones: the pick in flight'),
  dir3Sc('DIR3-page-sand-390', 390, 844, toDir3Page, '#app', 'refuse', dir3Mock('addresses', false, 'refuse'), 'Direcciones: the refused pick ⇒ the sand line'),
  dir3Sc('DIR3-cosheet-pending-390', 390, 844, toDir3Co, '#layer', 'hold', dir3Mock('checkout', true, 'hold'), 'the checkout\'s «Entregar en»: the pick in flight'),
  dir3Sc('DIR3-cosheet-sand-390', 390, 844, toDir3Co, '#layer', 'refuse', dir3Mock('checkout', true, 'refuse'), 'the checkout\'s «Entregar en»: the sand line'),
  dir3Sc('DIR3-inicio-sand-390', 390, 844, toDir3Inicio, '#layer', 'refuse', dir3Mock('home', true, 'refuse'), 'Inicio\'s «Entregar en»: the sand line'),
  dir3Sc('DIR3-page-pending-1280', 1280, 800, toDir3Page, '#app', 'hold', null, 'desk: no prototype frame — the probe + 16b'),
  dir3Sc('DIR3-page-sand-1280', 1280, 800, toDir3Page, '#app', 'refuse', null, 'desk: no prototype frame — the probe + 16b'),
  dir3Sc('DIR3-inicio-pending-1280', 1280, 800, toDir3Inicio, '#layer', 'hold', null, 'desk: no prototype frame — the probe + 16b'),
  dir3Sc('DIR3-inicio-sand-1280', 1280, 800, toDir3Inicio, '#layer', 'refuse', null, 'desk: no prototype frame — the probe + 16b'),
  dir3Sc('DIR3-cosheet-pending-1280', 1280, 800, toDir3CoDesk, '#layer', 'hold', null, 'desk: no prototype frame — the probe + 16b'),
  dir3Sc('DIR3-cosheet-sand-1280', 1280, 800, toDir3CoDesk, '#layer', 'refuse', null, 'desk: no prototype frame — the probe + 16b'),
];
// ═══ capp r3 — THE ACCOUNT-SWITCH OVERLAY (owner-APPROVED MOCKUP-capp-identity-restart.html, 11-19: a FULL cover in the app's --bg, the
// 28 px ring, «Cerrando sesión…» / «Cambiando de cuenta…», no logo; the ring still under reduced motion) ═══
// The member's «Cerrar sesión» on the REAL build (the real SDK, its network faked): the app's own restart — location.replace(origin + '/')
// — is the scene's 3rd document load (the seed page, the app, the restart) and is HELD: holdNav = the loads SERVED (sbs.mjs: ++docs > holdNav;
// about:blank is not counted), so 2 ⇒ the 3rd is held (slot 11-22: 3 let the restart through), and the leaving page stays on screen
// with its overlay; the held URL is the restart's target. The switch line («Cambiando de cuenta…») is measured in the SAME element (16b
// fit) — a live account switch needs a second tab the harness does not drive; its copy and wiring are the s7a2 cells' (R3-RESTART).
const SWAP_MK = 'MOCKUP-capp-identity-restart.html';
const SWAP_PROBE = `(() => { const o = document.getElementById('swap'); if (!o) throw new Error('no #swap');
  const r = o.getBoundingClientRect(), cs = getComputedStyle(o), ring = o.querySelector('.ring'), p = o.querySelector('p'), app = document.getElementById('app');
  const t = document.createElement('i'); t.style.color = 'var(--bg)'; o.appendChild(t); const want = getComputedStyle(t).color; t.remove();
  const lines = () => { const rg = document.createRange(); rg.selectNodeContents(p); return new Set([...rg.getClientRects()].map((x) => Math.round(x.top))).size; };
  const one = (txt) => { const k = p.textContent; p.textContent = txt; const b = p.getBoundingClientRect(); const v = { n: lines(), w: Math.round(b.width), fits: p.scrollWidth <= p.clientWidth + 1 && b.left >= 16 && b.right <= innerWidth - 16 }; p.textContent = k; return v; };
  /* slot 11-22: the ring's LAYOUT box — a spinning ring's bounding rect is its rotated square (34 px mid-turn), never its size */
  return { cover: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], vw: innerWidth, vh: innerHeight, bgc: cs.backgroundColor, want,
    role: o.getAttribute('role'), live: o.getAttribute('aria-live'), text: p.textContent, ring: [ring.offsetWidth, ring.offsetHeight], anim: getComputedStyle(ring).animationName,
    inert: !!app && app.hasAttribute('inert'), logo: !!o.querySelector('img, svg'), signout: one('Cerrando sesión…'), swtch: one('Cambiando de cuenta…') }; })()`;
const swapVerify = (still) => (row) => { const p = row.probe;
  if (p.cover.join() !== `0,0,${p.vw},${p.vh}`) throw new Error(`swap: not a full cover ${JSON.stringify(p.cover)} (viewport ${p.vw}×${p.vh})`);
  if (p.bgc !== p.want) throw new Error(`swap: background ${p.bgc}, want the app's --bg ${p.want}`);
  if (p.role !== 'status' || p.live !== 'polite') throw new Error(`swap: role ${p.role} / aria-live ${p.live}`);
  if (p.text !== 'Cerrando sesión…') throw new Error(`swap: the line reads «${p.text}»`);
  if (p.ring.join() !== '28,28') throw new Error(`swap: ring ${p.ring.join('×')} (want 28×28)`);
  if (still ? p.anim !== 'none' : p.anim !== 'spin') throw new Error(`swap: ring animation «${p.anim}» under ${still ? 'reduced motion' : 'normal motion'}`);
  if (!p.inert) throw new Error('swap: the app behind is not inert'); if (p.logo) throw new Error('swap: a logo / image in the overlay');
  for (const [k, v] of [['signout', p.signout], ['switch', p.swtch]]) if (v.n !== 1 || !v.fits) throw new Error(`swap 16b: the ${k} line wraps or does not fit (${JSON.stringify(v)})`);
  const u = row.heldNav ? new URL(row.heldNav) : null;
  if (!u || u.pathname !== '/' || u.search || u.hash) throw new Error(`swap: the restart's target is ${row.heldNav} (want the origin root, no search, no hash)`); };
// the mockup: its sign-out overlay frame of THIS theme (the second figure of the Light / Dark pair in #signout), at 390 × 820
const swapMock = (theme) => ({ file: SWAP_MK, label: `MOCKUP-capp-identity-restart · sign-out overlay · ${theme}`, vw: 1300, vh: 2400,
  clip: `(() => { const pairs = document.querySelectorAll('#signout .pair'); const f = pairs[${JSON.stringify(0)} + (${JSON.stringify(theme)} === 'dark' ? 1 : 0)].querySelectorAll('.mk .frame')[1]; f.scrollIntoView(); const r = f.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const toSwap = [homeReady, ...tab('account'), { until: 'document.querySelector("[data-act=signout]")', ms: 15000 }, { wait: 300 }, vclick('[data-act="signout"]'),
  { until: 'document.getElementById("swap")', ms: 8000 }, { wait: 700 }];
const swapSc = (name, still, note) => ({ name, width: 390, height: 820, seed: MEMBER_SEED(), fixtures: addrFx, holdNav: 2, ...(still ? { motion: 'reduce' } : {}),
  steps: toSwap, probe: SWAP_PROBE, verify: swapVerify(still), themes: ['light', 'dark'], mock: swapMock, note });
const SWAP_SCENES = [
  swapSc('SWAP-signout-390', false, '«Cerrar sesión»: the overlay held on screen while the restart is pending · the SWITCH frame is not photographed (advisor 11-19: the same element and approved frame — its line fit-measured here, its wiring R3-RESTART\'s; no two-tab harness, 6c)'),
  swapSc('SWAP-signout-390-still', true, 'the same under prefers-reduced-motion (the ring stands still)'),
];
// ═══ capp r3 PERF (advisor 11-19): (1) the GATED member cold boot — her records stamped to her, the session restored by the real SDK —
// how long after the FIRST paint «Entregar en» stays held (p50 / p95 over 20 boots; the slot reports it), with the page's CLS = 0
// until 1 s after the settle; (2) the restart's latency (the «Cerrar sesión» tap → the restart's document request): typical (web, no
// push) ×10 and CAPPED ×3 (native, a registered push token whose server unregister never answers ⇒ the 3 s push cap) ═══
const PERF_PRE = `(() => { if (location.pathname.startsWith('/__mock')) return; const P = window.__perf = { cls: 0, shifts: [], first: null, settle: null, held: false };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { P.cls += e.value; P.shifts.push([Math.round(e.startTime), +e.value.toFixed(4), (e.sources || []).map((x) => (x.node && x.node.className ? String(x.node.className).slice(0, 40) : '?'))]); } }).observe({ type: 'layout-shift', buffered: true });
  const tick = () => { const b = document.querySelector('.addr-btn');
    if (b) { const off = b.getAttribute('aria-disabled') === 'true'; if (P.first == null) P.first = performance.now(); if (off) P.held = true; else if (P.settle == null) P.settle = performance.now(); }
    if (P.settle == null) requestAnimationFrame(tick); };
  requestAnimationFrame(tick); })();`;
const GATED_SEED = () => `(async () => { await (${MEMBER_SEED()});
  localStorage.setItem('capp:member_owner', 'u:u_ana');
  localStorage.setItem('capp:guest_loc', JSON.stringify({ lat: 15.52, lng: -88.03, confirmed: true, source: 'pin', v: 1 }));
  return true; })()`;
const PERF_PROBE = `(() => { const P = window.__perf; const b = document.querySelector('.addr-btn'); return { first: P.first, settle: P.settle, held: P.held, cls: +P.cls.toFixed(4), shifts: P.shifts, label: b ? b.getAttribute('aria-label') : null }; })()`;
const perfVerify = (row) => { const p = row.probe;
  if (p.first == null || p.settle == null) throw new Error(`perf: no settle observed ${JSON.stringify(p)}`);
  if (!p.held) throw new Error('perf: the boot was never gated («Entregar en» never held) — the seed is not a gated device');
  if (p.cls !== 0) throw new Error(`perf: CLS ${p.cls} on the gated boot ${JSON.stringify(p.shifts)}`); };
const settleSc = (i) => ({ name: `PERF-settle-${String(i).padStart(2, '0')}`, width: 390, height: 844, seed: GATED_SEED(), fixtures: addrFx, preboot: PERF_PRE, themes: ['light'],
  steps: [{ until: 'window.__perf && window.__perf.settle != null', ms: 20000 }, { wait: 1000 }], probe: PERF_PROBE, verify: perfVerify, note: 'gated member cold boot: held ms after first paint + CLS' });
const restartVerify = (lo, hi) => (row) => { if (!(row.restartMs >= lo && row.restartMs <= hi)) throw new Error(`perf: restart ${row.restartMs} ms (want ${lo}–${hi})`);
  const u = row.heldNav ? new URL(row.heldNav) : null; if (!u || u.pathname !== '/' || u.search || u.hash) throw new Error(`perf: restart target ${row.heldNav}`); };
const restartWebSc = (i) => ({ name: `PERF-restart-web-${String(i).padStart(2, '0')}`, width: 390, height: 844, seed: MEMBER_SEED(), fixtures: addrFx, holdNav: 2, themes: ['light'],
  steps: [homeReady, ...tab('account'), { until: 'document.querySelector("[data-act=signout]")', ms: 15000 }, { wait: 300 }, { ...vclick('[data-act="signout"]'), mark: true },
    { until: 'document.getElementById("swap")', ms: 8000 }, { wait: 1500 }], verify: restartVerify(0, 2000), note: 'web: the tap → the restart request (no push exit)' });
// native + a registered token: 3a's real register; the unregister is HELD (a request that never answers) ⇒ the 3 s cap decides
const holdUnreg = (req, u) => (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/unregisterCustomerPushToken') ? new Promise(() => {}) : null);
const restartCapSc = (i) => ({ name: `PERF-restart-capped-${String(i).padStart(2, '0')}`, width: 390, height: 844, seed: MEMBER_SEED(), native: true, geo: GEO, themes: ['light'], holdNav: 2,
  // slot 11-22: r3's member boot reads the book (getMyProfile) — answered by fixtures/addr's real profile (addrFx, which chains memberExtra)
  fixtures: () => ({ extra: chainExtra(holdUnreg, pushServer(), addrFx().extra) }), injections: PUSH_INJ, preboot: () => BRIDGE({ permission: 'granted' }),
  steps: [...toNotifs, ...flip('pedidos'), ...backToCuenta, { until: 'document.querySelector("[data-act=signout]")', ms: 15000 }, { ...vclick('[data-act="signout"]'), mark: true },
    { until: 'document.getElementById("swap")', ms: 8000 }, { wait: 4500 }], verify: restartVerify(2900, 4500), note: 'native: the push exit held ⇒ the 3 s cap, then the restart' });
const PERF_SCENES = [...Array.from({ length: 20 }, (_, i) => settleSc(i + 1)), ...Array.from({ length: 10 }, (_, i) => restartWebSc(i + 1)), ...Array.from({ length: 3 }, (_, i) => restartCapSc(i + 1))];
export const OWED2_SCENES = [...PUSH_SCENES, ...R11_SCENES, ...SI_SCENES, ...DIRB_SCENES, ...OF_SCENES, ...PK_SCENES, ...NT_SCENES, ...PKX_SCENES, ...PL_SCENES, ...LOC_SCENES, ...DIR3_SCENES, ...LONG_SCENES, ...BOOK_SCENES, ...SWAP_SCENES, ...PERF_SCENES];
export { FIT, fit16b, clickSignin, SIGNIN_BTN };   // the 16b probe + verdict, for review/capp-sbs/fit.probe.test.mjs (slot-owed 11-18)
