// Portal «Marketing» › the Anuncio on the WHOLE PAGE (marketing.js + marketing-anuncio.js) with SOURCE_GATE lifted as the go-live edit
// will lift it, every marketing / Anuncio reply from 3a's REAL cores at the pinned ref (anuncio-real-world.mjs), the shell's roster
// call answered with the same roster the real world wrote. Codex #844 (Anuncio FULL): 1 the Anuncio renders from anuncio_enabled alone
// (offers OFF); 3 the past-deadline refusal follows the booking's free/paid intent; 4 a successful cancel shows loading, never the
// stale row; 5 an outside click closes the Anuncio's menu.
// Run: node --test xpizza-portal/marketing-anuncio-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DIR, loadPortalModules } from './marketing-harness.mjs';
import { OWNER, T0, W1, W2, RID, A, rq, freeWorld, world } from './test/fixtures/anuncio-real-world.mjs';
import * as AL from './anuncio-logic.js';

const { JSDOM } = createRequire(join(DIR, '..', 'xpizza-functions', 'package.json'))('jsdom');
const HTML = readFileSync(join(DIR, 'index.html'), 'utf8');
const { verifyIdToken } = rq('./test/_anuncio-world');
const { getMarketingCore } = rq('./marketing/offers-core');
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s).replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
const CAPS = ['catalog.read_editor', 'catalog.edit', 'catalog.publish', 'stats.read', 'availability.set', 'location.prep', 'location.pause', 'marketing.read', 'marketing.edit'];
const branch = (rid, name) => ({ rid, brand_id: 'tb', role: 'owner', state: 'member', caps: CAPS, name, identity_version: 1, editable: { prep_default_min: 20 },
  readonly: { active: true, radius_km: 5, hours: null, phone: '+50431234567' }, control: { state: 'open', paused_until: null, pause_reason: null, pause_since: null }, devices: 0, last_order_today: null });
// the roster _anuncio-world wrote: OWNER owns brand tb (tb_centro + tb_sur)
const E1 = () => ({ brands: [{ brand_id: 'tb', name: 'TB' }], branches: [branch('tb_centro', 'Centro'), branch(RID, 'Los Próceres')], membership_writes_enabled: false });
const okJson = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } });
const CORES = { getMarketing: getMarketingCore, getAnuncioWeeks: A.getAnuncioWeeksCore, anuncioBook: A.anuncioBookCore, anuncioCancel: A.anuncioCancelCore };

