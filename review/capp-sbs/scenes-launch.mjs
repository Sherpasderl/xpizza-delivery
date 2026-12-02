// The launch stack (`--set launch`; SLOT-capp-launch-stack, advisor 11-27): every NEVER-checked screen of C-1 / C-2 / V-5 / V-9 / V-11 at
// 390 (beside its mockup's own frame, light + dark) and 1280 (desktop: no mockup frame — 16b fit + density), on the launch-stack tip
// packaged by review/capp-sbs/pack-launch.cjs (accountDelete through the packager's TEST seam; the tree's gate stays null). Every app
// answer is a REAL writer's or a RECORDED producer's, never a hand-made body:
//   · deleteAccount POST / GET and getMyProfile's rewards_held — S-3's recording customer-app/fixtures/c1del/capp-del-responses.json
//     (5f @58550c64f; read from the tip under test: SBS_REPO, default ~/Downloads/xpizza-capp-stack — the harness tree predates it);
//   · getSignupConfig for C-2's not-loaded frame — the REAL handler (signup-endpoints makeSignup) over a two-call RTDB shim;
//   · the member's book — the addr fixture (scenes-owed addrFx: the real writer's shape); the S2 placement — s2Extra (the strict fakes +
//     the real create-order writer's tracking node).
// Rule 16b is functional: every scene measures the app's text (FIT) and FAILS on clipped / orphaned / overflowing text and on the lines
// the mockups' notes state.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { MEMBER_SEED, memberExtra, memberToken, s2Extra, chainExtra } from './fixtures.mjs';
import { homeReady, GEO, click, NATIVE } from './scenes-s2.mjs';
import { tab, v6 } from './scenes.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';
import { addrFx } from './scenes-owed.mjs';
// 16b scoped to what each slice changes (the earlier sets' practice): several roots, each measured only when drawn
const FITS = (sels) => `[${sels.map((x) => `...(document.querySelector(${JSON.stringify(x)}) ? ${FIT(x)} : [])`).join(', ')}]`;

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..', '..');
const TIP = process.env.SBS_REPO || path.join(os.homedir(), 'Downloads/xpizza-capp-stack');
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
const DELF = JSON.parse(fs.readFileSync(path.join(TIP, 'customer-app/fixtures/c1del/capp-del-responses.json'), 'utf8')).scenarios;
const sc3 = (n) => { const s = DELF[n]; if (!s) throw new Error(`launch: no S-3 scenario ${n}`); return json(JSON.parse(JSON.stringify(s.body)), s.status); };
const DEL_MK = 'MOCKUP-capp-account-delete.html', PRIV_MK = 'MOCKUP-capp-privacy-row.html';

// ── the REAL getSignupConfig (signup-endpoints makeSignup) over a shim of the two reads it makes (platform_config/legal, rollout_at) ──
const SE = createRequire(path.join(ROOT, 'xpizza-functions/x.js'))('./signup-endpoints.js');
const LEGAL_DOC = { terms_url: 'https://legal.sherpa.test/terminos', privacy_url: 'https://legal.sherpa.test/privacidad', terms_version: 't1', privacy_version: 'p1', promos_copy_version: 'c1' };
function realSignupConfig(legal) {
  const world = { platform_config: legal ? { legal } : {}, signup_config: {} };
  const get = (p) => String(p).split('/').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), world);
  const db = { ref: (p) => ({ once: async (ev) => { if (ev !== 'value') throw new Error('shim: once ' + ev); const v = get(p); return { val: () => (v === undefined ? null : JSON.parse(JSON.stringify(v))), exists: () => v != null }; } }) };
  const h = SE.makeSignup({ getDatabase: () => db, getAuth: () => { throw new Error('getSignupConfig reads no auth'); }, resolveRid: () => null, checkRateLimit: async () => true, env: {} }).getSignupConfig;
  return async (req, u) => {
    const out = { status: 0, body: null }, res = { set: () => res, status: (n) => { out.status = n; return res; }, json: (b) => { out.body = b; return res; } };
    await h({ method: req.method, query: Object.fromEntries(u.searchParams), headers: {} }, res);
    return json(out.body, out.status);
  };
}