// the page's requests, unchanged, into the real cores at a MOVABLE server clock; net.hold = { fn, until } holds that call's reply (one shot)
function route(db) {
  const net = { now: T0, hold: null, calls: [] };
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url)); const fn = u.pathname.split('/').pop();
    const body = opts && typeof opts.body === 'string' ? JSON.parse(opts.body) : undefined;
    net.calls.push(fn);
    if (fn === 'getMyBranches') return okJson(E1());
    if (!CORES[fn]) return okJson({});
    const auth = opts.headers && opts.headers.Authorization;
    const out = await CORES[fn]({ db, verifyIdToken, now: () => net.now }, { method: opts.method, query: Object.fromEntries(u.searchParams), body, get: (h) => (h === 'authorization' ? auth : undefined) });
    if (net.hold && net.hold.fn === fn) { const h = net.hold; net.hold = null; await h.until; }
    const text = JSON.stringify(out.body);
    return { status: out.status, ok: out.status >= 200 && out.status < 300, json: async () => JSON.parse(text) };
  };
  return net;
}
// a booking through the REAL core, with the builder's own body: paid { rid, week } · free AL.freeAttempt (its real id writer)
async function book(db, net, { week, free = false }) {
  const r = await CORES.anuncioBook({ db, verifyIdToken, now: () => net.now }, { method: 'POST', body: free ? { rid: RID, ...AL.freeAttempt(week) } : { rid: RID, week }, get: (h) => (h === 'authorization' ? `Bearer t-${OWNER}` : undefined) });
  assert.equal(r.status, 200, `premise: the real core booked ${week} (${JSON.stringify(r.body)})`);
}
async function page(db) {
  const net = route(db);
  const dom = new JSDOM(HTML, { url: 'https://portal.test/', pretendToBeVisual: true });
  const w = dom.window; w.scrollTo = () => {};
  for (const k of ['window', 'document', 'CustomEvent', 'Event', 'HTMLElement', 'Node', 'MutationObserver', 'sessionStorage', 'localStorage']) {
    Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
  }
  globalThis.__branchesDirect = true; globalThis.__tok = `t-${OWNER}`;
  w.sessionStorage.setItem(`sherpa.portal.mkt.${OWNER}|tb`, '1');
  const mods = await loadPortalModules({ liftAnuncio: true });
  assert.equal(mods.marketing.ANUNCIO_DRAWN, true, 'premise: the gate is lifted');
  mods.marketing.clock.now = () => net.now;
  const d = w.document;
  const reg = () => mods.shell._registered.find((r) => r.id === 'marketing');
  const host = () => reg().main;
  const text = () => norm(host().textContent);
  const click = (n) => n.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const btn = (label) => [...host().querySelectorAll('button')].find((x) => norm(x.textContent) === label || norm(x.textContent).startsWith(label));
  d.dispatchEvent(new w.CustomEvent('portal:auth', { detail: { uid: OWNER } })); d.dispatchEvent(new w.CustomEvent('portal:signed-in')); await settle(80);
  reg().nav.click(); await settle(120);
  return { net, w, d, mods, host, text, click, btn, S: mods.marketing._mktState };
}
// offers OFF + the Anuncio ON (an eligible, Favorito tb_sur: 3a's freeWorld) or the Anuncio OFF (world({ on: false })) — the REAL config writer
async function anuncioOnly({ on = true } = {}) {
  const db = on ? await freeWorld() : await world({ on: false });
  const r = await getMarketingCore({ db, verifyIdToken, now: () => T0 }, { method: 'GET', query: { rid: RID }, get: () => `Bearer t-${OWNER}` });
  assert.deepEqual([r.body.switches.offers_enabled, r.body.switches.anuncio_enabled], [false, on], 'premise: the real reply — offers OFF');
  return db;
}

test('[REAL] #844-1 · offers OFF + the Anuncio ON + a booking: the page draws the Anuncio list (booking reachable, cancel reachable), no offer cards, the nav stays', async () => {
  const db = await anuncioOnly();
  const p0 = { now: T0 };
  await book(db, p0, { week: W2 });
  const p = await page(db);
  assert.equal(p.S.status, 'ready');
  assert.ok(p.host().querySelector('.mk5a-list'), '🔴 the Anuncio list is drawn with offers OFF');
  assert.match(p.text(), /Programada/);
  assert.equal(p.host().querySelector('.mk5-sect h2') && [...p.host().querySelectorAll('.mk5-sect h2')].some((h) => norm(h.textContent) === 'Ofertas'), false, 'no «Ofertas» (offers OFF)');
  p.click(p.host().querySelector('.mk5a-list .mk5-act')); await settle();
  assert.ok([...p.host().querySelectorAll('[role="menuitem"]')].some((b) => /^Cancelar reserva/.test(norm(b.textContent))), '🔴 the cancel is reachable');
  p.click(p.host().querySelectorAll('.mk5-tab')[1]); await settle();   // «Crear campaña»
  assert.ok(p.btn('Anunciá tu restaurante'), '🔴 the booking is reachable (the hero\'s button)');
  assert.equal(p.host().querySelector('.mk5-ogrid, .mk5-card'), null, 'no offer cards while offers are OFF');
  assert.equal(p.host().querySelector('.mk5-how'), null, 'no «¿Cómo funcionan?» about offers while offers are OFF');
  assert.equal(p.w.sessionStorage.getItem(`sherpa.portal.mkt.${OWNER}|tb`), '1', '🔴 the nav switch stays ON (the Anuncio is a reason to show Marketing)');
});