// ── C-1's world: a member (Ana) whose deleteAccount answers S-3's recorded scenarios IN ORDER (POST and GET queues), the token checked
// as the handler does (a foreign / missing token ⇒ the recorded 401); getMyProfile from S-3's profile body (rewards_held) or the book ──
const delFx = ({ post = [], get = [], profile = null, holdPost = false } = {}) => () => {
  const base = memberExtra({ favorites: 'read_empty' }), book = addrFx().extra, P = [...post], G = [...get];
  return { extra: (req, u) => {
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/deleteAccount')) {
      const hdr = Object.entries(req.headers || {}).find(([k]) => k.toLowerCase() === 'x-firebase-id-token');
      if (!hdr || hdr[1] !== memberToken()) return sc3('post_401');
      if (req.method === 'POST') { const n = P.shift(); if (!n) return null; const r = sc3(n); return holdPost ? { ...r, delay: 60000 } : r; }   // nothing scripted ⇒ unmapped (fails the run)
      if (req.method === 'GET') { const n = G.shift(); return n ? sc3(n) : null; }
      return sc3('post_405');
    }
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyProfile') && req.method === 'GET') return profile ? sc3(profile) : book(req, u);
    return base(req, u); } };
};
// the mockups' own frame (light = the first figure, dark = the second), sized as the phone (390 × 844) — scenes-c3's clip, per file
const mockOf = (file, tag) => (id) => (theme) => ({ file, label: `${tag} ${id} · ${theme}`, vw: 1400, vh: 1100,
  clip: `(() => { const sec = document.getElementById(${JSON.stringify(id)}); if (!sec) throw new Error('no frame ${id}');
  const fig = sec.querySelectorAll('.pair figure.mk')[${theme === 'dark' ? 1 : 0}]; if (!fig) throw new Error('no ${theme} figure in ${id}');
  const d = fig.querySelector('.device'), fr = fig.querySelector('.device .frame'); d.style.padding = '0'; d.style.borderRadius = '0'; d.style.boxShadow = 'none'; d.style.width = '390px'; d.style.height = '844px'; fr.style.borderRadius = '0'; fr.scrollIntoView();
  const r = fr.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const delMock = mockOf(DEL_MK, 'account-delete'), privMock = mockOf(PRIV_MK, 'privacy-row v2');
const vclick = (sel) => ({ run: `(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length); if (!b) throw new Error('no visible ' + ${JSON.stringify(sel)}); b.click(); })()` });
// a tap that only takes once the member is APPLIED (the row draws first): re-tried on every poll until its screen shows
const tapUntil = (sel, ready, ms = 15000) => ({ until: `(() => { if (${ready}) return true; const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length); if (b) b.click(); return false; })()`, ms });
const lines = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || !e.getClientRects().length) return null; const r = document.createRange(); r.selectNodeContents(e);
  const t = []; for (const b of r.getClientRects()) if (b.width >= 1 && !t.some((y) => Math.abs(y - b.top) < 4)) t.push(b.top); return t.length; })()`;
const txt = (sel) => `((document.querySelector(${JSON.stringify(sel)}) || {}).textContent || '').replace(/\\s+/g, ' ').trim() || null`;
const need = (c, m) => { if (!c) throw new Error(`launch: ${m}`); };

// ═══ C-1 «Eliminar mi cuenta» (MOCKUP-capp-account-delete Bh3hojNd, owner-approved 11-24) ═══
const toCuenta = [homeReady, ...tab('account'), { until: 'document.querySelector("[data-act=del-acct]")', ms: 15000 }, { wait: 400 }];
const toStep = [...toCuenta, tapUntil('.rows.sess [data-act="del-acct"]', '!!document.querySelector(".del .lead")'), { wait: 500 }];
const tapDel = vclick('.del .acts .primary.danger');
const DEL_PROBE = `(() => { const fl = (i) => [...(document.querySelectorAll('.del .fl')[i] || { querySelectorAll: () => [] }).querySelectorAll('li')].map((li) => li.innerText.replace(/\\s+/g, ' ').trim());   /* innerText: the sub-line is its own block line */
  const pill = document.querySelector('.del .acts .primary.danger'), cancel = document.querySelector('.del .acts .btn2'), tb = document.querySelector('.tabbar');
  const flow = document.querySelector('.flow.del'); if (flow) flow.scrollTop = flow.scrollHeight;
  const cb = cancel ? cancel.getBoundingClientRect() : null, tbr = tb && tb.getClientRects().length ? tb.getBoundingClientRect() : null;
  return { fit: ${FITS(['.flow.del', '.flow .rows.sess', '#toast.on', '#swap'])}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
    sess: [...document.querySelectorAll('.rows.sess .rowbtn')].map((b) => ({ act: b.dataset.act, text: b.textContent.replace(/\\s+/g, ' ').trim(), danger: b.classList.contains('danger') })),
    top: ${txt('.del .topbar h1')}, topLines: ${lines('.del .topbar h1')}, h2: ${txt('.del .lead h2')}, h2Lines: ${lines('.del .lead h2')}, lead: ${txt('.del .lead p')},
    gh: [...document.querySelectorAll('.del .gh')].map((h) => h.textContent.trim()), goes: fl(0), stays: fl(1), pts: !!document.querySelector('.del .fl li.pts'),
    lnk: ${txt('.del .lnk')}, pill: pill ? { text: pill.textContent.trim(), dis: pill.disabled, busy: pill.getAttribute('aria-busy') } : null,
    cancel: cancel ? { text: cancel.textContent.trim(), dis: cancel.disabled } : null, sand: ${txt('.del .sandline')}, sandLines: ${lines('.del .sandline')},
    err: ${txt('.del .err span')}, errLines: ${lines('.del .err span')}, swap: ${txt('#swap p')}, toast: (() => { const t = document.querySelector('#toast'); return t && t.classList.contains('on') ? t.textContent : null; })(),
    toastLines: ${lines('#toast.on')}, clear: cb && tbr ? Math.round(tbr.top - cb.bottom) : null }; })()`;
const GOES = ['Tu nombre, teléfono y correo', 'Tu historial de pedidos en la app', 'Tus favoritos y tarjetas guardadas', 'Tus notificaciones y preferencias'];
const STAYS = ['El registro de tus pedidos en el restaurante Por sus obligaciones contables y legales', 'Que ya usaste el descuento de bienvenida', 'Tus calificaciones, ya sin tu nombre'];
const step2 = (p, pts) => { need(p.top === 'Eliminar mi cuenta' && p.topLines === 1, `C-1 frame 2: the top bar «${p.top}» on one line (${p.topLines})`);
  need(p.h2 === '¿Eliminar tu cuenta?' && p.h2Lines === 1, `C-1 frame 2: the heading «${p.h2}» on one line`); need(p.lead === 'Es permanente: no se puede deshacer.', `C-1 frame 2: the lead «${p.lead}»`);
  need(p.gh.join('|') === 'Se elimina|Se conserva', `C-1 frame 2: the group headings ${p.gh.join('|')}`);
  need(p.goes.join('|') === [...GOES, ...(pts ? ['Perdés los puntos que tengas acumulados'] : [])].join('|'), `C-1 frame 2: «Se elimina» ${JSON.stringify(p.goes)}`);
  need(p.pts === pts, `C-1 frame 2: the points line ${pts ? 'missing' : 'drawn'} (rewards_held ${pts ? 'true' : 'false'})`);
  need(p.stays.join('|') === STAYS.join('|'), `C-1 frame 2: «Se conserva» ${JSON.stringify(p.stays)}`);
  need(p.lnk === 'Más detalles en la Política de privacidad', `C-1 frame 2: the privacy link «${p.lnk}»`);
  need(p.cancel && p.cancel.text === 'Cancelar', 'C-1 frame 2: «Cancelar»'); };
// f4c: the toast's text sits directly in its root (FIT measures descendant blocks) — its 16b IS f4c's one-line check (toastLines === 1)
const DEL_V = (fn) => (row) => { const p = row.probe; need(p.hs <= 0, `the page scrolls sideways by ${p.hs}px`); fn(p, row); if (fn !== f4c) fit16b(row); };
const f1 = (p) => { need(p.sess.map((r) => r.act).join('|') === 'signout|forget|del-acct', `C-1 frame 1: the session rows ${p.sess.map((r) => r.act).join('|')}`);
  const r = p.sess[2]; need(r.text === 'Eliminar mi cuenta' && r.danger, `C-1 frame 1: the red row ${JSON.stringify(r)}`); };
const f2 = (p) => { step2(p, true); need(p.pill && p.pill.text === 'Eliminar mi cuenta' && !p.pill.dis, `C-1 frame 2: the live red pill ${JSON.stringify(p.pill)}`); need(!p.sand && !p.err, 'C-1 frame 2: no sand / error line'); };
const f2n = (p) => { step2(p, false); };
const f3 = (p) => { step2(p, true); need(p.sand === 'Podés eliminar tu cuenta cuando termine tu pedido en curso.', `C-1 frame 3: the sand line «${p.sand}»`); need(p.pill && p.pill.dis, 'C-1 frame 3: the pill is live'); };
const f4a = (p) => { need(p.pill && p.pill.text === 'Eliminando…' && p.pill.busy === 'true' && p.pill.dis, `C-1 frame 4a: the busy pill ${JSON.stringify(p.pill)}`); need(p.cancel && p.cancel.dis, 'C-1 frame 4a: «Cancelar» live while busy'); };
const f4b = (p, row) => { need(p.swap === 'Eliminando tu cuenta…', `C-1 frame 4b: the overlay line «${p.swap}»`); const u = row.heldNav ? new URL(row.heldNav) : null;
  need(u && u.pathname === '/' && !u.search && !u.hash, `C-1 frame 4b: the restart's target ${row.heldNav}`); };