test('[REAL] #844-1 · offers OFF + the Anuncio OFF: the title + lede only (NOT_DRAWN switch-off, unchanged)', async () => {
  const db = await anuncioOnly({ on: false });
  const p = await page(db);
  assert.equal(p.host().querySelector('.mk5-tabs'), null);
  assert.equal(p.host().querySelector('.mk5a-list, .mk5a-vh'), null);
  assert.equal(p.w.sessionStorage.getItem(`sherpa.portal.mkt.${OWNER}|tb`), '0', 'the nav switch turns OFF');
});

for (const free of [false, true]) {
  test(`[REAL] #844-3 · the free-cancel deadline passes while the sheet is open: the real past_deadline refusal, worded for a ${free ? 'FREE' : 'PAID'} week`, async () => {
    const db = await anuncioOnly();   // eligible + Favorito: both a free and a paid week can be booked
    const net0 = { now: T0 };
    await book(db, net0, { week: W1, free });
    const p = await page(db);
    p.click(p.host().querySelector('.mk5a-list .mk5-act')); await settle();
    p.click([...p.host().querySelectorAll('[role="menuitem"]')].find((b) => /^Cancelar reserva/.test(norm(b.textContent)))); await settle();
    p.net.now = Date.UTC(2026, 11, 7, 6, 30);   // Mon 7 Dec 00:30 HN: past W1's Sunday 23:59 deadline
    p.click(p.host().querySelector('.mk5r-ok')); await settle(120);
    const co = norm(p.host().querySelector('.mk5a-co').textContent);
    if (free) {
      assert.doesNotMatch(co, /se cobra completa/, '🔴 a free week never promises a charge');
      assert.match(co, /^El plazo para cancelar ya pasó\. La semana sigue reservada como tu semana gratis: no se cobra nada\.$/);
    } else assert.equal(co, 'El plazo para cancelar sin costo ya pasó. La semana sigue reservada y se cobra completa.');
  });
}

test('[REAL] #844-4 · a successful cancel: while the fresh read is held the page shows loading — no stale «Programada», no live cancel — then the server\'s state', async () => {
  const db = await anuncioOnly();
  await book(db, { now: T0 }, { week: W2 });
  const p = await page(db);
  p.click(p.host().querySelector('.mk5a-list .mk5-act')); await settle();
  p.click([...p.host().querySelectorAll('[role="menuitem"]')].find((b) => /^Cancelar reserva/.test(norm(b.textContent)))); await settle();
  let release; p.net.hold = { fn: 'getMarketing', until: new Promise((r) => { release = r; }) };
  p.click(p.host().querySelector('.mk5r-ok')); await settle(120);
  assert.ok(p.net.calls.includes('anuncioCancel'), 'premise: the real core cancelled');
  assert.ok(p.host().querySelector('.skel'), '🔴 loading is shown while the fresh read is held');
  assert.doesNotMatch(p.text(), /Programada/, '🔴 no stale «Programada»');
  assert.equal([...p.host().querySelectorAll('button')].some((b) => /^Cancelar reserva/.test(norm(b.textContent))), false, '🔴 no live cancel');
  release(); await settle(120);
  assert.equal(p.S.status, 'ready');
  assert.doesNotMatch(p.text(), /Programada/, 'the server\'s state after the read');
});

test('[REAL] #844-5 · a click outside closes the Anuncio\'s Acciones menu (the shared dismissal); a click on the kebab does not', async () => {
  const db = await anuncioOnly();
  await book(db, { now: T0 }, { week: W2 });
  const p = await page(db);
  p.click(p.host().querySelector('.mk5a-list .mk5-act')); await settle();
  assert.ok(p.host().querySelector('.mk5a-list .mk5-menu.mk5-open'), 'premise: open');
  p.click(p.host().querySelector('.mk5a-list .mk5-c5')); await settle();
  assert.ok(p.host().querySelector('.mk5a-list .mk5-menu.mk5-open'), 'a click on the kebab keeps it');
  p.click(p.host().querySelector('h1, .mk5-tabs') || p.host()); await settle();
  assert.equal(p.host().querySelector('.mk5a-list .mk5-menu'), null, '🔴 an outside click closes it');
});