const f4c = (p) => { need(p.toast === 'Tu cuenta fue eliminada.' && p.toastLines === 1, `C-1 frame 4c: the toast «${p.toast}» (${p.toastLines} lines)`); };
const f5 = (p) => { step2(p, true); need(p.err === 'No pudimos eliminar tu cuenta. Probá de nuevo.', `C-1 frame 5: the error line «${p.err}»`); need(p.pill && !p.pill.dis, 'C-1 frame 5: the pill is not live again'); };
const fShort = (p) => { step2(p, true); need(p.clear !== null && p.clear >= 0, `C-1 (Codex #430 #3): at 390×667 «Cancelar» does not clear the floating bar (gap ${p.clear}px)`); };
const GUEST_SEED = (left) => `(() => { localStorage.clear(); sessionStorage.clear(); ${left ? `sessionStorage.setItem('capp:left', ${JSON.stringify(left)});` : ''} return true; })()`;
const csc = (name, width, fx, steps, verify, frameId, extra = {}) => ({ name, width, height: extra.height || (width >= 1024 ? 900 : 844), seed: extra.seed || MEMBER_SEED(), geo: GEO,
  fixtures: fx, steps, probe: DEL_PROBE, verify: DEL_V(verify), themes: ['light', 'dark'], ...(frameId && width < 1024 && !extra.noMock ? { mock: delMock(frameId) } : {}),
  ...(extra.holdNav ? { holdNav: extra.holdNav } : {}), note: extra.note || (width >= 1024 ? 'desktop: no mockup frame — 16b fit + density' : '') });
const C1 = (w) => [
  csc(`C1-f1-${w}`, w, delFx(), toCuenta, f1, 'f1'),
  csc(`C1-f2-${w}`, w, delFx({ profile: 'profile_held_true' }), toStep, f2, 'f2', { note: 'rewards_held true (S-3 profile_held_true) ⇒ the FALLBACK points line (advisor Q1: never a number); the mockup draws «Perdés tus 340 puntos»' }),
  csc(`C1-f2-nopts-${w}`, w, delFx({ profile: 'profile_held_false' }), toStep, f2n, 'f2', { note: 'rewards_held false (S-3 profile_held_false) ⇒ NO points line; the mockup frame drawn WITH one (the line\'s absence is the check)' }),
  csc(`C1-f3-${w}`, w, delFx({ post: ['post_409'] }), [...toStep, tapDel, { until: 'document.querySelector(".del .sandline")', ms: 10000 }, { wait: 400 }], f3, 'f3'),
  csc(`C1-f4a-${w}`, w, delFx({ post: ['post_deleted'], holdPost: true }), [...toStep, tapDel, { until: 'document.querySelector(".del .primary.danger.busy")', ms: 8000 }, { wait: 300 }], f4a, 'f4a', { note: 'the POST held (60 s) ⇒ frame 4a' }),
  csc(`C1-f4b-${w}`, w, delFx({ post: ['post_deleted'] }), [...toStep, tapDel, { until: 'document.getElementById("swap")', ms: 10000 }, { wait: 700 }], f4b, 'f4b', { holdNav: 2, note: 'S-3 post_deleted ⇒ the overlay, the restart HELD (holdNav) so it is on screen' }),
  csc(`C1-f4c-${w}`, w, () => ({ extra: memberExtra({ favorites: 'read_empty' }) }), [{ until: 'document.querySelector("#toast.on")', ms: 8000 }, { wait: 150 }], f4c, 'f4c',   /* the toast lasts 4 s from the mount: captured on its own, not after Inicio settles */
    { seed: GUEST_SEED('deleted'), note: 'the next boot: guest Inicio + the one-shot toast (the flag carried in the tab\'s sessionStorage, as location.replace keeps it)' }),
  csc(`C1-f5-${w}`, w, delFx({ post: ['post_500'], get: ['get_active'] }), [...toStep, tapDel, { until: 'document.querySelector(".del .err")', ms: 15000 }, { wait: 400 }], f5, 'f5', { note: 'S-3 post_500 then ONE status read get_active ⇒ frame 5' }),
];
const C1_SCENES = [...C1(390), csc('C1-f2-short-390x667', 390, delFx({ profile: 'profile_held_true' }), toStep, fShort, 'f2', { height: 667, noMock: true, note: 'Codex #430 #3: a short phone — scrolled to its end, «Cancelar» clears the floating bar (the 104 px clearance)' }), ...C1(1280)];

// ═══ C-2 «Privacidad y términos» (MOCKUP-capp-privacy-row EXxoPKA6 v2, owner decisions 11-24) + V-5's guest card ═══
const PRIV_PROBE = `(() => ({ fit: ${FITS(['.flow'])}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
  first: [...(document.querySelector('.flow > .rows:not(.sess)') || { querySelectorAll: () => [] }).querySelectorAll('.rowbtn')].map((b) => ({ act: b.dataset.act, t: b.querySelector('.t') ? b.querySelector('.t').firstChild.textContent : '' })),
  sess: [...document.querySelectorAll('.rows.sess .rowbtn')].map((b) => b.dataset.act), benefits: [...document.querySelectorAll('.guestcard li')].map((l) => l.textContent.trim()),
  top: ${txt('.legal .topbar h1')}, topLines: ${lines('.legal .topbar h1')}, rows: [...document.querySelectorAll('.legal .rows .rowbtn')].map((r) => ({ t: r.textContent.trim(), dis: r.getAttribute('aria-disabled') })),
  sand: ${txt('.legal .sandline.act span')}, retry: ${txt('.legal [data-act="legal-retry"]')}, load: ${txt('.legal .note.aload')},
  recomp: /ecompensa/.test(document.getElementById('app').textContent) }))()`;
const PRIV_V = (fn) => (row) => { const p = row.probe; need(p.hs <= 0, `the page scrolls sideways by ${p.hs}px`); need(!p.recomp, 'V-5: a general «recompensas» promise on screen'); fn(p); fit16b(row); };
const legalLast = (p, who) => { const l = p.first[p.first.length - 1]; need(l && l.act === 'legal' && l.t === 'Privacidad y términos', `C-2: the ${who} first group does not end with «Privacidad y términos» (${p.first.map((x) => x.act).join('|')})`); };
const p1 = (p) => { legalLast(p, 'member'); need(p.sess.join('|') === 'signout|forget|del-acct', `C-2 frame 1: the session group ${p.sess.join('|')} (the red row last)`); };
const p2 = (p) => { legalLast(p, 'guest'); need(p.benefits.join('|') === 'Opción de pago en efectivo y tarjeta|Programá pedidos y guardá tu dirección', `V-5: the guest card's benefits ${JSON.stringify(p.benefits)}`); };
const p3 = (p) => { need(p.top === 'Privacidad y términos' && p.topLines === 1, `C-2 frame 3: the top bar «${p.top}» on one line`);
  need(p.rows.map((r) => r.t).join('|') === 'Política de privacidad|Términos y condiciones' && p.rows.every((r) => r.dis === null), `C-2 frame 3: the two live rows ${JSON.stringify(p.rows)}`); need(!p.sand && !p.load, 'C-2 frame 3: a sand / loading line'); };
const p3b = (p) => { need(p.sand === 'No pudimos cargar los documentos.' && p.retry === 'Reintentar', `C-2 frame 3b: the sand line «${p.sand}» + «${p.retry}»`);
  need(p.rows.map((r) => r.t).join('|') === 'Política de privacidad|Términos y condiciones' && p.rows.every((r) => r.dis === 'true'), `C-2 frame 3b: the two INERT rows ${JSON.stringify(p.rows)}`); };
const toLegal = (cuenta) => [...cuenta, vclick('.rows [data-act="legal"]'), { until: 'document.querySelector(".legal .topbar")', ms: 10000 }, { wait: 2600 }];
const memberCuenta = [homeReady, ...tab('account'), { until: 'document.querySelector("[data-act=legal]") && document.querySelector("[data-act=del-acct]")', ms: 15000 }, { wait: 400 }];
const guestCuenta = [homeReady, ...tab('account'), { until: 'document.querySelector(".guestcard") && document.querySelector("[data-act=legal]")', ms: 15000 }, { wait: 400 }];
const legalFx = (legal) => () => ({ ...delFx()(), signupConfig: realSignupConfig(legal) });
const guestFx = (legal = LEGAL_DOC) => () => ({ extra: memberExtra({ favorites: 'read_empty' }), signupConfig: realSignupConfig(legal) });
const psc = (name, width, fx, steps, verify, frameId, extra = {}) => ({ name, width, height: width >= 1024 ? 900 : 844, seed: extra.seed || MEMBER_SEED(), geo: GEO, fixtures: fx, steps,
  probe: PRIV_PROBE, verify: PRIV_V(verify), themes: ['light', 'dark'], ...(frameId && width < 1024 ? { mock: privMock(frameId) } : {}), note: extra.note || (width >= 1024 ? 'desktop: no mockup frame — 16b fit + density' : '') });
const C2 = (w) => [
  psc(`C2-f1-${w}`, w, legalFx(LEGAL_DOC), memberCuenta, p1, 'f1'),
  psc(`C2-f2-${w}`, w, guestFx(), guestCuenta, p2, 'f2', { seed: GUEST_SEED(null), note: 'the guest Cuenta + the legal row; V-5 (owner 11-27): the card\'s TWO benefits (no rewards promise)' }),
  psc(`C2-f3-${w}`, w, legalFx(LEGAL_DOC), toLegal(memberCuenta), p3, 'f3', { note: 'the platform legal URLs from the REAL getSignupConfig' }),
  psc(`C2-f3b-${w}`, w, legalFx(null), toLegal(memberCuenta), p3b, 'f3b', { note: 'legal NOT configured ⇒ the REAL getSignupConfig answers legal_ready:false ⇒ frame 3b' }),
];
const C2_SCENES = [...C2(390), ...C2(1280)];

// ═══ V-5 (owner 11-27, the approved shortened copy — no mockup): the desktop guest promo card is its title alone ═══
const PROMO_PROBE = `(() => ({ fit: ${FITS(['.promo'])}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, promo: ${txt('.promo .t b')},
  sub: !!document.querySelector('.promo .t span'), recomp: /ecompensa/.test(document.getElementById('app').textContent) }))()`;
const V5_SCENES = [{ name: 'V5-promo-1280', width: 1280, height: 900, seed: GUEST_SEED(null), geo: GEO, fixtures: guestFx(), steps: [homeReady, { until: 'document.querySelector(".promo")', ms: 15000 }, { wait: 500 }],
  probe: PROMO_PROBE, themes: ['light', 'dark'], note: 'V-5: the guest desktop promo card — the title only (no «Recompensas y promos»); 16b only',
  verify: (row) => { const p = row.probe; need(p.promo === 'Creá tu cuenta y pagá en efectivo' && !p.sub, `V-5: the promo card «${p.promo}» (sub-line ${p.sub})`); need(!p.recomp, 'V-5: a general «recompensas» promise'); need(p.hs <= 0, 'sideways scroll'); fit16b(row); } }];

// ═══ V-9 (v6 P:2091): a PICKUP order's «Recoger en» card + «Cómo llegar · Maps · Waze» — the S2 in-app card placement (NATIVE, sdkPay) ═══
const openStoreLm = [homeReady, { run: `(document.querySelector('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="la_musa"]') || document.querySelector('.rlist .rcard[data-rid="la_musa"]')).click()` },
  { until: 'document.querySelector(".sinfo, #top .info")', ms: 20000 }, { wait: 500 }];
const toPickupPlaced = [...openStoreLm, vclick('[data-act="mode"][data-val="pickup"]'), { wait: 400 },
  { run: `(() => { const b = [...document.querySelectorAll('.icards .qty-add-btn, .content .row .qty-add-btn')].filter((x) => !x.disabled).slice(0, 2); b.forEach((x) => x.click()); return b.length; })()` }, { wait: 400 },
  { run: `document.getElementById('cart-bar').click()` }, { wait: 300 }, click('#layer [data-act="checkout"]'), { until: 'document.querySelector(".flow .col-a") && document.querySelector(".paybar")', ms: 15000 }, { wait: 800 },
  click('[data-act="paysheet"]'), { until: 'document.querySelector("#layer [data-act=paypick]:not([data-card=cash])")', ms: 8000 }, click('#layer [data-act="paypick"]:not([data-card="cash"])'), { wait: 400 },
  { until: 'document.querySelector("#cta:not([disabled])")', ms: 15000 }, click('#cta'), { wait: 2800 },
  { until: 'document.querySelector(".mk-title") && /Pedido recibido/.test(document.querySelector(".mk-title").textContent)', ms: 20000 }, { until: 'document.querySelector(".mk-card .lnks")', ms: 8000 }, { wait: 500 }];
const NAV_PROBE = `(() => ({ fit: ${FITS(['.mk-card'])}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, k: ${txt('.mk-card .k')}, lnks: ${txt('.mk-card .lnks')}, lnksLines: ${lines('.mk-card .lnks')},
  links: [...document.querySelectorAll('.mk-card .lnks [data-act="order-nav"]')].map((b) => b.dataset.to) }))()`;
const V9_SCENES = [390].map((w) =>   /* 1280: the desktop checkout layout differs (col-a); the pickup card's fit is the 390 scene's */ ({ name: `V9-pickup-${w}`, width: w, height: w >= 1024 ? 900 : 844, seed: MEMBER_SEED(), native: true, geo: GEO, themes: ['light', 'dark'],
  fixtures: () => { const A = addrFx().extra; return { extra: chainExtra((req, u) => (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyProfile') && req.method === 'GET' ? A(req, u) : undefined), memberExtra({ favorites: 'read_empty' }), s2Extra({ place: 'placed', view: 'plain', status: 'new' })) }; }, steps: toPickupPlaced, probe: NAV_PROBE,
  ...(w < 1024 ? { mock: () => v6('Pickup listo') } : {}), injections: [NATIVE, 'GEO'].join(' + '),
  note: w < 1024 ? 'v6 «Pickup listo» drawn at status ready (the line is the same card); the placement is S2\'s in-app card (native)' : 'desktop: 16b fit + density',
  verify: (row) => { const p = row.probe; need(p.k === 'Recoger en', `V-9: the card «${p.k}»`); need(p.lnks === 'Cómo llegar · Maps · Waze' && p.lnksLines === 1, `V-9: the line «${p.lnks}» on one line (${p.lnksLines})`);
    need(p.links.join('|') === 'maps|waze', `V-9: the two links ${p.links.join('|')}`); need(p.hs <= 0, 'sideways scroll'); fit16b(row); } }));

// ═══ V-11 (v6 SCREENS «Tienda (link directo)»): the store opened on its direct link — no tab bar, no desktop nav ═══
const LINK_PROBE = `(() => ({ fit: ${FIT('#app')}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth, tabbar: !!document.querySelector('.tabbar'), desknav: !!document.querySelector('.desknav'),
  store: !!document.querySelector('.sinfo, #top .info'), credit: [...document.querySelectorAll('.credit')].filter((c) => /Enviado por/.test(c.textContent)).length }))()`;
const V11_SCENES = [390, 1280].map((w) => ({ name: `V11-link-store-${w}`, width: w, height: w >= 1024 ? 900 : 844, seed: GUEST_SEED(null), geo: GEO, themes: ['light', 'dark'], path: '/r/x_pizza',
  fixtures: guestFx(), steps: [{ until: 'document.querySelector(".sinfo, #top .info")', ms: 20000 }, { wait: 800 }], probe: LINK_PROBE,
  ...(w < 1024 ? { mock: () => v6('X. Pizza') } : {}), note: w < 1024 ? 'v6 «Tienda (link directo)» → «X. Pizza» (setEntry link)' : 'desktop: 16b fit + density (no desktop nav in the link world)',
  verify: (row) => { const p = row.probe; need(p.store, 'V-11: the link did not open its store'); need(!p.tabbar, 'V-11: the tab bar in the link world'); need(!p.desknav, 'V-11: the desktop nav in the link world');
    need(p.credit === 0, 'V-11: the credit on the STORE (v6: the tracker and receipt only)'); need(p.hs <= 0, 'sideways scroll'); } }));   // V-11 changes only the chrome (asserted absent); the store page's own 16b is the earlier sets'

// ═══ 16b follow-up (owner 11-28, «as the leaders do»; advisor APPROVED): the store menu keeps v6's two cards per row from 1280 and the
// shipped description (a 2-line clamp + «…», balance per the approved 11-18 cells). The guard: NO description is cut sideways or runs past
// its box on the phone (390) and at the narrow desktop band (1280–1439: its edges and middle) and above — the clamp's own «…» is the leaders' pattern, so an orphaned last line inside
// a clamped description is not a 16b failure here; a clipped / overflowing one is ═══
// Codex #552: ONE probe per description (class membership: every element carrying «ds»), so coverage can't be partial; the geometry is
// the browser's own (scroll vs client, the computed line height, the clamp), measured only after Figtree is loaded and the layout is
// stable, at an asserted viewport
export const MENU_FIT_PROBE = `(() => { const els = [...document.querySelectorAll('.ds')];
  const ds = els.map((el) => { const cs = getComputedStyle(el), b = el.getBoundingClientRect(), hb = el.parentElement ? el.parentElement.getBoundingClientRect() : null;
    return { text: el.textContent.trim().slice(0, 60), cls: String(el.className), w: b.width, h: b.height, sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight,
      lh: parseFloat(cs.lineHeight), clamp: String(cs.webkitLineClamp || cs.getPropertyValue('-webkit-line-clamp') || ''), free: el.scrollHeight > el.clientHeight + 1 ? (() => { const st = el.style, v = st.getPropertyValue('-webkit-line-clamp'), pr = st.getPropertyPriority('-webkit-line-clamp');
        st.setProperty('-webkit-line-clamp', 'none', 'important'); const f = el.clientHeight; if (v) st.setProperty('-webkit-line-clamp', v, pr); else st.removeProperty('-webkit-line-clamp'); return f; })() : el.clientHeight, inHost: !hb || (b.left >= hb.left - 1 && b.right <= hb.right + 1 && b.bottom <= hb.bottom + 1) }; });
  const faces = document.fonts ? [...document.fonts].map((f) => ({ family: f.family, weight: f.weight, status: f.status })) : [];
  return { n: els.length, ds, vw: innerWidth, vh: innerHeight, fontsStatus: document.fonts ? document.fonts.status : '', faces, dsWeight: els[0] ? getComputedStyle(els[0]).fontWeight : '', dsFont: els[0] ? getComputedStyle(els[0]).fontFamily : '', hs: (document.scrollingElement || document.documentElement).scrollWidth - document.documentElement.clientWidth }; })()`;
// a description is FIT when: it was measured (text, a box, a real line height); nothing runs sideways or out of its card; it shows whole
// lines only, at most the clamp's two (no partial line); and any hidden text sits behind the approved 2-line clamp (its «…»)
export const dsFit = (d) => !!d && typeof d.text === 'string' && d.text.length > 0 && d.w > 0 && d.h > 0 && Number.isFinite(d.lh) && d.lh > 0
  && d.sw <= d.cw + 1 && d.inHost === true
  && (() => { const n = Math.round(d.ch / d.lh); return n >= 1 && n <= 2 && Math.abs(d.ch - n * d.lh) <= 1; })()
  && (d.sh <= d.ch + 1 || (d.clamp === '2' && Math.abs(d.ch - 2 * d.lh) <= 1 && Number.isFinite(d.free) && d.free >= d.sh - 1));
// Codex #567 #1: hidden text is accepted only behind the 2-line clamp showing two whole lines, and only when the clamp is what hides it — the
// probe measures the box once with the clamp off (restored synchronously, no paint between): it must then reach its full scroll height.
// (Chrome serializes the shipped display:-webkit-box as «flow-root», so a computed display can't evidence an active clamp.)
// Codex #567 #2: the face that renders is an EXACT, loaded «Figtree» face whose weight range covers the description's weight («Figtree
// Fallback» is a different face: the metric-matched Arial)
const wNum = (v) => { const t = String(v).trim(); return t === 'normal' ? 400 : t === 'bold' ? 700 : Number(t); };
const covers = (range, w) => { const [a, b = a] = String(range || '').trim().split(/\s+/).map(wNum), x = wNum(w); return [a, b, x].every(Number.isFinite) && x >= a && x <= b; };
export const figtreeRenders = (p) => !!p && p.fontsStatus === 'loaded' && Array.isArray(p.faces) && /^\s*(["']?)Figtree\1\s*(,|$)/.test(p.dsFont || '')
  && p.faces.some((f) => f && f.status === 'loaded' && String(f.family).trim().replace(/^(["'])(.*)\1$/, '$2') === 'Figtree' && covers(f.weight, p.dsWeight));
export function menuFitVerify(row, width, height) {
  const p = row && row.probe;
  need(p && p.vw === width && p.vh === height, `the viewport is ${p && p.vw}×${p && p.vh}, not ${width}×${height}`);
  need(figtreeRenders(p), `Figtree is not loaded / not the description face («${p.dsFont}», weight ${p.dsWeight})`);
  need(Number.isInteger(p.n) && p.n >= 3 && Array.isArray(p.ds) && p.ds.length === p.n, `every description measured (${Array.isArray(p.ds) ? p.ds.length : 'none'} of ${p.n})`);
  need(p.hs <= 0, 'sideways scroll');
  const bad = p.ds.filter((d) => !dsFit(d));
  need(!bad.length, `16b: a description is clipped / runs past its box — ${bad.map((d) => `«${d && d.text}» (${d && d.ch}/${d && d.lh}px, scroll ${d && d.sh}, clamp ${d && d.clamp})`).join(', ')}`);
}
// fonts loaded ⇒ ONE reload (the cached Figtree then renders inside font-display:optional's window) ⇒ fonts loaded again ⇒ the
// descriptions' boxes unchanged across two polls (stable geometry) ⇒ measure
const FONTS_OK = `document.fonts && document.fonts.status === 'loaded' && document.fonts.check('400 14px Figtree')`;
const DS_STABLE = `(() => { const s = [...document.querySelectorAll('.ds')].map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(','); }).join('|'); const ok = !!s && window.__dsSig === s; window.__dsSig = s; return ok; })()`;
const MENU_FIT_SCENES = [390, 1280, 1360, 1439, 1536].map((w) => { const h = w === 390 ? 844 : 900; return { name: `MENU-FIT-${w}`, width: w, height: h, seed: GUEST_SEED(null), geo: GEO, themes: ['light', 'dark'], path: '/r/x_pizza',
  fixtures: guestFx(), steps: [{ until: 'document.querySelector(".ds")', ms: 20000 }, { until: FONTS_OK, ms: 20000 }, { run: 'location.reload()' }, { wait: 500 },
    { until: `document.querySelector(".ds") && ${FONTS_OK}`, ms: 20000 }, { until: DS_STABLE, ms: 10000 }], probe: MENU_FIT_PROBE,
  note: '16b follow-up (owner: as the leaders do): the menu descriptions never clip / run sideways (Codex #552: vertical too, every description, Figtree + viewport asserted)',
  verify: (row) => menuFitVerify(row, w, h) }; });
export const LAUNCH_SCENES = [...C1_SCENES, ...C2_SCENES, ...V5_SCENES, ...V9_SCENES, ...V11_SCENES, ...MENU_FIT_SCENES];
