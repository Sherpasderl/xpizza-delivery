// Customer app S1b — the store page, item sheet and cart sheet, driven through the REAL index.html + modules in jsdom (its own
// click handlers, no re-implementation) over the REAL served envelopes (the S0 rig's real publish). Light: no emulator.
// Run: node --test customer-app/capp-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { trackDigests, digestsInFlight, digestsSettled } from './capp-test-digests.mjs';
import { createClock } from './test-clock.mjs';
import { namespaceRefusal } from './test/fake-sdk-checkout.mjs';
import { realSdkServer } from './test/real-sdk-server.mjs';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const { JSDOM } = createRequire(join(ROOT, 'xpizza-functions/x.js'))('jsdom');   // resolved as the S0 form harness does
const { provisionBrand } = await import(join(ROOT, 'xpizza-functions/contract/capp/capture.mjs'));
const quiet = async (fn) => { const w = console.warn, l = console.log; console.warn = console.log = () => {}; try { return await fn(); } finally { console.warn = w; console.log = l; } };
const PROV = { x_pizza: await quiet(() => provisionBrand('x_pizza')), la_musa: await quiet(() => provisionBrand('la_musa')) };
const { provisionThirdBrand } = await import(join(ROOT, 'xpizza-functions/contract/capp/third-brand-fork.mjs'));
PROV.r3 = await quiet(() => provisionThirdBrand());   // the synthetic third brand (S0 rig): every dish renamed, no restaurant literal can match
// store config fixtures (the shell's data inputs; S1b takes them as given) — open all day on the injected clock
const OPEN = [12, 0, 21, 45];
const CONFIG = {
  x_pizza: { name: 'Pizzería Uno', kicker: 'Pizzería', unit: ['pizza', 'pizzas'], hours: Array(7).fill(OPEN), addr: 'Calle 1', etaDel: [30, 45], etaPick: [15, 20], feeFromCents: null, assetBase: null, entry: 'link' },
  r3: { name: 'Tercera', kicker: 'Sintético', unit: ['plato', 'platos'], hours: Array(7).fill(OPEN), addr: 'Calle 3', etaDel: [25, 35], etaPick: [10, 15], feeFromCents: null, assetBase: null, entry: 'link' },
  la_musa: { name: 'Gastro Dos', kicker: 'Gastropub', unit: ['plato', 'platos'], hours: Array(7).fill(OPEN), addr: 'Calle 2', etaDel: [35, 50], etaPick: [20, 30], feeFromCents: null, assetBase: null, entry: 'link' },
};
const NOON = () => new Date(2026, 9, 20, 19, 5);
const J = (x) => JSON.parse(JSON.stringify(x));   // values from the jsdom realm, compared in this one

function boot(rid, extra = {}) {
  // the REAL stylesheet is inlined so visibility (display:none up the tree) is real in jsdom's cascade — focus may only land on what shows
  const css = readFileSync(join(HERE, 'capp.css'), 'utf8');
  const html = readFileSync(join(HERE, 'index.html'), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '').replace(/<link [^>]+>/g, '').replace('</head>', () => `<style>${css}</style></head>`);
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  for (const f of ['capp-version.js', 'capp-menu.js', 'capp-cart.js', 'capp-serialize.js', 'capp-clock.js', 'capp-ui.js']) w.eval(readFileSync(join(HERE, f), 'utf8'));
  const events = [];
  const ui = w.CappUI.mount(w.document, { envelope: extra.envelope || PROV[rid].envelope, config: { ...CONFIG[rid], ...(extra.config || {}) }, now: NOON, unavailable: extra.unavailable, onEvent: (n, d) => events.push([n, d]), ...(extra.mount || {}) });
  const q = (sel) => w.document.querySelector(sel); const qa = (sel) => [...w.document.querySelectorAll(sel)];
  const click = (sel) => { const el = typeof sel === 'string' ? q(sel) : sel; assert.ok(el, `premise: ${sel} exists`); el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); };
  // the visible text: every text node, trimmed, joined by one space (spans are spaced by CSS, not by literal spaces)
  const text = (sel) => { const el = q(sel); if (!el) return null; const tw = w.document.createTreeWalker(el, 4); const out = []; for (let nd = tw.nextNode(); nd; nd = tw.nextNode()) { const t = nd.nodeValue.replace(/\s+/g, ' ').trim(); if (t) out.push(t); } return out.join(' '); };
  return { w, ui, q, qa, click, text, events };
}
const configurable = (m) => m.dishes.find((d) => !d.launcher && !d.variantOf && m.extrasFor(d.key).length >= 2 && !m.pickupOnlyCats.has(String(d.cat)));

test('store: data-driven sections (name ?? id — the P1 data gap), one row per orderable dish, the empty cart pill', () => {
  for (const rid of ['x_pizza', 'la_musa']) {
    const b = boot(rid); const env = PROV[rid].envelope.menu;
    const tabs = b.qa('.tab').map((t) => t.textContent);
    const cats = env.categories.filter((c) => env.dishes.some((d) => String(d.cat) === String(c.id) && !d.variantOf));
    assert.deepEqual(tabs, cats.map((c) => c.name ?? String(c.id)), `${rid}: tabs from the served categories`);
    assert.equal(b.qa('.row').length, env.dishes.filter((d) => !d.variantOf).length, `${rid}: one row per dish (variant choices live in their launcher)`);
    assert.equal(b.text('#cart-bar'), 'Tu pedido · L 0');
    assert.equal(b.text('.brandname'), CONFIG[rid].name);
    assert.ok(b.text('.facts').startsWith('Abierto · cierra 9:45 p.m.'), b.text('.facts'));
  }
  const b = boot('x_pizza');
  assert.ok(b.text('.secflag') && b.text('.secflag').startsWith('Solo para Pickup'), 'the pickup-only flag from served data');
  assert.ok(b.qa('.secnote').some((n) => n.textContent === 'Solo viernes a domingo · para recoger'), 'the weekend + pickup note from served data');
});

// C-8 Part A (BUILD-capp-C8-r4 §3A, MK-1 frame 2e): the store header's closing fact reads `opts.serverNow()` (the shell's ONE server clock,
// ms | null). Within 30 min of the closing «cierra 9:45 p.m.» becomes «Cierra en N min» in the same place; null ⇒ today's line;
// ui.tickClock() re-renders the line in place when N changes (the shell calls it each visible minute)
test('C8A-UI: the header\'s «Abierto · Cierra en N min» from opts.serverNow; null ⇒ «cierra 9:45 p.m.»; tickClock() moves it in place', () => {
  const at = (h, m) => new Date(2026, 9, 20, h, m).getTime();
  let sn = at(21, 25);
  const b = boot('x_pizza', { mount: { now: () => new Date(at(21, 35)), serverNow: () => sn } });   // the device 10 min FAST: N is the server's
  assert.ok(b.text('.facts').startsWith('Abierto · Cierra en 20 min'), `🔴 C8A-UI: ${b.text('.facts')}`);
  assert.equal(b.q('.facts b.soon') && b.q('.facts b.soon').textContent, 'Cierra en 20 min', 'the --ink 600 face');
  sn = at(21, 26); b.ui.tickClock();
  assert.ok(b.text('.facts').startsWith('Abierto · Cierra en 19 min'), `🔴 tickClock() updates in place: ${b.text('.facts')}`);
  sn = at(21, 14); b.ui.tickClock();
  assert.ok(b.text('.facts').startsWith('Abierto · cierra 9:45 p.m.'), '🔴 31 min out ⇒ the clock time again');
  const n = boot('x_pizza', { mount: { now: () => new Date(at(21, 25)), serverNow: () => null } });
  assert.ok(n.text('.facts').startsWith('Abierto · cierra 9:45 p.m.'), '🔴 no server time ⇒ today\'s line');
  // with the fee line's ⓘ (a delivery zone): the closing sits OUTSIDE the ⓘ's span — tickClock must re-render the WHOLE line
  sn = at(21, 25);
  const zb = boot('x_pizza', { config: { zoneKm: 7, feeFromCents: 4500 }, mount: { now: () => new Date(at(21, 35)), serverNow: () => sn } });
  assert.ok(zb.q('.facts .infobtn'), 'premise: the fee line carries the ⓘ');
  assert.ok(zb.text('.facts').startsWith('Abierto · Cierra en 20 min'), zb.text('.facts'));
  sn = at(21, 26); zb.ui.tickClock();
  assert.ok(zb.text('.facts').startsWith('Abierto · Cierra en 19 min'), `🔴 C8A-UI-IB: with the ⓘ, the closing still moves: ${zb.text('.facts')}`);
  const none = boot('x_pizza', { mount: { now: () => new Date(at(21, 25)) } });
  assert.ok(none.text('.facts').startsWith('Abierto · cierra 9:45 p.m.'), 'no serverNow option (every caller before C-8) ⇒ today\'s line');
});

test('store: "+" adds a plain instance, the pill counts in the restaurant\'s unit; "−" removes it', () => {
  const b = boot('x_pizza'); const m = b.ui.menu; const d = m.dishes.find((x) => !x.launcher && !x.variantOf);
  b.click(`.qty-add-btn[data-id="${d.key}"]`);
  assert.equal(b.text('#cart-bar'), `1 pizza · L ${d.price}`);
  b.click(`.qty-ctrl-btn[data-act="inc"][data-id="${d.key}"]`);
  assert.equal(b.text('#cart-bar'), `2 pizzas · L ${2 * d.price}`);
  b.click(`.qty-ctrl-btn[data-act="dec"][data-id="${d.key}"]`);
  assert.equal(b.ui.cart.count(), 1);
});

test('sheet (dish with extras): Agregar · L p → the sheet stays open to dress each instance; per-instance toggles; «Pizza n» headers', () => {
  const b = boot('x_pizza'); const m = b.ui.menu; const d = configurable(m); const [e1] = m.extrasFor(d.key);
  b.click(`.txtbtn[data-id="${d.key}"]`);
  assert.equal(b.text('#detail-header-title'), d.name);
  assert.equal(b.text('#detail-cta'), `Agregar · L ${d.price}`);
  b.click('#detail-step [data-delta="1"]');
  assert.equal(b.text('#detail-cta'), `Agregar · L ${2 * d.price}`, 'the stepper stages 2 before the first add');
  b.click('#detail-cta');
  assert.equal(b.ui.cart.count(), 2);
  assert.ok(b.q('#detail-modal').classList.contains('open'), 'with extras the sheet stays open');
  assert.deepEqual(b.qa('.detail-pizza-header').map((h) => h.textContent), ['Pizza 1', 'Pizza 2']);
  b.click(`.detail-extras-row[data-eid="${e1.key}"][data-inst="1"]`);
  assert.deepEqual(J(b.ui.cart.lines()[0].ex), [{}, { [e1.key]: 1 }], 'the toggle dresses instance 2 only');
  assert.equal(b.text('#detail-cta'), `Guardar · L ${2 * d.price + e1.price}`);
  assert.ok(b.q(`.detail-extras-row[data-eid="${e1.key}"][data-inst="1"]`).getAttribute('aria-checked') === 'true');
  assert.equal(b.qa('.grp-status.optional')[0].textContent, 'Opcional');
});

test('sheet (launcher): CTA disabled «Elegí tu …» until a choice; chip «Elegí 1 · Requerido» → «Requerido»; adds the choice', () => {
  const b = boot('la_musa'); const m = b.ui.menu; const [lk, g] = Object.entries(m.groups)[0];
  b.click(`.txtbtn[data-id="${lk}"]`);
  assert.equal(b.text('#detail-cta'), `Elegí tu ${g.label.toLowerCase()}`);
  assert.ok(b.q('#detail-cta').disabled);
  assert.equal(b.text('.grp-status.req'), 'Elegí 1 · Requerido');
  const c = m.dish(g.choices[1]);
  b.click(`.detail-variant-row[data-id="${c.key}"]`);
  assert.equal(b.text('.grp-status.done'), 'Requerido');
  assert.equal(b.text('#detail-cta'), `Agregar · L ${c.price}`);
  b.click('#detail-cta');
  assert.deepEqual(J(b.ui.cart.lines().map((l) => [l.key, l.qty])), [[c.key, 1]]);
  assert.ok(!b.q('#detail-modal').classList.contains('open'));
});

test('cart sheet: grouped lines with «+ extras» and Editar, the per-configuration stepper, Subtotal, «Ir al checkout» → the serialized body', () => {
  const b = boot('x_pizza'); const m = b.ui.menu; const d = configurable(m); const [e1] = m.extrasFor(d.key);
  b.ui.cart.add(d.key, [e1.key], 2); b.ui.cart.inc(d.key); b.ui.render();
  b.click('#cart-bar');
  const lines = b.qa('.cline');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].textContent.includes(`+ ${e1.name}`) && lines[0].textContent.includes('Editar'));
  assert.equal(b.text('.cline .cl-p'), `L ${2 * (d.price + e1.price)}`);
  assert.ok(b.text('.ctot').startsWith(`Subtotal L ${(3 * d.price + 2 * e1.price).toLocaleString('en-US')}`), b.text('.ctot'));
  b.click(b.qa('.cline')[0].querySelector('[data-rev="1"]'));
  assert.equal(b.ui.cart.count(), 4, 'the line "+" clones that configuration');
  b.click('[data-act="checkout"]');
  const [name, detail] = b.events.at(-1);
  assert.equal(name, 'checkout');
  assert.equal(detail.body.items.length, 4, 'the S1a serializer body (one line per instance)');
});

test('cart sheet: empty state; «Agotado» rows are dimmed and cannot be added', () => {
  const b = boot('la_musa');
  b.click('#cart-bar');
  assert.equal(b.text('.empty span'), 'Tu pedido está vacío.');
  const d = b.ui.menu.dishes.find((x) => !x.launcher && !x.variantOf);
  const s = boot('la_musa', { unavailable: new Set([d.key]) });
  const row = s.q(`#dish-${d.key}`);
  assert.ok(row.classList.contains('sold-out') && row.textContent.includes('Agotado'));
  s.click(row.querySelector('[data-act="inc"]'));
  assert.equal(s.ui.cart.count(), 0, 'a sold-out dish is never added');
});

// F1 (advisor 11-08, LAUNCH GATE; found by the SBS): the dish photos come from the public menu's `photos` field — the ONE source
// (xpizza-functions/catalog/public-photos.js: absolute { card, hero } per String(dish.id)) — falling back to assetBase + dish.img.
// The app read dish.img only, and la_musa's dishes carry no img: its 28 served photos never showed.
test('dish photos: the REAL served `photos` (card on the row, hero on the sheet); the dish.img fallback only without it', () => {
  const photos = PROV.la_musa.envelope.menu.photos || {};
  const b = boot('la_musa');
  const shown = b.ui.menu.dishes.filter((d) => photos[String(d.id)] && b.q(`#dish-${d.key}`));
  assert.ok(shown.length >= 5, `premise: the real la_musa envelope serves photos for rendered dishes (${shown.length})`);
  for (const d of shown) {
    const img = b.q(`#dish-${d.key} img`);
    assert.equal(img && img.getAttribute('src'), photos[String(d.id)].card, `🔴 ${d.name}: the row does not show the served photo (photos[${d.id}].card)`);
  }
  const d0 = shown[0]; b.click(b.q(`#dish-${d0.key} .txtbtn`));
  const hero = b.q('.detail-photo-img');
  assert.equal(hero && hero.getAttribute('src'), photos[String(d0.id)].hero, `🔴 ${d0.name}: the dish sheet does not show the served hero (photos[${d0.id}].hero)`);
  // Codex r2 P2-3: on a PHOTO-CAPABLE payload (representation_version ≥ 1d.2, the bump that added `photos`) the served map is
  // AUTHORITATIVE — a dish it leaves out (the overlay DELETES a {state:'removed'} id) or an omitted map (all removed / unreadable:
  // the server omits it so a removed photo never shows) has NO photo; dish.img must not resurrect it. The assetBase + dish.img
  // fallback is only for a LEGACY payload (no representation_version, or 1d.0 / 1d.1) that cannot carry photos.
  const xp = PROV.x_pizza.envelope, d1 = xp.menu.dishes.find((x) => x.img && (xp.menu.photos || {})[String(x.id)]);
  assert.ok(d1 && /^1d\.([2-9]|\d{2,})$/.test(xp.representation_version), 'premise: x_pizza serves a photographed dish.img on a photo-capable payload');
  const AB = { config: { assetBase: 'https://cdn.example/x' } };
  const srcOf = (b, d) => { const k = b.ui.menu.dishes.find((x) => String(x.id) === String(d.id)).key, im = b.q(`#dish-${k} img`); return im ? im.getAttribute('src') : null; };
  const { [String(d1.id)]: _gone, ...rest } = xp.menu.photos;
  assert.equal(srcOf(boot('x_pizza', { envelope: { ...xp, menu: { ...xp.menu, photos: rest } }, ...AB }), d1), null, '🔴 a REMOVED photo (left out of the served map) came back through dish.img');
  assert.equal(srcOf(boot('x_pizza', { envelope: { ...xp, menu: { ...xp.menu, photos: undefined } }, ...AB }), d1), null, '🔴 an OMITTED photo map on a photo-capable payload fell back to dish.img');
  const bad = { ...xp, menu: { ...xp.menu, photos: { [String(d1.id)]: { card: 'javascript:alert(1)', hero: 'http://plain.example/h.jpg' } } } };
  assert.equal(srcOf(boot('x_pizza', { envelope: bad, ...AB }), d1), null, '🔴 a malformed served photo entry reached the page');
  // the legacy payload keeps today's fallback
  const legacy = { ...xp, representation_version: '1d.1', menu: { ...xp.menu, photos: undefined } };
  assert.equal(srcOf(boot('x_pizza', { envelope: legacy, ...AB }), d1), `https://cdn.example/x/${d1.img}`, '🔴 a LEGACY payload (1d.1, no photos) lost the dish.img fallback');
});

// F4 (advisor 11-08, the SBS sold-out scene): the sold row's «+» was inert by CSS only (pointer-events:none) — still a tab stop,
// announced «Agregar …». Every «+» of a sold dish (the add button, and the stepper's + when it is already in the cart) is disabled,
// aria-disabled and out of the tab order; a dish that is not sold keeps a live «+».
test('a sold dish\'s «+» is disabled, aria-disabled and no tab stop (the add button and the in-cart stepper)', () => {
  const pick = (b) => b.ui.menu.dishes.filter((x) => !x.launcher && !x.variantOf);
  const [d, live] = pick(boot('la_musa'));
  const s = boot('la_musa', { unavailable: new Set([d.key]) });
  const inert = (el, what) => {
    assert.ok(el, `premise: ${what} is rendered`);
    assert.equal(el && el.disabled, true, `🔴 ${what} of a sold dish is not disabled`);
    assert.equal(el && el.getAttribute('aria-disabled'), 'true', `🔴 ${what} of a sold dish is not aria-disabled`);
    assert.equal(el && el.getAttribute('tabindex'), '-1', `🔴 ${what} of a sold dish is still a tab stop`);
  };
  const row = s.q(`#dish-${d.key}`);
  assert.ok(row && row.classList.contains('sold-out'), 'premise: the row is sold out');
  inert(row && row.querySelector('.qty-add-btn'), 'the add «+»');
  inert(row && row.querySelector('.qty-ctrl-btn[data-act="inc"]'), 'the stepper «+»');
  const ok = s.q(`#dish-${live.key} .qty-add-btn`);
  assert.ok(ok && !ok.disabled && !ok.hasAttribute('aria-disabled') && ok.getAttribute('tabindex') !== '-1', 'non-vacuity: a dish that is not sold keeps a live «+»');
});

test('restore: a line that no longer fits is dropped and counted in the prototype\'s note', () => {
  const b = boot('la_musa'); const d = b.ui.menu.dishes.find((x) => !x.launcher && !x.variantOf);
  const r = b.ui.restore({ v: 2, lines: [{ key: d.key, qty: 1, ex: [{}], added: 1 }, { key: 'gone', qty: 1, ex: [{}], added: 2 }] });
  assert.equal(r.dropped, 1);
  b.click('#cart-bar');
  assert.equal(b.text('.cartnote span'), '1 plato ya no está disponible');
});

test('the 1,500-character limit: an add past it is REVERTED and the owner-approved line shows', () => {
  const env = JSON.parse(JSON.stringify(PROV.x_pizza.envelope));
  const d0 = env.menu.dishes.find((x) => !x.variantOf && !(env.menu.pickup_only_cats || []).includes(x.cat));
  d0.name = 'N'.repeat(1480);
  const html = readFileSync(join(HERE, 'index.html'), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '').replace(/<link [^>]+>/g, '');
  const w = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true }).window;
  for (const f of ['capp-version.js', 'capp-menu.js', 'capp-cart.js', 'capp-serialize.js', 'capp-clock.js', 'capp-ui.js']) w.eval(readFileSync(join(HERE, f), 'utf8'));
  const ui = w.CappUI.mount(w.document, { envelope: env, config: CONFIG.x_pizza, now: NOON });
  const key = ui.menu.dishes.find((x) => x.name === d0.name).key;
  const other = ui.menu.dishes.find((x) => !x.launcher && !x.variantOf && x.key !== key).key;
  w.document.querySelector(`.qty-add-btn[data-id="${key}"]`).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.equal(ui.cart.count(), 1, 'premise: the long dish fits');
  w.document.querySelector(`.qty-add-btn[data-id="${other}"]`).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.equal(ui.cart.count(), 1, 'the add that would exceed 1,500 characters is reverted');
  w.document.getElementById('cart-bar').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.ok([...w.document.querySelectorAll('.cartnote span')].some((s) => s.textContent === w.CappUI.FULL_CART));
  assert.equal(w.CappUI.FULL_CART, 'Tu carrito está lleno. Empezá otro carrito con el resto de tu pedido.');
});

test('entry: link shows no close X; in-app shows it and emits «back» (S7 owns the destination)', () => {
  assert.equal(boot('x_pizza').q('[data-act="back"]'), null);
  const b = boot('x_pizza', { config: { entry: 'app' } });
  b.click('[data-act="back"]');
  assert.deepEqual(b.events.at(-1), ['back', undefined]);
});

test('the synthetic THIRD brand renders through the same renderer (the S0 r3 cells\' S1 counterpart): store, add, cart, checkout body', () => {
  const b = boot('r3'); const env = PROV.r3.envelope.menu;
  assert.equal(b.qa('.row').length, env.dishes.filter((d) => !d.variantOf).length);
  const d = b.ui.menu.dishes.find((x) => !x.launcher && !x.variantOf && !b.ui.menu.pickupOnlyCats.has(String(x.cat)));
  b.click(`.qty-add-btn[data-id="${d.key}"]`);
  assert.equal(b.text('#cart-bar'), `1 plato · L ${d.price}`);
  b.click('#cart-bar'); b.click('[data-act="checkout"]');
  const [name, detail] = b.events.at(-1);
  assert.equal(name, 'checkout');
  assert.equal(J(detail.body.items)[0].name, d.name, 'the r3 dish (renamed «R3 …») serialized by name and id');
});

// ── Codex S1b r1 regressions (each fails on revert) ──
const key = (b, k, target) => { const el = typeof target === 'string' ? b.q(target) : target; el.dispatchEvent(new b.w.KeyboardEvent('keydown', { key: k, bubbles: true })); };
// an envelope copy with one dish's name lengthened so that a given cart lands at an exact items_text length
function longEnv(rid, dishMatch, targetLen, cartOf) {
  const env = JSON.parse(JSON.stringify(PROV[rid].envelope));
  const d = env.menu.dishes.find(dishMatch);
  const probe = boot(rid, { envelope: env }); const items = cartOf(probe); const len0 = probe.ui.cart.count() ? require('./capp-serialize.js').serialize(probe.ui.cart, probe.ui.menu).items_text.length : 0;
  void items; d.name = d.name + 'N'.repeat(targetLen - len0);
  return env;
}

test('r1 P2-1: an unavailable CHOICE is disabled in the sheet and refused on add AND on edit', () => {
  const lm = boot('la_musa'); const [lk, g] = Object.entries(lm.ui.menu.groups)[0]; const [ca, cb] = g.choices;
  const sold = new Set([cb]);
  const b = boot('la_musa', { unavailable: sold });
  b.click(`.txtbtn[data-id="${lk}"]`);
  const row = b.q(`.detail-variant-row[data-id="${cb}"]`);
  assert.equal(row.getAttribute('aria-disabled'), 'true');
  b.click(row);
  assert.equal(b.q(`.detail-variant-row[data-id="${cb}"]`).getAttribute('aria-checked'), 'false', 'a sold choice cannot be selected');
  b.ui.state.open.staged.choice = cb;   // even if a stale state selected it, the add is refused
  b.click('#detail-cta');
  assert.equal(b.ui.cart.count(), 0, '🔴 an unavailable choice never reaches the cart');
  b.click('#detail-close');
  b.ui.cart.add(ca, [], 1); b.ui.render();
  b.click('#cart-bar'); b.click(b.qa('.cline [data-act="edit"]')[0]);
  b.ui.state.open.staged.choice = cb; b.click('#detail-cta');
  assert.deepEqual(J(b.ui.cart.lines().map((l) => l.key)), [ca], '🔴 an edit INTO an unavailable choice is refused');
  assert.ok(b.q('#detail-modal').classList.contains('open'), 'the refused edit keeps the sheet open');
});

test('r1 P2-2: availability is read LIVE — at render time and at action time, never a mount-time snapshot', () => {
  const sold = new Set();
  const b = boot('x_pizza', { unavailable: sold });
  const d = b.ui.menu.dishes.find((x) => !x.launcher && !x.variantOf);
  const btn = b.q(`.qty-add-btn[data-id="${d.key}"]`);
  sold.add(d.key);
  b.click(btn);   // the stale button, before any re-render
  assert.equal(b.ui.cart.count(), 0, '🔴 action time: a dish sold out after render is refused');
  b.ui.render();
  assert.ok(b.q(`#dish-${d.key}`).classList.contains('sold-out'), '🔴 render time: the row shows «Agotado» after the set changes');
  sold.delete(d.key); b.ui.render();
  b.click(`.qty-add-btn[data-id="${d.key}"]`);
  assert.equal(b.ui.cart.count(), 1, 'back in stock → addable');
});

test('r1 P2-3: keyboard — Enter / Space activate checkbox and radio rows; Escape closes the sheet and the layers', () => {
  const b = boot('x_pizza'); const m = b.ui.menu; const d = configurable(m); const [e1] = m.extrasFor(d.key);
  b.ui.cart.add(d.key, [], 1); b.ui.render();
  b.click(`.txtbtn[data-id="${d.key}"]`);
  key(b, 'Enter', `.detail-extras-row[data-eid="${e1.key}"][data-inst="0"]`);
  assert.deepEqual(J(b.ui.cart.lines()[0].ex), [{ [e1.key]: 1 }], '🔴 Enter toggles an extra');
  key(b, ' ', `.detail-extras-row[data-eid="${e1.key}"][data-inst="0"]`);
  assert.deepEqual(J(b.ui.cart.lines()[0].ex), [{}], '🔴 Space toggles it back');
  key(b, 'Escape', '#detail-close');
  assert.ok(!b.q('#detail-modal').classList.contains('open'), '🔴 Escape closes the sheet');
  const lm = boot('la_musa'); const [lk, g] = Object.entries(lm.ui.menu.groups)[0];
  lm.click(`.txtbtn[data-id="${lk}"]`);
  key(lm, ' ', `.detail-variant-row[data-id="${g.choices[0]}"]`);
  assert.equal(lm.q(`.detail-variant-row[data-id="${g.choices[0]}"]`).getAttribute('aria-checked'), 'true', '🔴 Space selects a required choice');
  lm.click('#detail-close'); lm.click('#cart-bar');
  key(lm, 'Escape', '.sheet');
  assert.equal(lm.q('.sheet'), null, '🔴 Escape closes the cart sheet');
});

test('r1 P2-4: sheets manage focus — focus moves in, the background and a closed sheet are inert, Tab stays inside, focus returns', () => {
  const b = boot('x_pizza'); const d = b.ui.menu.dishes.find((x) => !x.launcher && !x.variantOf);
  assert.ok(b.q('#detail-modal').hasAttribute('inert'), '🔴 the closed sheet is inert (its buttons unreachable)');
  const trigger = b.q(`.txtbtn[data-id="${d.key}"]`); trigger.focus();
  b.click(trigger);
  assert.equal(b.w.document.activeElement, b.q('#detail-close'), '🔴 focus moves into the sheet');
  assert.ok(b.q('.screen').hasAttribute('inert') && !b.q('#detail-modal').hasAttribute('inert'), '🔴 the background is inert while the sheet is open');
  const f = [...b.q('#detail-modal').querySelectorAll('button:not([disabled]),[tabindex]:not([tabindex="-1"])')];
  f[f.length - 1].focus(); key(b, 'Tab', f[f.length - 1]);
  assert.equal(b.w.document.activeElement, f[0], '🔴 Tab wraps inside the dialog');
  b.click('#detail-close');
  assert.ok(b.q('#detail-modal').hasAttribute('inert') && !b.q('.screen').hasAttribute('inert'));
  assert.equal(b.w.document.activeElement.dataset.id, d.key, '🔴 focus returns to the control that opened the sheet');
  b.q('#cart-bar').focus(); b.click('#cart-bar');
  assert.ok(b.q('.sheet').contains(b.w.document.activeElement), '🔴 focus moves into the cart sheet');
  b.click('[data-act="cartclose"]');
  assert.equal(b.w.document.activeElement, b.q('#cart-bar'), '🔴 …and returns to the pill');
});

test('r1 P2-5: a length refusal is VISIBLE where it happened — the edit sheet stays open with the owner copy; a store add toasts it', () => {
  const m0 = boot('x_pizza').ui.menu; const d = configurable(m0); const [e1] = m0.extrasFor(d.key);
  const other = m0.dishes.find((x) => !x.launcher && !x.variantOf && x.key !== d.key && !m0.pickupOnlyCats.has(String(x.cat)));
  // the cart «other + d (plain)» lands at 1,500 − 3 characters; dressing d with e1 adds « [e1]» → over the limit
  const env = longEnv('x_pizza', (x) => String(x.dish_id) === other.key, 1497, (b) => { b.ui.cart.inc(other.key); b.ui.cart.inc(d.key); });
  const b = boot('x_pizza', { envelope: env });
  b.ui.cart.inc(other.key); b.ui.cart.inc(d.key); b.ui.render();
  b.click('#cart-bar'); b.click(b.qa('.cline [data-act="edit"]').find((x) => x.dataset.key === d.key));
  b.click(`.detail-extras-row[data-eid="${e1.key}"]`); b.click('#detail-cta');
  assert.ok(b.q('#detail-modal').classList.contains('open'), '🔴 the refused edit keeps the sheet open');
  assert.ok(b.q('#detail-scroll').textContent.includes(b.w.CappUI.FULL_CART), '🔴 the owner copy shows in the sheet');
  assert.deepEqual(J(b.ui.cart.lines().find((l) => l.key === d.key).ex), [{}], 'the cart is unchanged');
  b.click('#detail-close');
  if (b.q('.sheet')) b.click('[data-act="cartclose"]');   // back on the store
  const third = m0.dishes.find((x) => !x.launcher && !x.variantOf && x.key !== d.key && x.key !== other.key && !m0.pickupOnlyCats.has(String(x.cat)));
  b.click(`.qty-add-btn[data-id="${third.key}"]`);
  assert.equal(b.ui.cart.lines().some((l) => l.key === third.key), false, 'the over-limit store add is refused');
  assert.equal(b.text('#toast'), b.w.CappUI.FULL_CART, '🔴 a refused store add is announced by the toast');
});

test('r1 P2-6: a restored OVERSIZED cart shows the warning and a DISABLED checkout immediately', () => {
  const m0 = boot('x_pizza').ui.menu;
  const [a, c] = m0.dishes.filter((x) => !x.launcher && !x.variantOf && !m0.pickupOnlyCats.has(String(x.cat)));
  const env = longEnv('x_pizza', (x) => String(x.dish_id) === a.key, 1510, (b) => { b.ui.cart.inc(a.key); b.ui.cart.inc(c.key); });
  const b = boot('x_pizza', { envelope: env });
  b.ui.restore({ v: 2, lines: [{ key: a.key, qty: 1, ex: [{}], added: 1 }, { key: c.key, qty: 1, ex: [{}], added: 2 }] });
  assert.equal(b.text('#toast'), b.w.CappUI.FULL_CART, '🔴 the warning shows on restore');
  b.click('#cart-bar');
  assert.ok(b.q('[data-act="checkout"]').disabled, '🔴 checkout is disabled');
  assert.ok(b.qa('.cartnote span').some((x) => x.textContent === b.w.CappUI.FULL_CART), '🔴 the warning shows in the cart');
});

test('r1 P2-7: cart actions keep an active search — query, results and focus survive', () => {
  const b = boot('la_musa');
  b.click('[data-act="ssearch"]');
  const inp = b.q('#sq'); inp.value = 'Pork'; inp.dispatchEvent(new b.w.Event('input', { bubbles: true }));
  const hits = b.qa('#sresults .row').length; assert.ok(hits >= 1, 'premise: results');
  const add = b.q('#sresults .qty-add-btn'); const id = add.dataset.id; add.focus();
  b.click(add);
  assert.equal(b.ui.cart.count(), 1);
  assert.equal(b.q('#sq') && b.q('#sq').value, 'Pork', '🔴 the query survives the cart action');
  assert.equal(b.qa('#sresults .row').length, hits, '🔴 the results survive');
  const ae = b.w.document.activeElement;
  assert.ok(ae && ae.dataset.id === id && b.q('#layer').contains(ae) && reach(b, ae), '🔴 focus stays on the result — in the search layer, never the inert store copy');
});

// ── Codex S1b r2 regressions (each fails on revert) ──
// reachable as a user sees it: not inside an inert subtree, nothing display:none up the tree (the real capp.css is inlined)
function reach(b, el) { if (!el || el.closest('[inert]')) return false; for (let n = el; n; n = n.parentElement) { if (n.hidden || b.w.getComputedStyle(n).display === 'none') return false; } return true; }
const tabbables = (b, root) => [...root.querySelectorAll('button:not([disabled]),input,[tabindex]:not([tabindex="-1"]),a[href]')].filter((x) => reach(b, x));

test('r2 #1: an EDIT into a choice is refused when its LAUNCHER is sold out (CTA and save)', () => {
  const m = boot('la_musa').ui.menu; const [lk, g] = Object.entries(m.groups)[0]; const [ca, cb] = g.choices;
  const sold = new Set();
  const b = boot('la_musa', { unavailable: sold });
  b.ui.cart.add(ca, [], 1); b.ui.render();
  b.click('#cart-bar'); b.click(b.qa('.cline [data-act="edit"]')[0]);
  sold.add(lk);
  b.click(`.detail-variant-row[data-id="${cb}"]`);
  assert.ok(b.q('#detail-cta').disabled, '🔴 the edit CTA is disabled while the launcher is sold out');
  b.click('#detail-cta');
  assert.deepEqual(J(b.ui.cart.lines().map((l) => l.key)), [ca], '🔴 the cart is unchanged');
  assert.ok(b.q('#detail-modal').classList.contains('open'), 'the sheet stays open');
});

test('r2 #2: search focus is restored INSIDE the search layer — after its sheet closes and after a result «+»', () => {
  const b = boot('la_musa');
  b.click('[data-act="ssearch"]');
  const inp = b.q('#sq'); inp.value = 'Pork'; inp.dispatchEvent(new b.w.Event('input', { bubbles: true }));
  const open = b.q('#sresults .txtbtn'); const id = open.dataset.id; open.focus();
  b.click(open);
  assert.ok(b.q('#detail-modal').classList.contains('open'));
  b.click('#detail-close');
  const ae = b.w.document.activeElement;
  assert.ok(b.q('#layer').contains(ae) && reach(b, ae) && ae.dataset.id === id, '🔴 closing the sheet returns focus to the search result, not the inert store');
  const add = b.q(`#sresults .qty-add-btn[data-id="${id}"]`); add.focus(); b.click(add);
  const ae2 = b.w.document.activeElement;
  assert.ok(b.q('#layer').contains(ae2) && reach(b, ae2) && ae2.dataset.id === id, '🔴 after «+» focus is on a VISIBLE control of that result in the layer');
  const minus = b.q(`#sresults .qty-ctrl-btn[data-act="dec"][data-id="${id}"]`); assert.ok(reach(b, minus), 'premise: «−» shows'); minus.focus(); b.click(minus);
  assert.equal(b.ui.cart.count(), 0);
  const ae3 = b.w.document.activeElement;
  assert.ok(b.q('#layer').contains(ae3) && reach(b, ae3) && ae3.dataset.id === id, '🔴 «−» to zero hides «−»: focus moves to the VISIBLE «+», never the hidden control');
});

test('r2 #3: keyboard focus survives renderDetail() and render() while the sheet is open', () => {
  const b = boot('x_pizza'); const m = b.ui.menu; const d = configurable(m); const [e1] = m.extrasFor(d.key);
  b.ui.cart.add(d.key, [], 1); b.ui.render();
  b.click(`.txtbtn[data-id="${d.key}"]`);
  const sel = `.detail-extras-row[data-eid="${e1.key}"][data-inst="0"]`;
  b.q(sel).focus(); key(b, 'Enter', sel);
  assert.deepEqual(J(b.ui.cart.lines()[0].ex), [{ [e1.key]: 1 }]);
  assert.equal(b.w.document.activeElement, b.q(sel), '🔴 focus stays on the toggled row after renderDetail()');
  key(b, ' ', b.w.document.activeElement);
  assert.deepEqual(J(b.ui.cart.lines()[0].ex), [{}], '🔴 …so a second Space toggles it back');
  b.q(sel).focus(); b.ui.render();
  assert.equal(b.w.document.activeElement, b.q(sel), '🔴 a full render() with the sheet open keeps focus on the row');
});

test('r2 #4: the cart «+» keeps focus on «+» (the descriptor carries the direction), so the next activation adds, never removes', () => {
  const b = boot('la_musa'); const d = b.ui.menu.dishes.find((x) => !x.launcher && !x.variantOf && !b.ui.menu.pickupOnlyCats.has(String(x.cat)));
  b.ui.cart.add(d.key, [], 2); b.ui.render();
  b.click('#cart-bar');
  const plus = b.q(`[data-act="rev"][data-rev="1"][data-key="${d.key}"]`); plus.focus(); b.click(plus);
  assert.equal(b.ui.cart.count(), 3);
  assert.equal(b.w.document.activeElement.dataset.rev, '1', '🔴 focus stays on «+»');
  b.click(b.w.document.activeElement);
  assert.equal(b.ui.cart.count(), 4, '🔴 the next activation adds again');
  const minus = b.q(`[data-act="rev"][data-rev="-1"][data-key="${d.key}"]`); minus.focus(); b.click(minus);
  assert.equal(b.w.document.activeElement.dataset.rev, '-1', 'and «−» keeps «−»');
});

test('r2 #5: the Tab trap counts only VISIBLE controls — a hidden «+» is never an endpoint', () => {
  const b = boot('la_musa');
  b.click('[data-act="ssearch"]');
  const inp = b.q('#sq'); inp.value = 'Pork'; inp.dispatchEvent(new b.w.Event('input', { bubbles: true }));
  const adds = b.qa('#sresults .qty-add-btn'); const lastAdd = adds[adds.length - 1]; const lid = lastAdd.dataset.id; lastAdd.focus(); b.click(lastAdd);
  const L = b.q('#layer');
  assert.equal(reach(b, L.querySelector(`.qty-add-btn[data-id="${lid}"]`)), false, 'premise: the added result\'s «+» is now hidden');
  const f = tabbables(b, L); const first = f[0], last = f[f.length - 1];
  last.focus(); key(b, 'Tab', last);
  assert.equal(b.w.document.activeElement, first, '🔴 Tab from the last VISIBLE control wraps to the first');
  first.focus(); first.dispatchEvent(new b.w.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
  assert.equal(b.w.document.activeElement, last, '🔴 Shift+Tab from the first lands on the last VISIBLE control, never a hidden one');
});

// ══ S2b — the checkout UI over the REAL capp-checkout + capp-api against a SCRIPTED server (capp-api.test.mjs's server() pattern) ══
const CK = require('./capp-checkout.js');
const CA = require('./capp-api.js');
const EP = { quotePromise: 'https://fn.test/quotePromise', quoteOrder: 'https://fn.test/quoteOrder', createOrder: 'https://fn.test/createOrder', chargeOnlineOrder: 'https://fn.test/chargeOnlineOrder', paymentStatus: 'https://fn.test/paymentStatus',
  // S2-checkout (inert unless config.sdkCheckout)
  // PLAN-capp-tip-step r6 → rule 20 (advisor 11-13): the member's last tip, 3a's getMyLastTip (the token in a HEADER, never a URL)
  getMyLastTip: 'https://fn.test/getMyLastTip',
  placeSdkOrder: 'https://fn.test/placeSdkOrder', placeSdkStatus: 'https://fn.test/placeSdkStatus', cancelSdkPending: 'https://fn.test/cancelSdkPending', listCards: 'https://fn.test/listCards', sdkPayStatus: 'https://fn.test/sdkPayStatus' };
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m }; };
const FEE = 4500;
// the quote answers from the body actually sent: food = Σ line subtotals; net deliberately ≠ food + fee + tip (+ 7 cents) so a
// UI that adds anything itself shows the wrong Total
const QUOTE = (body) => { const food = body.items.reduce((a, i) => a + Math.round(i.subtotal * 100), 0); const fee = body.mode === 'delivery' ? FEE : 0; const tip = body.tip_cents || 0;
  return { status: 200, json: { ok: true, total_cents: food, net_total_cents: food + fee + tip + 7, ...(body.mode === 'delivery' ? { delivery: { mode: 'delivery', delivery_cents: fee, promo_discount_cents: 0, policy_version: 'p1', from_cents: 3500, max_km: 6 } } : {}) } }; };
function scripted(script) {
  const calls = [];
  const fetch = async (url, init) => {
    const ep = Object.keys(EP).find((k) => url.startsWith(EP[k]));
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ ep, body, url, headers: (init && init.headers) || {} });
    { const nr = namespaceRefusal(ep, body); if (nr) return { status: nr.status, ok: false, json: async () => nr.json }; }   // the server's namespace, before the script
    const q = script[ep] || []; const r = q.length > 1 ? q.shift() : q[0];
    if (!r) throw new Error(`unscripted ${ep}`);
    if (r === 'network') throw new TypeError('Failed to fetch');
    const res = typeof r === 'function' ? await r(body, url, (init && init.headers) || {}) : r;   // a function may defer its answer (a late response); C-9b: it sees the headers SENT (a real wrapper routes by them)
    return { status: res.status, ok: res.status >= 200 && res.status < 300, json: async () => res.json };
  };
  return { fetch, calls, of: (ep) => calls.filter((c) => c.ep === ep) };
}
// the app's timers on the VIRTUAL clock (PLAN-capp-virtual-clock step 8b, advisor 11-14 (a)): flush() fires everything pending, in
// (due, arming) order — the arms it chains and the intervals it re-arms included, up to the latest due — never a snapshot fired in
// arming order with the intervals dead. advance(ms): only what is due within the next ms. ms: every setTimeout's delay (the cells read
// the armed bounds)
function fakeTimers() {
  const c = createClock(0), ms = new Map();
  return { ms, setTimeout: (f, d) => { const id = c.setTimeout(f, d); ms.set(id, d); return id; }, clearTimeout: c.clearTimeout, setInterval: c.setInterval, clearInterval: c.clearInterval,
    flush() { const t = c.lastDue; if (t != null) c.fireThrough(t); }, advance(ms) { c.fireThrough(c.now() + ms); }, get size() { return c.pending; } };
}
const tick = () => new Promise((r) => setImmediate(r));
// a fixed tick count races WebCrypto (libuv's threadpool) under load — settle() also waits for the digests in flight (capp-test-digests)
trackDigests();
const settle = async (n = 25) => {
  for (let round = 0; round < 50; round++) {
    for (let i = 0; i < n; i++) await tick();
    if (!digestsInFlight()) return;
    await digestsSettled();
  }
  throw new Error('settle: WebCrypto digests kept starting (50 rounds)');
};
const GEO_OK = { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) };
const GEO_NO = { getCurrentPosition: (_ok, no) => no({ code: 1 }) };
let RB = 0;
const INTAKE = 'k_intake_test';   // a test value; production's is deploy-time config, never committed
function bootCo({ script = {}, config = {}, member = null, geo = GEO_OK, search = '', storage = memStore(), priceSheet, rid = 'x_pizza', pre, realSheet = false, mountOpts = {}, rng = null, src = null, CK: CKo = CK, CA: CAo = CA, envelope = null, noRules = false, now: nowFn = NOON } = {}) {
  const rd = src || ((f) => readFileSync(join(HERE, f), 'utf8'));
  const hasFile = (f) => { try { rd(f); return true; } catch (_) { return false; } };   // src: another commit's files (the offers OFF golden)
  const css = rd('capp.css');
  const html = rd('index.html').replace(/<script src="[^"]+"><\/script>/g, '').replace(/<link [^>]+>/g, '').replace('</head>', () => `<style>${css}</style></head>`);
  const w = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true }).window;
  for (const f of ['capp-version.js', 'capp-menu.js', 'capp-cart.js', 'capp-serialize.js', 'offer-rules.js', 'capp-ui.js', ...(realSheet ? ['capp-confirm-quote.js'] : [])]) { if (f === 'offer-rules.js' && (noRules || !hasFile(f))) continue; w.eval(rd(f)); }   // offer-rules.js: as the pages load it (index/shell.html); absent at the OFF golden's base
  if (pre) pre(w);   // window stubs the page has before the app boots (google.maps, console)
  const srv = scripted({ quoteOrder: [QUOTE], ...script });
  const events = []; const nav = []; const timers = fakeTimers(); const sheets = [];
  const ui = w.CappUI.mount(w.document, { envelope: envelope || PROV[rid].envelope, now: nowFn, onEvent: (n, d) => events.push([n, d]),
    config: { ...CONFIG[rid], restaurantId: 'rid_a', orderIdPrefix: 'TA', pendingPayKey: 'ta_pending_pay', endpoints: EP, branch: 'Centro', intakeKey: INTAKE, ...config },
    CappCheckout: CKo, CappApi: CAo, member, geolocation: geo, navigate: (u) => nav.push(u), search, timers,
    priceSheet: realSheet ? undefined : priceSheet || ((o) => { sheets.push(o); return Promise.resolve(false); }),   // realSheet: the ported confirmPriceSheet
    apiOpts: { fetch: srv.fetch, storage, now: () => NOON().getTime(), sleep: async () => {}, randomBytes: rng || ((k) => Uint8Array.from({ length: k }, () => (RB++ * 7) % 256)), setInterval: () => 0, clearInterval: () => {} }, ...mountOpts });
  const q = (sel) => w.document.querySelector(sel); const qa = (sel) => [...w.document.querySelectorAll(sel)];
  const click = async (sel) => { const el = typeof sel === 'string' ? q(sel) : sel; assert.ok(el, `premise: ${sel} exists`); el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle(); };
  const type = async (sel, v) => { const el = q(sel); assert.ok(el, `premise: ${sel}`); el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); await settle(); };
  const text = (sel) => { const el = typeof sel === 'string' ? q(sel) : sel; if (!el) return null; const tw = w.document.createTreeWalker(el, 4); const out = []; for (let nd = tw.nextNode(); nd; nd = tw.nextNode()) { const t = nd.nodeValue.replace(/\s+/g, ' ').trim(); if (t) out.push(t); } return out.join(' '); };
  const m = ui.menu;
  const plain = m.dishes.find((x) => !x.launcher && !x.variantOf && !m.pickupOnlyCats.has(String(x.cat)));
  const pickOnly = m.dishes.find((x) => !x.launcher && !x.variantOf && m.pickupOnlyCats.has(String(x.cat)));
  return { w, ui, q, qa, click, type, text, events, nav, timers, srv, storage, sheets, plain, pickOnly };
}
const cta = (b) => b.text('#cta');
// to «Entrega & Pago» with one plain dish (delivery, the device location known)
async function toCheckout(b, extra) { b.ui.cart.inc(b.plain.key); if (extra) extra(b); b.ui.render(); await b.click('#cart-bar'); await b.click('[data-act="checkout"]'); }
// a guest delivery checkout filled up to the payment method
async function filled(b, pay = 'cash') {
  await toCheckout(b);
  await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  await b.type('#f-details', 'Portón negro'); await b.type('#f-name', 'Ana'); await b.type('#f-phone', '9999 0000');
  await b.click(`[data-act="pay"][data-val="${pay}"]`);
}
// r7 (owner 11-09): the tip is card-only — «Continuar» reaches the tip step only for a CARD delivery (then «Sin propina» + its
// «Hacer pedido»); a cash delivery's / pickup's primary places directly
async function ctaPlace(b) { await b.click('#cta'); if (b.q('[data-act="tipc"][data-val="0"]')) { await b.click('[data-act="tipc"][data-val="0"]'); await b.click('[data-act="tip-place"]'); } }
async function ctaTip0(b) { await b.click('#cta'); if (b.q('[data-act="tipc"][data-val="0"]')) await b.click('[data-act="tipc"][data-val="0"]'); }   // r7: «Sin propina» only where a card delivery shows the step
async function tipPlace(b) { if (b.q('[data-act="tip-place"]')) await b.click('[data-act="tip-place"]'); }   // r7: cash / pickup placed from the checkout already
const L_ = (cents) => 'L ' + (cents % 100 === 0 ? (cents / 100).toLocaleString('en-US') : (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 }));

test('S2b checkout: a guest delivery renders the drawn «Entrega & Pago» inside .screen — ASAP only, the map chrome, no footer, no factura', async () => {
  const b = bootCo(); await toCheckout(b);
  assert.ok(b.q('.screen > .flow#flow'), 'the checkout renders inside <div class="screen">');
  assert.equal(b.text('.flowbar h1'), 'Entrega & Pago');
  assert.deepEqual(b.qa('.fsec > h2').map((h) => h.textContent), ['Entrega', 'Tus datos', 'Tu pedido', 'Pago']);
  assert.equal(b.qa('.opts .opt').length, 1, 'ASAP only — no «Programar» card (S4)');
  assert.equal(b.text('.opts .opt'), `Lo antes posible ${CONFIG.x_pizza.etaDel[0]}–${CONFIG.x_pizza.etaDel[1]} min`);   // rule 11 (owed SBS 11-14): the window
  assert.ok(!/Programar/.test(b.text('.screen')), 'no «Programar» anywhere');
  assert.ok(b.q('button.map .pin') && b.text('button.map .tag') === 'Tu ubicación' && b.text('button.map .adj') === 'Ajustar pin', 'the drawn map chrome');
  assert.ok(b.q('button.map svg.mapsvg') && !b.q('[data-gmap]'), 'no Maps key ⇒ the schematic map, no live map container');
  assert.equal(b.text('[data-act="more"]'), 'Agregar email / notas', 'no «factura / » (no fiscal flag)');
  assert.ok(!/factura|RTN/i.test(b.text('.screen')), 'no factura / RTN UI');
  assert.ok(!/Escribinos al/.test(b.w.document.body.textContent), 'no «¿Problemas con tu pedido? Escribinos al …» footer');
  assert.equal(b.text('.line'), '¿Ya tenés cuenta? Entrá');
  await b.click('[data-act="signin"]');
  assert.deepEqual(J(b.events.at(-1)), ['signin', { ctx: 'checkout' }], '«Entrá» is a host event');
  assert.equal(b.srv.of('quoteOrder').length, 1, 'one quote on entry (the device location is known)');
  assert.equal(b.srv.of('quoteOrder')[0].body.mode, 'delivery');
});

test('S2b gates: every missingStep copy on the CTA, in the prototype order, then «Continuar»', async () => {
  const b = bootCo({ geo: GEO_NO });
  await toCheckout(b, (x) => x.ui.cart.inc(x.pickOnly.key));
  assert.equal(cta(b), 'Quitá los platos solo para Pickup');
  assert.ok(b.q('#cta').disabled);
  assert.ok(b.text('.gate b').endsWith('es solo para Pickup'));
  await b.click('[data-act="rm-po"]');
  assert.equal(b.ui.cart.count(), 1, '«Quitar del pedido» removed the pickup-only line');
  assert.equal(cta(b), 'Ajustá el pin a tu dirección');
  assert.ok(b.text('.locrow').startsWith('Ubicación desactivada'), 'geo denied ⇒ the drawn row');
  assert.equal(b.srv.of('quoteOrder').length, 0, 'no address ⇒ no delivery quote (never a guessed Envío)');
  assert.ok(b.text('.ostot').includes('Envío · según tu dirección'));
  await b.click('[data-act="pin"]');
  assert.ok(b.q('#layer .pinstep'), 'the full-screen pin step');
  assert.ok(!b.q('.simstrip') && !/Simulación/.test(b.text('#layer')), 'the prototype-only strip is dropped');
  b.ui.state.pinDraft = { lat: 15.5, lng: -88 };   // the schematic map has no pan: the draft a live map would report
  await b.click('[data-act="pin-done"]');
  assert.equal(b.text('button.map .tag'), 'Pin en el restaurante');
  assert.equal(cta(b), 'Agregá Detalles adicionales');
  await b.type('#f-details', 'Portón negro');
  assert.equal(cta(b), 'Escribí tu nombre');
  await b.type('#f-name', 'Ana');
  assert.equal(cta(b), 'Escribí tu WhatsApp');
  await b.type('#f-phone', '9999 0000');
  assert.equal(cta(b), 'Elegí cómo pagar');
  await b.click('[data-act="more"]');
  await b.type('#f-email', 'ana@');
  assert.equal(cta(b), 'Revisá tu correo');
  await b.type('#f-email', 'ana@correo.com');
  await b.click('[data-act="pay"][data-val="online"]');
  assert.equal(cta(b), 'Continuar', 'a CARD delivery continues to the tip step');
  assert.ok(!b.q('#cta').disabled);
  await b.click('[data-act="pay"][data-val="cash"]'); await settle();
  assert.match(cta(b), /^Hacer pedido/, 'r7 (owner 11-09): a CASH delivery places from here — no tip step');
});

test('S2b G0: a closed store — ASAP «No disponible · cerrado» disabled and the CTA gate', async () => {
  const b = bootCo({ config: { hours: Array(7).fill([8, 0, 9, 0]) } });
  await toCheckout(b);
  assert.ok(b.q('.opts .opt').disabled);
  assert.equal(b.text('.opts .opt span'), 'No disponible · cerrado');
  assert.equal(cta(b), 'No disponible · cerrado');
  assert.ok(b.q('#cta').disabled);
});

test('S2b pickup: the branch row; «Pagar · L x» from the QUOTED Total — card only (owner 11-16: no «Confirmar pedido» cash at pickup)', async () => {
  const b = bootCo(); await toCheckout(b);
  await b.click('[data-act="type"][data-val="pickup"]');
  assert.equal(b.text('.urows .urow b'), `${CONFIG.x_pizza.name} · Centro`);
  assert.equal(b.srv.of('quoteOrder').at(-1).body.mode, 'pickup', 're-quoted on the mode change');
  await b.type('#f-name', 'Ana'); await b.type('#f-phone', '99990000');
  assert.equal(b.q('[data-act="pay"][data-val="cash"]'), null, 'owner 11-16: no cash option at pickup');
  const net = b.plain.price * 100 + 7;
  assert.equal(cta(b), `Pagar · ${L_(net)}`, '🔴 PICKUP-CARD-NONE: nothing chosen yet ⇒ the drawn selected card IS the tender (never «Elegí cómo pagar»)');
  assert.ok(!b.text('.ostot').includes('Envío'), 'no Envío row for pickup');
});

test('S2b out of zone: the quote refusal ⇒ the drawn gate and the CTA copy; «Recoger en tienda» switches to pickup', async () => {
  const b = bootCo({ script: { quoteOrder: [{ status: 200, json: { ok: false, error: 'outside_delivery_bands' } }, QUOTE] } });
  await toCheckout(b);
  assert.equal(cta(b), 'Fuera de la zona de delivery');
  assert.equal(b.text('.gate b'), `${CONFIG.x_pizza.name} no llega a esta dirección`);
  assert.ok(b.q('button.map.out'));
  await b.click('.gate [data-act="type"][data-val="pickup"]');
  assert.equal(b.ui.state.flow.mode, 'pickup');
  assert.ok(!b.q('.gate'));
});

test('S2b totals: Subtotal / Envío / Total come from the quote — Total = net_total_cents, never net + tip; Propina only > 0', async () => {
  const b = bootCo(); await filled(b, 'online');   /* r7: the tip step is card-only */
  const food = b.plain.price * 100;
  const rows = b.qa('.ostot .sumrow').map((r) => b.text(r));
  assert.deepEqual(rows, [`Subtotal ${L_(food)}`, `Envío ${L_(FEE)}`, `Total ${L_(food + FEE + 7)}`], 'no Propina row at 0; Total = the quote');
  assert.ok(b.q('.ostot [data-act="feeinfo"]'), 'the ⓘ shows once the quote carries from / max_km');
  await b.click('[data-act="feeinfo"]');
  assert.ok(b.text('#layer .errsheet p').includes('Desde L 35; zona de entrega hasta 6 km de'), b.text('#layer .errsheet p'));
  await b.click('#layer [data-act="lclose"]');
  await b.click('#cta');
  await b.click('[data-act="tipc"][data-val="40"]');
  assert.equal(b.srv.of('quoteOrder').at(-1).body.tip_cents, 4000, 're-quoted FOR the tip');
  assert.equal(b.text('.tipfoot .sumrow.tot'), `Total ${L_(food + FEE + 4000 + 7)}`, '🔴 the tip quote\'s net — not net + tip');
  await b.click('[data-act="back"]');
  assert.ok(b.qa('.ostot .sumrow').some((r) => b.text(r) === `Propina ${L_(4000)}`), 'Propina shows once > 0');
  assert.equal(b.text('.ostot .sumrow.tot'), `Total ${L_(food + FEE + 4000 + 7)}`);
});

test('S2b tip step: presets from TIP_PRESETS + «Otro»; the step opens on the default (r6) and «Hacer pedido» waits for ITS quote; «Otro» capped at TIP_MAX', async () => {
  const b = bootCo(); await filled(b, 'online');   /* r7: the tip step is card-only */ await b.click('#cta');
  assert.ok(b.q('.screen .tipwrap'), 'the tip screen inside .screen');
  assert.deepEqual(b.qa('.tipchips .chip').map((c) => c.textContent), [...CK.TIP_PRESETS.map((v) => (v ? `L ${v}` : 'Sin propina')), 'Otro']);
  assert.deepEqual(b.qa('.tipchips .chip[aria-pressed="true"]').map((c) => c.textContent), ['L 20'], 'r6 (MOCKUP-capp-tip-step-r2): the step opens on L 20 — no longer «nothing chosen»');
  assert.equal(b.text('.tipfoot .sumrow'), `Propina ${L_(2000)}`);
  await b.click('[data-act="tipc"][data-val="0"]');
  assert.ok(!b.q('[data-act="tip-place"]').disabled, '«Sin propina» is a choice');
  assert.equal(b.text('.tipfoot .sumrow'), 'Propina Sin propina');
  await b.click('[data-act="tipc"][data-val="other"]');
  for (const k of ['1', '9', '9', '9', '9']) await b.click(`#layer [data-act="tk"][data-val="${k}"]`);
  assert.equal(b.q('#layer [data-field="tipOther"]').value, '1999', '🔴 the digit past L 2,000 is refused');
  await b.click('#layer [data-act="tk"][data-val="del"]'); await b.click('#layer [data-act="tk"][data-val="del"]');
  await b.click('#layer [data-act="tip-save"]');
  assert.deepEqual(J(b.ui.state.flow.tipChoice), { kind: 'other', lempiras: 19 });
  assert.equal(b.srv.of('quoteOrder').at(-1).body.tip_cents, 1900);
  const net = b.plain.price * 100 + FEE + 1900 + 7;
  assert.equal(b.text('[data-act="tip-place"]'), `Hacer pedido · ${L_(net)}`);
  assert.ok(!b.q('[data-act="tip-place"]').disabled);
});

test('S2b placing: «Realizando pedido…»; «Volver» sends NOTHING; «Se ve bien» → Enviando → createOrder with the displayed Total → the check beat → «placed»', async () => {
  const b = bootCo({ script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } }] } });
  await filled(b); await b.click('#cta');   // r7 (owner 11-09): a cash delivery places from the checkout (no tip step)
  assert.equal(b.text('#layer .placing h2'), 'Realizando pedido…');
  assert.equal(b.q('#layer [data-act="placing-go"]').textContent, 'Se ve bien (0:02)');
  await b.click('#layer [data-act="placing-back"]');
  assert.equal(b.q('#layer').innerHTML, '');
  b.timers.flush(); await settle();
  assert.equal(b.srv.of('createOrder').length, 0, '🔴 «Volver» = zero requests (the 2 s timer is cancelled too)');
  await b.click('#cta');
  b.timers.flush(); await settle();   // the 2 s fill
  assert.ok(b.q('.screen .sending'));
  assert.equal(b.srv.of('createOrder').length, 1);
  assert.equal(b.srv.of('createOrder')[0].body.entry_mode, 'app', '🔴 an ASAP cash delivery (schedulingLive off) is sent as an app order (APP-ENTRY-UI-CASH)');
  const net = b.plain.price * 100 + FEE + 7;
  assert.ok(b.text('.sndcard').includes(`Efectivo al entregar · ${L_(net)}`) && !b.text('.sndcard').includes('propina'), 'r7: a cash order carries no tip');
  assert.ok(b.q('#sspin .sok'), 'the check beat');
  assert.equal(b.events.filter((e) => e[0] === 'placed').length, 0, 'the beat runs first');
  b.timers.flush();
  assert.equal(J(b.events.at(-1))[0], 'placed');
  assert.equal(b.events.at(-1)[1].kind, 'placed');
});

test('S2b card: Enviando → redirect — navigate gets the checkout URL, the creds are stashed first', async () => {
  const b = bootCo({ script: { chargeOnlineOrder: [{ status: 200, json: { checkout_url: 'https://pay.test/1', poll_token: 'pt_1', attempt_id: 'a1' } }] } });
  await filled(b, 'online'); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.deepEqual(b.nav, ['https://pay.test/1']);
  const stash = JSON.parse(b.storage.getItem('ta_pending_pay'));
  assert.equal(stash.t, 'pt_1', 'the poll token is stashed before the redirect');
  assert.equal(b.srv.of('chargeOnlineOrder')[0].body.payment_method, 'online');
});

test('S2b card RESUMED: an issued checkout at OTHER economics ⇒ Enviando shows the STORED totals, then the stored URL', async () => {
  const storage = memStore(); const t = NOON().getTime(); const id = 'TA261020-190000-OLDOLDOL';
  storage.setItem('capp:rid_a:pending_place', JSON.stringify({ order_id: id, method: 'online', body_sig: 'older-cart', expected_net_cents: 12345, totals: { ready: true, total: 12345, tip: 500 },
    dispatched: 1, unresolved: false, card: true, admitted: false, issued: true, checkout_url: 'https://pay.test/old', checkout_at: t, ts: t, last_send: t, expires_at: t + 3600000 }));
  storage.setItem('ta_pending_pay', JSON.stringify({ order_id: id, t: 'pt_old', order: {}, form: null, ts: t }));
  const b = bootCo({ storage, script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'pending' } }] } });
  await filled(b, 'online'); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.deepEqual(b.nav, ['https://pay.test/old']);
  assert.equal(b.srv.of('chargeOnlineOrder').length, 0, 'nothing re-sent');
  assert.ok(b.q('.screen .sending'));
  assert.ok(b.text('.sndcard').includes('Tarjeta · PixelPay · L 123.45'), '🔴 the STORED net, not the current quote: ' + b.text('.sndcard'));
  assert.ok(b.text('.sndcard').includes('Incluye propina L 5'));
});

test('S2b closure: the sheet is «{name} cerró a las …» + «Tu pedido no se envió.» with ONE «Cerrar» — no «Programar», no schedule hint; G0 marked', async () => {
  const b = bootCo({ script: { createOrder: [{ status: 400, json: { error: 'Restaurant closed' } }] } });
  await filled(b); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.text('#layer .errsheet h2'), `${CONFIG.x_pizza.name} cerró a las 9:45 p.m.`);
  assert.equal(b.text('#layer .errsheet p'), 'Tu pedido no se envió.');
  assert.deepEqual(b.qa('#layer .errsheet .acts button').map((x) => x.textContent), ['Cerrar']);
  assert.ok(!b.text('#layer').includes(CK.CLOSED_SHEET.scheduleHint) && !/Programar/.test(b.text('#layer')));
  assert.ok(b.q('.screen .flow'), 'over the screen of the tap (P placeTap) — r7: a cash delivery taps on «Entrega & Pago»');
  await b.click('#layer [data-act="lclose"]');
  assert.ok(b.q('#cta').disabled, 'G0: «Hacer pedido» is off');
  assert.equal(cta(b), 'No disponible · cerrado', 'G0 closedRefused');
});

test('S2b «Sin conexión»: a network drop ⇒ the drawn sheet; «Reintentar» re-sends the SAME order id', async () => {
  const b = bootCo({ script: { createOrder: ['network', { status: 200, json: { ok: true, order_id: 'X' } }] } });
  await filled(b); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.text('#layer .errsheet h2'), 'Sin conexión');
  assert.equal(b.text('#layer .errsheet p'), 'No pudimos enviar tu pedido. Revisá tu conexión e intentá de nuevo; tu pedido está intacto.');
  assert.deepEqual(b.qa('#layer .errsheet .acts button').map((x) => x.textContent), ['Reintentar', 'Cerrar']);
  assert.ok(b.q('.screen .flow'), 'back where the customer tapped (r7: cash taps on «Entrega & Pago»)');
  await b.click('#layer [data-act="err-retry"]');
  const [a, c] = b.srv.of('createOrder');
  assert.equal(c.body.order_id, a.body.order_id, '🔴 the same placement identity');
  assert.ok(b.q('#sspin .sok'));
});

test('S2b existing order: the Q9 recovery sheet — copy, «Referencia #ABCD», NO «Escribir a la tienda», «Volver al pedido»', async () => {
  const b = bootCo({ script: { createOrder: [{ status: 409, json: { error: 'order_exists', reason: 'live' } }] } });
  await filled(b); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
  const id = b.srv.of('createOrder')[0].body.order_id;
  assert.equal(b.q('#layer .sheet').getAttribute('aria-label'), 'Necesitamos revisar tu pedido');
  assert.ok(b.q('#layer .errsheet .icon.calm'));
  assert.equal(b.text('#layer .errsheet p'), 'Ya existe un pedido con este número, así que no lo enviamos de nuevo para no duplicarlo. Escríbenos y lo revisamos.');
  assert.equal(b.text('#layer .errsheet p.note'), `Referencia #${id.slice(-4).toUpperCase()}`);
  assert.ok(!/Escribir a la tienda/.test(b.text('#layer')) && !b.q('#layer [data-act="wa"]'));
  assert.deepEqual(b.qa('#layer .errsheet .acts button').map((x) => [x.className, x.textContent]), [['btn2 wide', 'Volver al pedido']]);
  await b.click('#layer [data-act="lclose"]');
  assert.equal(b.q('#layer').innerHTML, '');
});

test('S2b «El precio cambió»: the ported sheet is passed through place({ sheet }) with the DISPLAYED Total; agreed ⇒ the SAME id re-sent', async () => {
  const sheets = [];
  const b = bootCo({ priceSheet: (o) => { sheets.push(o); return Promise.resolve(true); }, script: { createOrder: [{ status: 409, json: { error: 'price_increased', net_total_cents: 99900 } }, { status: 200, json: { ok: true, order_id: 'X' } }] } });
  await filled(b); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.deepEqual(sheets, [{ oldCents: b.plain.price * 100 + FEE + 7, newCents: 99900 }]);
  const [a, c] = b.srv.of('createOrder');
  assert.equal(c.body.order_id, a.body.order_id);
});

const RET = (pay, id = 'TA261020-190500-ABCDWXYZ') => `?pay=${pay}&order=${id}&t=pt_9`;
test('S2b ?pay= return: paid ⇒ the check beat then «placed»; verifying ⇒ Enviando with the EXACT confirming line', async () => {
  const p = bootCo({ search: RET('complete'), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'paid', tracking_token: 'tt' } }] } });
  await p.ui.returning; await settle();
  assert.ok(p.q('.screen .sending') && p.q('#sspin .sok'));
  p.timers.flush();
  assert.equal(p.events.at(-1)[0], 'placed');
  const v = bootCo({ search: RET('complete'), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'verifying' } }] } });
  await v.ui.returning; await settle();
  assert.ok(v.q('.screen .sending'));
  assert.equal(v.text('.shint'), 'Estamos confirmando tu pago con el banco.');
  assert.equal(v.q('#layer').innerHTML, '', 'no sheet, no button');
  assert.equal(v.q('.sndcard button'), null);
});

test('S2b ?pay= return: closed_refunded ⇒ the Q9 refund sheet (name + amount, ONE «Volver al inicio» → «home»)', async () => {
  const b = bootCo({ search: RET('complete'), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'closed_refunded', refunded_total_cents: 48500 } }] } });
  await b.ui.returning; await settle();
  assert.equal(b.text('#layer .errsheet h2'), 'Te reembolsamos tu pago');
  assert.ok(b.q('#layer .errsheet .icon.ok'));
  assert.equal(b.text('#layer .errsheet p'), `${CONFIG.x_pizza.name} ya había cerrado cuando se confirmó tu pago. Te devolvimos el total completo, L 485; no se te cobrará.`);
  assert.deepEqual(b.qa('#layer .errsheet .acts button').map((x) => [x.className, x.textContent]), [['primary', 'Volver al inicio']]);
  await b.click('#layer [data-act="home"]');
  assert.deepEqual(b.events.at(-1), ['home', undefined]);
});

// a REAL card send (the app's own writer) up to the PixelPay redirect: the record is issued and the order body stashed
const CHECKOUT = { status: 200, json: { ok: true, checkout_url: 'https://pay.example/c', poll_token: 'pt_1' } };
async function cardRedirected(storage) {
  const a = bootCo({ storage, script: { chargeOnlineOrder: [CHECKOUT] } });
  await placeVia(a, 'online');
  assert.equal(a.nav.length, 1, 'premise: redirected to the hosted checkout');
  const sent = a.srv.of('chargeOnlineOrder')[0].body;
  const snap = J(a.ui.cart.snapshot());
  a.ui.destroy();
  return { id: sent.order_id, sent, snap };
}
// the hosted-checkout return on the SAME storage (a new page), the host restoring the cart as it does
async function returned(storage, search, script, snap) {
  const r = bootCo({ storage, search, script });
  if (snap) r.ui.restore(snap);
  await r.ui.returning; await settle();
  return r;
}
const writes = (b) => b.srv.of('createOrder').length + b.srv.of('chargeOnlineOrder').length;
const placeRec = (st) => JSON.parse(st.getItem('capp:rid_a:pending_place') || 'null');

test('S2b ?pay= return: a DEFINITIVE cancel with the checkout restored ⇒ «Pago no completado»; «Usar otra tarjeta» re-opens the placing card and sends the restored order (P2-4)', async () => {
  const storage = memStore();
  const { id, sent, snap } = await cardRedirected(storage);
  const c = await returned(storage, RET('cancel', id), { paymentStatus: [{ status: 200, json: { ok: true, state: 'cancelled' } }], chargeOnlineOrder: [CHECKOUT] }, snap);
  assert.equal(c.text('#layer .errsheet h2'), 'Pago no completado');
  assert.equal(c.text('#layer .errsheet p'), 'Tu banco no autorizó el pago. Podés intentar con otra tarjeta o pagar en efectivo; tu pedido está intacto.');
  assert.deepEqual(c.qa('#layer .errsheet .acts button').map((x) => x.textContent), ['Pagar en efectivo', 'Usar otra tarjeta']);
  const f = c.ui.state.flow;
  assert.deepEqual(J([f.mode, f.pin, f.name, f.details, f.pay, f.tipChoice !== null]),
    [sent.order_type, { lat: sent.lat, lng: sent.lng, confirmed: true }, sent.customer_name, sent.address_details, 'online', true], '🔴 the whole checkout context is back');
  await c.click('#layer [data-act="err-card"]'); await settle();
  assert.equal(c.q('#layer .sheet').getAttribute('aria-label'), 'Realizando pedido', '🔴 «Usar otra tarjeta» never silently does nothing');
  await c.click('#layer [data-act="placing-go"]');
  const again = c.srv.of('chargeOnlineOrder');
  assert.equal(again.length, 1);
  assert.notEqual(again[0].body.order_id, id, 'the cancelled order was cleared: a NEW placement');
  assert.deepEqual([again[0].body.lat, again[0].body.lng, again[0].body.customer_name, again[0].body.customer_phone], [sent.lat, sent.lng, sent.customer_name, sent.customer_phone]);
  // «Pagar en efectivo» without the restored context: never offered (U3); with it: V2-CASH below
  const k = await returned(memStore(), RET('cancel', id), { paymentStatus: [{ status: 200, json: { ok: true, state: 'cancelled' } }] });
  assert.equal(k.q('#layer [data-act="err-cash"]'), null, 'no context here ⇒ U3');
});
// V-2 (PLAN-capp-v6-gaps-r4; v6 P:2285 `closeLayer(); S.flow.pay = 'cash'; … render()`): the member's «Pagar en efectivo» after a definitive
// decline selects cash and returns to «Entrega & Pago» — the customer taps the pill again (NO automatic send); no host event any more
test('V2-CASH: a member\'s definitive decline → «Pagar en efectivo» ⇒ cash selected, back on the checkout with the order intact, ZERO new sends, no host event', async () => {
  const storage = memStore(); const r = await cardRedirected(storage);
  const m = await returned(storage, RET('cancel', r.id), { paymentStatus: [{ status: 200, json: { ok: true, state: 'cancelled' } }] }, r.snap);
  assert.deepEqual(m.qa('#layer .errsheet .acts button').map((x) => x.textContent), ['Pagar en efectivo', 'Usar otra tarjeta'], 'premise: the member\'s decline sheet');
  const before = writes(m), evs = m.events.length;
  await m.click('#layer [data-act="err-cash"]'); await settle();
  assert.equal(m.ui.state.flow.pay, 'cash', '🔴 V2-CASH: «Pagar en efectivo» did not select cash');
  assert.equal(m.q('#layer .errsheet'), null, 'the sheet closed');
  assert.equal(m.ui.state.screen, 'checkout', '🔴 V2-CASH: not back on «Entrega & Pago»');
  assert.ok(m.text('.screen').includes('Efectivo al entregar'), '🔴 V2-CASH: the checkout does not show «Efectivo al entregar»');
  m.timers.flush(); await settle();
  assert.equal(writes(m), before, '🔴 V2-CASH: «Pagar en efectivo» sent the order on its own (no send until the customer taps again)');
  assert.ok(!m.events.slice(evs).some((e) => e[0] === 'pay-cash'), 'no pay-cash host event (ONE place)');
});

test('S2b ?pay= return: a definitive cancel WITHOUT the checkout context ⇒ the generic held state (U3), never a «Usar otra tarjeta» that does nothing (P2-4)', async () => {
  const c = await returned(memStore(), RET('cancel'), { paymentStatus: [{ status: 200, json: { ok: true, state: 'cancelled' } }] });
  assert.equal(c.text('#layer .errsheet h2'), 'No pudimos enviar tu pedido');
  assert.equal(c.q('#layer [data-act="err-card"]'), null);
});

test('S2b ?pay= return: a 403 poll ⇒ the recovery sheet', async () => {
  const f = await returned(memStore(), RET('complete', 'TA261020-190500-QRST'), { paymentStatus: [{ status: 403, json: {} }] });
  assert.equal(f.text('#layer .errsheet h2'), 'Necesitamos revisar tu pedido');
  assert.equal(f.text('#layer .errsheet p.note'), 'Referencia #QRST');
});

test('S2b ?pay= return: the server still calls it PENDING ⇒ «Tu pago todavía está en verificación»; dismissed, re-tried (card AND cash) or reloaded the order stays LOCKED — zero writes, the same identity; a definitive poll releases it (P1-1)', async () => {
  const storage = memStore();
  const { id, snap } = await cardRedirected(storage);
  const PEND = { status: 200, json: { ok: true, state: 'pending' } };
  const h = await returned(storage, RET('cancel', id), { paymentStatus: [PEND] }, snap);
  assert.equal(h.q('#layer .sheet').getAttribute('aria-label'), 'Tu pago todavía está en verificación', '🔴 never «Pago no completado» while the server says pending');
  assert.ok(h.q('#layer .errsheet .icon.calm svg circle'), 'the calm tint + the clock (#mk-pending)');
  assert.equal(h.text('#layer .errsheet p'), 'Estamos confirmando tu pago con el banco. No hace falta pagar de nuevo; esperá un momento mientras termina.');
  assert.deepEqual(h.qa('#layer .errsheet .acts button').map((x) => [x.className, x.textContent]), [['primary', 'Volver al pedido']]);
  await h.click('#layer [data-act="lclose"]');
  assert.ok(h.q('.screen .flow'), '«Volver al pedido» lands on «Entrega & Pago»');
  assert.deepEqual([placeRec(storage).order_id, placeRec(storage).pay_pending], [id, true], 'the lock is on the record');
  const polls0 = h.srv.of('paymentStatus').length;
  // the card again, through the real buttons
  await h.click('#cta'); await tipPlace(h); await h.click('#layer [data-act="placing-go"]');
  assert.equal(writes(h), 0, '🔴 zero chargeOnlineOrder / createOrder while pending');
  assert.equal(h.nav.length, 0, '🔴 the lock is recovery only — never back into the checkout');
  assert.equal(h.srv.of('paymentStatus').length, polls0 + 1, 'recovery only: one poll');
  assert.equal(h.q('#layer .sheet').getAttribute('aria-label'), 'Tu pago todavía está en verificación');
  // cash on the same page
  await h.click('#layer [data-act="lclose"]');
  await h.click('[data-act="pay"][data-val="cash"]'); await h.click('#cta'); await tipPlace(h); await h.click('#layer [data-act="placing-go"]');
  assert.equal(writes(h), 0, '🔴 cash is refused too');
  h.ui.destroy();
  // a reload (no ?pay=) keeps the lock
  const r = bootCo({ storage, script: { paymentStatus: [PEND] } }); r.ui.restore(snap);
  await placeVia(r, 'online');
  assert.equal(writes(r), 0, '🔴 a reload never re-opens payment');
  assert.equal(r.nav.length, 0, '🔴 a reload keeps the pending lock — recovery only, never back into the checkout');
  assert.equal(r.q('#layer .sheet').getAttribute('aria-label'), 'Tu pago todavía está en verificación');
  assert.deepEqual([placeRec(storage).order_id, placeRec(storage).pay_pending], [id, true], 'the identity is retained');
  r.ui.destroy();
  // the bank answers: a definitive cancel releases it (the authoritative «Pago no completado»)
  const d = bootCo({ storage, script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'cancelled' } }] } }); d.ui.restore(snap);
  await placeVia(d, 'online');
  assert.equal(writes(d), 0);
  assert.equal(d.text('#layer .errsheet h2'), 'Pago no completado');
  assert.equal(placeRec(storage), null, 'released');
});

test('S2b ?pay=cancel WITHOUT usable credentials ⇒ the pending held state, locked, zero server calls — never «Tu banco no autorizó» (P2-5)', async () => {
  const storage = memStore();
  const { id, snap } = await cardRedirected(storage);
  storage.removeItem('ta_pending_pay');   // the stash is gone (another tab, cleared storage)
  const c = await returned(storage, '?pay=cancel', {}, snap);
  assert.equal(c.srv.calls.length, 0, 'zero server calls');
  assert.equal(c.q('#layer .sheet').getAttribute('aria-label'), 'Tu pago todavía está en verificación');
  assert.ok(!/no autorizó/.test(c.text('#layer') || ''));
  assert.deepEqual([placeRec(storage).order_id, placeRec(storage).pay_pending], [id, true], 'locked on its record');
  const n = await returned(memStore(), '?pay=cancel', {});
  assert.equal(n.q('#layer .sheet').getAttribute('aria-label'), 'Tu pago todavía está en verificación', 'no record, no creds: still no rejection copy');
});

// the owner-approved held-states mockup (MOCKUP-capp-S2b-held-states.html)
const sheetOf = (b) => ({ label: b.q('#layer .sheet').getAttribute('aria-label'), h2: b.text('#layer .errsheet h2'), p: b.text('#layer .errsheet p'),
  icon: b.q('#layer .errsheet .icon').className, clock: !!b.q('#layer .errsheet .icon svg circle'), acts: b.qa('#layer .errsheet .acts button').map((x) => [x.className, x.textContent, x.dataset.act]) });
async function placeVia(b, pay = 'cash') {
  await filled(b, pay); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
}
test('S2b #mk-paused: a 423 ordering_paused ⇒ «{name} no está recibiendo pedidos…», amber clock, ONE «Entendido» that keeps the checkout intact', async () => {
  const b = bootCo({ script: { createOrder: [{ status: 423, json: { error: 'ordering_paused' } }] } });
  await placeVia(b);
  assert.deepEqual(sheetOf(b), { label: `${CONFIG.x_pizza.name} no está recibiendo pedidos en este momento`, h2: `${CONFIG.x_pizza.name} no está recibiendo pedidos en este momento`,
    p: 'Tu pedido no se envió ni se cobró nada; está intacto para que lo intentés en unos minutos.', icon: 'icon warn', clock: true, acts: [['primary', 'Entendido', 'lclose']] });
  const lines = J(b.ui.cart.lines());
  await b.click('#layer [data-act="lclose"]');
  assert.equal(b.q('#layer').innerHTML, '');
  assert.deepEqual(J(b.ui.cart.lines()), lines, 'the cart is untouched');
  assert.ok(b.q('.screen .flow') && !b.q('.screen .tipwrap'), 'over «Entrega & Pago», as drawn');
  assert.equal(b.q('#f-details').value, 'Portón negro', 'the details are untouched');
});
test('S2b #mk-generic: an unexpected refusal, a card checkout not opened, a payment reference not saved ⇒ ONE «No pudimos enviar tu pedido» (red ✕, «Reintentar» + «Cerrar»)', async () => {
  const G = { label: 'No pudimos enviar tu pedido', h2: 'No pudimos enviar tu pedido', p: 'Intentá de nuevo en un momento; tu pedido está intacto.', icon: 'icon', clock: false,
    acts: [['primary', 'Reintentar', 'err-retry'], ['btn2 wide', 'Cerrar', 'lclose']] };
  // the REAL refusal shapes: badRequest (index.js:241, a validation detail :629) and unauthorized (index.js:237)
  const e = bootCo({ script: { createOrder: [{ status: 400, json: { error: 'Bad Request', detail: 'customer_phone must be 8–15 digits' } }] } });
  await placeVia(e);
  assert.deepEqual(sheetOf(e), G, 'kind error (400 Bad Request)');
  const u = bootCo({ script: { createOrder: [{ status: 401, json: { error: 'Unauthorized', detail: 'invalid bearer token' } }] } });
  await placeVia(u);
  assert.deepEqual(sheetOf(u), G, 'kind error (401 Unauthorized)');
  assert.ok(e.q('#f-details') && !e.q('.screen .tipwrap'), 'over «Entrega & Pago», as drawn');
  const n = bootCo({ script: { chargeOnlineOrder: [{ status: 500, json: { error: 'Payment not configured' } }] } });
  await placeVia(n, 'online');
  assert.deepEqual(sheetOf(n), G, 'kind payment_not_completed');
  assert.equal(n.nav.length, 0);
  const store = memStore(); const setItem = store.setItem; store.setItem = (k, v) => { if (k === 'ta_pending_pay') throw new Error('quota'); return setItem(k, v); };
  const s = bootCo({ storage: store, script: { chargeOnlineOrder: [{ status: 200, json: { ok: true, checkout_url: 'https://pay.example/c', poll_token: 'pt_1' } }] } });
  await placeVia(s, 'online');
  assert.deepEqual(sheetOf(s), G, 'kind stash_failed');
  assert.equal(s.nav.length, 0, '🔴 no redirect without the stored reference');
  await e.click('#layer [data-act="lclose"]');
  assert.equal(e.q('#layer').innerHTML, '', '«Cerrar» closes');
});
test('S2b #mk-generic «Reintentar» re-sends the SAME order id', async () => {
  const b = bootCo({ script: { createOrder: [{ status: 400, json: { error: 'Bad Request', detail: 'customer_phone must be 8–15 digits' } }, { status: 200, json: { ok: true, order_id: 'X' } }] } });
  await placeVia(b);
  await b.click('#layer [data-act="err-retry"]'); await settle();
  const [a, c] = b.srv.of('createOrder');
  assert.ok(c, 'a second send');
  assert.equal(c.body.order_id, a.body.order_id);
});

test('S2b sheets are dialogs: the screen is inert behind them, focus moves in, Tab stays in; Escape never dismisses the refund sheet', async () => {
  const b = bootCo({ script: { createOrder: ['network'] } });
  await filled(b); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.ok(b.q('.screen').hasAttribute('inert') && !b.q('#layer').hasAttribute('inert'));
  assert.ok(b.q('#layer').contains(b.w.document.activeElement), 'focus moved into the sheet');
  const f = tabbables(b, b.q('#layer')); f.at(-1).focus(); key(b, 'Tab', f.at(-1));
  assert.equal(b.w.document.activeElement, f[0], 'Tab wraps inside');
  key(b, 'Escape', f[0]);
  assert.equal(b.q('#layer').innerHTML, '', 'Escape closes «Sin conexión» (it has «Cerrar»)');
  const r = bootCo({ search: RET('complete'), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'closed_refunded', refunded_total_cents: 100 } }] } });
  await r.ui.returning; await settle();
  key(r, 'Escape', r.q('#layer button'));
  assert.ok(r.q('#layer .errsheet'), 'the refund sheet stays until «Volver al inicio»');
});

test('S2b 426: a refused FIRST dispatch is the shared self-update path (no sheet here); a 426 after an admission keeps the identity ⇒ the recovery sheet', async () => {
  const a = bootCo({ script: { createOrder: [{ status: 426, json: { error: 'update_required' } }] } });
  await filled(a); await ctaTip0(a);
  await tipPlace(a); await a.click('#layer [data-act="placing-go"]');
  assert.equal(a.q('#layer').innerHTML, '', 'no S2b sheet for update_required');
  assert.ok(a.q('.screen .flow'), 'r7: a cash delivery stays on «Entrega & Pago»');
  const b = bootCo({ script: { chargeOnlineOrder: [{ status: 202, json: { ok: true, status: 'in_progress' } }, { status: 426, json: {} }] } });
  await filled(b, 'online'); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.text('#layer .errsheet h2'), 'Necesitamos revisar tu pedido', 'the kept identity (update_required: true) shows the recovery sheet as drawn');
  assert.equal(b.nav.length, 0);
});

test('S2b map: a configured Maps key ⇒ a live-map container inside the drawn chrome + ONE loader script; no key ⇒ nothing loads', async () => {
  const b = bootCo({ config: { mapsKey: 'k_test' } }); await toCheckout(b);
  assert.ok(b.q('button.map [data-gmap="preview"]') && b.q('button.map .pin') && b.q('button.map .adj'), 'the container sits inside the drawn chrome');
  const scripts = () => b.qa('script[src^="https://maps.googleapis.com/maps/api/js"]');
  assert.equal(scripts().length, 1);
  assert.ok(scripts()[0].src.includes('key=k_test'));
  await b.click('[data-act="pin"]');
  assert.ok(b.q('#layer .pinstep [data-gmap="pin"]'));
  assert.equal(scripts().length, 1, 'loaded once');
  const n = bootCo(); await toCheckout(n);
  assert.equal(n.qa('script[src*="maps.googleapis.com"]').length, 0);
});

test('S2b r2: «Entrega & Pago» has NO back control (P:1884-1885) — only the tip step has «Volver a Entrega y Pago»', async () => {
  const b = bootCo(); await filled(b, 'online');   // r7: the tip step is card-only
  assert.equal(b.q('.flowbar').querySelectorAll('button').length, 0, '🔴 the checkout flowbar has no button');
  assert.equal(b.text('.flowbar'), 'Entrega & Pago');
  await b.click('#cta');
  assert.equal(b.q('.topbar [data-act="back"]').getAttribute('aria-label'), 'Volver a Entrega y Pago');
});

test('S2b r2: the pin toast lives the prototype\'s 2.2 s (P toast() :1377) and is gone before a sheet opens', async () => {
  const b = bootCo({ script: { createOrder: ['network'] } }); await toCheckout(b);
  await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  assert.equal(b.text('#toast'), 'Pin confirmado');
  assert.ok(b.q('#toast').classList.contains('on'));
  const ids = [...b.timers.ms.entries()].filter(([, d]) => d === 2200);
  assert.equal(ids.length, 1, '🔴 the toast timer is 2200 ms');
  b.timers.flush();
  assert.ok(!b.q('#toast').classList.contains('on'), 'the toast is hidden after its lifetime');
  await b.type('#f-details', 'Portón'); await b.type('#f-name', 'Ana'); await b.type('#f-phone', '99990000');
  await b.click('[data-act="pay"][data-val="cash"]'); await ctaTip0(b);
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.text('#layer .errsheet h2'), 'Sin conexión');
  assert.ok(!b.q('#toast').classList.contains('on'), '🔴 no toast over the open sheet');
});

// jsdom delivers a history traversal and its popstate on its own real 0 ms tasks: the virtual clock's drain() yields to them until
// QUIET (two empty rounds, so a skipped popstate ends too) — never a fixed sleep that races them (PLAN-capp-virtual-clock step 8)
const POP = createClock(0);
const popped = async () => { await POP.drain(); await settle(); };
test('S2b r2: device back (history) — tip → «Entrega & Pago» → the cart → the menu; the tip «←» walks the same history', async () => {
  const b = bootCo(); const H = b.w.history;
  b.ui.cart.inc(b.plain.key); b.ui.render();
  const n0 = H.length;
  await b.click('#cart-bar');
  assert.equal(H.length, n0 + 1, 'the cart is a back step (pushState)');
  await b.click('[data-act="checkout"]');
  assert.equal(H.length, n0 + 2);
  await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  await b.type('#f-details', 'Portón'); await b.type('#f-name', 'Ana'); await b.type('#f-phone', '99990000'); await b.click('[data-act="pay"][data-val="online"]');   // r7: the tip step is card-only
  await b.click('#cta');
  assert.ok(b.q('.tipwrap')); assert.equal(H.length, n0 + 3);
  await b.click('.topbar [data-act="back"]'); await popped();   // its history.back() lands (the skipped popstate)
  assert.ok(b.q('.screen .flow'), 'the tip «←» → «Entrega & Pago»');
  assert.equal(H.length >= n0 + 3 && H.state.ca, 2, 'the history is back in step');
  assert.equal(b.ui.state.flow.name, 'Ana', 'every field survives');
  await b.click('#cta'); assert.ok(b.q('.tipwrap'));
  H.back(); await popped();
  assert.ok(b.q('.screen .flow'), '🔴 device back from the tip step → «Entrega & Pago»');
  H.back(); await popped();
  assert.ok(b.q('.screen .storewrap') && b.q('#layer .sheet[aria-label="Tu pedido"]'), '🔴 device back from «Entrega & Pago» → the store with the cart open');
  H.back(); await popped();
  assert.ok(b.q('.screen .storewrap') && !b.q('#layer .sheet'), '🔴 device back from the cart → the menu');
  await b.click('#cart-bar'); await b.click('[data-act="cartclose"]');
  assert.ok(!b.q('#layer .sheet'), 'the cart X is a back step too');
});

test('S2b r2: «Agregar más platos» → the menu (history walked back); a device back during «Realizando pedido…» = «Volver» (nothing sent)', async () => {
  const b = bootCo(); await toCheckout(b);
  await b.click('[data-act="sumtoggle"]'); await b.click('[data-act="addmore"]');
  assert.ok(b.q('.screen .storewrap') && !b.q('#layer .sheet'));
  assert.equal(b.ui.state.stack.length, 0);
  const c = bootCo({ script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X' } }] } });
  await filled(c); await ctaPlace(c);
  assert.ok(c.q('#layer .placing'));
  c.w.history.back(); await popped();
  assert.ok(!c.q('#layer .placing'));
  c.timers.flush(); await settle();
  assert.equal(c.srv.of('createOrder').length, 0, '🔴 nothing sent');
});

// ── OWNER 2026-10-21 (DECISIONS:2072): only a location-DENIED customer must confirm the pin; a detected GPS fix is a real location ──
test('S2b pin gate: a DETECTED GPS fix passes the pin gate with NO pin step (P flow); the body carries the fix with pin_confirmed:true', async () => {
  const b = bootCo({ geo: GEO_OK, script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } }] } });
  await toCheckout(b);
  assert.equal(cta(b), 'Agregá Detalles adicionales', '🔴 GPS detected ⇒ the CTA as in P (no «Ajustá el pin a tu dirección»)');
  assert.equal(b.text('button.map .tag'), 'Tu ubicación', 'the drawn tag: not «Pin confirmado» until the customer confirms on the pin step (P f.pinOk)');
  assert.ok(b.text('.urow').includes('Ajustá el pin a tu dirección'), 'the drawn row sub-line, as in P');
  await b.type('#f-details', 'Portón negro'); await b.type('#f-name', 'Ana'); await b.type('#f-phone', '9999 0000');
  await b.click('[data-act="pay"][data-val="cash"]');
  assert.match(cta(b), /^Hacer pedido/, 'ready with no pin step (r7: a cash delivery places from here)');
  await ctaPlace(b);
  b.timers.flush(); await settle();
  const sent = b.srv.of('createOrder')[0].body;
  assert.deepEqual([sent.lat, sent.lng, sent.pin_confirmed], [15.52, -88.04, true], '🔴 the device fix, truthfully pin_confirmed');
  assert.equal(b.srv.of('quoteOrder').at(-1).body.pin.confirmed, true, 'the quote carries the same confirmed fix');
});

test('S2b pin gate: geolocation DENIED (or failed) ⇒ «Ajustá el pin a tu dirección» until the pin step is confirmed', async () => {
  for (const geo of [GEO_NO, { getCurrentPosition: (_ok, no) => no({ code: 3 }) }, null]) {
    const b = bootCo({ geo });
    await toCheckout(b);
    assert.equal(cta(b), 'Ajustá el pin a tu dirección', `🔴 ${geo ? 'denied/failed' : 'no geolocation'} ⇒ the pin gate`);
    await b.click('[data-act="pin"]');
    b.ui.state.pinDraft = { lat: 15.5, lng: -88 };
    await b.click('[data-act="pin-done"]');
    assert.equal(cta(b), 'Agregá Detalles adicionales', 'confirmed on the pin step ⇒ the next gate');
  }
});

// ── S2b r1 (Codex) ──
// a minimal google.maps the page would load: each Map keeps its own centre; `pan` moves it WITHOUT an idle (as a drag in flight)
function gmaps(w, gc) {
  const maps = [];
  class Map { constructor(el, o) { this.el = el; this.c = { ...o.center }; this.l = {}; maps.push(this); } addListener(n, f) { this.l[n] = f; }
    getCenter() { const c = this.c; return { lat: () => c.lat, lng: () => c.lng }; } pan(lat, lng) { this.c = { lat, lng }; } idle() { if (this.l.idle) this.l.idle(); } }
  w.google = { maps: { Map } };
  if (gc) w.google.maps.Geocoder = class { geocode(req, cb) { gc.push({ at: J(req.location), reply: (results, status = 'OK') => cb(results, status) }); } };   // S2b-geo: the test releases each reply
  return maps;
}
// capp-dark §3 (PLAN r2): the live Google maps follow the OS — built with the theme's styles, restyled IN PLACE on a change (the same
// instance: camera / pin untouched), never a render, never a requote
test('capp-dark §3: the checkout map is built with the OS theme\'s styles and restyled in place on a flip — the same instance, the same DOM, no new map, no requote', async () => {
  let maps, flip, listeners;
  const b = bootCo({ config: { mapsKey: 'k_test' }, pre: (w) => {
    maps = gmaps(w); const Map0 = w.google.maps.Map;
    w.google.maps.Map = class extends Map0 { constructor(el, o) { super(el, o); this.styles = o.styles; this.sets = []; } setOptions(o) { this.sets.push(o); if ('styles' in o) this.styles = o.styles; } };
    let dark = true; const ls = new Set(); listeners = ls;
    w.matchMedia = (q) => ({ get matches() { return q === '(prefers-color-scheme: dark)' && dark; }, addEventListener: (t, f) => ls.add(f), removeEventListener: (t, f) => ls.delete(f) });
    flip = (v) => { dark = v; for (const f of [...ls]) f(); };
    w.eval(readFileSync(join(HERE, 'capp-theme.js'), 'utf8'));
  } });
  await toCheckout(b); await settle(); await settle();
  const T = b.w.CappTheme, m = maps.at(-1);
  assert.ok(m, 'premise: the checkout map'); assert.equal(m.styles, T.MAP_DARK, '🔴 DK-map: built dark on a dark OS');
  const n0 = maps.length, flow0 = b.q('#flow'), quotes0 = b.srv.of('quoteOrder').length;
  flip(false); await settle();
  assert.equal(m.styles, null, '🔴 DK-map: light after the flip'); assert.equal(m.sets.length, 1, 'one setOptions');
  flip(true); await settle();
  assert.equal(m.styles, T.MAP_DARK, '🔴 DK-map: dark again');
  assert.equal(maps.length, n0, '🔴 DK-map: no new map instance'); assert.equal(b.q('#flow'), flow0, '🔴 DK-map: the same DOM (no render)');
  assert.equal(b.srv.of('quoteOrder').length, quotes0, '🔴 DK-map: no requote');
  b.ui.destroy(); assert.equal(listeners.size, 0, '🔴 DK-map: destroy DETACHES the theme listener (never a leak)'); flip(false); await settle(); assert.equal(m.sets.length, 2, 'after destroy nothing restyles');
});
test('S2b r1 P1-2: «Listo» confirms the ACTIVE map\'s centre at the tap (no idle yet); an obsolete map\'s late idle never moves the pin or the preview', async () => {
  let maps;
  const b = bootCo({ config: { mapsKey: 'k_test' }, pre: (w) => { maps = gmaps(w); } });
  await toCheckout(b); await settle();
  await b.click('[data-act="pin"]'); await settle();
  const m = maps.filter((x) => x.el.dataset.gmap === 'pin').at(-1); assert.ok(m, 'premise: the pin-step map');
  m.pan(15.54, -88.06);   // dragged; Google has not fired idle yet
  await b.click('[data-act="pin-done"]'); await settle();
  assert.deepEqual(J(b.ui.state.flow.pin), { lat: 15.54, lng: -88.06, confirmed: true }, '🔴 the visible centre is the confirmed pin');
  assert.deepEqual(J(b.srv.of('quoteOrder').at(-1).body.pin), { lat: 15.54, lng: -88.06, confirmed: true }, '🔴 …and the quoted one');
  m.pan(15.6, -88.1); m.idle();   // the closed map's late idle
  b.ui.render(); await settle();   // a fresh preview map is centred from the app's state
  assert.deepEqual(J(b.ui.state.flow.pin), { lat: 15.54, lng: -88.06, confirmed: true });
  const pv = maps.filter((x) => x.el.dataset.gmap === 'preview').at(-1);
  assert.deepEqual(J(pv.c), { lat: 15.54, lng: -88.06 }, '🔴 the preview is centred on the confirmed pin, not the stale draft');
  // a reopened step: the OLD map's idle is dropped, the new map's centre is what «Listo» takes
  await b.click('[data-act="pin"]'); await settle();
  const m2 = maps.filter((x) => x.el.dataset.gmap === 'pin').at(-1); assert.notEqual(m2, m);
  m.pan(15.7, -88.2); m.idle();
  await b.click('[data-act="pin-done"]'); await settle();
  assert.deepEqual(J(b.ui.state.flow.pin), { lat: 15.54, lng: -88.06, confirmed: true });
});

test('S2b r1 P2-3: destroy() during «Realizando pedido…» cancels the placement — zero createOrder, no render, no host event', async () => {
  const b = bootCo();
  await filled(b); await ctaPlace(b);
  assert.equal(b.q('#layer .sheet').getAttribute('aria-label'), 'Realizando pedido', 'premise: the 2 s auto-send is armed');
  const ev0 = b.events.length;
  b.ui.destroy();
  assert.equal(b.q('#layer').innerHTML, '', 'teardown takes every sheet off the page');
  const html = b.q('#app').innerHTML;
  b.timers.flush(); await settle();
  assert.equal(b.srv.of('createOrder').length, 0, '🔴 nothing is sent after teardown');
  assert.equal(b.events.length, ev0);
  assert.equal(b.q('#app').innerHTML, html, 'no render after teardown');
});

test('S2b r1 P2-6: failed quotes are never a dead end — the generic held state, «Reintentar» re-asks the SAME state; connectivity back ⇒ a price', async () => {
  const b = bootCo({ script: { quoteOrder: ['network', 'network', 'network', 'network', 'network', 'network', QUOTE] } });
  await toCheckout(b); await settle();
  assert.equal(b.text('#layer .errsheet h2'), 'No pudimos enviar tu pedido', 'the failure is visible');
  assert.deepEqual(b.qa('#layer .errsheet .acts button').map((x) => [x.textContent, x.dataset.act]), [['Reintentar', 'err-requote'], ['Cerrar', 'lclose']]);
  let n = b.srv.of('quoteOrder').length;
  for (let i = 0; i < 8 && !/L /.test(b.text('.sumrow.tot') || ''); i++) {
    await b.click('#layer [data-act="err-requote"]'); await settle();
    assert.ok(b.srv.of('quoteOrder').length > n, '🔴 «Reintentar» asks again'); n = b.srv.of('quoteOrder').length;
  }
  assert.match(b.text('.sumrow.tot'), /L /, '🔴 the price arrives once the network is back');
  assert.equal(b.q('#layer').innerHTML, '');
  // a closed sheet waits: re-renders of the same failed state do not loop requests
  const c = bootCo({ script: { quoteOrder: ['network'] } });
  await toCheckout(c); await settle();
  const k = c.srv.of('quoteOrder').length;
  await c.click('#layer [data-act="lclose"]'); c.ui.render(); c.ui.render(); await settle();
  assert.equal(c.srv.of('quoteOrder').length, k, 'no request loop on the same failed state');
});

test('S2b r1 P2-7: an accepted price increase ⇒ «Enviando» shows the ceiling actually sent', async () => {
  const b = bootCo({ priceSheet: () => Promise.resolve(true), script: { createOrder: [{ status: 409, json: { error: 'price_increased', net_total_cents: 99900 } }, { status: 200, json: { ok: true, order_id: 'X' } }] } });
  await placeVia(b);
  const [, second] = b.srv.of('createOrder');
  assert.ok(second, 'premise: the agreed re-send');
  assert.ok(b.q('.screen .sending'));
  assert.match(b.text('.sndcard'), /L 999/, '🔴 the displayed Total = the ceiling sent');
});

test('S2b r1 intake key: createOrder and chargeOnlineOrder carry it, the quote and the poll do not; missing ⇒ a config error, «Hacer pedido» disabled, nothing sent, the record clean', async () => {
  const b = bootCo(); await placeVia(b);
  const AUTH = `Bearer ${INTAKE}`;
  assert.equal(b.srv.of('createOrder')[0].headers.Authorization, AUTH);
  assert.equal(b.srv.of('quoteOrder')[0].headers.Authorization, undefined, 'the public quote gets nothing extra');
  const o = bootCo({ script: { chargeOnlineOrder: [CHECKOUT] } }); await placeVia(o, 'online');
  assert.equal(o.srv.of('chargeOnlineOrder')[0].headers.Authorization, AUTH);
  const errs = [];
  const n = bootCo({ config: { intakeKey: undefined }, pre: (w) => { w.console.error = (...a) => errs.push(a.join(' ')); } });
  assert.deepEqual(errs, ['capp: config error — intakeKey missing; placing disabled']);
  await filled(n); await settle();
  assert.ok(n.q('#cta').disabled, '🔴 «Hacer pedido» stays disabled (r7: a cash delivery places from «Entrega & Pago»)');
  n.ui.state.layerKind = null; n.q('#cta').dispatchEvent(new n.w.MouseEvent('click', { bubbles: true })); n.timers.flush(); await settle();
  assert.equal(n.srv.of('createOrder').length + n.srv.of('chargeOnlineOrder').length, 0, '🔴 nothing is sent');
  assert.equal(n.storage.getItem('capp:rid_a:pending_place'), null, 'no dispatch ⇒ the record stays clean');
  const pk = bootCo({ config: { intakeKey: '' } }); await toCheckout(pk); await pk.click('[data-act="type"][data-val="pickup"]'); await settle();
  await pk.type('#f-name', 'Ana'); await pk.type('#f-phone', '9999 0000'); await settle();   // pickup is card only (owner 11-16)
  assert.ok(pk.q('#cta').disabled, 'the pickup CTA (it places) is disabled too');
});

// ── S2b r2 (Codex) ──
test('S2b r2 P1-1: the lock write FAILS ⇒ still locked in this page (dismiss → card and cash: zero writes); a reload derives it from the card record — one poll first, zero sends', async () => {
  const storage = memStore();
  const { id, snap } = await cardRedirected(storage);
  const set = storage.setItem; let failPlace = false;
  storage.setItem = (k, v) => { if (failPlace && k === 'capp:rid_a:pending_place') throw new Error('quota'); return set(k, v); };
  failPlace = true;
  const PEND = { status: 200, json: { ok: true, state: 'pending' } };
  const h = await returned(storage, RET('cancel', id), { paymentStatus: [PEND] }, snap);
  assert.equal(h.q('#layer .sheet').getAttribute('aria-label'), 'Tu pago todavía está en verificación');
  assert.notEqual(placeRec(storage).pay_pending, true, 'premise: the lock write failed');
  await h.click('#layer [data-act="lclose"]');
  await h.click('#cta'); await tipPlace(h); await h.click('#layer [data-act="placing-go"]');
  assert.equal(h.nav.length, 0, '🔴 the unpersisted lock: recovery only — never back into the checkout');
  await h.click('#layer [data-act="lclose"]');
  await h.click('[data-act="pay"][data-val="cash"]'); await h.click('#cta'); await tipPlace(h); await h.click('#layer [data-act="placing-go"]');
  assert.equal(writes(h), 0, '🔴 an unpersisted lock still blocks every send in this page');
  h.ui.destroy(); failPlace = false;
  // reload: no pay_pending on the record — the card attempt on it is enough
  const r = bootCo({ storage, script: { paymentStatus: [PEND] } }); r.ui.restore(snap);
  await placeVia(r);   // cash
  assert.deepEqual([writes(r), r.srv.of('paymentStatus').length], [0, 1], '🔴 a reload: one poll FIRST, zero createOrder');
  r.ui.destroy();
  const o = bootCo({ storage, script: { paymentStatus: [PEND] } }); o.ui.restore(snap);
  await placeVia(o, 'online');
  assert.deepEqual([writes(o), o.srv.of('paymentStatus').length, o.nav], [0, 1, ['https://pay.example/c']], '🔴 card: one poll, then back to ITS checkout — zero charges');
});

test('S2b r2 P1-2: «Cancelar» makes the pin-step map obsolete — a late idle never moves the pin or the preview', async () => {
  let maps;
  const b = bootCo({ config: { mapsKey: 'k_test' }, pre: (w) => { maps = gmaps(w); } });
  await toCheckout(b); await settle();
  const pin0 = J(b.ui.state.flow.pin);
  await b.click('[data-act="pin"]'); await settle();
  const m = maps.filter((x) => x.el.dataset.gmap === 'pin').at(-1);
  m.pan(16, -89);
  await b.click('.pinstep [data-act="lclose"]'); await settle();   // «Cancelar»
  m.idle();   // the detached map's late idle
  b.ui.render(); await settle();
  assert.deepEqual(J(b.ui.state.flow.pin), pin0, 'the pin is unchanged');
  const pv = maps.filter((x) => x.el.dataset.gmap === 'preview').at(-1);
  assert.deepEqual(J(pv.c), { lat: pin0.lat, lng: pin0.lng }, '🔴 the preview stays on the pin after «Cancelar»');
});

test('S2b r2 P2-3: destroy() takes the REAL «El precio cambió» sheet off the page and the transport never sends after it — a surviving «Confirmar» click sends nothing', async () => {
  const b = bootCo({ realSheet: true, script: { createOrder: [{ status: 409, json: { error: 'price_increased', net_total_cents: 99900 } }, { status: 200, json: { ok: true, order_id: 'X' } }] } });
  await placeVia(b);
  const sheet = b.q('.cq-sheet'); assert.ok(sheet, 'premise: the ported sheet is open');
  const confirm = [...sheet.querySelectorAll('button')].at(-1);
  b.ui.destroy();
  assert.equal(b.q('.cq-sheet'), null, '🔴 teardown removes the price sheet');
  confirm.dispatchEvent(new b.w.MouseEvent('click', { bubbles: true })); await settle();
  assert.equal(b.srv.of('createOrder').length, 1, '🔴 the agreed re-send never leaves a torn-down page');
});

test('S2b r2 OWNER (B): a cancel return with NO record and NO creds ⇒ the pending sheet ONCE, no poll; «Volver al pedido» ⇒ an UNLOCKED checkout (a new placement goes out); the sheet does not come back', async () => {
  const storage = memStore();
  const c = await returned(storage, '?pay=cancel', {});
  assert.equal(c.srv.calls.length, 0, 'nothing to poll');
  assert.equal(c.q('#layer .sheet').getAttribute('aria-label'), 'Tu pago todavía está en verificación');
  assert.ok(!/no autorizó/.test(c.text('#layer') || ''));
  await c.click('#layer [data-act="lclose"]');
  c.ui.render(); await settle();
  assert.equal(c.q('#layer').innerHTML, '', 'shown once: a re-render does not bring it back');
  assert.equal(placeRec(storage), null, 'nothing locked');
  c.ui.cart.inc(c.plain.key); c.ui.openCheckout(); await settle();   // the cart's «Ir a pagar» path (asks for the location)
  await c.type('#f-details', 'Portón negro'); await c.type('#f-name', 'Ana'); await c.type('#f-phone', '9999 0000');
  await c.click('[data-act="pay"][data-val="cash"]'); await ctaTip0(c);
  await tipPlace(c); await c.click('#layer [data-act="placing-go"]');
  assert.equal(c.srv.of('createOrder').length, 1, '🔴 (B): the checkout is unlocked — a new placement goes out');
});

// a response the test releases later (destroy lands while the request is in flight)
const deferred = (res) => { let go; const p = new Promise((r) => { go = r; }); return { fn: () => p.then(() => res), go }; };
test('S2b r3 P2-3a: a 202 that lands AFTER destroy() ⇒ the transport never re-sends — one charge; the record keeps the 202 (admitted, unresolved)', async () => {
  const storage = memStore();
  const d = deferred({ status: 202, json: { status: 'in_progress' } });
  const b = bootCo({ storage, script: { chargeOnlineOrder: [d.fn, CHECKOUT] } });
  await placeVia(b, 'online');
  assert.equal(b.srv.of('chargeOnlineOrder').length, 1, 'premise: the first charge is in flight');
  b.ui.destroy();
  d.go(); await settle(50);
  assert.equal(b.srv.of('chargeOnlineOrder').length, 1, '🔴 zero charges after teardown (the 202 retry is gated)');
  const rec = placeRec(storage);
  assert.deepEqual([rec.admitted, rec.unresolved, rec.dispatched], [true, true, 1], 'the 202 is persisted: the next page recovers, never re-charges');
  assert.equal(b.nav.length, 0);
});

test('S2b r3 P2-3b: a late «price_increased» after destroy() is PERSISTED but never rendered — no price sheet, no layer, no re-send', async () => {
  for (const pay of ['online', 'cash']) {
    const storage = memStore();
    const d = deferred({ status: 409, json: { error: 'price_increased', net_total_cents: 99900 } });
    const ep = pay === 'online' ? 'chargeOnlineOrder' : 'createOrder';
    const b = bootCo({ storage, realSheet: true, script: { [ep]: [d.fn, pay === 'online' ? CHECKOUT : { status: 200, json: { ok: true, order_id: 'X' } }] } });
    await placeVia(b, pay);
    const id = b.srv.of(ep)[0].body.order_id;
    b.ui.destroy();
    d.go(); await settle(50);
    assert.equal(b.q('.cq-sheet'), null, `🔴 ${pay}: no price sheet after teardown`);
    assert.equal(b.q('#layer').innerHTML, '', `${pay}: nothing rendered`);
    assert.equal(writes(b), 1, `🔴 ${pay}: no re-send`);
    const rec = placeRec(storage);
    assert.equal(rec.order_id, id, `${pay}: the identity is kept`);
    if (pay === 'online') assert.equal(rec.unresolved, false, '🔴 card: the definitive refusal is persisted (settled — no checkout exists)');
  }
});

test('S2b r3 P2-5: a CASH record on file + a credentialless cancel ⇒ locked, the RECOVERY sheet (no bank in a cash order — never «Estamos confirmando tu pago»); dismissed, the card (and cash) send NOTHING with the retained id; a reload stays locked', async () => {
  const storage = memStore();
  const a = bootCo({ storage, script: { createOrder: ['network'] } });
  await placeVia(a);
  const id = a.srv.of('createOrder')[0].body.order_id;
  assert.equal(placeRec(storage).order_id, id, 'premise: a cash placement on record after the network failure');
  a.ui.destroy();
  const c = await returned(storage, '?pay=cancel', {});
  assert.equal(c.srv.calls.length, 0, 'no creds: nothing to poll');
  assert.equal(c.q('#layer .sheet').getAttribute('aria-label'), 'Necesitamos revisar tu pedido', '🔴 a cash record at the return: the recovery sheet');
  assert.ok(!/confirmando tu pago/.test(c.text('#layer') || ''), 'no bank copy for cash');
  assert.deepEqual([placeRec(storage).order_id, placeRec(storage).pay_pending], [id, true], 'the cash record is locked');
  await c.click('#layer [data-act="lclose"]');
  c.ui.cart.inc(c.plain.key); c.ui.openCheckout(); await settle();   // the cart's «Ir a pagar» path (asks for the location)
  await c.type('#f-details', 'Portón negro'); await c.type('#f-name', 'Ana'); await c.type('#f-phone', '9999 0000');
  for (const pay of ['online', 'cash']) {
    await c.click(`[data-act="pay"][data-val="${pay}"]`); await c.click('#cta');
    if (c.q('[data-act="tipc"][data-val="0"]')) await c.click('[data-act="tipc"][data-val="0"]');
    if (c.q('[data-act="tip-place"]')) await tipPlace(c);
    if (c.q('#layer [data-act="placing-go"]')) await c.click('#layer [data-act="placing-go"]');
    assert.equal(c.q('#layer .sheet').getAttribute('aria-label'), 'Necesitamos revisar tu pedido', `🔴 ${pay}: a locked cash record's later tap ⇒ the recovery sheet`);
    await c.click('#layer [data-act="lclose"]');
  }
  assert.deepEqual([writes(c), c.srv.of('paymentStatus').length], [0, 0], '🔴 zero charges, zero createOrder, zero polls with the retained id (only the quote went out)');
  c.ui.destroy();
  const r = bootCo({ storage, script: {} });
  await placeVia(r, 'online');
  assert.deepEqual([writes(r), r.q('#layer .sheet').getAttribute('aria-label')], [0, 'Necesitamos revisar tu pedido'], '🔴 a reload stays locked (recovery)');
});

// ── S2b-geo (MOCKUP-capp-S2b-geo-address.html frames A1 / b / b2 / c; advisor rulings 2026-10-26) ──
const GEO = {
  full: [{ address_components: [{ long_name: '10', types: ['street_number'] }, { long_name: 'Calle 10', types: ['route'] }, { long_name: 'Jardines del Valle', types: ['neighborhood', 'political'] }, { long_name: 'San Pedro Sula', types: ['locality', 'political'] }] }],
  street: [{ address_components: [{ long_name: 'Calle 10', types: ['route'] }, { long_name: 'San Pedro Sula', types: ['locality'] }] }],
  area: [{ address_components: [{ long_name: 'Unnamed Road', types: ['route'] }, { long_name: 'Jardines del Valle', types: ['neighborhood'] }] }],
  none: [{ address_components: [{ long_name: 'San Pedro Sula', types: ['locality'] }] }],
};
const bold = (b) => b.text('.urows .urow[data-act="pin"] .t b');
const sub = (b) => b.text('.urows .urow[data-act="pin"] .t > span');
function bootGeo(o = {}) { const gc = []; let maps; const b = bootCo({ ...o, config: { mapsKey: 'k_test', ...(o.config || {}) }, pre: (w) => { maps = gmaps(w, gc); } }); b.gc = gc; b.maps = () => maps; return b; }

test('S2b-geo a GPS fix (a CONFIRMED pin) ⇒ ONE geocode at the device fix; A1 «Calle 10, Col. Jardines del Valle» replaces «Tu ubicación»; re-renders never ask again', async () => {
  const b = bootGeo(); await toCheckout(b); await settle();
  assert.deepEqual(b.gc.map((r) => r.at), [{ lat: 15.52, lng: -88.04 }], 'one request, at the confirmed fix');
  assert.equal(bold(b), 'Tu ubicación', 'c: pending ⇒ today\'s row, byte for byte');
  b.gc[0].reply(GEO.full); await settle();
  assert.equal(bold(b), 'Calle 10, Col. Jardines del Valle', '🔴 A1');
  assert.equal(sub(b), 'Ajustá el pin a tu dirección', 'the sub (the pin-step state) is unchanged');
  b.ui.render(); await settle(); b.ui.render(); await settle();
  assert.equal(bold(b), 'Calle 10, Col. Jardines del Valle', '🔴 A1 survives a full re-render (the row template reads the geo line)');
  assert.equal(b.gc.length, 1, '🔴 one geocode per confirmed pin version');
});

test('S2b-geo frames b / b2 / c: street only «Calle 10»; colonia only «Col. Jardines del Valle» (never an invented street); nothing / a failure ⇒ «Tu ubicación»', async () => {
  for (const [results, status, want] of [[GEO.street, 'OK', 'Calle 10'], [GEO.area, 'OK', 'Col. Jardines del Valle'], [GEO.none, 'OK', 'Tu ubicación'], [null, 'ZERO_RESULTS', 'Tu ubicación'], [null, 'ERROR', 'Tu ubicación']]) {
    const b = bootGeo(); await toCheckout(b); await settle();
    b.gc[0].reply(results, status); await settle();
    assert.equal(bold(b), want, `${status} ${JSON.stringify(results && results[0].address_components.map((c) => c.long_name))}`);
    b.ui.render(); await settle(); assert.equal(b.gc.length, 1, 'a failure settles the version: no retry');
  }
});

test('S2b-geo «Listo» on a moved pin ⇒ a new version, its own geocode; released B then A, A is discarded; «Listo» on the same spot asks nothing', async () => {
  const b = bootGeo(); await toCheckout(b); await settle();
  await b.click('[data-act="pin"]'); await settle();
  b.maps().filter((x) => x.el.dataset.gmap === 'pin').at(-1).pan(15.54, -88.06);
  await b.click('[data-act="pin-done"]'); await settle();
  assert.deepEqual(b.gc.map((r) => r.at), [{ lat: 15.52, lng: -88.04 }, { lat: 15.54, lng: -88.06 }], 'A (the fix), then B (the moved pin)');
  b.gc[1].reply(GEO.area); await settle();
  assert.equal(bold(b), 'Col. Jardines del Valle', 'B applies');
  b.gc[0].reply(GEO.full); await settle();
  assert.equal(bold(b), 'Col. Jardines del Valle', '🔴 A\'s late reply never overwrites B');
  await b.click('[data-act="pin"]'); await settle(); await b.click('[data-act="pin-done"]'); await settle();
  assert.equal(b.gc.length, 2, '«Listo» without moving: the same pin, no second geocode');
  assert.equal(bold(b), 'Col. Jardines del Valle');
});

test('S2b-geo a reply for A that lands AFTER the pin moved to B (B still pending) is discarded — the row stays today\'s until B answers', async () => {
  const b = bootGeo(); await toCheckout(b); await settle();
  await b.click('[data-act="pin"]'); await settle();
  b.maps().filter((x) => x.el.dataset.gmap === 'pin').at(-1).pan(15.54, -88.06);
  await b.click('[data-act="pin-done"]'); await settle();
  b.gc[0].reply(GEO.full); await settle();
  assert.equal(bold(b), 'Tu ubicación', '🔴 superseded: never A\'s street on B\'s pin');
  b.gc[1].reply(GEO.street); await settle();
  assert.equal(bold(b), 'Calle 10');
});

test('S2b-geo location denied: the unconfirmed restaurant fallback is NEVER geocoded («Mové el pin a tu puerta» stays); confirmed on the pin step ⇒ its geo line replaces it', async () => {
  const b = bootGeo({ geo: GEO_NO, config: { loc: { lat: 15.5, lng: -88.0 } } }); await toCheckout(b); await settle();
  assert.equal(b.gc.length, 0, '🔴 an unconfirmed fallback pin: zero geocodes');
  assert.equal(bold(b), 'Mové el pin a tu puerta');
  await b.click('[data-act="pin"]'); await settle(); await b.click('[data-act="pin-done"]'); await settle();
  assert.equal(b.gc.length, 1, 'confirmed ⇒ one geocode');
  assert.equal(bold(b), 'Mové el pin a tu puerta', 'pending ⇒ today\'s copy');
  b.gc[0].reply(GEO.full); await settle();
  assert.equal(bold(b), 'Calle 10, Col. Jardines del Valle', '🔴 the geo line replaces «Mové el pin a tu puerta» (ruling 3)');
});

test('S2b-geo «Realizando pedido…» and «Enviando tu pedido…» carry the SAME line; with no geo line they keep today\'s «Detalles adicionales»', async () => {
  for (const [results, want] of [[GEO.full, 'Calle 10, Col. Jardines del Valle'], [GEO.area, 'Col. Jardines del Valle'], [GEO.none, 'Portón negro']]) {
    let go; const held = new Promise((r) => { go = r; });
    const b = bootGeo({ script: { createOrder: [() => held.then(() => ({ status: 200, json: { ok: true, order_id: 'X' } }))] } });
    await filled(b); b.gc.forEach((r) => r.reply(results)); await settle();
    await ctaPlace(b);
    assert.equal(b.text(b.qa('#layer .placing .prow')[1].querySelector('.t span')), want, `«Realizando»: ${want}`);
    await b.click('#layer [data-act="placing-go"]');
    assert.equal(b.text(b.q('.sndcard .prow .t b')), want, `«Enviando»: ${want}`);
    go(); await settle(); b.ui.destroy();
  }
});

test('S2b-geo a RESTORED return (the card checkout context from the stash) ⇒ its confirmed pin is geocoded once', async () => {
  const storage = memStore();
  const { id, snap } = await cardRedirected(storage);
  const gc = []; let maps;
  const c = bootCo({ storage, search: RET('cancel', id), config: { mapsKey: 'k_test' }, pre: (w) => { maps = gmaps(w, gc); }, script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'cancelled' } }] } });
  c.ui.restore(snap); await c.ui.returning; await settle();
  assert.equal(c.text('#layer .errsheet h2'), 'Pago no completado', 'premise: the context is back');
  assert.equal(gc.length, 1, '🔴 the restored pin: one geocode');
  assert.deepEqual(gc[0].at, { lat: c.ui.state.flow.pin.lat, lng: c.ui.state.flow.pin.lng });
  gc[0].reply(GEO.full); await settle();
  assert.equal(bold(c), 'Calle 10, Col. Jardines del Valle', 'the checkout under the sheet shows it');
  assert.equal(c.text('#layer .errsheet h2'), 'Pago no completado', 'the reply re-render keeps the sheet');
});

test('S2b-geo pickup: no geocode, no line', async () => {
  const b = bootGeo(); await toCheckout(b); await settle();
  b.gc[0].reply(GEO.full); await settle();
  await b.click('[data-act="type"][data-val="pickup"]'); await settle();
  assert.equal(b.gc.length, 1, 'pickup asks nothing');
  assert.ok(!b.q('.urows .urow[data-act="pin"]'), 'no address row on pickup');
});

// ── S2b-geo r1 (Codex): a geocode reply never re-renders — it patches the address text in place ──
test('S2b-geo r1 P1: A\'s reply landing while the pin editor is open (panned to B, no idle yet) never rebuilds the editor — «Listo» confirms B', async () => {
  const b = bootGeo(); await toCheckout(b); await settle();
  assert.equal(b.gc.length, 1, 'premise: A\'s geocode is pending');
  await b.click('[data-act="pin"]'); await settle();
  const m = b.maps().filter((x) => x.el.dataset.gmap === 'pin').at(-1);
  m.pan(15.54, -88.06);
  b.gc[0].reply(GEO.full); await settle();
  assert.ok(m.el.isConnected, '🔴 the live editor map survives the reply');
  assert.equal(b.maps().filter((x) => x.el.dataset.gmap === 'pin').length, 1, 'no second editor map was built');
  await b.click('[data-act="pin-done"]'); await settle();
  assert.deepEqual(J(b.ui.state.flow.pin), { lat: 15.54, lng: -88.06, confirmed: true }, '🔴 «Listo» confirms B, never the old A');
  assert.deepEqual(b.gc.map((r) => r.at), [{ lat: 15.52, lng: -88.04 }, { lat: 15.54, lng: -88.06 }], 'B asks for itself');
  b.gc[1].reply(GEO.area); await settle();
  assert.equal(bold(b), 'Col. Jardines del Valle');
});

test('S2b-geo r1 P2: the coordinates are captured WITH the version; work made obsolete while Maps loads is never sent — editor opened, GPS fix A, «Listo» on B, then Maps loads ⇒ exactly ONE geocode, for B', async () => {
  let fix = null;
  const gc = [];
  const b = bootCo({ config: { mapsKey: 'k_test', loc: { lat: 15.5, lng: -88.0 } }, geo: { getCurrentPosition: (ok) => { fix = ok; } } });
  await toCheckout(b); await settle();
  await b.click('[data-act="pin"]'); await settle();   // the editor's draft: the restaurant fallback (B)
  fix({ coords: { latitude: 15.52, longitude: -88.04 } }); await settle();   // GPS fix A: a confirmed pin, its geocode waits for Maps
  assert.deepEqual(J(b.ui.state.flow.pin), { lat: 15.52, lng: -88.04, confirmed: true }, 'premise: A is the confirmed pin');
  await b.click('[data-act="pin-done"]'); await settle();   // «Listo» confirms the editor's draft B
  assert.deepEqual(J(b.ui.state.flow.pin), { lat: 15.5, lng: -88.0, confirmed: true }, 'premise: B confirmed while Maps is still loading');
  gmaps(b.w, gc); b.w.__cappMapsReady(); await settle();
  assert.deepEqual(gc.map((r) => r.at), [{ lat: 15.5, lng: -88.0 }], '🔴 one geocode, for B — A\'s obsolete request never left');
  gc[0].reply(GEO.street); await settle();
  assert.equal(bold(b), 'Calle 10');
});

// vclock step 8b (advisor 11-14 (a)): the fake's intervals are REAL now — the «Realizando pedido…» countdown ticks once a second
// (capp-ui.js placeTap: a 1 s interval beside the 2 s send), exactly as on the device; the old fake never fired it
test('vclock 8b: «Realizando pedido…» counts down 0:02 → 0:01 on its 1 s interval — and sends nothing before the 2 s', async () => {
  const b = bootCo({ script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } }] } });
  await filled(b); await b.click('#cta');
  assert.equal(b.q('#layer [data-act="placing-go"] .cd').textContent, '0:02', 'premise: the countdown opens at 0:02');
  b.timers.advance(1000); await settle();
  assert.equal(b.srv.of('createOrder').length, 0, '🔴 VC-UI1: nothing is sent before the 2 s');
  assert.equal(b.q('#layer [data-act="placing-go"] .cd')?.textContent, '0:01', '🔴 VC-UI1: the countdown ticks at 1 s (the interval fires)');
  b.timers.advance(1000); await settle();
  assert.equal(b.srv.of('createOrder').length, 1, 'the 2 s send');
});

test('S2b-geo r1 P3: a reply during «Enviando»\'s completion (the green check) patches the address in place — the check stays; during «Realizando» the countdown node survives', async () => {
  const b = bootGeo({ script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } }] } });
  await filled(b); await ctaPlace(b);
  const cd = b.q('#layer [data-act="placing-go"] .cd');
  assert.ok(cd && b.gc.length === 1, 'premise: «Realizando» open, the geocode pending');
  b.gc[0].reply(GEO.full); await settle();
  assert.equal(b.q('#layer [data-act="placing-go"] .cd'), cd, '🔴 the «Realizando» card is not rebuilt');
  assert.equal(b.text(b.qa('#layer .placing .prow')[1].querySelector('.t span')), 'Calle 10, Col. Jardines del Valle', '«Realizando»: patched in place');
  // a second flow: the reply lands while the completion check shows
  const s = bootGeo({ script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } }] } });
  await filled(s); await ctaPlace(s); await s.click('#layer [data-act="placing-go"]');
  assert.ok(s.q('#sspin.done'), 'premise: «Enviando» shows the completion check');
  s.gc[0].reply(GEO.area); await settle();
  assert.ok(s.q('#sspin.done'), '🔴 the check stays (no rebuild)');
  assert.equal(s.text(s.q('.sndcard .prow .t b')), 'Col. Jardines del Valle', '«Enviando»: patched in place');
});

// ── S2b-geo body (PLAN-colonia §1): the order request the REAL UI sends ──
test('S2b-geo body: the UI\'s createOrder / chargeOnlineOrder carry address_area once the confirmed pin\'s reply landed; submitted while pending ⇒ none (never waits)', async () => {
  for (const pay of ['cash', 'online']) {
    const ep = pay === 'online' ? 'chargeOnlineOrder' : 'createOrder';
    const ok = pay === 'online' ? { status: 200, json: { ok: true, checkout_url: 'https://pay.example/c', poll_token: 'pt_1' } } : { status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } };
    const b = bootGeo({ script: { [ep]: [ok] } });
    await filled(b, pay); b.gc.forEach((r) => r.reply(GEO.full)); await settle();
    await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
    assert.equal(b.srv.of(ep)[0].body.address_area, 'Jardines del Valle', `🔴 ${pay}: the bound area rides the order`);
    assert.ok(!('address_area' in b.srv.of('quoteOrder').at(-1).body), `${pay}: never in the quote`);
    const p = bootGeo({ script: { [ep]: [ok] } });
    await filled(p, pay);   // the reply never lands
    await ctaPlace(p); await p.click('#layer [data-act="placing-go"]');
    assert.equal(p.srv.of(ep).length, 1, `${pay}: submit did not wait for the geocode`);
    assert.ok(!('address_area' in p.srv.of(ep)[0].body), `🔴 ${pay}: pending at submit ⇒ no address_area`);
  }
});


// ── S7a-1 client foundation (PLAN-capp-S7a r1 → r3.1): the HOSTED mount — history adapter, onCartChange, the countdown never freezes ──
// a shell stand-in implementing EXACTLY the approved adapter (PLAN-capp-S7a r2 §1.3; Codex r1 P2-9): { push, back, go, owns,
// subscribe } — frozen, so any other member the UI reached for would be undefined. The test-side helpers live OUTSIDE it.
function shellHist() {
  const st = { entries: 0, pushes: 0 }; let fn = null;
  const adapter = Object.freeze({ push() { st.entries++; st.pushes++; }, back() { if (st.entries) st.entries--; }, go(k) { st.entries = Math.max(0, st.entries + k); }, owns() { return st.entries > 0; },
    subscribe: (f) => { fn = f; return () => { fn = null; }; } });
  return { adapter, st, device: () => { const r = fn ? fn() : 'none'; if (r === 'consumed' && st.entries) st.entries--; return r; }, get subscribed() { return !!fn; } };
}
const HOSTED_KEYS = { cartKey: 'capp:rid_a:cart', placedKey: 'capp:rid_a:placed' };

test('S7a-1 history adapter: hosted ⇒ CappUI never touches window.history; device back = consumed (cart closes) / pass (store root); destroy unsubscribes', async () => {
  const H = shellHist();
  const b = bootCo({ mountOpts: { history: H.adapter } });
  const len0 = b.w.history.length;
  b.ui.cart.inc(b.plain.key); b.ui.render(); await b.click('#cart-bar');
  assert.ok(b.q('#layer .sheet'), 'premise: the cart is open');
  assert.equal(b.w.history.length, len0, '🔴 hosted: no window.history push');
  assert.deepEqual([H.st.pushes, H.st.entries], [1, 1], '🔴 the documented adapter receives the push (Codex r1 P2-9)');
  assert.equal(H.device(), 'consumed'); await settle();
  assert.equal(b.q('#layer').innerHTML, '', 'the cart closed');
  assert.equal(H.device(), 'pass', 'store root ⇒ the shell pops to its recorded predecessor');
  b.ui.destroy(); assert.equal(H.subscribed, false, 'destroy unsubscribes');
});

test('S7a-1 N2 (non-negotiable): device back during «Realizando pedido…» CANCELS — consumed, ZERO sends, and the cart is NEVER frozen; «Enviando» ⇒ blocked', async () => {
  const H = shellHist(); const storage = memStore();
  const b = bootCo({ storage, config: HOSTED_KEYS, mountOpts: { history: H.adapter } });
  await filled(b); await ctaPlace(b);
  assert.equal(b.q('#layer .sheet').getAttribute('aria-label'), 'Realizando pedido', 'premise: the countdown is armed');
  assert.equal(H.device(), 'consumed', '🔴 countdown back is consumed as cancellation');
  b.timers.flush(); await settle();
  assert.equal(b.srv.of('createOrder').length, 0, '🔴 countdown back cancels: zero sends');
  const cart = JSON.parse(storage.getItem('capp:rid_a:cart') || 'null');
  assert.ok(!cart || cart.frozen_for === undefined, '🔴 cancelling the countdown never freezes');
  // sending is blocked
  let go; const held = new Promise((r) => { go = r; });
  const s2 = bootCo({ storage: memStore(), config: HOSTED_KEYS, mountOpts: { history: shellHist().adapter }, script: { createOrder: [() => held.then(() => ({ status: 200, json: { ok: true, order_id: 'X' } }))] } });
  const H2 = s2.ui; await filled(s2); await ctaTip0(s2); await tipPlace(s2); await s2.click('#layer [data-act="placing-go"]');
  assert.equal(H2.deviceBack(), 'blocked', '«Enviando» is not a back step');
  go(); await settle();
});

test('S7a-1 onCartChange: after successful mutations and delivery/pickup changes (with the mode); never after a refused write; a throwing hook never affects the UI', async () => {
  const seen = [];
  const b = bootCo({ mountOpts: { onCartChange: (s) => seen.push(s) } });
  b.ui.cart.inc(b.plain.key); b.ui.render(); await settle();
  await b.click(`.qty-ctrl-btn[data-act="inc"][data-id="${b.plain.key}"]`).catch(() => {});
  const n0 = seen.length;
  await b.click('[data-act="mode"][data-val="pickup"]');
  assert.equal(seen.length, n0 + 1, 'a mode change notifies');
  assert.deepEqual([seen.at(-1).mode, seen.at(-1).rid], ['pickup', 'rid_a']);
  // a refused write (over the 50 cap) notifies nothing
  const k = b.plain.key; for (let i = 0; i < 60; i++) { try { b.ui.cart.inc(k); } catch (_) { break; } }   // fill to the 50 cap
  const n1 = seen.length;
  b.ui.render(); await b.click(`.qty-ctrl-btn[data-act="inc"][data-id="${k}"]`).catch(() => {});
  assert.equal(seen.length, n1, 'a refused write notifies nothing');
  const t = bootCo({ mountOpts: { onCartChange: () => { throw new Error('shell bug'); } } });
  await t.click('[data-act="mode"][data-val="pickup"]');
  assert.ok(t.q('.screen'), 'a throwing hook never breaks the UI');
});

test('S7a-1 Codex r1 P2-6: after a REAL pending cancel return (pay_pending) the held sheet and the lock report `blocked` — never consumed-then-pass, the store is never torn down over the lock', async () => {
  const storage = memStore();
  const a = bootCo({ storage, config: HOSTED_KEYS, script: { chargeOnlineOrder: [CHECKOUT] } });
  await placeVia(a, 'online'); const id = a.srv.of('chargeOnlineOrder')[0].body.order_id; const snap = J(a.ui.cart.snapshot()); a.ui.destroy();
  const H = shellHist();
  const c = bootCo({ storage, search: RET('cancel', id), config: HOSTED_KEYS, mountOpts: { history: H.adapter }, script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'pending' } }] } });
  c.ui.restore(snap); await c.ui.returning; await settle();
  assert.equal(c.q('#layer .sheet').getAttribute('aria-label'), 'Tu pago todavía está en verificación', 'premise: the pending held state');
  assert.equal(placeRec(storage).pay_pending, true, 'premise: locked on its record');
  assert.deepEqual([H.device(), H.device()], ['blocked', 'blocked'], '🔴 the held sheet ⇒ blocked');
  await c.click('#layer [data-act="lclose"]');
  const seen = []; for (let i = 0; i < 6; i++) { seen.push(H.device()); await settle(); }
  assert.ok(!seen.includes('pass'), `🔴 a held lock never passes to the shell (${seen.join(',')})`);
  assert.equal(seen.at(-1), 'blocked', 'the store root under a lock is blocked');
  assert.deepEqual([writes(c), placeRec(storage).pay_pending], [0, true], 'nothing sent; the lock is kept');
});

test('S7a-1 Codex r1 P2-7: hosted restore of a v2 PICKUP snapshot frozen for A ⇒ the pickup mode, and the cart is READ-ONLY — «+» and a mode change land nothing and notify nothing', async () => {
  const b0 = bootCo(); b0.ui.cart.inc(b0.plain.key);
  const snap = { ...J(b0.ui.cart.snapshot()), rid: 'rid_a', mode: 'pickup', cart_gen: 'GEN_A', frozen_for: 'TA_A' };   // the REAL writer's v2 lines
  const storage = memStore(); const t0 = NOON().getTime();
  storage.setItem('capp:rid_a:cart', JSON.stringify(snap));
  storage.setItem('capp:rid_a:pending_place', JSON.stringify({ order_id: 'TA_A', method: 'cash', card: false, dispatched: 1, cart_gen: 'GEN_A', ts: t0, last_send: t0, expires_at: t0 + 3600e3 }));
  const seen = [];
  const b = bootCo({ storage, config: HOSTED_KEYS, mountOpts: { onCartChange: (x) => seen.push(x) } });
  b.ui.restore(snap); await settle();
  assert.deepEqual([b.ui.state.mode, b.ui.cart.count()], ['pickup', 1], '🔴 the persisted mode is restored with the lines');
  await b.click('#cart-bar'); await b.click('#layer [data-act="rev"][data-rev="1"]');
  assert.equal(b.ui.cart.count(), 1, '🔴 a frozen cart rejects «+»');
  await b.click('#layer [data-act="lclose"]').catch(() => {});
  await b.click('[data-act="mode"][data-val="delivery"]');   // the store's delivery/pickup toggle (asserted present)
  assert.deepEqual([b.ui.state.mode, seen.length, JSON.parse(storage.getItem('capp:rid_a:cart')).frozen_for], ['pickup', 0, 'TA_A'], 'no mode change, nothing notified, still frozen');
});

test('S7a-1 Codex r1 P2-8: the freeze persists the REAL v2 snapshot with no stored cart beforehand — a reload hydrates every line', async () => {
  const storage = memStore();
  const b = bootCo({ storage, config: HOSTED_KEYS, script: { createOrder: ['network'] } });
  await placeVia(b, 'cash');
  const c = JSON.parse(storage.getItem('capp:rid_a:cart'));
  assert.deepEqual([c.v, typeof c.frozen_for], [2, 'string'], '🔴 the supplied snapshot\'s v2 is kept');
  const r = bootCo({ storage, config: HOSTED_KEYS }); const h = r.ui.restore(c);
  assert.deepEqual([h.dropped, r.ui.cart.count()], [0, b.ui.cart.count()], 'every line hydrates');
});

// a FAITHFUL session history for the shell nav (Codex r2 New 4): indexed entries, async popstate carrying the destination state
function faithfulWin() {
  const win = { _l: null, q: [] };
  win.history = { entries: [null], i: 0, get state() { return this.entries[this.i]; },
    pushState(st) { this.entries = this.entries.slice(0, this.i + 1); this.entries.push(st); this.i = this.entries.length - 1; },
    go(k) { const j = Math.max(0, Math.min(this.entries.length - 1, this.i + k)); if (j === this.i) return; this.i = j; win.q.push({ state: this.entries[j] }); },
    back() { this.go(-1); }, forward() { this.go(1); } };
  win.addEventListener = (t, f) => { if (t === 'popstate') win._l = f; };
  win.removeEventListener = () => { win._l = null; };
  win.device = () => { win.history.back(); const out = []; while (win.q.length) { const e = win.q.shift(); out.push(win._l ? win._l(e) : 'none'); } return out[0]; };
  return win;
}

test('S7a-1 composed: the REAL CappUI under the shell nav — Buscar → store → checkout → tip, device backs walk ONE stack (tip → checkout → cart → menu), the store root returns to Buscar with its query', async () => {
  const { createShellNav } = await import('./capp-shell-nav.js').then((m) => m.default || m);
  const win = faithfulWin(); const device = () => win.device();
  const shown = []; const nav = createShellNav({ win, onShow: (e, x) => shown.push({ name: e.name, restored: x && x.restored }), onLeave: () => {} });
  nav.go({ name: 'search' }); nav.go({ name: 'store', rid: 'rid_a' }, { q: 'pizza', scroll: 40 });
  const b = bootCo({ mountOpts: { history: nav.adapterFor(nav.current()) } });
  await filled(b, 'online'); await b.click('#cta');   // r7: the tip step is card-only
  assert.equal(b.ui.state.screen, 'tip', 'premise: the tip step');
  assert.equal(device(), 'consumed'); await settle(); assert.equal(b.ui.state.screen, 'checkout', 'tip → «Entrega & Pago»');
  assert.equal(device(), 'consumed'); await settle(); assert.equal(b.ui.state.screen, 'store');
  for (let i = 0; i < 4 && b.ui.state.screen !== 'store'; i++) { device(); await settle(); }
  if (b.q('#layer .sheet')) { assert.equal(device(), 'consumed'); await settle(); }
  assert.equal(device(), 'pass', 'the store root');
  assert.deepEqual(shown.at(-1), { name: 'search', restored: { q: 'pizza', scroll: 40 } }, '🔴 back to Buscar with its query');
});

test('Codex r2 P2-6: a CASH order_exists recovery lock ⇒ after «Volver al pedido» device back walks the store but NEVER passes — the frozen-for-order cart keeps the store', async () => {
  const storage = memStore(); const H = shellHist();
  const b = bootCo({ storage, config: HOSTED_KEYS, mountOpts: { history: H.adapter }, script: { createOrder: [{ status: 409, json: { error: 'order_exists' } }] } });
  await placeVia(b, 'cash');
  assert.equal(b.q('#layer .sheet').getAttribute('aria-label'), 'Necesitamos revisar tu pedido', 'premise: the held recovery sheet');
  const id = b.srv.of('createOrder')[0].body.order_id;
  assert.equal(H.device(), 'blocked', 'the held sheet ⇒ blocked');
  await b.click('#layer [data-act="lclose"]');
  const seen = []; for (let i = 0; i < 6; i++) { seen.push(H.device()); await settle(); }
  assert.ok(!seen.includes('pass'), `🔴 a recovery lock never passes to the shell (${seen.join(',')})`);
  assert.deepEqual([seen.at(-1), JSON.parse(storage.getItem('capp:rid_a:cart')).frozen_for, writes(b)], ['blocked', id, 1], 'the root under the lock is blocked; still frozen; nothing re-sent');
});

test('Codex r2 New 1: after a restore that found the cart PURCHASED (cleared), a NEW cart in the same mount places normally — never «Necesitamos revisar tu pedido»', async () => {
  const b0 = bootCo(); b0.ui.cart.inc(b0.plain.key);
  const snap = { ...J(b0.ui.cart.snapshot()), rid: 'rid_a', mode: 'delivery', cart_gen: 'GEN_A', frozen_for: 'TA_A' };
  const storage = memStore();
  storage.setItem('capp:rid_a:cart', JSON.stringify(snap));
  storage.setItem('capp:rid_a:placed', JSON.stringify({ order_id: 'TA_A', cart_gen: 'GEN_A', outcome: 'placed', at: NOON().getTime() }));
  const b = bootCo({ storage, config: HOSTED_KEYS, script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } }] } });
  assert.deepEqual(J(b.ui.restore(snap)), { cleared: true }, 'premise: the purchased cart is cleared, not restored');
  await placeVia(b, 'cash');   // a new dish: a NEW cart
  assert.equal(writes(b), 1, '🔴 a new cart after a purchased restore places normally');
  assert.ok(!/Necesitamos revisar/.test(b.text('#layer') || ''), 'never the recovery sheet');
  assert.notEqual(JSON.parse(storage.getItem('capp:rid_a:cart') || '{}').cart_gen, 'GEN_A', 'a new generation');
});

test('Codex r2 New 3: a REAL CappUI holding a create-order response (sending) is never torn down by the shell — tab / the shell\'s back refused, the mount alive; it leaves once settled', async () => {
  const { createShellNav } = await import('./capp-shell-nav.js').then((m) => m.default || m);
  const win = faithfulWin(); const left = [];
  const nav = createShellNav({ win, onShow: () => {}, onLeave: (e) => left.push(e) });
  nav.go({ name: 'search' }); nav.go({ name: 'store', rid: 'rid_a' });
  let release; const held = new Promise((r) => { release = r; });
  const b = bootCo({ storage: memStore(), config: HOSTED_KEYS, mountOpts: { history: nav.adapterFor(nav.current()) }, script: { createOrder: [() => held.then(() => ({ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } }))] } });
  await placeVia(b, 'cash');
  assert.equal(b.ui.state.screen, 'sending', 'premise: «Enviando», the response held');
  assert.deepEqual([nav.tab({ name: 'orders' }), nav.back(), nav.go({ name: 'search' }), left.length, nav.current().name], [false, false, false, 0, 'store'], '🔴 a sending mount is never left or destroyed');
  release(); await settle();
});

test('advisor ruling (a): a frozen-but-NOT-live cart (§1.4, the lock expired, no marker) may be LEFT — tab and Back leave, the cart is still frozen on return; an UNKNOWN freeze state still blocks', async () => {
  const { createShellNav } = await import('./capp-shell-nav.js').then((m) => m.default || m);
  const b0 = bootCo(); b0.ui.cart.inc(b0.plain.key);
  const snap = { ...J(b0.ui.cart.snapshot()), rid: 'rid_a', mode: 'delivery', cart_gen: 'GEN_A', frozen_for: 'TA_OLD' };   // no pending_place: not live
  const storage = memStore(); storage.setItem('capp:rid_a:cart', JSON.stringify(snap));
  const mountUnder = (nav) => { const b = bootCo({ storage, config: HOSTED_KEYS, mountOpts: { history: nav.adapterFor(nav.current()) } }); b.ui.restore(snap); return b; };
  // a tab leaves
  const w1 = faithfulWin(); const left = []; const n1 = createShellNav({ win: w1, onShow: () => {}, onLeave: (e) => left.push(e) });
  n1.go({ name: 'search' }); n1.go({ name: 'store', rid: 'rid_a' }); mountUnder(n1); await settle();
  assert.deepEqual([n1.tab({ name: 'orders' }), left.length, n1.current().name], [true, 1, 'orders'], '🔴 a frozen-not-live cart may be left (tab)');
  // device Back from the store root leaves
  const w2 = faithfulWin(); const n2 = createShellNav({ win: w2, onShow: () => {}, onLeave: () => {} });
  n2.go({ name: 'search' }); n2.go({ name: 'store', rid: 'rid_a' }); mountUnder(n2); await settle();
  assert.deepEqual([w2.device(), n2.current().name], ['pass', 'search'], '🔴 a frozen-not-live cart may be left (Back)');
  // on return: still frozen (read-only), the recovery sheet on placement
  assert.equal(JSON.parse(storage.getItem('capp:rid_a:cart')).frozen_for, 'TA_OLD', 'still frozen on return');
  const back = mountUnder(createShellNav({ win: faithfulWin(), onShow: () => {}, onLeave: () => {} })); await settle();
  await back.click('#cart-bar'); await back.click('#layer [data-act="rev"][data-rev="1"]');
  assert.equal(back.ui.cart.count(), 1, 're-mounted frozen: «+» refused');
  // an UNKNOWN freeze state (an unreadable cart) still blocks leaving — fail closed
  const H = shellHist(); const u = bootCo({ storage, config: HOSTED_KEYS, mountOpts: { history: H.adapter } }); u.ui.restore(snap); await settle();
  const g = storage.getItem; storage.getItem = (k) => { if (k === 'capp:rid_a:cart') throw new Error('read'); return g(k); };
  assert.deepEqual([u.ui.deviceBack('leave'), H.device()], ['blocked', 'blocked'], '🔴 an unknown freeze state never leaves');
  storage.getItem = g;
});

const OK_CASH_UI = { status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } };
const navOf = async (onLeave) => { const { createShellNav } = await import('./capp-shell-nav.js').then((m) => m.default || m); return createShellNav({ win: faithfulWin(), onShow: () => {}, onLeave }); };

test('Codex r3 #1 (P1): a PURCHASED-snapshot restore clears the in-memory cart too — the purchased lines can never be re-sent under a new generation (openCheckout ⇒ zero new sends)', async () => {
  const storage = memStore();
  const b = bootCo({ storage, config: HOSTED_KEYS, script: { createOrder: [OK_CASH_UI] } });
  await placeVia(b, 'cash'); b.timers.flush(); await settle();
  assert.equal(writes(b), 1, 'premise: A purchased');
  const snap = JSON.parse(storage.getItem('capp:rid_a:cart'));
  assert.deepEqual(J(b.ui.restore(snap)), { cleared: true });
  assert.equal(b.ui.cart.count(), 0, '🔴 the purchased lines are cleared from memory');
  b.ui.openCheckout(); await settle();
  for (const sel of ['#cta', '[data-act="tipc"][data-val="0"]', '[data-act="tip-place"]', '#layer [data-act="placing-go"]']) { if (b.q(sel)) await b.click(sel); }
  b.timers.flush(); await settle();
  assert.equal(writes(b), 1, '🔴 zero new sends of the purchased cart');
});

test('Codex r3 #2: a shell screen opened over a store in «Realizando pedido…» tears the mount down — the countdown is cancelled, ZERO sends', async () => {
  let b; const left = []; const nav = await navOf((e) => { left.push(e); b.ui.destroy(); });
  nav.go({ name: 'search' }); nav.go({ name: 'store', rid: 'rid_a' });
  b = bootCo({ storage: memStore(), config: HOSTED_KEYS, mountOpts: { history: nav.adapterFor(nav.current()) }, script: { createOrder: [OK_CASH_UI] } });
  await filled(b); await ctaPlace(b);
  assert.equal(b.q('#layer .sheet').getAttribute('aria-label'), 'Realizando pedido', 'premise: the countdown is armed');
  assert.equal(nav.go({ name: 'search' }), true);
  b.timers.flush(); await settle();
  assert.deepEqual([left.length, writes(b)], [1, 0], '🔴 go() leaves through the teardown: the countdown never sends');
});

test('Codex r3 #3: the terminal-success exception (r3 §1.7) — a SETTLED placed, durably reconciled, may leave «Enviando»; an UNSETTLED one may not', async () => {
  const SHM = await import('./capp-shell.js').then((m) => m.default || m);
  for (const settled of [true, false]) {
    let b; const left = []; const nav = await navOf((e) => { left.push(e); b.ui.destroy(); });
    nav.go({ name: 'store', rid: 'rid_a' });
    const storage = memStore();
    if (!settled) { const si = storage.setItem; storage.setItem = (k, v) => { if (k === 'capp:rid_a:placed') throw new Error('quota'); return si(k, v); }; }
    b = bootCo({ storage, config: HOSTED_KEYS, mountOpts: { history: nav.adapterFor(nav.current()) }, script: { createOrder: [OK_CASH_UI] } });
    await placeVia(b, 'cash'); b.timers.flush(); await settle();
    const out = (b.events.find((e) => e[0] === 'placed') || [])[1];
    assert.equal(b.ui.state.screen, 'sending', 'premise: «Enviando»');
    if (settled) {
      assert.ok(out && SHM.isTerminal(J(out)), 'premise: the real placed event is terminal');
      assert.deepEqual([nav.go({ name: 'tracker' }), left.length, nav.current().name], [true, 1, 'tracker'], '🔴 a durably reconciled success may leave «Enviando»');
    } else {
      assert.deepEqual([nav.go({ name: 'tracker' }), left.length], [false, 0], 'an unsettled end keeps the store');
    }
  }
});

test('Codex r3 #5: an UNREADABLE placement record is UNKNOWN — leave and device Back stay blocked (a live freeze is never read as leaveable)', async () => {
  const storage = memStore(); const H = shellHist();
  const b = bootCo({ storage, config: HOSTED_KEYS, mountOpts: { history: H.adapter }, script: { createOrder: [{ status: 409, json: { error: 'order_exists' } }] } });
  await placeVia(b, 'cash');
  await b.click('#layer [data-act="lclose"]');
  for (let i = 0; i < 6; i++) { if (H.device() === 'blocked') break; await settle(); }
  const g = storage.getItem; storage.getItem = (k) => { if (k === 'capp:rid_a:pending_place') throw new Error('read'); return g(k); };
  assert.deepEqual([b.ui.deviceBack('leave'), H.device()], ['blocked', 'blocked'], '🔴 an unreadable record never makes the store leaveable');
  storage.getItem = g;
});

test('Codex r4 #1: after a ROOT exit released the sentinel, Buscar → store → «Realizando pedido…» → device Back still CANCELS the countdown (re-armed) — zero sends', async () => {
  const { createShellNav } = await import('./capp-shell-nav.js').then((m) => m.default || m);
  const win = faithfulWin(); let b;
  const nav = createShellNav({ win, onShow: () => {}, onLeave: () => b && b.ui.destroy() });
  assert.equal(win.device(), 'exit', 'premise: Inicio at the root releases the sentinel');
  nav.go({ name: 'search' }); nav.go({ name: 'store', rid: 'rid_a' });
  b = bootCo({ storage: memStore(), config: HOSTED_KEYS, mountOpts: { history: nav.adapterFor(nav.current()) }, script: { createOrder: [OK_CASH_UI] } });
  await filled(b); await ctaPlace(b);
  assert.equal(b.q('#layer .sheet').getAttribute('aria-label'), 'Realizando pedido', 'premise: the countdown is armed');
  assert.equal(win.device(), 'consumed', '🔴 the device Back reaches the mount (the sentinel was re-armed)');
  b.timers.flush(); await settle();
  assert.equal(writes(b), 0, '🔴 the countdown is cancelled: zero sends');
});

test('Codex r4 #2: order A\'s terminal success never carries into order B — an UNSETTLED B whose lock expired stays blocked in «Enviando»', async () => {
  const storage = memStore();
  const b = bootCo({ storage, config: HOSTED_KEYS, script: { createOrder: [OK_CASH_UI] } });
  await placeVia(b, 'cash'); b.timers.flush(); await settle();
  const snapA = JSON.parse(storage.getItem('capp:rid_a:cart'));
  assert.deepEqual(J(b.ui.restore(snapA)), { cleared: true }, 'premise: A purchased; its cart cleared (memory included)');
  assert.equal(b.ui.deviceBack('leave'), 'pass', 'premise: A settled and reconciled ⇒ may leave');
  const si = storage.setItem; storage.setItem = (k, v) => { if (k === 'capp:rid_a:placed') throw new Error('quota'); return si(k, v); };   // B's marker never lands
  b.ui.cart.inc(b.plain.key); b.ui.openCheckout(); await settle();
  await ctaTip0(b); await tipPlace(b);   // r7: cash places from the checkout await b.click('#layer [data-act="placing-go"]');
  b.timers.flush(); await settle();
  assert.deepEqual([writes(b), b.ui.state.screen], [2, 'sending'], 'premise: B sent, «Enviando»');
  const rec = JSON.parse(storage.getItem('capp:rid_a:pending_place')); rec.expires_at = 0; si('capp:rid_a:pending_place', JSON.stringify(rec));   // B's lock expired
  assert.equal(b.ui.deviceBack('leave'), 'blocked', '🔴 an unsettled B never inherits A\'s terminal success');
});

// ── PLAN-capp-S7a r3.3-F2 [r2 ruling 2] (perf, APPROVED): availability re-checked at DISPATCH + the unavailable-lines gate ──
// the REAL UI through its own controls; the host's live availability is the Set it mutates (as the shell will), the dispatch read
// is opts.readAvailability (the forms' loadAvailability semantics: a failed read CLEARS sold-outs — agotado-failopen)
const sent = (b) => b.srv.of('createOrder').length + b.srv.of('chargeOnlineOrder').length;
async function toPlacing(b, pay) { await filled(b, pay); await ctaPlace(b); }
for (const pay of ['cash', 'online']) {
  test(`perf r2-2 (${pay}): a dish that sells out DURING the countdown ⇒ the dispatch re-check sends NOTHING, back with the cart open`, async () => {
    const sold = new Set();
    const b = bootCo({ script: { chargeOnlineOrder: [{ status: 200, json: { checkout_url: 'https://pay.test/1', poll_token: 'pt_1', attempt_id: 'a1' } }] },
      mountOpts: { unavailable: sold, readAvailability: () => Promise.resolve([...sold]) } });
    await toPlacing(b, pay);
    assert.ok(b.q('#layer [data-act="placing-go"]'), 'premise: «Realizando pedido…» is counting down');
    sold.add(b.plain.key);   // the host's live read lands mid-countdown
    b.timers.flush(); await settle();
    assert.equal(sent(b), 0, '🔴 nothing is dispatched for a line now unavailable');
    assert.deepEqual(J(b.events.find((e) => e[0] === 'dispatch_refused')), ['dispatch_refused', { reason: 'unavailable', keys: [b.plain.key] }]);
    assert.ok(b.q('#layer .cline'), 'the cart is open, the line still in it (never removed silently)');
    assert.notEqual(b.ui.state.screen, 'sending', 'not left on «Enviando»');
  });
  test(`perf r2-2 (${pay}): a known-unavailable line gates the CTA before any countdown`, async () => {
    const sold = new Set();
    const b = bootCo({ mountOpts: { unavailable: sold, readAvailability: () => Promise.resolve([...sold]) } });
    await filled(b, pay); if (pay !== 'cash') await ctaTip0(b);   // r7: a cash delivery places from the checkout itself
    sold.add(b.plain.key); b.ui.render(); await settle();
    const btn = b.q('[data-act="tip-place"]') || b.q('#cta');
    assert.equal(btn.disabled, true, '🔴 the placing button (the tip step\'s, or the checkout\'s for cash) is disabled');
    btn.dispatchEvent(new b.w.MouseEvent('click', { bubbles: true })); await settle();
    assert.equal(b.q('#layer [data-act="placing-go"]'), null, '🔴 no countdown starts');
    b.timers.flush(); await settle();
    assert.equal(sent(b), 0, '🔴 nothing is dispatched');
  });
}
test('perf r2-2: the dispatch read FAILS ⇒ fail-open exactly like the forms — stale sold-outs are CLEARED and the order is sent', async () => {
  const sold = new Set();
  const b = bootCo({ mountOpts: { unavailable: sold, readAvailability: () => Promise.reject(new Error('net')) } });
  await toPlacing(b, 'cash');
  sold.add(b.plain.key);   // a stale sold-out the failed read cannot confirm
  b.timers.flush(); await settle();
  assert.equal(sold.size, 0, 'the failed read cleared the stale sold-out (agotado-failopen)');
  assert.equal(b.srv.of('createOrder').length, 1, 'the order is sent; the server stays the authority');
});
test('perf r2-2: a dispatch read that never answers is bounded (1.5 s) and fails open', async () => {
  const sold = new Set();
  const b = bootCo({ mountOpts: { unavailable: sold, readAvailability: () => new Promise(() => {}) } });
  await toPlacing(b, 'cash');
  b.timers.flush(); await settle();   // the countdown → send → the re-check is pending on its bound
  assert.equal(b.srv.of('createOrder').length, 0, 'premise: waiting on the bounded read');
  assert.ok([...b.timers.ms.values()].includes(1500), 'the bound is 1.5 s');
  b.timers.flush(); await settle();
  assert.equal(b.srv.of('createOrder').length, 1, 'the bound expired ⇒ fail-open ⇒ sent');
});
test('perf r2-2: a function-form availability input is overridden by the fresh dispatch read (it cannot be mutated)', async () => {
  let key = null;
  const b = bootCo({ mountOpts: { unavailable: () => false, readAvailability: () => Promise.resolve([key]) } });
  key = b.plain.key;
  await toPlacing(b, 'cash');
  b.timers.flush(); await settle();
  assert.equal(b.srv.of('createOrder').length, 0, '🔴 the fresh read says sold ⇒ nothing sent');
});
test('perf r2-2 (pickup): a known-unavailable line disables the pickup CTA («Pagar · L x», card only) on «Entrega & Pago» (pickup places from there)', async () => {
  const sold = new Set();
  const b = bootCo({ mountOpts: { unavailable: sold, readAvailability: () => Promise.resolve([...sold]) } });
  await toCheckout(b); await b.click('[data-act="type"][data-val="pickup"]');
  await b.type('#f-name', 'Ana'); await b.type('#f-phone', '99990000'); await settle();   // pickup is card only (owner 11-16)
  assert.equal(b.q('#cta').disabled, false, 'premise: ready to place');
  sold.add(b.plain.key); b.ui.render(); await settle();
  assert.equal(b.q('#cta').disabled, true, '🔴 the pickup CTA is disabled for an unavailable line');
  await b.click('#cta'); b.timers.flush(); await settle();
  assert.equal(b.srv.of('createOrder').length + b.srv.of('chargeOnlineOrder').length, 0, 'nothing is dispatched');
});

// ── Codex perf-core r1 fixes #3 / #4 / #7 + the owner's frame 14 (MOCKUP-capp-S7a-states.html, approved 2026-10-27) ──
const heldRead = () => { let res; const p = new Promise((r) => { res = r; }); return { p, res }; };
test('perf-core r1 #3: a function-form host is never overridden — refused at dispatch, then the host says available ⇒ placement re-enabled', async () => {
  let hostSold = false; let key = null;
  const b = bootCo({ mountOpts: { unavailable: () => hostSold, readAvailability: () => Promise.resolve([key]) } });
  key = b.plain.key;
  await toPlacing(b, 'cash'); b.timers.flush(); await settle();
  assert.equal(b.srv.of('createOrder').length, 0, 'premise: the dispatch read refused it');
  hostSold = true; b.ui.render(); await settle();
  assert.equal(b.q('#layer [data-act="checkout"]').disabled, true, 'the host now reports it sold: «Ir al checkout» disabled');
  hostSold = false; b.ui.render(); await settle();
  assert.equal(b.q('#layer [data-act="checkout"]').disabled, true, 'a mere re-render is NOT an availability update: the refusal stands (r2 #6)');
  b.ui.availabilityUpdated(); await settle();
  assert.equal(b.q('#layer [data-act="checkout"]').disabled, false, '🔴 the host says available again ⇒ re-enabled (no stale override)');
  assert.equal(b.q('#layer .cline.sold-out'), null, 'the mark cleared with it');
});
test('perf-core r1 #4: a DESTROYED mount never applies its held read to the host\'s live Set', async () => {
  const sold = new Set(); const d = heldRead();
  const b = bootCo({ mountOpts: { unavailable: sold, readAvailability: () => d.p } });
  await toPlacing(b, 'cash'); b.timers.flush(); await settle();
  b.ui.destroy();
  sold.add('host-newer');   // the host's newer state, after the mount died
  d.res([]); await settle();
  assert.deepEqual([...sold], ['host-newer'], '🔴 the stale read did not clear the host\'s newer state');
  assert.equal(b.srv.of('createOrder').length, 0, 'and nothing was sent');
});
test('perf-core r1 #7: «Usar otra tarjeta» (which calls placeTap directly) never starts a countdown for a sold line — it opens the cart instead', async () => {
  const storage = memStore();
  const { id, snap } = await cardRedirected(storage);
  const sold = new Set();
  const c = bootCo({ storage, search: RET('cancel', id), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'cancelled' } }], chargeOnlineOrder: [CHECKOUT] }, mountOpts: { unavailable: sold } });
  c.ui.restore(snap); await c.ui.returning; await settle();
  assert.deepEqual(c.qa('#layer .errsheet .acts button').map((x) => x.textContent), ['Pagar en efectivo', 'Usar otra tarjeta'], 'premise: the definitive-cancel sheet');
  sold.add(c.plain.key);
  await c.click('#layer [data-act="err-card"]'); await settle();
  assert.notEqual(c.q('#layer .sheet') && c.q('#layer .sheet').getAttribute('aria-label'), 'Realizando pedido', '🔴 no countdown for a sold line');
  assert.ok(c.text('#layer .cartnote[role="status"]').includes('se agotó'), 'the cart explains which dish sold out');
  c.timers.flush(); await settle();
  assert.equal(c.srv.of('chargeOnlineOrder').length, 0, 'nothing is charged');
});
test('frame 14: a sold cart line keeps its row — «Agotado» in the price slot, + inert, trash live; one note line per dish; Subtotal and «Ir al checkout» exclude / wait', async () => {
  const sold = new Set();
  const b = bootCo({ mountOpts: { unavailable: sold } });
  const m = b.ui.menu; const other = m.dishes.find((x) => !x.launcher && !x.variantOf && x.key !== b.plain.key && !m.pickupOnlyCats.has(String(x.cat)));
  b.ui.cart.inc(b.plain.key); b.ui.cart.inc(other.key); b.ui.render(); await b.click('#cart-bar');
  const before = b.qa('#layer .cline').map((l) => l.children.length);
  sold.add(b.plain.key); b.ui.render(); await settle();
  const line = b.qa('#layer .cline').find((l) => l.classList.contains('sold-out'));
  assert.ok(line, 'the sold line is marked');
  assert.deepEqual(b.qa('#layer .cline').map((l) => l.children.length), before, '🔴 no new element in any row (no row growth)');
  assert.equal(b.text(line.querySelector('.cl-p')), 'Agotado', '«Agotado» takes the price slot');
  assert.equal(line.querySelector('[data-rev="1"]').disabled, true, 'its + is inert');
  assert.equal(line.querySelector('[data-rev="-1"]').disabled, false, 'its trash stays live');
  assert.equal(b.text('#layer .cartnote[role="status"]'), `${b.plain.name} se agotó. Quitalo para enviar tu pedido.`, 'the approved note, one line for the one dish');
  assert.equal(b.text('#layer .ctot .sumrow'), `Subtotal L ${other.price}`, '🔴 the Subtotal leaves the sold line out');
  assert.equal(b.q('#layer [data-act="checkout"]').disabled, true, '🔴 «Ir al checkout» waits until it is removed');
  line.querySelector('[data-rev="1"]').disabled = false; await b.click(line.querySelector('[data-rev="1"]'));
  assert.equal(b.ui.cart.count(), 2, '🔴 the + handler itself refuses a sold line (not only the disabled attribute)');
  b.q('#layer [data-act="checkout"]').disabled = false; await b.click('#layer [data-act="checkout"]');
  assert.equal(b.events.some((e) => e[0] === 'checkout'), false, '🔴 the checkout handler itself waits too');
  b.ui.render(); await settle();
  await b.click(b.qa('#layer .cline').find((l) => l.classList.contains('sold-out')).querySelector('[data-rev="-1"]'));
  assert.equal(b.q('#layer .cartnote[role="status"]'), null, 'removed ⇒ the note clears');
  assert.equal(b.q('#layer [data-act="checkout"]').disabled, false, 'removed ⇒ «Ir al checkout» is live again');
});
test('frame 14: two sold dishes ⇒ one note line EACH; an update that says a dish is back clears its mark', async () => {
  const sold = new Set();
  const b = bootCo({ mountOpts: { unavailable: sold } });
  const m = b.ui.menu; const other = m.dishes.find((x) => !x.launcher && !x.variantOf && x.key !== b.plain.key && !m.pickupOnlyCats.has(String(x.cat)));
  b.ui.cart.inc(b.plain.key); b.ui.cart.inc(other.key); b.ui.render(); await b.click('#cart-bar');
  sold.add(b.plain.key); sold.add(other.key); b.ui.render(); await settle();
  assert.deepEqual(b.qa('#layer .cartnote[role="status"] .cn-l').map((x) => x.textContent), [`${b.plain.name} se agotó. Quitalo para enviar tu pedido.`, `${other.name} se agotó. Quitalo para enviar tu pedido.`]);
  sold.delete(other.key); b.ui.render(); await settle();
  assert.deepEqual(b.qa('#layer .cline.sold-out').length, 1, 'the dish that came back is no longer marked');
});
test('frame 14: a dish that sells out while on «Entrega & Pago» — the summary\'s + refuses it there too', async () => {
  const sold = new Set();
  const b = bootCo({ mountOpts: { unavailable: sold } });
  await filled(b, 'cash'); await b.click('[data-act="sumtoggle"]');
  const plus = b.q(`[data-act="rev"][data-rev="1"][data-key="${b.plain.key}"]`);
  assert.ok(plus && !b.q('#layer .sheet'), 'premise: the checkout summary\'s own + (no layer open)');
  sold.add(b.plain.key);
  await b.click(plus);
  assert.equal(b.ui.cart.count(), 1, '🔴 the checkout summary\'s + handler refuses a sold line');
});
for (const pay of ['cash', 'online']) {
  test(`perf-core r2 #6 (${pay}): a FUNCTION host refused at dispatch ⇒ the cart shows frame 14 (note, mark, Subtotal, CTA, + gate) until an update or removal`, async () => {
    let key = null;
    const b = bootCo({ script: { chargeOnlineOrder: [{ status: 200, json: { checkout_url: 'https://pay.test/1', poll_token: 'pt_1', attempt_id: 'a1' } }] },
      mountOpts: { unavailable: () => false, readAvailability: () => Promise.resolve([key]) } });
    key = b.plain.key;
    await toPlacing(b, pay); b.timers.flush(); await settle();
    assert.equal(sent(b), 0, 'premise: refused at dispatch');
    const line = b.qa('#layer .cline').find((l) => l.classList.contains('sold-out'));
    assert.ok(line, '🔴 the refused line carries the frame-14 mark (function host)');
    assert.equal(b.text('#layer .cartnote[role="status"]'), `${b.plain.name} se agotó. Quitalo para enviar tu pedido.`, '🔴 the note is shown');
    assert.equal(b.text('#layer .ctot .sumrow'), 'Subtotal L 0', '🔴 the Subtotal leaves it out (no L 340)');
    assert.equal(b.q('#layer [data-act="checkout"]').disabled, true, '🔴 «Ir al checkout» waits');
    line.querySelector('[data-rev="1"]').disabled = false; await b.click(line.querySelector('[data-rev="1"]'));
    assert.equal(b.ui.cart.count(), 1, '🔴 + stays 1 → 1');
    b.ui.availabilityUpdated(); await settle();
    assert.equal(b.q('#layer .cline.sold-out'), null, 'the host\'s authoritative update clears the refusal');
  });
}
test('perf-core r2 #6: removing the refused line clears its refusal (the dish is not left sold elsewhere)', async () => {
  let key = null;
  const b = bootCo({ mountOpts: { unavailable: () => false, readAvailability: () => Promise.resolve([key]) } });
  key = b.plain.key;
  await toPlacing(b, 'cash'); b.timers.flush(); await settle();
  assert.ok(b.q('#layer .cline.sold-out'), 'premise: refused');
  await b.click(b.q('#layer .cline.sold-out [data-rev="-1"]'));
  assert.equal(b.ui.cart.count(), 0, 'removed');
  b.ui.state.layerKind = null; b.ui.state.screen = 'store'; b.ui.render(); await settle();   // back on the menu
  await b.click(`.qty-add-btn[data-id="${b.plain.key}"]`);   // the store's own + (its handler refuses a sold dish)
  assert.equal(b.ui.cart.count(), 1, '🔴 removed ⇒ the refusal is gone: the dish can be added again');
});
test('perf-core r3 #1 (Set host): a sold dish\'s item-detail «+» is inert — disabled, and its handler refuses; − stays live', async () => {
  const sold = new Set();
  const b = bootCo({ mountOpts: { unavailable: sold } });
  b.ui.cart.inc(b.plain.key); sold.add(b.plain.key); b.ui.render(); await settle();
  await b.click(`.txtbtn[data-id="${b.plain.key}"]`);
  const plus = b.q('#detail-step [data-delta="1"]'), minus = b.q('#detail-step [data-delta="-1"]');
  assert.equal(plus.disabled, true, '🔴 the detail + is disabled for a sold dish');
  assert.equal(minus.disabled, false, 'its − stays live (removal stays possible)');
  plus.disabled = false; await b.click(plus);
  assert.equal(b.ui.cart.count(), 1, '🔴 the detail + handler itself refuses (1 → 1)');
});
test('perf-core r3 #1 (function host): after a dispatch refusal the item-detail «+» is inert too', async () => {
  let key = null;
  const b = bootCo({ mountOpts: { unavailable: () => false, readAvailability: () => Promise.resolve([key]) } });
  key = b.plain.key;
  await toPlacing(b, 'cash'); b.timers.flush(); await settle();
  assert.ok(b.q('#layer .cline.sold-out'), 'premise: refused at dispatch');
  b.ui.state.layerKind = null; b.ui.state.screen = 'store'; b.ui.render(); await settle();
  await b.click(`.txtbtn[data-id="${b.plain.key}"]`);
  const plus = b.q('#detail-step [data-delta="1"]');
  assert.equal(plus.disabled, true, '🔴 the refused dish\'s detail + is disabled');
  plus.disabled = false; await b.click(plus);
  assert.equal(b.ui.cart.count(), 1, '🔴 the detail + handler refuses the refused dish (1 → 1)');
});


// ── S7a-2 (PLAN-capp-S7a r2 §2.2): the guest location SEEDS the checkout pin — decided ONCE, before any render can geocode ──
const SEED = { lat: 15.531, lng: -88.021, confirmed: true };
const geoCount = () => { const g = { n: 0, getCurrentPosition(ok) { g.n++; ok({ coords: { latitude: 15.52, longitude: -88.04 } }); } }; return g; };
test('S7a-2 seed: a FRESH store entry ⇒ the checkout flow is created with the guest pin; ONE geocode at it; the device is not asked', async () => {
  const geo = geoCount();
  const b = bootGeo({ geo, mountOpts: { seedPin: () => SEED } });
  await toCheckout(b); await settle();
  assert.deepEqual(J(b.ui.state.flow.pin), SEED, '🔴 the flow is created with the guest pin');
  assert.equal(geo.n, 0, 'a seeded pin ⇒ no geolocation request');
  assert.deepEqual(b.gc.map((r) => r.at), [{ lat: SEED.lat, lng: SEED.lng }], '🔴 one geocode, at the seed');
});
test('S7a-2 seed: an EXISTING flow is never reseeded — a guest location that changes later neither moves the pin nor geocodes again', async () => {
  let seed = SEED;
  const b = bootGeo({ geo: geoCount(), mountOpts: { seedPin: () => seed } });
  await toCheckout(b); await settle();
  const before = J(b.ui.state.flow.pin);
  seed = { lat: 15.6, lng: -88.1, confirmed: true };
  b.ui.deviceBack(); await settle(); await b.click('[data-act="checkout"]'); await settle();
  assert.deepEqual(J(b.ui.state.flow.pin), before, 'the mount\'s own flow wins');
  assert.equal(b.gc.length, 1, 'no second geocode');
});
test('S7a-2 seed: a RESTORED return wins over the guest location — its own pin, ONE geocode at it, the seed never applied', async () => {
  const storage = memStore();
  const { id, snap } = await cardRedirected(storage);
  const gc = []; let seedAsked = 0;
  const c = bootCo({ storage, search: RET('cancel', id), config: { mapsKey: 'k_test' }, pre: (w) => { gmaps(w, gc); }, mountOpts: { seedPin: () => { seedAsked++; return SEED; } },
    script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'cancelled' } }] } });
  c.ui.restore(snap); await c.ui.returning; await settle();
  assert.notDeepEqual({ lat: c.ui.state.flow.pin.lat, lng: c.ui.state.flow.pin.lng }, { lat: SEED.lat, lng: SEED.lng });
  assert.equal(gc.length, 1); assert.deepEqual(gc[0].at, { lat: c.ui.state.flow.pin.lat, lng: c.ui.state.flow.pin.lng }, '🔴 the restored pin, once');
  assert.equal(seedAsked, 0, 'the seed is not even read');
});
test('S7a-2 seed: a pin the customer confirms (pin step «Listo», a GPS fix) is reported to the shell (onEvent pin)', async () => {
  const b = bootCo({ geo: geoCount() });
  await toCheckout(b); await settle();
  assert.deepEqual(J(b.events.filter(([n]) => n === 'pin').map(([, d]) => d)), [{ lat: 15.52, lng: -88.04, confirmed: true, source: 'gps' }]);
  await b.click('[data-act="pin"]'); b.ui.state.pinDraft = { lat: 15.5, lng: -88 }; await b.click('[data-act="pin-done"]');
  assert.deepEqual(J(b.events.filter(([n]) => n === 'pin').at(-1)[1]), { lat: 15.5, lng: -88, confirmed: true, source: 'pin' });
});

// ── frame 12 (owner-approved 2026-10-27, D1 ruled (a)): «Agotado» takes the PRICE SLOT — no marks line, so the row never grows ──
test('frame 12: a dish that sells out while the menu is open shows «Agotado» in its price slot; no marks line is added; its + is dimmed', () => {
  const sold = new Set();
  const b = boot('x_pizza', { unavailable: sold });
  const d = b.ui.menu.dishes.find((x) => !x.launcher && !x.variantOf && !x.tags.length);
  const row = () => b.q(`#dish-${d.key}`);
  const before = { kids: row().querySelector('.txtbtn').children.length, marks: !!row().querySelector('.marks') };
  sold.add(d.key); b.ui.render();
  assert.equal(b.text(`#dish-${d.key} .prrow .pr`), 'Agotado', '«Agotado» is the price');
  assert.equal(!!row().querySelector('.marks'), before.marks, '🔴 no marks line appears (no row growth)');
  assert.equal(row().querySelector('.txtbtn').children.length, before.kids, 'the same nodes, the price text replaced');
  assert.ok(row().classList.contains('sold-out'), 'P\'s .sold-out dims its +');
  sold.delete(d.key); b.ui.render();
  assert.equal(b.text(`#dish-${d.key} .prrow .pr`), `L ${d.price}`, 'back on sale ⇒ its price again');
});

// ── Codex s7a2 r1 #2 (P1): frame 10's status read RELEASES the payment lock once the server answers definitively ──
test('Codex s7a2 r1 #2: a pending cancel return locks the order; «Ver estado del pedido» → paid ⇒ the lock is released and the store can be left', async () => {
  const storage = memStore();
  const a = bootCo({ storage, config: HOSTED_KEYS, script: { chargeOnlineOrder: [CHECKOUT] } });
  await placeVia(a, 'online'); const id = a.srv.of('chargeOnlineOrder')[0].body.order_id; const snap = J(a.ui.cart.snapshot()); a.ui.destroy();
  const H = shellHist();
  const c = bootCo({ storage, search: RET('cancel', id), config: HOSTED_KEYS, mountOpts: { history: H.adapter },
    script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'pending' } }, { status: 200, json: { ok: true, state: 'paid' } }] } });
  c.ui.restore(snap); await c.ui.returning; await settle();
  await c.click('#layer [data-act="lclose"]');
  assert.equal(c.ui.deviceBack('leave'), 'blocked', 'premise: locked');
  c.ui.state.screen = 'store'; c.ui.render(); await settle();
  assert.ok(c.ui.openCart(), 'premise: the cart opens');
  await c.click('#layer [data-act="frozen-status"]'); await settle(); await settle();
  assert.notEqual(c.ui.deviceBack('leave'), 'blocked', '🔴 a definitive «paid» releases the lock: the customer can leave');
});

// ── PLAN-capp-signin-required r5.4 G1 (frozen approved mockup 2026-10-27, frames 1 / 1b / 6): app guests pay CARD ONLY, leave an
//    email, and ONE invariant refuses any guest cash dispatch locally. DARK behind cfg.guestCardOnly (absent ⇒ the S2 checkout) ──
const GUEST = { guestCardOnly: true };
EP.requestCheckoutCode = '/x/rc'; EP.verifyCheckoutCode = '/x/vc';   // the confirmed wire contract (advisor 2026-10-27), for the scripted server
const CODE_OK = { requestCheckoutCode: [{ status: 200, json: { ok: true, resend_in_s: 41 } }], verifyCheckoutCode: [{ status: 200, json: { ok: true, checkout_ticket: 'tk_1' } }] };
async function viaCode(b, code = '482913') {   // the frame-2 sheet: the code pasted whole, then «Verificar y hacer pedido»
  await settle(); const box = b.q('#layer .otp input[data-i="0"]'); assert.ok(box, 'premise: the code sheet'); box.value = code; box.dispatchEvent(new b.w.Event('input', { bubbles: true })); await settle();
  await b.click('#layer [data-act="otp-verify"]'); await settle();
}
async function guestFilled(b, email = 'ana.perez@gmail.com') {
  await toCheckout(b);
  await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  await b.type('#f-details', 'Portón negro'); await b.type('#f-name', 'Ana'); await b.type('#f-phone', '9999 0000');
  if (email !== null) await b.type('#f-email', email);
}
test('G1 frame 1: a guest sees ONE payment option (card, selected), cash ABSENT, the fixed line; «Tus datos» = the sign-in row, the WhatsApp note, a required email, «Agregar notas»', async () => {
  const b = bootCo({ config: GUEST });
  await toCheckout(b); await settle();
  assert.deepEqual(b.qa('[data-act="pay"]').map((x) => [x.dataset.val, x.getAttribute('aria-pressed')]), [['online', 'true']], '🔴 cash is absent for a guest');
  assert.equal(b.ui.state.flow.pay, 'online');
  assert.equal(b.text('.paynote'), 'Pagás con tarjeta. Creá una cuenta para pagar en efectivo.');   // V-5: no rewards promise unless THIS restaurant's section is on
  assert.equal(b.text('[aria-label="Tus datos"] .signin .primary'), 'Entrá o creá tu cuenta');
  assert.equal(b.q('[aria-label="Tus datos"] .signin .primary').dataset.act, 'signin');
  assert.equal(b.text('#f-phone + .note'), 'Te enviamos un código por WhatsApp para confirmarlo. Al continuar aceptás recibir mensajes de WhatsApp sobre este pedido.');
  assert.equal(b.text('label[for="f-email"]'), 'Correo * · para tu recibo');
  assert.equal(b.text('[aria-label="Tus datos"] [data-act="more"]'), 'Agregar notas');
  assert.ok(!/¿Ya tenés cuenta\?/.test(b.text('[aria-label="Tus datos"]')), 'the small link is replaced by the row');
  const m = bootCo({ config: GUEST, member: MEMBER_LIKE() });
  await toCheckout(m); await settle();
  assert.ok(m.qa('[data-act="pay"]').length === 0 || m.q('[data-act="pay"][data-val="cash"]') || m.q('[data-act="showpay"]'), 'a member keeps today\'s payment choice');
});
const MEMBER_LIKE = () => ({ uid: 'u1', name: 'Ana Pérez', phone: '96123344', email: 'ana@x.com', idToken: 'tok', lastPay: 'cash' });
test('G1 frame 1b: the guest email is required (format only) — empty or invalid ⇒ «Revisá tu correo»; invalid ⇒ the field red; valid ⇒ the next step', async () => {
  const b = bootCo({ config: GUEST });
  await guestFilled(b, null); await settle();
  assert.equal(b.text('#cta'), 'Revisá tu correo', '🔴 an empty email blocks a guest');
  await b.type('#f-email', 'ana.perez@gmail'); b.ui.render(); await settle();
  assert.equal(b.text('#cta'), 'Revisá tu correo'); assert.ok(b.q('#f-email').closest('.fld').classList.contains('bad'), 'the drawn red field');
  await b.type('#f-email', 'ana.perez@gmail.com'); await settle();
  assert.ok(!b.q('#f-email').closest('.fld').classList.contains('bad'), 'the red clears as soon as it is valid');
  assert.notEqual(b.text('#cta'), 'Revisá tu correo');
});
test('G1 §3.2: ONE invariant — a guest flow carrying cash (a restore, a stale tender) is refused LOCALLY with frame 6 at the tap, at send and at «Pagar en efectivo»; zero sends', async () => {
  const b = bootCo({ config: GUEST, script: { chargeOnlineOrder: [CHECKOUT] } });
  await guestFilled(b); await settle();
  b.ui.state.flow.pay = 'cash';   // as a restore / stale state would leave it
  await b.click('#cta'); await settle();
  if (b.q('[data-act="tipc"]')) { await b.click('[data-act="tipc"][data-val="0"]'); await tipPlace(b); }
  await settle();
  assert.equal(b.text('#layer .errsheet h2'), 'No pudimos enviar tu pedido', '🔴 frame 6, refused locally (the sheet)');
  assert.equal(b.text('#layer .errsheet p'), 'El pago en efectivo es solo para cuentas. Pagá con tarjeta o creá tu cuenta.', '🔴 frame 6, refused locally');
  assert.equal(writes(b), 0, '🔴 nothing sent');
  assert.deepEqual(b.qa('#layer .errsheet button').map((x) => [x.textContent.trim(), x.dataset.act]), [['Pagar con tarjeta', 'guest-card'], ['Creá tu cuenta', 'guest-signup']]);
  await b.click('#layer [data-act="guest-card"]'); await settle();
  assert.equal(b.ui.state.flow.pay, 'online', '«Pagar con tarjeta» selects card');
});
test('G1 §3.2: «Pagar en efectivo» on a guest\'s failed-card sheet never reaches cash — frame 6, no pay-cash host event', async () => {
  const b = bootCo({ config: GUEST });
  await guestFilled(b); await settle();
  b.ui.state.err = null; b.ui.state.layerKind = 'err';
  // the failed-card sheet, as the outcome renders it
  b.ui.state.err = { title: 'Pago no completado', body: '…', acts: [{ act: 'err-cash', label: 'Pagar en efectivo', primary: true }] }; b.ui.render(); await settle();
  await b.click('#layer [data-act="err-cash"]'); await settle();
  assert.equal(b.text('#layer .errsheet p'), 'El pago en efectivo es solo para cuentas. Pagá con tarjeta o creá tu cuenta.');
  assert.ok(!b.events.some(([n]) => n === 'pay-cash'), '🔴 a guest never reaches cash');
});
test('G1 §3.2 transport: the api itself refuses a guest cash placement before any record or send (guest_cash_not_allowed, local)', async () => {
  const storage = memStore();
  const api = CA.createApi({ config: { restaurantId: 'rid_a', orderIdPrefix: 'TA', pendingPayKey: 'ta_pending_pay', endpoints: EP, guestCardOnly: true }, CappCheckout: CK, member: null,
    fetch: async () => { throw new Error('🔴 nothing may be sent'); }, storage, now: () => NOON().getTime(), sleep: async () => {} });
  const f = CK.freshFlow(null); f.pay = 'cash';
  const out = await api.place({ flow: f, ctx: { restaurantId: 'rid_a', items: [], itemsText: '', member: null, headers: {} } });
  assert.deepEqual(J(out), { kind: 'guest_cash_not_allowed', local: true });
  f.pay = 'online';
  assert.deepEqual(J(await api.place({ flow: f, ctx: { restaurantId: 'rid_a', items: [], itemsText: '', member: null, headers: {} } })), { kind: 'guest_ticket_invalid', local: true }, '🔴 §4: no ticket ⇒ nothing recorded or sent');
  assert.deepEqual(J(await api.place({ flow: f, checkoutTicket: { ticket: 'tk', expires_at: NOON().getTime() - 1 }, ctx: { restaurantId: 'rid_a', items: [], itemsText: '', member: null, headers: {} } })), { kind: 'guest_ticket_invalid', local: true }, 'an expired ticket is no ticket');
  assert.equal(storage.getItem('capp:rid_a:pending_place'), null); assert.equal(storage.getItem('ta_pending_pay'), null);
});
test('G1 server refusals: guest_email_required ⇒ frame 1b (the email red, «Revisá tu correo» until edited); guest_cash_not_allowed ⇒ frame 6', async () => {
  const b = bootCo({ config: GUEST, script: { ...CODE_OK, chargeOnlineOrder: [{ status: 400, json: { ok: false, error: 'guest_email_required' } }] } });
  await guestFilled(b); await ctaPlace(b); await viaCode(b); await settle();
  assert.equal(b.ui.state.screen, 'checkout'); assert.equal(b.text('#cta'), 'Revisá tu correo', '🔴 the server\'s email refusal shows frame 1b');
  assert.ok(b.q('#f-email').closest('.fld').classList.contains('bad'));
  await b.type('#f-email', 'ana.perez@gmail.com.hn'); await settle();
  assert.notEqual(b.text('#cta'), 'Revisá tu correo', 'editing the email clears it');
  const c = bootCo({ config: GUEST, script: { ...CODE_OK, chargeOnlineOrder: [{ status: 400, json: { ok: false, error: 'guest_cash_not_allowed' } }] } });
  await guestFilled(c); await ctaPlace(c); await viaCode(c); await settle();
  assert.equal(c.text('#layer .errsheet p'), 'El pago en efectivo es solo para cuentas. Pagá con tarjeta o creá tu cuenta.');
});

// ── G2 frame 1c (approved): the sign-in row atop a guest's «Tus datos», two variants, chosen by the LOCAL device marker (§4c) ──
test('G2 frame 1c: a device that had an account ⇒ «Ya tenés cuenta en este teléfono» + «Entrá de nuevo · ···· 3344» (last 4 only); its tap pre-fills the FULL number; no marker ⇒ «Entrá o creá tu cuenta»', async () => {
  const b = bootCo({ config: GUEST, mountOpts: { deviceAccount: () => ({ e164: '+50496123344', last4: '3344' }) } });
  await toCheckout(b); await settle();
  assert.equal(b.text('.signin .note'), 'Ya tenés cuenta en este teléfono');
  assert.equal(b.text('.signin .primary'), 'Entrá de nuevo · ···· 3344', '🔴 only the last 4 digits are displayed (the row)');
  assert.ok(!/96123344|9612/.test(b.q('.signin').textContent), '🔴 only the last 4 digits are displayed');
  await b.click('.signin .primary');
  assert.deepEqual(J(b.events.filter(([n]) => n === 'signin').at(-1)[1]), { ctx: 'checkout-returning', prefill: '+50496123344' }, '🔴 the full number is pre-filled at sign-in');
  assert.equal(b.ui.state.screen, 'checkout', 'the checkout step is kept');
  const n = bootCo({ config: GUEST, mountOpts: { deviceAccount: () => null } });
  await toCheckout(n); await settle();
  assert.equal(n.text('.signin'), 'Entrá o creá tu cuenta'); assert.equal(n.q('.signin .note'), null);
  const x = bootCo({ config: GUEST, mountOpts: { deviceAccount: () => { throw new Error('storage'); } } });
  await toCheckout(x); await settle();
  assert.equal(x.text('.signin'), 'Entrá o creá tu cuenta', 'an unreadable marker degrades to the plain row');
});

// ── G3 (frames 2, 2b–2d, 3a, 3b): the guest's WhatsApp code — asked at «Hacer pedido», nothing sent until it verifies ──
async function toCodeSheet(b) { await guestFilled(b); await ctaPlace(b); await settle(); }
test('G3 frame 2: «Hacer pedido» ⇒ the code sheet (nothing sent): the code is requested for THIS phone, store and cart; a whole pasted code fills the six boxes; verify ⇒ the order goes out WITH its ticket', async () => {
  const b = bootCo({ config: GUEST, script: { ...CODE_OK, chargeOnlineOrder: [CHECKOUT] } });
  await toCodeSheet(b);
  assert.equal(b.text('#layer .sg .bm'), 'Confirmá tu WhatsApp'); assert.equal(b.text('#layer .sg .h1'), 'Ingresá el código');
  assert.match(b.text('#layer .sg .sub'), /^Te lo enviamos por WhatsApp al \+504 9999.?0000 ?\.$/);
  assert.equal(b.qa('#layer .otp input').length, 6); assert.ok(b.q('#layer [data-act="otp-verify"]').disabled, 'disabled until the sixth digit');
  assert.equal(b.text('#layer .sg .fine'), 'No creamos una cuenta; solo confirmamos que este número es tuyo. Tu pedido sale al verificar.');
  assert.equal(writes(b), 0, '🔴 nothing sent behind the sheet');
  const rq = b.srv.of('requestCheckoutCode')[0].body;
  assert.deepEqual(rq, { phone_e164: '+50499990000', restaurant_id: 'rid_a', cart_fp: String(b.ui.state.q.sig) }, 'bound to phone + store + cart');
  const box = b.q('#layer .otp input[data-i="0"]'); box.value = '482 913'; box.dispatchEvent(new b.w.Event('input', { bubbles: true })); await settle();
  assert.deepEqual(b.qa('#layer .otp input').map((x) => x.value), ['4', '8', '2', '9', '1', '3'], 'a pasted code (with a space) fills all six');
  // guest-13: a whole code pasted into a LATER box over digits already typed replaces them (never appended after them)
  { const o = b.ui.state.otp; o.code = '12'; const b2 = b.q('#layer .otp input[data-i="2"]'); b2.value = '482-913'; b2.dispatchEvent(new b.w.Event('input', { bubbles: true })); await settle();
    assert.deepEqual(b.qa('#layer .otp input').map((x) => x.value), ['4', '8', '2', '9', '1', '3'], '🔴 a whole code pasted into a later box is distributed from the first'); }
  assert.match(b.text('#layer [data-act="otp-verify"]'), /^Verificar y hacer pedido · L /); assert.ok(!b.q('#layer [data-act="otp-verify"]').disabled);
  await b.click('#layer [data-act="otp-verify"]'); await settle();
  const vb = b.srv.of('verifyCheckoutCode')[0].body;
  assert.deepEqual(vb, { ...rq, order_id: vb.order_id, code: '482913' });
  assert.equal(b.q('#layer [data-act="placing-go"]'), null, '🔴 no «Realizando pedido…» window after verify (the tap is the commit)');
  assert.equal(b.srv.of('chargeOnlineOrder')[0].body.checkout_ticket, 'tk_1', '🔴 the order carries its ticket');
  assert.match(vb.order_id, /^TA\d{6}-\d{6}-[0-9A-Z]{8}$/, 'the client-minted id (the forms\' genOrderId shape)');
  assert.equal(b.srv.of('chargeOnlineOrder')[0].body.order_id, vb.order_id, '🔴 the order is placed under the order id its code was verified for');
});
test('G3 frames 2b–2d: wrong ⇒ red boxes + one red line, cleared; expired ⇒ the amber line + «Reenviar código» at once; too many ⇒ boxes inert + minutes + the two exits; never sent', async () => {
  const b = bootCo({ config: GUEST, script: { requestCheckoutCode: [{ status: 200, json: { ok: true, resend_in_s: 41 } }],
    verifyCheckoutCode: [{ status: 400, json: { ok: false, error: 'code_wrong' } }, { status: 400, json: { ok: false, error: 'code_expired' } }, { status: 429, json: { ok: false, error: 'too_many_attempts', retry_in_s: 540 } }] } });
  await toCodeSheet(b);
  await viaCode(b);
  assert.ok(b.q('#layer .otp').classList.contains('bad')); assert.equal(b.text('#layer .inline.err'), 'Ese código no es. Revisalo e intentá de nuevo.');
  assert.deepEqual(b.qa('#layer .otp input').map((x) => x.value), ['', '', '', '', '', ''], 'cleared'); assert.match(b.text('#layer .rowx'), /^Reenviar en 0:41 Cambiar número$/);
  await viaCode(b);
  assert.equal(b.text('#layer .inline.warn'), 'Este código ya venció. Pedí uno nuevo.'); assert.equal(b.text('#layer .rowx'), 'Reenviar código Cambiar número');
  await viaCode(b);
  assert.equal(b.text('#layer .inline.mute'), 'Demasiados intentos. Probá de nuevo en 9 min.');
  assert.ok(b.q('#layer .otp').classList.contains('off') && b.qa('#layer .otp input').every((x) => x.disabled));
  assert.equal(b.text('#layer .rowx'), 'Cambiar número ¿Ya tenés cuenta? Entrá');
  assert.equal(writes(b), 0, '🔴 never sent');
});
test('G3 frames 3a / 3b: the code could not be sent ⇒ «Intento 2 de 3» with «Reintentar»; the last attempt ⇒ «Reintentar en m:ss» disabled + «Cambiar número» + «Volver al pedido»; never sent', async () => {
  const b = bootCo({ config: GUEST, script: { requestCheckoutCode: [{ status: 502, json: { ok: false, error: 'send_failed', attempt: 2, max_attempts: 3 } }, { status: 502, json: { ok: false, error: 'send_failed', attempt: 3, max_attempts: 3 } }] } });
  await toCodeSheet(b);
  assert.equal(b.text('#layer .errsheet h2'), 'No pudimos enviar tu código por WhatsApp');
  assert.match(b.text('#layer .errsheet p'), /^Revisá que \+504 9999.?0000 tenga WhatsApp y señal\. Tu pedido está intacto; no se envió ni se cobró nada\.$/);
  assert.equal(b.text('#layer .errsheet .note'), 'Intento 2 de 3'); assert.ok(b.q('#layer .errsheet .icon.warn'));
  assert.deepEqual(b.qa('#layer .errsheet button').map((x) => x.textContent), ['Reintentar', 'Cambiar número']);
  await b.click('#layer [data-act="otp-resend"]'); await settle();
  assert.equal(b.text('#layer .errsheet p'), 'Lo intentamos 3 veces sin éxito. Tu pedido no se envió ni se cobró nada. Probá con otro número, o entrá con tu cuenta.');
  const btns = b.qa('#layer .errsheet button'); assert.match(btns[0].textContent, /^Reintentar en 10:00$/); assert.ok(btns[0].disabled, '🔴 3b: «Reintentar» waits out the block');
  assert.deepEqual(btns.slice(1).map((x) => x.textContent), ['Cambiar número', 'Volver al pedido']);
  assert.equal(writes(b), 0, '🔴 never sent');
  await b.click('#layer [data-act="otp-change"]'); await settle();
  assert.equal(b.ui.state.screen, 'checkout'); assert.equal(b.w.document.activeElement && b.w.document.activeElement.id, 'f-phone', '«Cambiar número» ⇒ Tus datos, the phone focused');
});
test('G3: a server guest_ticket_invalid (expired / consumed) ⇒ the code sheet again, nothing else sent', async () => {
  const b = bootCo({ config: GUEST, script: { requestCheckoutCode: [{ status: 200, json: { ok: true, resend_in_s: 41 } }], verifyCheckoutCode: [{ status: 200, json: { ok: true, checkout_ticket: 'tk_1' } }],
    chargeOnlineOrder: [{ status: 400, json: { ok: false, error: 'guest_ticket_invalid' } }] } });
  await toCodeSheet(b); await viaCode(b); await settle();
  assert.ok(b.q('#layer .otp'), '🔴 re-verify'); assert.equal(b.srv.of('requestCheckoutCode').length, 2);
});

// ── G4 frame 4 (approved): a MEMBER whose session did not verify server-side is never turned into a cash guest ──
test('G4 frame 4: a member\'s order refused by the GUEST gate (token not verified) ⇒ «Tu sesión se interrumpió» + «Volver a entrar»; cash and data intact; never a guest', async () => {
  const b = bootCo({ config: GUEST, member: MEMBER_LIKE(), script: { createOrder: [{ status: 400, json: { ok: false, error: 'guest_cash_not_allowed' } }] } });
  await toCheckout(b); await settle();
  await b.type('#f-details', 'Portón negro'); await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  assert.equal(b.ui.state.flow.pay, 'cash', 'premise: the member pays cash');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
  assert.equal(b.text('#layer .errsheet h2'), 'Tu sesión se interrumpió');
  assert.equal(b.text('#layer .errsheet p'), 'Volvé a entrar para enviar tu pedido. Tu pedido está intacto y no se cobró nada; tus datos y tu forma de pago quedan igual.');
  assert.ok(b.q('#layer .errsheet .icon.calm'));
  assert.deepEqual(b.qa('#layer .errsheet button').map((x) => [x.textContent, x.dataset.act]), [['Volver a entrar', 'reauth'], ['Cerrar', 'lclose']]);
  assert.equal(b.ui.state.flow.pay, 'cash', '🔴 never silently a guest: the cash tender stays');
  assert.ok(!/El pago en efectivo es solo para cuentas/.test(b.text('#layer')), 'not the guest refusal');
  await b.click('#layer [data-act="reauth"]');
  assert.deepEqual(J(b.events.filter(([n]) => n === 'signin').at(-1)[1]), { ctx: 'reauth' });
});

const CU = createRequire(import.meta.url)('./capp-ui.js');   // the pure renderers, in this realm
// ── store-update r2 (Codex store-update r1 #1): capp-api.js:605 answers a 426 on a kept identity with the EXISTING outcome +
// update_required — incl. {kind:'confirming'} when its credentials poll pending. The store sheet (state 3) must win over «confirming»,
// while a CONFIRMED order (placed / paid) still wins over the sheet. The real capp-api, its place() answering that exact shape ──
const STORE = { name: 'App Store', url: 'https://apps.apple.com/app/id1234567890' };
const withPlace = (outcome) => ({ ...CA, createApi: (o) => { const a = CA.createApi(o); a.place = async () => ({ ...outcome }); return a; } });
async function toPlace(b) {
  await toCheckout(b); await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  await b.type('#f-details', 'Portón negro'); await b.type('#f-name', 'Ana'); await b.type('#f-phone', '9999 0000'); await b.click('[data-act="pay"][data-val="cash"]');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
}
test('store-update r2: {kind:"confirming", update_required:true} (capp-api.js:605 with live credentials) ⇒ the state-3 sheet, never a silent «Enviando»; a placed order with update_required still beats', async () => {
  const b = bootCo({ config: { store: STORE }, mountOpts: { CappApi: withPlace({ kind: 'confirming', order_id: 'TA-1', state: 'pending', update_required: true }) } });
  await toPlace(b);
  assert.equal(b.text('#layer .errsheet h2'), 'Actualizá la app para seguir', '🔴 SU-r2-1: confirming + update_required ⇒ state 3');
  const c = bootCo({ config: { store: STORE }, mountOpts: { CappApi: withPlace({ kind: 'placed', order_id: 'TA-2', update_required: true }) } });
  await toPlace(c);
  assert.equal(c.q('#layer .errsheet'), null, '🔴 SU-r2-1: a confirmed order wins — no store sheet'); assert.ok(c.q('#sspin .sok'), 'the placed beat');
});

// ── «Pedido recibido» (owner 11-01): the order AS SENT reaches the host with 'placed' — on the same page (cash) and ACROSS the hosted
// checkout redirect (card: a new page load), bound to that order's id; its money lines are the sent body's, never a recomputation ──
const SENT_KEY = 'capp:rid_a:sent_order';
test('Pedido recibido: a cash placement hands the host the order AS SENT — lines, Envío, Propina and the Total = the body\'s expected_net_cents', async () => {
  const b = bootCo({ config: { sentKey: SENT_KEY }, script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt_12345678' } }] } });
  await toCheckout(b); await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  await b.type('#f-details', 'Portón negro'); await b.type('#f-name', 'Ana'); await b.type('#f-phone', '9999 0000'); await b.click('[data-act="pay"][data-val="cash"]');
  await b.click('#cta'); await b.click('#layer [data-act="placing-go"]'); await settle();   // r7 (owner 11-09): cash places from «Entrega & Pago» — no tip
  b.timers.flush();
  const ev = b.events.filter((e) => e[0] === 'placed').at(-1); assert.ok(ev, 'premise: placed');
  const o = J(ev[1].order), body = b.srv.of('createOrder')[0].body;
  assert.ok(o && Array.isArray(o.lines), '🔴 PR-snap: the order rides the placed event');
  assert.deepEqual(o.lines.map((l) => [l.n, l.name]), [[1, b.plain.name]], '🔴 PR-snap: the sent lines');
  assert.equal(o.total * 100, body.expected_net_cents, '🔴 PR-money: the Total = the body\'s expected_net_cents (the as-sent ceiling)');
  assert.ok(!o.tip, '🔴 PR-money: a cash order carries no tip (r7)'); assert.equal(o.fee * 100, FEE, '🔴 PR-money: the quoted Envío');
  assert.deepEqual([o.mode, o.pay, o.details, o.whenText], ['delivery', 'cash', 'Portón negro', 'Lo antes posible']);
  assert.equal(b.storage.getItem(SENT_KEY), null, 'nothing kept for a same-page placement');
});
test('Pedido recibido: a guest CARD order — the snapshot kept at the redirect (bound to its order id) reaches the host on the paid return, with the grant; a snapshot of ANOTHER order id is never used', async () => {
  const storage = memStore();
  const grant = { token: 'sg_1', expires_at: NOON().getTime() + 15 * 60e3 };
  const a = bootCo({ storage, config: { ...GUEST, sentKey: SENT_KEY }, script: { ...CODE_OK, chargeOnlineOrder: [{ status: 200, json: { ...CHECKOUT.json, signup_grant: grant } }] } });
  await guestFilled(a); await ctaPlace(a); await viaCode(a); await settle();
  const charge = a.srv.of('chargeOnlineOrder')[0].body, id = charge.order_id; const snap = J(a.ui.cart.snapshot()); a.ui.destroy();
  const kept = JSON.parse(storage.getItem(SENT_KEY) || 'null');
  assert.ok(kept && kept.order_id === id, '🔴 PR-redirect: the snapshot kept, bound to the order id');
  const c = bootCo({ storage, config: { ...GUEST, sentKey: SENT_KEY }, search: RET('complete', id), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'paid' } }] } });
  c.ui.restore(snap); await c.ui.returning; await settle(); c.timers.flush();
  const ev = c.events.filter((e) => e[0] === 'placed').at(-1); assert.ok(ev, 'premise: placed after the return');
  const o = J(ev[1].order);
  assert.ok(o && o.lines && o.lines.length === 1, '🔴 PR-redirect: the as-sent order reaches the host after the reload');
  assert.equal(o.total * 100, charge.expected_net_cents, '🔴 PR-money: the Total = the charged body\'s expected_net_cents');
  assert.equal(o.pay, 'online'); assert.deepEqual(J(ev[1].signup_grant), grant, 'the grant rides the same event (frame 7)');
  assert.equal(storage.getItem(SENT_KEY), null, 'cleared once handed over');
  // identity: a kept snapshot of ANOTHER order is never shown for this one
  const s2 = memStore();
  const a2 = bootCo({ storage: s2, config: { ...GUEST, sentKey: SENT_KEY }, script: { ...CODE_OK, chargeOnlineOrder: [{ status: 200, json: { ...CHECKOUT.json } }] } });
  await guestFilled(a2); await ctaTip0(a2); await tipPlace(a2); await viaCode(a2); await settle();
  const id2 = a2.srv.of('chargeOnlineOrder')[0].body.order_id; const snap2 = J(a2.ui.cart.snapshot()); a2.ui.destroy();
  s2.setItem(SENT_KEY, JSON.stringify({ ...JSON.parse(s2.getItem(SENT_KEY)), order_id: 'TA-SOMEONE-ELSE' }));
  const c2 = bootCo({ storage: s2, config: { ...GUEST, sentKey: SENT_KEY }, search: RET('complete', id2), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'paid' } }] } });
  c2.ui.restore(snap2); await c2.ui.returning; await settle(); c2.timers.flush();
  const ev2 = c2.events.filter((e) => e[0] === 'placed').at(-1); assert.ok(ev2, 'premise: placed');
  assert.equal(ev2[1].order, null, '🔴 PR-identity: another order\'s snapshot is never used');
});

// ── G5 frame 7 (approved): the SIGNUP GRANT rides on the placed outcome; the account offer card renders only while it is live ──
test('G5: a guest\'s paid card return carries the signup grant on its placed outcome (frame 7\'s input); a member\'s never does', async () => {
  const storage = memStore();
  const grant = { token: 'sg_1', expires_at: NOON().getTime() + 15 * 60e3 };
  const a = bootCo({ storage, config: GUEST, script: { ...CODE_OK, chargeOnlineOrder: [{ status: 200, json: { ...CHECKOUT.json, signup_grant: grant } }] } });   // the contract: the grant comes with the charge's success
  await guestFilled(a); await ctaPlace(a); await viaCode(a); await settle();
  const id = a.srv.of('chargeOnlineOrder')[0].body.order_id; const snap = J(a.ui.cart.snapshot()); a.ui.destroy();
  // Codex guest r1 #4: the paid status carries NO grant (none is promised) — it comes from this order's stash, across the redirect
  const c = bootCo({ storage, config: GUEST, search: RET('complete', id), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'paid' } }] } });
  c.ui.restore(snap); const out = await c.ui.returning; await settle();
  assert.equal(out.kind, 'placed'); assert.deepEqual(J(out.signup_grant), grant, '🔴 the charge\'s grant reaches the post-order offer across the redirect');
  assert.equal(storage.getItem('ta_pending_pay'), null, 'the stash (and its grant) is cleared once placed');
  const m = CA.createApi({ config: { restaurantId: 'rid_a', orderIdPrefix: 'TA', pendingPayKey: 'ta_pending_pay', endpoints: EP, guestCardOnly: true }, CappCheckout: CK, member: MEMBER_LIKE(),
    fetch: async () => ({ status: 200, ok: true, json: async () => ({ ok: true, order_id: 'TA1', signup_grant: grant }) }), storage: memStore(), now: () => NOON().getTime(), sleep: async () => {} });
  const f = CK.freshFlow(MEMBER_LIKE()); f.pay = 'cash';
  const mo = await m.place({ flow: f, ctx: { restaurantId: 'rid_a', items: [], itemsText: '', member: MEMBER_LIKE(), headers: {} } });
  assert.equal(mo.signup_grant, undefined, 'a member has no grant to redeem');
});
test('G5 frame 7: the offer card — one benefit, the verified phone (read-only) + «Tu número ya está confirmado.», the email editable, «Crear mi cuenta» / «Ahora no»; nothing without a live grant', () => {
  const JD = JSDOM;
  const html = CU.accountOfferHtml({ grant: { token: 'sg_1', expires_at: 2000 }, now: 1000, phone: '+504 9612-3344', email: 'ana.perez@gmail.com' });
  const d = new JD(`<div>${html}</div>`).window.document;
  assert.equal(d.querySelector('.h1').textContent, 'Guardá tus datos para la próxima');
  assert.equal(d.querySelector('.sub').textContent, 'La próxima vez pedís sin escribir nada ni esperar un código.');
  assert.ok(d.querySelector('#offer-phone').readOnly); assert.equal(d.querySelector('#offer-phone').value, '+504 9612-3344');
  assert.equal(d.querySelector('.badge').textContent.trim(), 'Tu número ya está confirmado.');
  assert.ok(!d.querySelector('#offer-email').readOnly, 'the email can be corrected'); assert.equal(d.querySelector('#offer-email').value, 'ana.perez@gmail.com');
  assert.deepEqual([...d.querySelectorAll('button')].map((b) => [b.textContent, b.dataset.act]), [['Crear mi cuenta', 'offer-create'], ['Ahora no', 'offer-skip']]);
  assert.equal(CU.accountOfferHtml({ grant: { token: 'sg_1', expires_at: 2000 }, now: 2000 }), '', '🔴 an expired grant ⇒ no offer (a normal signup instead)');
  assert.equal(CU.accountOfferHtml({}), '');
});

test('G advisor 2026-10-27: a guest\'s declined card ⇒ «Pago no completado» with NO cash option anywhere — only «Usar otra tarjeta»', async () => {
  const storage = memStore();
  const a = bootCo({ storage, config: GUEST, script: { ...CODE_OK, chargeOnlineOrder: [CHECKOUT] } });
  await guestFilled(a); await ctaPlace(a); await viaCode(a); await settle();
  const id = a.srv.of('chargeOnlineOrder')[0].body.order_id; const snap = J(a.ui.cart.snapshot()); a.ui.destroy();
  const c = bootCo({ storage, config: GUEST, search: RET('cancel', id), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'failed' } }] } });
  c.ui.restore(snap); await c.ui.returning; await settle();
  assert.equal(c.text('#layer .errsheet h2'), 'Pago no completado');
  assert.equal(c.text('#layer .errsheet p'), 'Tu banco no autorizó el pago. Podés intentar con otra tarjeta; tu pedido está intacto.');
  assert.deepEqual(c.qa('#layer .errsheet button').map((x) => [x.textContent, x.dataset.act]), [['Usar otra tarjeta', 'err-card']], '🔴 a guest never sees a cash option');
  assert.ok(!/efectivo/i.test(c.text('#layer')), 'no cash anywhere on the sheet');
  c.ui.state.flow.pay = 'cash';   // whatever the restore left
  await c.click('#layer [data-act="err-card"]'); await settle();
  assert.equal(c.ui.state.flow.pay, 'online', '🔴 «Usar otra tarjeta» explicitly selects online');
  assert.ok(!/No pudimos enviar tu pedido|efectivo/i.test(c.text('#layer') || ''), 'no cash refusal follows');
});

// ── Codex guest r1 #2 / #7: the code sheet's continuations are owned — closing cancels them; every request is bounded ──
test('Codex guest r1 #2: closing the code sheet while its verification waits ⇒ a LATE success never sends (no window, no order)', async () => {
  let release; const held = new Promise((r) => { release = r; });
  const b = bootCo({ config: GUEST, script: { requestCheckoutCode: [{ status: 200, json: { ok: true, resend_in_s: 41 } }], verifyCheckoutCode: [() => held], chargeOnlineOrder: [CHECKOUT] } });
  await toCodeSheet(b);
  const box = b.q('#layer .otp input[data-i="0"]'); box.value = '482913'; box.dispatchEvent(new b.w.Event('input', { bubbles: true })); await settle();
  await b.click('#layer [data-act="otp-verify"]');
  await b.click('#layer [data-act="lclose"]'); await settle();
  release({ status: 200, json: { ok: true, checkout_ticket: 'tk_late' } }); await settle(); await settle();
  assert.equal(writes(b), 0, '🔴 a closed verification never sends'); assert.equal(b.q('#layer [data-act="placing-go"]'), null);
  assert.notEqual(b.ui.state.screen, 'sending');
});
test('Codex guest r1 #7: a hung code request is BOUNDED ⇒ 3a «Intento 1 de 3»; «Reintentar» sends a fresh request; the late first answer is dropped; «Reenviar» is never a silent no-op', async () => {
  let lateFirst; const hung = new Promise((r) => { lateFirst = r; });
  const b = bootCo({ config: GUEST, script: { requestCheckoutCode: [() => hung, { status: 200, json: { ok: true, resend_in_s: 41 } }] } });
  await toCodeSheet(b);
  assert.equal(b.srv.of('requestCheckoutCode').length, 1);
  b.timers.flush(); await settle();   // the bound elapses
  assert.equal(b.text('#layer .errsheet h2'), 'No pudimos enviar tu código por WhatsApp'); assert.equal(b.text('#layer .errsheet .note'), 'Intento 1 de 3', '🔴 a hung request ends in the drawn retry state');
  await b.click('#layer [data-act="otp-resend"]'); await settle();
  assert.equal(b.srv.of('requestCheckoutCode').length, 2, 'a fresh request');
  assert.ok(b.q('#layer .otp'), 'the code sheet again');
  lateFirst({ status: 502, json: { ok: false, error: 'send_failed', attempt: 3, max_attempts: 3 } }); await settle();
  assert.ok(b.q('#layer .otp') && !b.q('#layer .errsheet'), '🔴 the superseded late answer is dropped');
  // «Reenviar código» while a request is still in flight starts a NEW one (never a no-op)
  let hang2; const h2 = new Promise((r) => { hang2 = r; }); void hang2;
  const c = bootCo({ config: GUEST, script: { requestCheckoutCode: [() => h2, { status: 200, json: { ok: true, resend_in_s: 41 } }] } });
  await toCodeSheet(c);
  assert.equal(c.text('#layer .rowx [data-act="otp-resend"]'), 'Reenviar código', 'premise: no timer yet');
  await c.click('#layer .rowx [data-act="otp-resend"]'); await settle();
  assert.equal(c.srv.of('requestCheckoutCode').length, 2, '🔴 «Reenviar» while busy sends a fresh request');
});

test('Codex guest r2 #2: a browser / device BACK while the verification waits ⇒ the late success never sends (one layer teardown)', async () => {
  let release; const held = new Promise((r) => { release = r; });
  const b = bootCo({ config: GUEST, script: { requestCheckoutCode: [{ status: 200, json: { ok: true, resend_in_s: 41 } }], verifyCheckoutCode: [() => held], chargeOnlineOrder: [CHECKOUT] } });
  await toCodeSheet(b);
  const box = b.q('#layer .otp input[data-i="0"]'); box.value = '482913'; box.dispatchEvent(new b.w.Event('input', { bubbles: true })); await settle();
  await b.click('#layer [data-act="otp-verify"]');
  b.ui.deviceBack(); await settle();
  assert.equal(b.q('#layer .otp'), null, 'premise: Back left the sheet');
  release({ status: 200, json: { ok: true, checkout_ticket: 'tk_late' } }); await settle(); await settle();
  assert.equal(writes(b), 0, '🔴 a verification abandoned by Back never sends'); assert.notEqual(b.ui.state.screen, 'sending');
});

// ── S-picker (PLAN-intl-phone r2.3; MOCKUP-intl-phone-picker-APPROVED-2026-10-27 frames 4–6): behind the runtime intlPhone ──
const INTL = { intlPhone: true };
const loadPhone = (w) => { for (const f of ['phone-countries.js', 'capp-phone.js']) w.eval(readFileSync(join(HERE, f), 'utf8')); };   // the page loads them (shell.html), in its order
const bootIntl = (o = {}) => bootCo({ ...o, config: { ...INTL, ...(o.config || {}) }, pre: loadPhone });
async function intlFilled(b, cc, digits, pay = null) {
  await toCheckout(b); await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  await b.type('#f-details', 'Portón negro'); await b.type('#f-name', 'Ana');
  if (cc) { await b.click('[data-act="cc"]'); await b.click(`#layer [data-act="cc-pick"][data-cc="${cc}"]`); }
  await b.type('#f-phone', digits);
  if (pay) await b.click(`[data-act="pay"][data-val="${pay}"]`);
}
test('S-picker frame 4: the WhatsApp field = the country button «+504» + the input «9999-9999»; flag ABSENT ⇒ today\'s single «+504 9999-9999» input', async () => {
  const b = bootIntl(); await toCheckout(b);
  const row = b.q('.fld .phonerow'); assert.ok(row, 'the phone row');
  assert.equal(b.text('.fld .cc'), '+504'); assert.equal(b.q('.fld .cc').getAttribute('aria-label'), 'País del número: Honduras +504');
  assert.equal(b.q('#f-phone').getAttribute('placeholder'), '9999-9999'); assert.ok(b.q('#f-phone-cc').hidden, 'Honduras: no country note');
  // the flag-absent page (index.html) does not even load the picker module: it must never reach for it
  const o = bootCo(); await toCheckout(o);
  assert.equal(o.ui.state.screen, 'checkout', '🔴 off: the page never reaches for the picker module (its checkout opens)');
  assert.equal(o.q('.fld .phonerow'), null, '🔴 off: no picker without the runtime flag'); assert.equal(o.q('#f-phone').getAttribute('placeholder'), '+504 9999-9999', 'off: unchanged');
});
test('S-picker frame 5: the country sheet — «País del número» + its line, the served countries in order, the current one in accent with a check; the button shows it open', async () => {
  const b = bootIntl(); await toCheckout(b); await b.click('[data-act="cc"]');
  assert.equal(b.q('#layer .sheet').getAttribute('aria-label'), 'País del número');
  assert.equal(b.text('#layer .sheethead h2'), 'País del número Solo cambia el código de tu WhatsApp. Entregamos únicamente en Honduras.');
  assert.deepEqual(b.qa('#layer .crow').map((r) => [b.text(r), r.classList.contains('on')]), [['Honduras +504', true], ['Estados Unidos / Canadá +1', false], ['México +52', false], ['Guatemala +502', false],
    ['El Salvador +503', false], ['Nicaragua +505', false], ['Costa Rica +506', false], ['España +34', false]], '🔴 PS-co: a guest gets the server\'s countries (no Panamá, no Belice)');
  assert.ok(b.q('#layer .crow.on svg'), 'the check'); assert.equal(b.q('#layer .crow.on').getAttribute('aria-pressed'), 'true');
  assert.ok(b.q('.fld .cc').classList.contains('focus'), 'the button shows the sheet open');
  await b.click('#layer [data-act="lclose"]'); assert.equal(b.q('#layer .sheet'), null); assert.equal(b.text('.fld .cc'), '+504', 'closing changes nothing');
});
test('S-picker frame 6: Estados Unidos ⇒ «+1», «(555) 123-4567», «Estados Unidos · 10 dígitos»; typing formats and caps; complete ⇒ «se guarda como +1 (305) 555-0147»', async () => {
  const b = bootIntl(); await toCheckout(b); await b.click('[data-act="cc"]'); await b.click('#layer [data-act="cc-pick"][data-cc="1"]');
  assert.equal(b.q('#layer .sheet'), null, 'the pick closes the sheet');
  assert.equal(b.text('.fld .cc'), '+1'); assert.equal(b.q('#f-phone').getAttribute('placeholder'), '(555) 123-4567');
  assert.equal(b.text('#f-phone-cc'), 'Estados Unidos / Canadá · 10 dígitos');
  await b.type('#f-phone', '305555014799');
  assert.equal(b.q('#f-phone').value, '(305) 555-0147', '🔴 the local format, capped at 10');
  assert.equal(b.text('#f-phone-cc'), 'Estados Unidos / Canadá · 10 dígitos · se guarda como +1 (305) 555-0147');
  await b.click('[data-act="cc"]'); await b.click('#layer [data-act="cc-pick"][data-cc="34"]');
  assert.equal(b.q('#f-phone').value, '305 55 50 14', 'another country keeps the digits, capped to ITS length (España 9)');
});
test('S-picker wire: the order carries the chosen country\'s E.164 (+504 too, with the picker on); flag absent ⇒ «+504 9999-0000» as today', async () => {
  const b = bootIntl({ script: { createOrder: [OK_CASH_UI] } }); await intlFilled(b, '1', '3055550147', 'cash');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.srv.of('createOrder')[0].body.customer_phone, '+13055550147', '🔴 E.164 of the chosen country');
  const h = bootIntl({ script: { createOrder: [OK_CASH_UI] } }); await intlFilled(h, null, '9999 0000', 'cash');
  await ctaPlace(h); await h.click('#layer [data-act="placing-go"]');
  assert.equal(h.srv.of('createOrder')[0].body.customer_phone, '+50499990000');
  const o = bootCo({ script: { createOrder: [OK_CASH_UI] } }); await placeVia(o);
  assert.equal(o.srv.of('createOrder')[0].body.customer_phone, '+504 9999-0000', 'off: unchanged');
});
test('S-picker guest code: the WhatsApp code is asked for the chosen country\'s E.164, and the sheet names it in its own format', async () => {
  const b = bootIntl({ config: GUEST, script: CODE_OK }); await intlFilled(b, '1', '3055550147'); await b.type('#f-email', 'ana.perez@gmail.com');
  await ctaPlace(b); await settle();
  assert.equal(b.srv.of('requestCheckoutCode')[0].body.phone_e164, '+13055550147', '🔴 the code goes to THIS number');
  assert.match(b.text('#layer .sg .sub'), /\+1 \(305\) 555-0147/);
});
test('S-picker restore + member: a stored E.164 keeps its country (the return\'s body, a member\'s number); a bare local number is Honduras', async () => {
  const m = { uid: 'u1', name: 'Ana', phone: '+13055550147', email: 'a@b.co' };
  const b = bootIntl({ member: m }); await toCheckout(b);
  assert.match(b.text(b.q('[data-act="editwho"]').closest('.urow')), /\+1 \(305\) 555-0147/, 'the member row in the number\'s own format');
  await b.click('[data-act="editwho"]'); assert.equal(b.text('.fld .cc'), '+1'); assert.equal(b.q('#f-phone').value, '(305) 555-0147');
  const l = bootIntl({ member: { ...m, phone: '96123344' } }); await toCheckout(l); await l.click('[data-act="editwho"]');
  assert.equal(l.text('.fld .cc'), '+504'); assert.equal(l.q('#f-phone').value, '9612-3344');
});
test('PS-co member (PLAN-capp-picker-served-countries r1): a member\'s own saved non-served country stays a row of THEIR picker, selected — never re-coded; a +504 member gets the served list', async () => {
  const SRV = require('../xpizza-functions/phone-countries.js').COUNTRIES.map((c) => c.cc);
  const m = { uid: 'u1', name: 'Ana', phone: '+50769999999', email: 'a@b.co' };
  const b = bootIntl({ member: m }); await toCheckout(b);
  assert.match(b.text(b.q('[data-act="editwho"]').closest('.urow')), /\+507 6999-9999/, 'the saved number shows as before');
  await b.click('[data-act="editwho"]'); assert.equal(b.text('.fld .cc'), '+507'); await b.click('[data-act="cc"]');
  const rows = b.qa('#layer [data-act="cc-pick"]').map((r) => r.dataset.cc);
  assert.deepEqual(rows, ['504', '1', '52', '502', '503', '505', '506', '507', '34'], '🔴 PS-co: the served list + Panamá, in order');
  assert.equal(b.q('#layer .crow.on').dataset.cc, '507', '🔴 PS-co: their own country selected');
  const h = bootIntl({ member: { ...m, phone: '+50499990000' } }); await toCheckout(h); await h.click('[data-act="editwho"]'); await h.click('[data-act="cc"]');
  const hr = h.qa('#layer [data-act="cc-pick"]').map((r) => r.dataset.cc);
  assert.deepEqual(new Set(hr), new Set(SRV), '🔴 PS-co: a +504 member gets exactly the server\'s countries'); assert.equal(hr.length, SRV.length);
});
test('S-picker member path (5f intl recon): a member\'s non-HN number is sent as ITS E.164; an unreadable one opens «Tus datos» in edit and is never sent as a +504 guess', async () => {
  const m = { uid: 'u1', name: 'Ana', phone: '+13055550147', email: 'a@b.co', idToken: 'tok' };
  const b = bootIntl({ member: m, script: { createOrder: [OK_CASH_UI] } }); await toCheckout(b);
  await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]'); await b.type('#f-details', 'Portón negro'); await b.click('[data-act="pay"][data-val="cash"]');
  assert.ok(b.q('[data-act="editwho"]'), 'premise: the member row (no edit)');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.srv.of('createOrder')[0].body.customer_phone, '+13055550147', '🔴 the member\'s own E.164, as-is');
  for (const bad of ['13055550147', '+44 20 7946 0958', '96123', '9612+3344', 'abc96123344', '( +44 ) 123456']) {   // + Codex S-picker r1 #2
    const u = bootIntl({ member: { ...m, phone: bad } }); await toCheckout(u);
    assert.equal(u.q('[data-act="editwho"]'), null, `${bad}: no member row`);
    assert.equal(u.q('#f-phone').value, '', `🔴 ${bad}: never composed into a +504 guess`); assert.equal(u.text('.fld .cc'), '+504');
  }
  // flag absent: today's member path, unchanged (every member is +504)
  const o = bootCo({ member: { ...m, phone: '96123344' }, script: { createOrder: [OK_CASH_UI] } }); await toCheckout(o);
  await o.click('[data-act="pin"]'); await o.click('[data-act="pin-done"]'); await o.type('#f-details', 'Portón negro'); await o.click('[data-act="pay"][data-val="cash"]');
  await ctaPlace(o); await o.click('#layer [data-act="placing-go"]');
  assert.equal(o.srv.of('createOrder')[0].body.customer_phone, '+504 9612-3344', 'off: unchanged');
});
test('Codex S-picker r1 #1: a pasted / autofilled QUALIFIED number is read as E.164 first — its own country, never truncated into the selected one; an unsupported one is refused on blur, nothing sent', async () => {
  for (const [raw, cc, shown] of [['+13055550147', '+1', '(305) 555-0147'], ['+50499990000', '+504', '9999-0000'], ['0013055550147', '+1', '(305) 555-0147'], ['+52 55 1234 5678', '+52', '55 1234 5678']]) {
    const b = bootIntl(); await toCheckout(b); await b.type('#f-phone', raw);
    assert.equal(b.text('.fld .cc'), cc, `🔴 ${raw}: a qualified paste keeps its own country`); assert.equal(b.q('#f-phone').value, shown, `${raw}: its own national digits`);
  }
  const blur = async (b) => { b.q('#f-phone').dispatchEvent(new b.w.FocusEvent('focusout', { bubbles: true })); await settle(); };
  const g = bootIntl({ config: GUEST, script: CODE_OK }); await intlFilled(g, null, '+44 20 7946 0958'); await g.type('#f-email', 'ana.perez@gmail.com');
  assert.equal(g.q('#f-phone').value, '+44 20 7946 0958', 'while typing: kept as typed'); assert.ok(g.q('#cta').disabled, 'incomplete'); assert.equal(cta(g), 'Escribí tu WhatsApp');
  g.q('#f-phone').focus(); await blur(g);
  assert.equal(g.text('.fld .cc'), '+504', 'the country kept'); assert.equal(g.q('#f-phone').value, '', '🔴 an unsupported number is cleared on blur');
  g.q('#cta').dispatchEvent(new g.w.MouseEvent('click', { bubbles: true })); await settle();
  assert.equal(g.srv.of('requestCheckoutCode').length, 0, '🔴 nothing sent for it');
  const w = bootIntl(); await toCheckout(w); await w.type('#f-phone', '+1305555014'); await blur(w);
  assert.deepEqual([w.text('.fld .cc'), w.q('#f-phone').value], ['+504', ''], 'a supported code with the wrong length: refused, never truncated');
});
test('S-picker (advisor): a number TYPED by hand from «+» is never cleared mid-typing, is never complete as national digits, and resolves to its country when the last digit lands', async () => {
  const b = bootIntl({ script: { createOrder: [OK_CASH_UI] } }); await intlFilled(b, null, '', 'cash');
  let typed = '';
  for (const ch of '+13055550147') {
    typed += ch; await b.type('#f-phone', typed);
    if (typed.length < 12) {
      assert.equal(b.q('#f-phone').value, typed, `🔴 «${typed}»: kept as typed, never cleared mid-typing`);
      assert.equal(b.text('.fld .cc'), '+504', 'the country unchanged until it parses');
      assert.ok(b.q('#cta').disabled, `«${typed}»: incomplete (disabled)`); assert.equal(cta(b), 'Escribí tu WhatsApp');
    }
  }
  assert.equal(b.text('.fld .cc'), '+1', 'complete ⇒ its country'); assert.equal(b.q('#f-phone').value, '(305) 555-0147');
  // a qualified text with exactly 8 digits («+13055550») is NOT a valid Honduras number
  const h = bootIntl({ config: GUEST, script: CODE_OK }); await intlFilled(h, null, '+13055550'); await h.type('#f-email', 'ana.perez@gmail.com');
  assert.ok(h.q('#cta').disabled, '🔴 a qualified text is never sent as national digits (the order stays incomplete)');
  for (const sel of ['#cta', '[data-act="tipc"][data-val="0"]', '[data-act="tip-place"]']) { const e = h.q(sel); if (e) { e.dispatchEvent(new h.w.MouseEvent('click', { bubbles: true })); await settle(); } }
  assert.equal(h.srv.of('requestCheckoutCode').length, 0, '🔴 a qualified text is never sent as national digits');
});

// ── S4 (PLAN-capp-S4 r5; the owner's frames + N1 / N3 / N4; ruling (a): ends at placed{scheduled}) — behind the runtime schedulingLive ──
const S4_FX = JSON.parse(readFileSync(join(HERE, 'fixtures/s7a2/directory.json'), 'utf8'));
const S4_ENTRY = S4_FX.scenarios.complete.body.restaurants.find((r) => r.schedule);
// the store config from the REAL writer (the shell's configFor on the 5f-served directory entry): hours + the served schedule + the flag
const S4_CFG = (() => { const c = require('./capp-shell.js').configFor(S4_ENTRY, { endpoints: EP, intakeKey: INTAKE, schedulingLive: true }); return { hours: c.hours, schedule: c.schedule, schedulingLive: c.schedulingLive }; })();
const hnT = (d, h, mi = 0) => new Date(Date.UTC(2026, 9, d, h + 6, mi));   // Honduras wall-clock (UTC−6), October 2026
const S4_QUOTE = (body) => (body.schedule_only ? { status: 200, json: { ok: true, schedule: S4_ENTRY.schedule } } : QUOTE(body));
const S4_MEMBER = { uid: 'u1', name: 'Ana', phone: '99990000', email: 'a@b.co', idToken: 'tok' };
const loadSched = (w) => w.eval(readFileSync(join(HERE, 'capp-schedule.js'), 'utf8'));   // shell.html loads it, as here
function bootS4({ at = hnT(20, 13, 1), member = S4_MEMBER, script = {}, config = {}, clock = null, storage, search = '', geo, priceSheet, intl = false } = {}) {
  const c = clock || { t: at.getTime() };
  const b = bootCo({ member, config: { ...S4_CFG, ...config }, script: { quoteOrder: [S4_QUOTE], ...script }, pre: intl ? (w) => { loadSched(w); loadPhone(w); } : loadSched, mountOpts: { now: () => new Date(c.t) }, ...(storage ? { storage } : {}), ...(geo !== undefined ? { geo } : {}), ...(priceSheet ? { priceSheet } : {}), search });
  b.clock = c; return b;
}
const schedFill = async (b, pay = 'cash') => { await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]'); await b.type('#f-details', 'Portón negro'); if (b.q('#f-name')) { await b.type('#f-name', 'Ana'); await b.type('#f-phone', '9999 0000'); } if (b.q(`[data-act="pay"][data-val="${pay}"]`)) await b.click(`[data-act="pay"][data-val="${pay}"]`); };
const dayChips = (b) => b.qa('.daychip').map((x) => [b.text(x.querySelector('b')), b.text(x.querySelector('span')), x.disabled]);

test('S4 premise: the store config comes from the shell\'s configFor on the 5f-served entry (the served schedule + the flag)', () => {
  assert.equal(S4_CFG.schedulingLive, true); assert.deepEqual(S4_CFG.schedule, S4_ENTRY.schedule);
  const off = require('./capp-shell.js').configFor(S4_ENTRY, { endpoints: EP });
  assert.equal(off.schedulingLive, undefined, 'flag absent ⇒ nothing'); assert.equal(off.schedule, undefined);
});
test('S4 frames 1/2: «Lo antes posible» + «Programar» («Hasta 7 días»); the picker: 7 day chips (N4), EVERY slot of the day (N3), the drawn note; the CTA «Elegí un horario»; a slot ⇒ the card shows it', async () => {
  const b = bootS4({ at: hnT(20, 19, 5) });   // Tuesday 7:05 p.m.: open (closes 7:45), no slot left today (lead 60)
  await toCheckout(b);
  assert.deepEqual(b.qa('.opts .opt').map((o) => [b.text(o.querySelector('b')), b.text(o.querySelector('span')), o.getAttribute('aria-pressed')]), [['Lo antes posible', b.text('.opts .opt span'), 'true'], ['Programar', 'Hasta 7 días', 'false']]);
  await b.click('[data-act="time"][data-val="schedule"]');
  assert.deepEqual(dayChips(b), [['Hoy', 'Sin horarios', true], ['Mañana', '21 oct', false], ['Jue', '22 oct', false], ['Vie', '23 oct', false], ['Sáb', '24 oct', false], ['Dom', '25 oct', false], ['Lun', '26 oct', false]]);
  assert.equal(b.q('.daychip[aria-pressed="true"]').dataset.val, '2026-10-21', 'the first day with slots');
  assert.equal(b.qa('.slotgrid .chip').length, 31, '🔴 N3: every slot (12:00…7:30 p.m.), no 12-chip cap');
  assert.equal(b.text('.slotgrid + .note'), 'Cada horario es una ventana de 30 minutos.');
  assert.equal(cta(b), 'Elegí un horario'); assert.ok(b.q('#cta').disabled);
  await b.click('.slotgrid .chip');
  assert.equal(b.text('.opts .opt[data-val="schedule"] span'), 'Mañana · 12:00 p.m. – 12:30 p.m.');
  assert.equal(b.q('.slotgrid .chip[aria-pressed="true"]').textContent, '12:00 p.m.');
});
test('S4 the wire: a scheduled cash order carries scheduled_for (the slot START) + entry_mode; quotes never do; the outcome is placed{scheduled, scheduled_for} (ruling (a))', async () => {
  const b = bootS4({ script: { createOrder: [(body) => ({ status: 200, json: { ok: true, scheduled: true, order_id: body.order_id, scheduled_for: body.scheduled_for, release_at: body.scheduled_for - 3600000 } })] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.daychip[data-val="2026-10-21"]');
  const chip = b.q('.slotgrid .chip'); const slot = Number(chip.dataset.val); await b.click(chip);
  await ctaPlace(b);
  assert.match(b.text('#layer .placing'), /Mañana · 12:00 p\.m\. – 12:30 p\.m\./, 'the placing card\'s clock row = the slot (P:1986)');
  await b.click('#layer [data-act="placing-go"]');
  const sent = b.srv.of('createOrder')[0].body;
  assert.equal(sent.scheduled_for, slot, '🔴 the slot START'); assert.equal(sent.entry_mode, 'app', 'the app contract on cash (r2 §7)');
  assert.ok(b.srv.of('quoteOrder').filter((c) => !c.body.schedule_only).every((c) => !('scheduled_for' in c.body)), 'never in a quote');
  await settle(); b.timers.flush(); await settle();   // the 600 ms beat (the harness's timers)
  const placed = b.events.filter((e) => e[0] === 'placed').pop();
  assert.ok(placed, 'placed'); assert.deepEqual([placed[1].scheduled, placed[1].scheduled_for], [true, slot], '🔴 placed{scheduled, scheduled_for} to the host');
});
test('S4 closed: the schedule is preselected, «Lo antes posible» disabled; the closure gate is ASAP-only — a scheduled order places while closed', async () => {
  const b = bootS4({ at: hnT(20, 20, 30), script: { createOrder: [(body) => ({ status: 200, json: { ok: true, scheduled: true, order_id: body.order_id, scheduled_for: body.scheduled_for } })] } });
  await toCheckout(b); await schedFill(b);
  assert.ok(b.q('.opts .opt[data-val="asap"]').disabled); assert.equal(b.text('.opts .opt[data-val="asap"] span'), 'No disponible · cerrado');
  assert.equal(b.q('.opts .opt[data-val="schedule"]').getAttribute('aria-pressed'), 'true', 'P:1803 preselect');
  assert.equal(cta(b), 'Elegí un horario', '🔴 not «cerrado»: the closure gate is ASAP-only');
  await b.click('.slotgrid .chip'); assert.notEqual(cta(b), 'No disponible · cerrado');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.srv.of('createOrder').length, 1, 'placed while closed');
});
test('S4 the closure sheet (P:1974): «… cerró a las …» + «Podés programarlo…» + [Programar][Cerrar]; «Programar» ⇒ the picker, the slot cleared', async () => {
  const b = bootS4({ at: hnT(20, 13, 1), script: { createOrder: [{ status: 400, json: { error: 'Restaurant closed' } }] } });
  await toCheckout(b); await schedFill(b);
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.match(b.text('#layer .errsheet p'), /^Tu pedido no se envió\. Podés programarlo para el próximo horario disponible\.$/);
  assert.deepEqual(b.qa('#layer .errsheet button').map((x) => x.textContent), ['Programar', 'Cerrar']);
  await b.click('#layer [data-act="err-sched"]');
  assert.equal(b.q('.opts .opt[data-val="schedule"]').getAttribute('aria-pressed'), 'true'); assert.equal(cta(b), 'Elegí un horario', '🔴 the closure refusal no longer blocks a scheduled order');
});
test('S4 frame G: a GUEST tapping «Programar» ⇒ the host\'s sign-in (ctx schedule), the order stays ASAP; once signed in, the picker opens', async () => {
  const b = bootS4({ member: null }); await toCheckout(b);
  await b.click('[data-act="time"][data-val="schedule"]');
  const si = b.events.filter((e) => e[0] === 'signin').pop(); assert.ok(si, '🔴 frame G: a guest\'s «Programar» asks for the account');
  assert.deepEqual(J(si), ['signin', { ctx: 'schedule' }]);
  assert.equal(b.q('.opts .opt[data-val="asap"]').getAttribute('aria-pressed'), 'true', 'still ASAP'); assert.equal(b.q('.daychips'), null);
  b.ui.setMember(S4_MEMBER); await settle();
  assert.equal(b.q('.opts .opt[data-val="schedule"]').getAttribute('aria-pressed'), 'true', '🔴 signed in ⇒ the picker'); assert.ok(b.q('.daychips'));
});
test('S4 N1 (owner, Option 1): the server refuses the slot ⇒ «Ese horario ya no está disponible» + [Elegir otro horario][Cerrar]; «Elegir otro horario» ⇒ the picker, the slot cleared', async () => {
  const b = bootS4({ script: { createOrder: [{ status: 400, json: { error: 'Bad Request', detail: 'Invalid scheduled time (closed_at_slot)' } }] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.slotgrid .chip');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.text('#layer .errsheet h2'), 'Ese horario ya no está disponible');
  assert.equal(b.text('#layer .errsheet p'), 'Tu pedido no se envió ni se cobró nada. Elegí otro horario; tu pedido está intacto.');
  assert.deepEqual(b.qa('#layer .errsheet button').map((x) => x.textContent), ['Elegir otro horario', 'Cerrar']);
  await b.click('#layer [data-act="err-slot"]');
  assert.equal(cta(b), 'Elegí un horario', '🔴 the slot cleared'); assert.ok(b.q('.slotgrid'));
});
test('S4 the pre-dispatch re-check: a slot no longer offered when sending is cleared — NOTHING is sent, the picker asks again', async () => {
  const clock = { t: hnT(20, 13, 1).getTime() };
  const b = bootS4({ clock, script: { createOrder: [OK_CASH_UI] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]');
  await b.click('.daychip[data-val="2026-10-20"]'); await b.click('.slotgrid .chip');   // today 2:15 p.m.
  await ctaPlace(b);
  clock.t = hnT(20, 13, 50).getTime();   // the lead now excludes 2:15 p.m.
  await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.srv.of('createOrder').length, 0, '🔴 nothing sent for a stale slot'); assert.equal(cta(b), 'Elegí un horario');
});
test('S4 row 10 (owner: dim, note A): a scheduled send left unresolved fixes the slot — cards, days and slots disabled, «Estamos confirmando este horario…», «Reintentar» re-sends the SAME body', async () => {
  const b = bootS4({ script: { createOrder: ['network', (body) => ({ status: 200, json: { ok: true, idempotent: true, order_id: body.order_id } })] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.slotgrid .chip');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.text('#layer .errsheet h2'), 'Sin conexión', 'premise: the drawn «Sin conexión»');
  await b.click('#layer [data-act="lclose"]');
  assert.ok(b.q('.opts .opt[data-val="asap"]').disabled, 'the cards fixed'); assert.equal(b.q('.opts .opt[data-val="schedule"]').getAttribute('aria-pressed'), 'true', 'the pressed «Programar» as drawn');
  assert.ok(b.qa('.daychip').every((x) => x.disabled) && b.qa('.slotgrid .chip:not([aria-pressed="true"])').every((x) => x.disabled), '🔴 days and the other slots dimmed (.45)');
  assert.equal(b.q('.slotgrid .chip[aria-pressed="true"]').disabled, false, 'the chosen slot as drawn (solid)');
  assert.deepEqual(b.qa('.slotgrid ~ .note').map((n) => b.text(n)), ['Cada horario es una ventana de 30 minutos.', 'Estamos confirmando este horario; no se puede cambiar mientras tanto.']);
  assert.equal(cta(b), 'Reintentar');
  const first = b.srv.of('createOrder')[0].body;
  b.q('.slotgrid .chip:last-child').dispatchEvent(new b.w.MouseEvent('click', { bubbles: true })); await settle();   // a forced tap changes nothing
  // the flow changed behind the lock (another slot, other notes — e.g. a restore): the retained identity still replays what it SENT
  b.ui.state.flow.slot = Number(b.q('.slotgrid .chip:last-child').dataset.val); b.ui.state.flow.notes = 'otra nota';
  await b.click('#cta'); await settle();
  const re = b.srv.of('createOrder')[1];
  assert.ok(re, 'premise: re-sent'); assert.deepEqual(J(re.body), J(first), '🔴 the SAME body (r1 §3.4)');
});
test('S4 P2: the schedule is revalidated in the background (schedule_only, never awaited); a changed one is HELD and applied at the next picker action', async () => {
  const changed = J(S4_ENTRY.schedule); changed.hours.wed = { open: true, start: '12:00', end: '13:00' };
  const b = bootS4({ script: { quoteOrder: [(body) => (body.schedule_only ? { status: 200, json: { ok: true, schedule: changed } } : QUOTE(body))] } });
  await toCheckout(b); await settle();
  const so = b.srv.of('quoteOrder').find((c) => c.body.schedule_only);
  assert.deepEqual(J(so.body), { schedule_only: true, entry_mode: 'app', restaurant_id: 'rid_a' });
  await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.daychip[data-val="2026-10-21"]');
  assert.equal(b.qa('.slotgrid .chip').length, 4, '🔴 applied on the user\'s action: Wednesday is now 12:00–1:00 p.m. (4 slots)');
});
test('S4 the placed sending row (P:2038): delivery «Entrega · {slot}»', async () => {
  const b = bootS4({ script: { createOrder: [() => new Promise(() => {})] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.daychip[data-val="2026-10-21"]'); await b.click('.slotgrid .chip');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.match(b.text('.sndcard'), /Entrega · Mañana · 12:00 p\.m\. – 12:30 p\.m\./);
});
test('S4 row 9 (owner-approved): a paid scheduled card order whose slot went to review ⇒ «Tu pago está hecho; estamos revisando tu horario», ONE «Entendido», no payment action, nothing re-sent', async () => {
  const storage = memStore();
  const a = bootS4({ storage, script: { chargeOnlineOrder: [CHECKOUT] } });
  await toCheckout(a); await schedFill(a, 'online'); await a.click('[data-act="time"][data-val="schedule"]'); await a.click('.daychip[data-val="2026-10-21"]'); await a.click('.slotgrid .chip');
  await ctaPlace(a); await a.click('#layer [data-act="placing-go"]');
  assert.equal(a.nav.length, 1, 'premise: redirected'); const id = a.srv.of('chargeOnlineOrder')[0].body.order_id; const snap = J(a.ui.cart.snapshot()); a.ui.destroy();
  const r = bootS4({ storage, search: `?pay=complete&order=${id}&t=pt_1`, script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'scheduled_review' } }] } });
  r.ui.restore(snap); await r.ui.returning; await settle();
  assert.equal(r.text('#layer .errsheet h2'), 'Tu pago está hecho; estamos revisando tu horario', '🔴 row 9: paid, the slot under review (never «confirming»)');
  assert.equal(r.text('#layer .errsheet p'), 'Tu horario ya no estaba disponible cuando se confirmó el pago. No hace falta pagar de nuevo: te escribimos por WhatsApp para acordar otro horario.');
  assert.deepEqual(r.qa('#layer .errsheet button').map((x) => x.textContent), ['Entendido'], '🔴 one action, no payment offer');
  assert.equal(r.srv.of('chargeOnlineOrder').length, 0, 'nothing re-sent');
});
test('S4 N1 then a NEW slot: after a definitive refusal the next send carries the customer\'s new choice (never a replay of the refused slot)', async () => {
  const b = bootS4({ script: { createOrder: [{ status: 400, json: { error: 'Bad Request', detail: 'Invalid scheduled time (closed_at_slot)' } }, (body) => ({ status: 200, json: { ok: true, scheduled: true, order_id: body.order_id, scheduled_for: body.scheduled_for } })] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.daychip[data-val="2026-10-21"]'); await b.click('.slotgrid .chip');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  await b.click('#layer [data-act="err-slot"]'); await b.click('.daychip[data-val="2026-10-22"]');
  const chip = b.q('.slotgrid .chip:nth-child(3)'); const fresh = Number(chip.dataset.val); await b.click(chip);
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  const sends = b.srv.of('createOrder');
  assert.equal(sends.length, 2); assert.equal(sends[1].body.scheduled_for, fresh, '🔴 the new slot, not the refused one');
});
test('S4 restore (r1 §3.3): a returned scheduled order comes back with its slot chosen; an ASAP one stays ASAP', async () => {
  const storage = memStore();
  const a = bootS4({ storage, script: { chargeOnlineOrder: [CHECKOUT] } });
  await toCheckout(a); await schedFill(a, 'online'); await a.click('[data-act="time"][data-val="schedule"]'); await a.click('.daychip[data-val="2026-10-21"]'); await a.click('.slotgrid .chip');
  await ctaPlace(a); await a.click('#layer [data-act="placing-go"]');
  const sent = a.srv.of('chargeOnlineOrder')[0].body; const snap = J(a.ui.cart.snapshot()); a.ui.destroy();
  const r = bootS4({ storage, search: `?pay=cancel&order=${sent.order_id}&t=pt_1`, script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'cancelled' } }] } });
  r.ui.restore(snap); await r.ui.returning; await settle();
  assert.equal(r.ui.state.flow.time, 'schedule'); assert.equal(r.ui.state.flow.slot, sent.scheduled_for, '🔴 the slot restored');
});
test('S4 one clock: under schedulingLive the ASAP card follows the SERVED zone — a device in another zone never shows «Lo antes posible» open while the served hours say closed', async () => {
  // the same wall-clock on this device, but a schedule served for UTC−5: 7:05 p.m. here is 8:05 p.m. there, after the 7:45 p.m. close
  const sched = J(S4_ENTRY.schedule); sched.tz_offset_min = -300;
  const b = bootS4({ at: hnT(20, 19, 5), config: { schedule: sched } }); await toCheckout(b);
  assert.ok(b.q('.opts .opt[data-val="asap"]').disabled, '🔴 closed by the served zone'); assert.equal(b.text('.opts .opt[data-val="asap"] span'), 'No disponible · cerrado');
  assert.equal(b.q('.opts .opt[data-val="schedule"]').getAttribute('aria-pressed'), 'true', 'the closed preselect agrees');
  const same = bootS4({ at: hnT(20, 19, 5) }); await toCheckout(same);
  assert.equal(same.q('.opts .opt[data-val="asap"]').disabled, false, 'premise: open in the served UTC−6 zone');
});
test('Codex S4 r1 #1 (owner G=B): a GUEST never schedules — a closed store opens ASAP (the closure refusal stands), the closure sheet\'s «Programar» and a direct send both go to frame G; nothing scheduled is sent', async () => {
  const b = bootS4({ member: null, at: hnT(20, 20, 30), script: { createOrder: [OK_CASH_UI] } });
  await toCheckout(b); await schedFill(b);
  assert.equal(b.q('.opts .opt[data-val="asap"]').getAttribute('aria-pressed'), 'true', '🔴 S4-guest-pre: no scheduling preselect for a guest');
  assert.equal(b.q('.daychips'), null); assert.notEqual(cta(b), 'Elegí un horario', 'the closure gate, not the picker');
  const c = bootS4({ member: null, at: hnT(20, 13, 1), script: { createOrder: [{ status: 400, json: { error: 'Restaurant closed' } }] } });
  await toCheckout(c); await schedFill(c);
  await ctaPlace(c); await c.click('#layer [data-act="placing-go"]');
  await c.click('#layer [data-act="err-sched"]');
  { const ev = c.events.filter((e) => e[0] === 'signin').pop(); assert.ok(ev, '🔴 S4-guest-sheet: «Programar» ⇒ frame G'); assert.deepEqual(J(ev), ['signin', { ctx: 'schedule' }], '🔴 S4-guest-sheet: «Programar» ⇒ frame G (ctx schedule)'); }
  assert.equal(c.ui.state.flow.time, 'asap', 'the order stays ASAP'); assert.equal(c.q('.daychips'), null);
  // a scheduled flow reaching send() as a guest (a sign-out, a restore): frame G, NOTHING sent
  const d = bootS4({ member: null, script: { createOrder: [OK_CASH_UI] } });
  await toCheckout(d); await schedFill(d); await ctaPlace(d);
  d.ui.state.flow.time = 'schedule'; d.ui.state.flow.slot = require('./capp-schedule.js').slots(S4_CFG.schedule, hnT(20, 13, 1).getTime(), 'delivery')[0];
  await d.click('#layer [data-act="placing-go"]');
  assert.equal(d.srv.of('createOrder').length, 0, '🔴 S4-guest-send: never sent'); assert.ok(d.events.some((e) => e[0] === 'signin' && e[1] && e[1].ctx === 'schedule'), 'frame G');
});
test('Codex S4 r1 #4: the pre-dispatch check uses the NEWEST received schedule — a P2 revalidation that closed the chosen day (held, unpainted) refuses the send', async () => {
  const closedWed = J(S4_ENTRY.schedule); closedWed.hours.wed = { open: false };
  let release; const late = new Promise((r) => { release = r; });
  const b = bootS4({ script: { createOrder: [OK_CASH_UI], quoteOrder: [(body) => (body.schedule_only ? late.then(() => ({ status: 200, json: { ok: true, schedule: closedWed } })) : QUOTE(body))] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.daychip[data-val="2026-10-21"]'); await b.click('.slotgrid .chip');
  release(); await settle();   // P2 lands AFTER the pick: held, the picker unchanged under the finger
  assert.ok(b.q('.slotgrid .chip[aria-pressed="true"]'), 'premise: the pick still painted');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.srv.of('createOrder').length, 0, '🔴 S4-newest: a slot the newest schedule refuses is never sent'); assert.equal(cta(b), 'Elegí un horario');
});
test('Codex S4 r1 #5: row 10 stays retryable when the generator no longer offers the retained slot — the slot shown as recorded, «Reintentar» enabled, the SAME body re-sent', async () => {
  const sole = J(S4_ENTRY.schedule); for (const k of Object.keys(sole.hours)) sole.hours[k] = { open: false }; sole.hours.tue = { open: true, start: '12:00', end: '14:15' };
  const clock = { t: hnT(20, 12, 59).getTime() };
  const b = bootS4({ clock, config: { schedule: sole }, script: { quoteOrder: [(body) => (body.schedule_only ? { status: 200, json: { ok: true, schedule: sole } } : QUOTE(body))], createOrder: ['network', (body) => ({ status: 200, json: { ok: true, idempotent: true, scheduled: true, order_id: body.order_id, scheduled_for: body.scheduled_for } })] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]');
  const chip = b.q('.slotgrid .chip'); assert.equal(chip.textContent, '2:00 p.m.', 'premise: the sole slot'); await b.click(chip);
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  await b.click('#layer [data-act="lclose"]');
  clock.t = hnT(20, 13, 1).getTime(); b.ui.render(); await settle();   // the lead now excludes 2:00 p.m.
  assert.equal(b.q('.slotgrid .chip[aria-pressed="true"]') && b.q('.slotgrid .chip[aria-pressed="true"]').textContent, '2:00 p.m.', '🔴 S4-row10: the retained slot shown as recorded');
  assert.equal(cta(b), 'Reintentar'); assert.equal(b.q('#cta').disabled, false, '🔴 S4-row10: «Reintentar» stays enabled');
  await b.click('#cta'); await settle();
  const s = b.srv.of('createOrder'); assert.equal(s.length, 2, '🔴 the retry dispatches'); assert.deepEqual(J(s[1].body), J(s[0].body));
});
test('S4 row 10 (advisor ruling (a), Codex S4 r2): the TENDER of a retained scheduled send is fixed with its slot — the other tender disabled, a forced tap changes nothing, «Reintentar» re-sends to the recorded tender', async () => {
  const b = bootS4({ script: { createOrder: ['network', (body) => ({ status: 200, json: { ok: true, idempotent: true, scheduled: true, order_id: body.order_id, scheduled_for: body.scheduled_for } })], chargeOnlineOrder: [CHECKOUT] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.slotgrid .chip');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  await b.click('#layer [data-act="lclose"]');
  assert.equal(b.ui.state.flow.pay, 'cash', 'premise: a cash send retained');
  const change = b.q('[data-act="showpay"]');
  if (change) { assert.ok(change.disabled, '🔴 S4-tender: «Cambiar» disabled while confirming'); change.dispatchEvent(new b.w.MouseEvent('click', { bubbles: true })); await settle(); }
  const card = b.q('[data-act="pay"][data-val="online"]');
  if (card) { assert.ok(card.disabled, '🔴 S4-tender: the other tender disabled'); card.dispatchEvent(new b.w.MouseEvent('click', { bubbles: true })); await settle(); }
  b.ui.state.flow.pay = 'online'; b.ui.render(); await settle();   // a flow edited behind the lock (a restore): the render puts the recorded tender back
  assert.equal(b.ui.state.flow.pay, 'cash', '🔴 S4-tender: the recorded tender stands');
  await b.click('#cta'); await settle();
  assert.deepEqual([b.srv.of('createOrder').length, b.srv.of('chargeOnlineOrder').length], [2, 0], '🔴 S4-tender: re-sent to the recorded tender, never charged');
});
// ── Codex cash-chips r1 (advisor ruling 2026-11-01: a RETAINED REPLAY sends ONLY the recorded body — it never rebuilds from, and never
// depends on, the live flow) ──
async function remount10b(a, extra = {}) {   // A's unresolved scheduled CASH send, remounted on the same device (the real writer)
  const b = bootS4({ storage: a.storage, ...extra }); await toCheckout(b); await settle();
  assert.equal(cta(b), 'Reintentar', 'premise: the remounted checkout is frame 10b'); return b;
}
for (const [name, refusal] of [['quote_invalid', { status: 409, json: { error: 'quote_invalid' } }], ['price_increased', { status: 409, json: { error: 'price_increased', net_total_cents: 99900 } }]]) {
  test(`cash-chips r1 P1-1 (${name}): a replay the server refuses on its quote is NOT rebuilt from the live flow — one request (the recorded bytes), the lock released, back on «Entrega & Pago» to re-confirm`, async () => {
    const a = bootS4({ script: { createOrder: ['network'] } }); await retainCash(a); const sent0 = a.srv.of('createOrder')[0].body;
    const sheets = [];   // an ACCEPTING price sheet: the accepted-price recovery must not rebuild either
    const b = await remount10b(a, { priceSheet: (o) => { sheets.push(o); return Promise.resolve(true); }, script: { createOrder: [refusal, S4_REPLAY_OK, S4_REPLAY_OK] } });
    await b.click('#cta'); await settle(); await settle();
    const s = b.srv.of('createOrder');
    assert.equal(s.length, 1, `🔴 CC-r1-1: ${name} on a replay ⇒ no second (rebuilt) send`);
    assert.deepEqual(J(s[0].body), J(sent0), 'the one request carried the recorded bytes');
    assert.equal(b.ui.state.screen, 'checkout', '🔴 CC-r1-1: back on «Entrega & Pago»');
    assert.notEqual(cta(b), 'Reintentar', '🔴 CC-r1-1: the lock is released (the customer re-confirms a validated checkout)');
    assert.equal(sheets.length, 0, '🔴 CC-r1-1: no price sheet over a replay (nothing is re-sent from it)');
  });
}
for (const [label, geo] of [['geolocation denied', GEO_NO], ['a fresh quote ready', undefined]]) test(`cash-chips r2 P1-1 (order_conflict, ${label}): a replay answered 409 order_conflict is NOT healed onto a rebuilt body under a new id — one request, the lock released, back on «Entrega & Pago»`, async () => {
  const a = bootS4({ script: { createOrder: ['network'] } }); await retainCash(a); const sent0 = a.srv.of('createOrder')[0].body;
  const b = await remount10b(a, { geo, script: { createOrder: [{ status: 409, json: { error: 'order_conflict' } }, S4_REPLAY_OK, S4_REPLAY_OK] } });
  await b.click('#cta'); await settle(); await settle();
  const s = b.srv.of('createOrder');
  assert.equal(s.length, 1, '🔴 CC-r2-1: no healed resend from a replay');
  assert.deepEqual(J(s[0].body), J(sent0), 'the one request carried the recorded bytes');
  assert.equal(b.ui.state.screen, 'checkout'); assert.notEqual(cta(b), 'Reintentar', '🔴 CC-r2-1: the lock released');
});
test('cash-chips r2 #3: «Enviando» shows the RECORDED economics on a replay — never the live quote (a remount whose fresh quote differs)', async () => {
  const a = bootS4({ script: { createOrder: ['network'] } }); await retainCash(a);
  const rec = JSON.parse(a.storage.getItem(S4_PLACE_KEY)); const body0 = JSON.parse(rec.sent_body);
  assert.ok(Number.isFinite(body0.expected_net_cents), 'premise: the recorded ceiling');
  const live = (body) => { const r = S4_QUOTE(body); return r.json && Number.isFinite(r.json.net_total_cents) ? { ...r, json: { ...r.json, net_total_cents: r.json.net_total_cents + 12300 } } : r; };   // the live quote moved
  let go; const gate = new Promise((r) => { go = r; });
  const b = await remount10b(a, { script: { quoteOrder: [live], createOrder: [(body) => gate.then(() => S4_REPLAY_OK(body))] } });
  await b.click('#cta'); await settle();
  assert.equal(b.ui.state.screen, 'sending', 'premise: «Enviando» while the replay is in flight');
  assert.deepEqual(J(b.ui.state.sendTotals), { total: body0.expected_net_cents, tip: Number.isFinite(body0.tip_cents) ? body0.tip_cents : 0 }, '🔴 CC-r2-3: the recorded ceiling + tip');
  const shown = b.text('.sndcard') || ''; const want = (body0.expected_net_cents / 100).toLocaleString('en-US');
  assert.ok(shown.includes('L ' + want), `🔴 CC-r2-3: «Enviando» shows the recorded L ${want} (${shown})`);
  go(); await settle();
});
test('cash-chips r1 P1-2: a remounted 10b with geolocation DENIED (no pin, no quote) still re-sends the recorded body on «Reintentar»', async () => {
  const a = bootS4({ script: { createOrder: ['network'] } }); await retainCash(a); const sent0 = a.srv.of('createOrder')[0].body;
  const b = await remount10b(a, { geo: GEO_NO, script: { createOrder: [S4_REPLAY_OK] } });
  assert.equal(b.q('#cta') ? b.q('#cta').disabled : null, false, 'premise: «Reintentar» enabled');
  await b.click('#cta'); await settle(); await settle();
  const s = b.srv.of('createOrder');
  assert.equal(s.length, 1, '🔴 CC-r1-2: the replay is sent without a fresh pin / quote');
  assert.deepEqual(s.length ? J(s[0].body) : null, J(sent0), '🔴 CC-r1-2: the recorded bytes');
});
test('cash-chips r2 P2-2 (intl): a country picker ALREADY OPEN when the send leaves it locked — its rows disabled + unfocusable, a pick refused; the phone blur never rewrites flow.phone', async () => {
  const b = bootS4({ config: { intlPhone: true }, intl: true, script: { createOrder: ['network'] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.slotgrid .chip');
  if (b.q('[data-act="editwho"]')) await b.click('[data-act="editwho"]');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  await b.click('#layer [data-act="lclose"]'); await settle();
  assert.equal(cta(b), 'Reintentar', 'premise: frame 10b');
  const f0 = J(b.ui.state.flow);
  b.ui.state.layerKind = 'cc'; b.ui.render(); await settle();   // the picker as it stood when opened before the send
  const rows = b.qa('#layer [data-act="cc-pick"]');
  assert.ok(rows.length > 1, 'premise: the picker rows are drawn');
  for (const r of rows) { assert.equal(r.disabled, true, '🔴 CC-r2-2: a picker row disabled'); assert.equal(r.getAttribute('tabindex'), '-1', '🔴 CC-r2-2: unfocusable'); }
  const other = rows.find((r) => r.dataset.cc !== String(f0.cc || '504')); other.disabled = false; other.dispatchEvent(new b.w.MouseEvent('click', { bubbles: true })); await settle();
  assert.deepEqual(J(b.ui.state.flow), f0, '🔴 CC-r2-2: a stale pick changes nothing');
  b.ui.state.layerKind = null; b.ui.render(); await settle();
  const ph = b.q('#f-phone'); assert.ok(ph, 'premise: the phone field');
  ph.disabled = false; ph.value = '+999'; ph.dispatchEvent(new b.w.FocusEvent('focusout', { bubbles: true })); await settle();
  assert.equal(b.ui.state.flow.phone, f0.phone, '🔴 CC-r2-2: the blur never rewrites the locked phone');
});
test('cash-chips r1 P2-3/4: on 10b every flow field ignores INPUT events — «Otro monto» and editors opened BEFORE the send (details, email/notes, name/phone) render disabled and keep the flow', async () => {
  const b = bootS4({ script: { createOrder: ['network'] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.slotgrid .chip');
  if (b.q('[data-act="editwho"]')) await b.click('[data-act="editwho"]');
  if (b.q('[data-act="more"]')) await b.click('[data-act="more"]');
  if (b.q('[data-act="editdetails"]')) await b.click('[data-act="editdetails"]');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  await b.click('#layer [data-act="lclose"]'); await settle();
  assert.equal(cta(b), 'Reintentar', 'premise: frame 10b');
  const f0 = J(b.ui.state.flow);
  const FIELDS = ['#f-tender', '#f-details', '#f-email', '#f-notes', '#f-name', '#f-phone'];
  for (const s of FIELDS) {
    const e = b.q(s); if (!e) continue;
    assert.equal(e.disabled, true, `🔴 CC-r1-4: ${s} disabled on 10b`);
    assert.equal(b.w.getComputedStyle(e).opacity, '0.45', `🔴 CC-r1-4: ${s} at the drawn .45`);
    e.value = '9999'; e.dispatchEvent(new b.w.Event('input', { bubbles: true })); await settle();
  }
  assert.ok(['#f-tender', '#f-details', '#f-email'].every((s) => b.q(s)), 'premise: the cash amount, the details and the email editors are drawn');
  assert.deepEqual(J(b.ui.state.flow), f0, '🔴 CC-r1-3: an input event changes nothing in the flow');
});
// ── Codex G7 r1 #1 (advisor ruling, 2026-10-31): the lock AND the dispatch endpoint come from the RETAINED RECORD only — never from the
// current flow. The record names its owner (owner); only that member sees the lock and replays it. A non-owner (a guest after
// the sign-out, member B) gets a clean flow and a LOCAL refusal (no network, the record untouched) until the record resolves or
// expires; the owner signing in again restores the lock.
const S4_PLACE_KEY = 'capp:rid_a:pending_place';
const S4_REPLAY_OK = (body) => ({ status: 200, json: { ok: true, idempotent: true, scheduled: true, order_id: body.order_id, scheduled_for: body.scheduled_for } });
async function retainCash(b) {   // an unresolved scheduled CASH send (the network dropped), its «Sin conexión» closed — the real writer
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.slotgrid .chip');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  await b.click('#layer [data-act="lclose"]');
  const rec = JSON.parse(b.storage.getItem(S4_PLACE_KEY) || 'null');
  assert.ok(rec && rec.sched_pending === true && Number(rec.dispatched) === 1, 'premise: a retained, unresolved scheduled send');
  return rec;
}
const heldSheet = (b) => b.text('#layer .errsheet h2, #layer .errsheet .t, #layer .errsheet b');
// MOCKUP-capp-cash-chips-lock (owner-approved 2026-11-01, both questions «sí»): while a scheduled send is unresolved (frame 10b) the
// replay re-sends the SAME body, so every control it ignores is fixed at the drawn .45 and stops responding — the cash amount
// («Pago exacto», the rounded chip, «Otro monto»), «Tus datos» («Cambiar», «Agregar email / notas») and (question 2) Delivery /
// Pickup, the pin («Ajustar pin», «Tu ubicación») and the «Cambiar» of «Detalles adicionales»; all back once the record is gone
test('cash-chips lock (frame 10b): the cash amount, «Tus datos», Delivery/Pickup, the pin and «Detalles adicionales» are fixed while the scheduled send is unresolved — forced taps change nothing; back once the record is gone', async () => {
  const b = bootS4({ script: { createOrder: ['network'] } }); await retainCash(b);
  assert.equal(cta(b), 'Reintentar', 'premise: frame 10b');
  const f0 = J(b.ui.state.flow);
  const LOCKED = ['[data-act="tender"]', '#f-tender', '[data-act="editwho"]', '[data-act="more"]', '[data-act="type"][data-val="delivery"]', '[data-act="type"][data-val="pickup"]', '.map[data-act="pin"]', '.urow[data-act="pin"]', '[data-act="editdetails"]'];
  for (const s of LOCKED) {
    const els = b.qa(s);
    assert.ok(els.length > 0, `premise: ${s} is drawn on 10b`);
    for (const e of els) { assert.equal(e ? e.disabled : null, true, `🔴 CC-lock: ${s} disabled on 10b`); assert.equal(b.w.getComputedStyle(e).opacity, '0.45', `🔴 CC-lock: ${s} at the drawn .45`); }
  }
  for (const s of LOCKED) for (const e of b.qa(s)) { e.dispatchEvent(new b.w.MouseEvent('click', { bubbles: true })); await settle(); }
  assert.deepEqual(J(b.ui.state.flow), f0, '🔴 CC-lock: a forced tap changes nothing in the flow');
  assert.deepEqual([b.ui.state.flow.editWho || false, b.ui.state.more || false, b.ui.state.editDetails || false, b.ui.state.layerKind || null], [false, false, false, null], '🔴 CC-lock: no edit mode opened, no pin layer');
  assert.equal(b.ui.state.flow.tendered, f0.tendered, '🔴 CC-lock: the cash amount stands');
  // a stale node (the attribute stripped): the HANDLER refuses too — the same predicate, not only the markup
  for (const s of ['[data-act="tender"]', '[data-act="editwho"]', '[data-act="more"]', '[data-act="type"][data-val="pickup"]', '.map[data-act="pin"]', '[data-act="editdetails"]']) {
    const e = b.q(s); if (!e) continue; e.disabled = false; e.dispatchEvent(new b.w.MouseEvent('click', { bubbles: true })); await settle();
  }
  assert.deepEqual(J(b.ui.state.flow), f0, '🔴 CC-handler: a stale tap changes nothing in the flow');
  assert.deepEqual([b.ui.state.flow.editWho || false, b.ui.state.more || false, b.ui.state.editDetails || false, b.ui.state.layerKind || null], [false, false, false, null], '🔴 CC-handler: no edit mode, no pin layer');
  b.ui.render(); await settle();
  // the record EXPIRES (discarded) ⇒ the lock lifts and every control answers again
  b.storage.setItem(S4_PLACE_KEY, JSON.stringify({ ...JSON.parse(b.storage.getItem(S4_PLACE_KEY)), expires_at: 1 })); b.ui.render(); await settle();
  assert.notEqual(cta(b), 'Reintentar', 'premise: the lock is gone');
  for (const s of ['[data-act="tender"]', '#f-tender', '[data-act="type"][data-val="pickup"]', '.map[data-act="pin"]', '[data-act="editdetails"]']) {
    const e = b.q(s); assert.equal(e ? e.disabled : null, false, `🔴 CC-unlock: ${s} enabled again`);
  }
});
test('Codex G7 r1 #1 (remount): a retained scheduled CASH send locks the remounted checkout from the RECORD — a flow edited to ASAP + card still replays the recorded body to createOrder, never chargeOnlineOrder', async () => {
  const a = bootS4({ script: { createOrder: ['network'] } }); const rec = await retainCash(a);
  const sent0 = a.srv.of('createOrder')[0].body;
  const b = bootS4({ storage: a.storage, script: { createOrder: [S4_REPLAY_OK], chargeOnlineOrder: [CHECKOUT] } });
  await toCheckout(b);   // the cash-chips lock: on 10b the pin / details are fixed (nothing to fill) — the edit goes through the flow below
  assert.equal(b.q('.map[data-act="pin"]')?.disabled ?? null, true, 'the pin is fixed on the remounted 10b');
  assert.equal(cta(b), 'Reintentar', '🔴 S4-owner: the remounted checkout is locked from the record');
  assert.equal(b.ui.state.flow.pay, 'cash', '🔴 S4-owner: the recorded tender'); assert.equal(b.ui.state.flow.time, 'schedule');
  b.ui.state.flow.time = 'asap'; b.ui.state.flow.pay = 'online'; b.ui.render(); await settle();   // a flow edited behind the lock
  await b.click('#cta'); await settle();
  assert.deepEqual([b.srv.of('createOrder').length, b.srv.of('chargeOnlineOrder').length], [1, 0], '🔴 S4-owner: the recorded CASH body goes to createOrder, never to the card endpoint');
  assert.deepEqual(J(b.srv.of('createOrder')[0].body), J(sent0), 'the exact recorded bytes'); assert.equal(sent0.order_id, rec.order_id);
});
test('Codex G7 r1 #1 (sign-out → guest): the guest gets a clean card-only flow and a LOCAL refusal — no network, the record untouched; the owner signing in again restores the lock', async () => {
  const b = bootS4({ config: GUEST, script: { createOrder: ['network', S4_REPLAY_OK], ...CODE_OK } }); await retainCash(b);
  const before = b.storage.getItem(S4_PLACE_KEY), calls0 = b.srv.calls ? b.srv.calls.length : null;
  b.ui.setMember(null); await settle();
  assert.equal(b.ui.state.flow.pay, 'online', '🔴 S4-owner: a guest is card-only internally too (never cash-locked)');
  assert.notEqual(b.ui.state.flow.time, 'schedule'); assert.notEqual(cta(b), 'Reintentar', '🔴 S4-owner: no lock for a non-owner');
  if (b.q('#f-email')) await b.type('#f-email', 'otra@correo.test');
  await b.click('#cta'); await settle();
  const sub = b.q('[data-act="tip-place"]'); if (sub) { await b.click('[data-act="tipc"][data-val="0"]'); await tipPlace(b); await settle(); }
  assert.equal(heldSheet(b), 'Hay un pedido de otra cuenta confirmándose en este teléfono', '🔴 S4-held: the local refusal');
  assert.equal(b.text('#layer .errsheet p'), 'Entrá con esa cuenta o esperá unos minutos.', '🔴 HELDCOPY-legacy: a scheduled (non-SDK) hold keeps today\'s copy byte-identical (owner 11-13)');
  assert.deepEqual(b.qa('#layer .errsheet [data-act]').map((x) => [x.dataset.act, b.text(x)]), [['lclose', 'Entendido']], '🔴 S4-held: ONE action, «Entendido» — no retry');
  assert.deepEqual([b.srv.of('requestCheckoutCode').length, b.srv.of('createOrder').length, b.srv.of('chargeOnlineOrder').length], [0, 1, 0], '🔴 S4-held: no network call');
  assert.equal(b.storage.getItem(S4_PLACE_KEY), before, '🔴 S4-held: the record untouched');
  await b.click('#layer [data-act="lclose"]');
  b.ui.setMember(S4_MEMBER); await settle();
  assert.equal(cta(b), 'Reintentar', '🔴 S4-owner: the owner signing in again restores the lock'); assert.equal(b.ui.state.flow.pay, 'cash');
  if (calls0 !== null) assert.ok(b.srv.calls.length >= calls0);
});
test('Codex G7 r1 #1 (member B): another member gets a clean flow and the local refusal; once A\'s record EXPIRES, B places normally on a NEW identity', async () => {
  const b = bootS4({ script: { createOrder: ['network', { status: 200, json: { ok: true, order_id: 'x', tracking_token: 't' } }] } }); const rec = await retainCash(b);
  const before = b.storage.getItem(S4_PLACE_KEY);
  b.ui.setMember({ uid: 'u2', name: 'Bea', phone: '99991111', email: 'bea@b.co', idToken: 'tok2' }); await settle();
  assert.notEqual(cta(b), 'Reintentar', '🔴 S4-owner: no lock for member B');
  await b.click('[data-act="time"][data-val="asap"]').catch(() => {}); await settle();
  await b.click('#cta'); await settle();
  const sub = b.q('[data-act="tip-place"]'); if (sub) { await b.click('[data-act="tipc"][data-val="0"]'); await tipPlace(b); await settle(); }
  if (b.q('#layer [data-act="placing-go"]')) await b.click('#layer [data-act="placing-go"]');
  assert.equal(heldSheet(b), 'Hay un pedido de otra cuenta confirmándose en este teléfono', '🔴 S4-held: member B is refused locally');
  assert.equal(b.text('#layer .errsheet p'), 'Entrá con esa cuenta o esperá unos minutos.', '🔴 HELDCOPY-legacy: member B, today\'s copy byte-identical');
  assert.equal(b.srv.of('createOrder').length, 1, '🔴 S4-held: no network call'); assert.equal(b.storage.getItem(S4_PLACE_KEY), before, 'the record untouched');
  await b.click('#layer [data-act="lclose"]');
  b.storage.setItem(S4_PLACE_KEY, JSON.stringify({ ...JSON.parse(before), expires_at: 1 }));   // A's record expires
  await b.click('#cta'); await settle();
  if (b.q('[data-act="tip-place"]')) { await b.click('[data-act="tipc"][data-val="0"]'); await tipPlace(b); await settle(); }
  if (b.q('#layer [data-act="placing-go"]')) await b.click('#layer [data-act="placing-go"]');
  const s = b.srv.of('createOrder');
  assert.equal(s.length, 2, '🔴 S4-expiry: B places once A\'s record expired'); assert.notEqual(s[1].body.order_id, rec.order_id, '🔴 S4-expiry: B\'s own identity');
});
// Codex G7 r3 (P2, regression of the r2 ASAP ownership): an owned ASAP retained send has NO slot — lockedSlot() is null for it (ONE
// null-safe predicate, hasSlotLock), so the checkout never draws a slot lock («NaN:NaN») nor a dead «Reintentar»; the tender stays locked
test('Codex G7 r3: an unresolved ASAP cash send, its error closed — back on the checkout no «NaN», no slot lock, the retry SENDS; the owner\'s tender stays fixed', async () => {
  const b = bootS4({ script: { createOrder: ['network', { status: 200, json: { ok: true, order_id: 'x', tracking_token: 't' } }] } });
  await toCheckout(b); await schedFill(b);
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.srv.of('createOrder').length, 1, 'premise: the ASAP cash send went out (and was lost)');
  await b.click('#layer [data-act="lclose"]'); await settle();
  if (b.ui.state.screen === 'tip') { await b.click('[data-act="back"]'); await settle(); }   // back to the checkout (the Codex repro; r7: cash already sends from it)
  assert.equal(b.ui.state.screen, 'checkout', 'premise: on the checkout');
  assert.ok(!/NaN/.test(b.text('#flow') || ''), '🔴 R3-asap: no «NaN» slot text for an ASAP send');
  assert.notEqual(b.ui.state.flow.time, 'schedule', '🔴 R3-asap: an ASAP send never turns into a slot lock');
  const pay = b.q('[data-act="showpay"]') || b.q('[data-act="pay"][data-val="online"]');
  assert.ok(pay && pay.disabled, '🔴 R3-asap: the owner\'s tender stays fixed');
  await b.click('#cta'); await settle();
  if (b.q('[data-act="tip-place"]')) { await b.click('[data-act="tipc"][data-val="0"]'); await tipPlace(b); }
  if (b.q('#layer [data-act="placing-go"]')) await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.srv.of('createOrder').length, 2, '🔴 R3-asap: the retry SENDS');
  assert.deepEqual(b.srv.of('createOrder')[1].body, b.srv.of('createOrder')[0].body, 'the exact recorded bytes');
});

// PLAN-capp-store-promo-feeinfo / Codex promo r1 #1 — the MODULE's own rule, for ANY host of CappUI (not only the shell, whose getter is
// already the admitted one): a host saying «member» with no admitted identity (opts.member / setMember) claims nothing
test('store promo (CappUI host): a raw «member» authState with nothing admitted ⇒ no «Envío gratis», the pill reserved; an admitted member WITHOUT a token ⇒ none; WITH a token ⇒ «Envío gratis»', () => {
  const cfg = { feeFromCents: 4500, zoneKm: 7, promoFree: true };
  const raw = boot('x_pizza', { config: cfg, mount: { authState: () => 'member' } });
  assert.equal(raw.q('.info .facts .free'), null, `🔴 store promo (host): «Envío gratis» from an unadmitted session: ${raw.text('.info .facts')}`);
  assert.equal(raw.q('.info .pill.deal').getAttribute('aria-hidden'), 'true', 'not admitted ⇒ reserved');
  const noTok = boot('x_pizza', { config: cfg, mount: { CappApi: require('./capp-api.js'), authState: () => 'member', member: { uid: 'u_1', name: 'Ana', phone: '99990000', email: '', idToken: null } } });
  assert.equal(noTok.q('.info .facts .free'), null, '🔴 store promo (host): an admitted member WITHOUT a usable token claims nothing (Codex promo r2 P2-A)');
  const adm = boot('x_pizza', { config: cfg, mount: { CappApi: require('./capp-api.js'), authState: () => 'member', member: { uid: 'u_1', name: 'Ana', phone: '99990000', email: '', idToken: `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'u_1', exp: Math.floor((NOON().getTime() + 3600e3) / 1000) })).toString('base64url')}.sig` } } });   // a JWT (the real writer's shape): one hour past the mount clock (NOON)
  assert.ok(adm.q('.info .facts .free'), '🔴 store promo (host): the admitted member\'s «Envío gratis»'); assert.equal(adm.q('.info .pill.deal'), null);
});

// Codex promo r4 #3 — ONE CLOCK: CappUI hands the transport ITS OWN clock (the one the promo claim reads); an apiOpts.now that disagrees is
// overridden, so the claim and the header can never be judged at two different times
test('store promo r4 ONE CLOCK: the transport reads the UI\'s clock — an apiOpts.now skewed 120 s is overridden (one source)', async () => {
  let seen = null; const spy = { ...CA, createApi: (o) => { seen = o; return CA.createApi(o); } };
  const uiNow = () => new Date(NOON().getTime() + 120e3);   // the UI clock; bootCo's apiOpts.now stays at NOON (a second, skewed clock)
  const b = bootCo({ mountOpts: { CappApi: spy, now: uiNow } });
  await toCheckout(b);
  assert.ok(seen && typeof seen.now === 'function', 'premise: the transport was created');
  assert.equal(seen.now(), uiNow().getTime(), '🔴 promo r4: the transport reads a SECOND clock (apiOpts.now), not the UI\'s');
});

// Codex VP r5 #1: the cart core takes the store's RESOLVED deps (never globals) — an injected serializer that rejects the text cap keeps
// the base behaviour (nothing added), and the core loads under CommonJS with no browser globals
test('cart core (advisor 11-02): the store\'s INJECTED deps reach its cart path — a serializer that rejects the text cap ⇒ «+» adds nothing (the base); the core runs under CommonJS', () => {
  const tooLongSer = { serialize: () => { const e = new Error('too long'); e.code = 'cart_text_too_long'; throw e; } };
  const { ui, click, q } = boot('x_pizza', { mount: { CappSerialize: tooLongSer } });
  const btn = q('[data-act="inc"]'); assert.ok(btn, 'premise: a «+»');
  click(btn);
  assert.equal(ui.cart.count(), 0, '🔴 VP-deps: the injected serializer rejected ⇒ nothing added (base count 0)');
  const CJS = require('./capp-ui.js'), menu = require('./capp-menu.js').adaptMenu(PROV.x_pizza.envelope), d = menu.dishes.find((x) => !x.launcher && !x.variantOf);
  const core = CJS.createCartCore({ menu, cfg: {}, api: () => null, mods: () => false });
  assert.equal(core.mutate((c) => c.inc(d.key), true).ok, true, '🔴 VP-deps: the core works under CommonJS (no CappCart global)');
  const rej = CJS.createCartCore({ menu, cfg: {}, api: () => null, mods: () => false, CappSerialize: tooLongSer });
  assert.deepEqual([rej.mutate((c) => c.inc(d.key), true), rej.cart.count()], [{ ok: false, tooLong: true }, 0], '🔴 VP-deps: an injected serializer is the one used');
});


// ── S2-checkout — the capp-ui wiring (MOCKUP-capp-S2-sdk-checkout v7, owner 11-08; advisor design A–D + rulings 1–5, 11-08). Dark unless
// config.sdkCheckout (the shell sets it only for the INSTALLED app with runtime.sdkPay). Bodies from the strict fake.
const SDKF = await import('./test/fake-sdk-checkout.mjs');
const SDK_JWT_OF = (uid) => `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: uid, exp: Math.floor((NOON().getTime() + 3600e3) / 1000) })).toString('base64url')}.sig`;   // a Firebase ID token names its own user (Codex #193's sink reads it)
const SDK_JWT = SDK_JWT_OF('u1');
const SDK_MEMBER = () => ({ uid: 'u1', name: 'Ana Pérez', phone: '96123344', email: 'ana@x.com', idToken: SDK_JWT, lastPay: 'online' });
const SDK_CARDS = (cards) => ({ status: 200, json: SDKF.listCards(cards || [{ card_id: 'CV4242000000000000AB', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2028, expired: false }]) });
const SDK_AVAIL = (a = true) => ({ status: 200, json: SDKF.sdkPayStatus(a, a ? 0 : 120) });
const SDK_R = (outcome, f) => ({ status: 200, json: SDKF.placeResp(outcome, f) });
// the attempt the device's record holds (a status fixture answers about THAT attempt, as the server does)
const recAtt = (storage) => { const r = JSON.parse(storage.getItem('capp:rid_a:pending_place') || 'null'); return r && r.attempt_id; };
const loadSdkMods = (w) => { for (const f of ['capp-pay-card.js', 'capp-pay-checkout.js']) w.eval(readFileSync(join(HERE, f), 'utf8')); };
function bootSdk({ script = {}, member = SDK_MEMBER(), config = {}, mountOpts = {}, storage } = {}) {
  // an LCG: the default test bytes repeat every 32 — an 8-byte order id + a 24-byte attempt id would mint the same id again
  let x = 7; const rng = (k) => Uint8Array.from({ length: k }, () => { x = (x * 1103515245 + 12345) >>> 0; return (x >>> 16) & 255; });
  return bootCo({ rng, member, storage, config: { sdkCheckout: true, sentKey: 'capp:x_pizza:sent_order', ...config }, pre: loadSdkMods, mountOpts, script: { listCards: [SDK_CARDS()], sdkPayStatus: [SDK_AVAIL()], ...script } });
}
// a member's delivery checkout, filled, on «Entrega & Pago» with the card list read
async function sdkCheckout(b) { await toCheckout(b); await settle(); await b.type('#f-details', 'Portón negro'); await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]'); await settle(); }
async function sdkPlace(b) { await ctaPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle(); }

test('S2-checkout dark: without config.sdkCheckout the checkout is today\'s — the «Pago» section, no pay-bar row, no SDK call', async () => {
  const b = bootCo({ member: SDK_MEMBER(), pre: loadSdkMods, script: { listCards: [SDK_CARDS()], sdkPayStatus: [SDK_AVAIL()] } });
  await sdkCheckout(b);
  assert.ok(b.q('section[aria-label="Pago"]'), 'premise: today\'s «Pago» section');
  assert.equal(b.q('.paybar.pay'), null, '🔴 SDKUI-dark: no v7 pay bar');
  assert.equal(b.srv.of('listCards').length + b.srv.of('sdkPayStatus').length, 0, '🔴 SDKUI-dark: no SDK read');
});

test('S2-checkout 1: the member\'s saved card preselected — the v7 payment row above the primary, the charge line; no «Pago» section; the TIP footer carries the same row (advisor ruling 3)', async () => {
  const b = bootSdk(); await sdkCheckout(b);
  assert.equal(b.q('section[aria-label="Pago"]'), null, '🔴 SDKUI-1: the «Pago» section is gone (v7)');
  assert.equal(b.text('.paybar.pay .urow.payrow .t b'), 'Visa ···· 4242', '🔴 SDKUI-1: the saved card preselected (the first non-expired)');
  assert.match(b.text('.paybar.pay .payline span') || '', /^Total L [\d,]+ · Se cobra al recibir tu pedido\.$/, '🔴 SDKUI-1: the charge line');
  assert.ok(b.q('.paybar.pay #cta'), 'the primary in the same bar');
  await b.click('#cta');
  assert.ok(b.q('.tipfoot .urow.payrow') && b.text('.tipfoot .urow.payrow .t b') === 'Visa ···· 4242', '🔴 SDKUI-1: the tip step\'s footer carries the payment row');
});

test('S2-checkout 1 (v7 «the member\'s last card is preselected»): a member whose last method this device does not know — the listed card IS the tender: the primary continues, never a disabled «Elegí cómo pagar» beside the card', async () => {
  const { lastPay, ...noLast } = SDK_MEMBER();
  assert.equal(lastPay, 'online', 'premise: the stock member carries lastPay');
  const b = bootSdk({ member: noLast }); await sdkCheckout(b);
  assert.equal(b.text('.paybar.pay .urow.payrow .t b'), 'Visa ···· 4242', 'premise: the listed card in the row');
  assert.equal(b.text('#cta'), 'Continuar', '🔴 SDKUI-1b: the listed card is the tender — the primary continues to the tip step');
  assert.equal(b.q('#cta').disabled, false, '🔴 SDKUI-1b: the primary is enabled');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
  const p = b.srv.of('placeSdkOrder')[0];
  assert.deepEqual(p && p.body && p.body.card, { kind: 'saved', card_id: 'CV4242000000000000AB' }, '🔴 SDKUI-1b: placed with the preselected card');
  const c = bootSdk({ member: { ...noLast, lastPay: 'cash' } }); await sdkCheckout(c);
  assert.equal(c.text('.paybar.pay .urow.payrow .t b'), 'Efectivo al entregar', '🔴 SDKUI-1b: a known last method (cash) still wins — v6 preselects the LAST method');
});

test('S2-checkout identity (Codex r1 P1): the cards belong to the member who listed them — A\'s held listCards, then setMember(B), then A\'s answer: dropped; B\'s own card is the tender; never A\'s card under B\'s token', async () => {
  const { lastPay, ...A } = SDK_MEMBER();
  const jwtB = `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'u2', exp: Math.floor((NOON().getTime() + 3600e3) / 1000) })).toString('base64url')}.sig`;
  const B = { uid: 'u2', name: 'Beto Ruiz', phone: '96554433', email: 'beto@x.com', idToken: jwtB };
  let releaseA; const heldA = new Promise((r) => { releaseA = r; });
  const listA = async () => { await heldA; return SDK_CARDS([{ card_id: 'c_a', brand: 'visa', last4: '1111', exp_month: 12, exp_year: 2028, expired: false }]); };
  const listB = SDK_CARDS([{ card_id: 'c_b', brand: 'mastercard', last4: '2222', exp_month: 12, exp_year: 2028, expired: false }]);
  const b = bootSdk({ member: A, script: { listCards: [listA, listB] } }); await sdkCheckout(b);
  assert.equal(b.srv.of('listCards').length, 1, 'premise: A\'s list is in flight');
  b.ui.setMember(B); await settle();
  releaseA(); await settle(); await settle();
  assert.ok(b.srv.of('listCards').length >= 2, '🔴 SDKUI-ID: the new identity\'s cards are listed again');
  assert.ok(!/1111/.test(b.text('.paybar.pay') || ''), '🔴 SDKUI-ID: A\'s late answer never lands under B (no «···· 1111»)');
  assert.equal(b.text('.paybar.pay .urow.payrow .t b'), 'Mastercard ···· 2222', '🔴 SDKUI-ID: B\'s own card is the row');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
  const p = b.srv.of('placeSdkOrder')[0];
  assert.deepEqual(p && p.body && p.body.card, { kind: 'saved', card_id: 'c_b' }, '🔴 SDKUI-ID: placed with B\'s card — never A\'s card id under B\'s token');
});

test('S2-checkout A3 (contract r3b): placeSdkOrder 409 saved_card_unavailable ⇒ the attempt released on the record, the refused card unselected, the list read again, the chooser open — nothing re-sent; an explicit choice then places with a NEW attempt (Codex r2: nothing retained blocks recovery)', async () => {
  const placedR = (body) => SDK_R('placed', { order_id: body.order_id, tracking_token: 'tok_abcdefgh12', card: { brand: 'mastercard', last4: '2222' } });
  const b = bootSdk({ script: { placeSdkOrder: [SDKF.savedCardUnavailable(), placedR], listCards: [SDK_CARDS(), SDK_CARDS([{ card_id: 'CN2222000000000000AB', brand: 'mastercard', last4: '2222', exp_month: 12, exp_year: 2028, expired: false }])] } });
  await sdkCheckout(b); await sdkPlace(b);
  assert.equal(b.srv.of('placeSdkOrder').length, 1, 'premise: one placement sent');
  const first = b.srv.of('placeSdkOrder')[0].body;
  const rec = placeRec(b.storage);
  assert.ok(rec && rec.order_id === first.order_id && rec.attempt_id === first.attempt_id, 'premise: the record holds the refused attempt');
  assert.equal(rec.attempt_state, 'none', '🔴 SDKUI-A3: the refused attempt is released on the device record (attempt_state «none»)');
  assert.equal(rec.unresolved, false, '🔴 SDKUI-A3: nothing left unresolved (the refusal was before any claim)');
  assert.equal(b.srv.of('listCards').length, 2, '🔴 SDKUI-A3: the saved cards read again');
  assert.ok(b.q('#layer .sheet[aria-label="Elegí cómo pagar"]'), '🔴 SDKUI-A3: the chooser open');
  assert.ok(!/4242/.test(b.text('#layer') || ''), '🔴 SDKUI-A3: the refused card is gone from the chooser');
  const pressed = b.qa('#layer [data-act="paypick"][aria-pressed="true"]').map((e) => e.dataset.card);
  assert.deepEqual(pressed, ['CN2222000000000000AB'], `🔴 SDKUI-A3: the refused card is no longer the selection — the refreshed list's own (${JSON.stringify(pressed)})`);
  assert.equal(b.srv.of('placeSdkOrder').length, 1, '🔴 SDKUI-A3: nothing re-sent on its own');
  await b.click('#layer [data-act="paypick"][data-card="CN2222000000000000AB"]'); await settle();
  await sdkPlace(b);
  const second = b.srv.of('placeSdkOrder')[1];
  assert.ok(second, '🔴 SDKUI-A3: an explicit choice places again — no retained attempt blocks recovery');
  assert.deepEqual(second.body.card, { kind: 'saved', card_id: 'CN2222000000000000AB' }, '🔴 SDKUI-A3: with the chosen card');
  assert.notEqual(second.body.attempt_id, first.attempt_id, '🔴 SDKUI-A3: a NEW attempt (the refused one was released)');
});

test('S2-checkout 1 before the quote (advisor ruling 11-09): «Se cobra al recibir tu pedido. Más información» without an amount until the quote, then «Total L X · » in place — the bar never shows «L 0» / «NaN»', async () => {
  let release; const held = new Promise((r) => { release = r; });   // the quote answers only when the test releases it
  const b = bootSdk({ script: { quoteOrder: [async (body, url) => { await held; return QUOTE(body, url); }] } }); await sdkCheckout(b);
  assert.equal(b.text('.paybar.pay .urow.payrow .t b'), 'Visa ···· 4242', 'premise: the card row is drawn');
  assert.ok(b.srv.of('quoteOrder').length >= 1, 'premise: the quote is in flight');
  assert.equal(b.text('.paybar.pay .payline span'), 'Se cobra al recibir tu pedido.', '🔴 SDKUI-PQ: no quote yet ⇒ the line without an amount');
  assert.ok(!/L 0\b|NaN/.test(b.text('.paybar.pay') || ''), '🔴 SDKUI-PQ: never «L 0» / «NaN» before the quote');
  release(); await settle(); await settle();
  assert.match(b.text('.paybar.pay .payline span') || '', /^Total L [1-9][\d,]* · Se cobra al recibir tu pedido\.$/, '🔴 SDKUI-PQ: the quote prefixes the amount in place');
});

test('S2-checkout 2: the row opens «Elegí cómo pagar»; picking «Efectivo al entregar» makes the order cash (the row says so)', async () => {
  const b = bootSdk(); await sdkCheckout(b);
  await b.click('.paybar.pay [data-act="paysheet"]');
  assert.equal(b.text('#layer .sheet .topbar h2'), 'Elegí cómo pagar', '🔴 SDKUI-2: the chooser');
  assert.ok(b.q('#layer [data-act="paypick"][data-card="CV4242000000000000AB"][aria-pressed="true"]'), 'the selected card checked');
  await b.click('#layer [data-act="paypick"][data-card="cash"]');
  assert.equal(b.q('#layer .sheet'), null, 'the sheet closes');
  assert.deepEqual([b.ui.state.flow.pay, b.text('.paybar.pay .urow.payrow .t b')], ['cash', 'Efectivo al entregar'], '🔴 SDKUI-2: cash chosen');
});

test('S2-checkout 3 (advisor ruling 5): «Agregar tarjeta» without the native field host draws NO card inputs in the webview', async () => {
  const b = bootSdk(); await sdkCheckout(b);
  await b.click('.paybar.pay [data-act="paysheet"]'); await b.click('#layer [data-act="addcard"]');
  assert.equal(b.text('.flow.px .flowtitle'), 'Agregar tarjeta', 'premise: the form');
  assert.equal(b.qa('input[autocomplete^="cc-"], #c-num, #c-cvv').length, 0, '🔴 SDKUI-3: no raw DOM card input without the host');
  assert.ok(b.q('[data-act="addcard-save"][disabled]'), '«Guardar tarjeta» stays disabled');
});

test('S2-checkout 4 → 8: «Hacer pedido» keeps the 2-s window, then the processing sheet over the checkout; placeSdkOrder with the saved card; placed ⇒ the order, with its card', async () => {
  const b = bootSdk({ script: { placeSdkOrder: [(body) => SDK_R('placed', { order_id: body.order_id, tracking_token: 'tok_abcdefgh12', card: { brand: 'visa', last4: '4242' } })] } });
  await sdkCheckout(b);
  await ctaPlace(b);
  assert.ok(b.q('#layer [data-act="placing-go"]'), '🔴 SDKUI-4: the 2-s «Realizando pedido…» window first (advisor ruling 2)');
  assert.equal(b.srv.of('placeSdkOrder').length, 0, 'nothing sent during the window');
  await b.click('#layer [data-act="placing-go"]'); await settle();
  const c = b.srv.of('placeSdkOrder')[0];
  assert.deepEqual(c && c.body.card, { kind: 'saved', card_id: 'CV4242000000000000AB' }, '🔴 SDKUI-4: the saved card by id');
  assert.equal(b.srv.of('chargeOnlineOrder').length, 0, '🔴 SDKUI-4: never the hosted charge');
  b.timers.flush(); await settle();
  const placed = b.events.find(([n]) => n === 'placed');
  assert.ok(placed && placed[1].card && placed[1].card.last4 === '4242', '🔴 SDKUI-8: the placed event carries the card (frame 8)');
});

test('S2-checkout 4: while the bank answers (bank_pending) the processing sheet stays and the STATUS is polled; placed ⇒ the order', async () => {
  const b = bootSdk({ script: { placeSdkOrder: [(body) => SDK_R('bank_pending', { order_id: body.order_id, attempt_id: body.attempt_id })], placeSdkStatus: [(_, url) => SDK_R('placed', { order_id: new URL(url).searchParams.get('order_id'), tracking_token: 'tok_abcdefgh12', card: { brand: 'visa', last4: '4242' } })] } });
  await sdkCheckout(b); await sdkPlace(b);
  assert.equal(b.text('#layer .sheet.proc h2'), 'Procesando tu pago…', '🔴 SDKUI-4: the processing sheet');
  assert.equal(b.srv.of('placeSdkStatus').length, 0, 'premise: not yet polled');
  b.timers.flush(); await settle(); b.timers.flush(); await settle();
  assert.equal(b.srv.of('placeSdkStatus').length >= 1, true, '🔴 SDKUI-4: the status is polled');
  assert.equal(b.srv.of('placeSdkOrder').length, 1, '🔴 SDKUI-4: never a second placement');
  assert.ok(b.events.some(([n]) => n === 'placed'), 'placed');
});

test('S2-checkout 4b: under_review ⇒ the processing sheet with the owner\'s line', async () => {
  const b = bootSdk({ script: { placeSdkOrder: [(body) => SDK_R('under_review', { order_id: body.order_id })] } });
  await sdkCheckout(b); await sdkPlace(b);
  assert.equal(b.text('#layer .sheet.proc .note.review'), 'Estamos confirmando tu pago con el banco. Te avisamos en cuanto esté listo.', '🔴 SDKUI-4b');
});

const sdkDeclined = (more = {}) => bootSdk({ script: { placeSdkOrder: [(body) => SDK_R('declined', { order_id: body.order_id, attempt_id: body.attempt_id, decline: 'retryable', pay_deadline_at: NOON().getTime() + 600e3 })], ...more } });
test('S2-checkout 5: a decline ⇒ the bucket\'s sheet with its two actions; «Probar otra tarjeta» opens the chooser', async () => {
  const b = sdkDeclined(); await sdkCheckout(b); await sdkPlace(b);
  assert.equal(b.text('#layer .errsheet h2'), 'Tu banco no autorizó el pago', '🔴 SDKUI-5: the decline sheet');
  assert.deepEqual(b.qa('#layer .errsheet button').map((x) => x.dataset.act), ['decl-other_card', 'decl-cash'], '🔴 SDKUI-5: its two actions (a member, cash allowed)');
  await b.click('#layer [data-act="decl-other_card"]');
  assert.equal(b.text('#layer .sheet .topbar h2'), 'Elegí cómo pagar', '🔴 SDKUI-5: «Probar otra tarjeta» ⇒ the chooser');
});

test('S2-checkout 5: «Pagar en efectivo» on the decline sheet switches (§5) — cancelSdkPending ⇒ safe ⇒ createOrder as a NEW order with replaces_order_id', async () => {
  const b = sdkDeclined({ cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, true) }], createOrder: [(body) => ({ status: 200, json: { ok: true, order_id: body.order_id, tracking_token: 'tt' } })] });
  await sdkCheckout(b); await sdkPlace(b);
  const old = b.srv.of('placeSdkOrder')[0].body.order_id;
  await b.click('#layer [data-act="decl-cash"]'); await settle(); b.timers.flush(); await settle();
  assert.equal(b.srv.of('cancelSdkPending').length, 1, '🔴 SDKUI-5: the switch asks cancelSdkPending first');
  const co = b.srv.of('createOrder')[0];
  assert.ok(co && co.body.replaces_order_id === old && co.body.order_id !== old, '🔴 SDKUI-5: cash as a NEW order replacing the declined one');
  assert.equal(co.body.payment_method, 'cash', 'cash');
});

test('D4 F3 (UI): the cash order answered 409 previous_payment_unresolved ⇒ the OLD order\'s status; once «expired, safe» the SAME cash order goes — never an error sheet', async () => {
  const b = sdkDeclined({ cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, true) }],
    createOrder: [{ status: 409, json: { error: 'previous_payment_unresolved' } }, (body) => ({ status: 200, json: { ok: true, order_id: body.order_id, tracking_token: 'tt' } })],
    placeSdkStatus: [(_, url) => SDK_R('expired', { order_id: new URL(url).searchParams.get('order_id'), safe_to_switch: true })] });
  await sdkCheckout(b); await sdkPlace(b);
  const old = b.srv.of('placeSdkOrder')[0].body.order_id;
  await b.click('#layer [data-act="decl-cash"]'); await settle(); b.timers.flush(); await settle();
  b.timers.flush(); await settle(); b.timers.flush(); await settle();
  assert.equal(b.q('#layer .errsheet'), null, '🔴 SDKUI-F3: never an error sheet');
  assert.ok(b.srv.of('placeSdkStatus').some((c) => new URL(c.url).searchParams.get('order_id') === old), '🔴 SDKUI-F3: the OLD order\'s status is polled');
  const [c1, c2] = b.srv.of('createOrder').map((x) => x.body);
  assert.ok(c2 && c2.order_id === c1.order_id && c2.replaces_order_id === old, '🔴 SDKUI-F3: once safe, the SAME cash order (replacing the old one) — no second tap');
  assert.ok(b.events.some(([n]) => n === 'placed'), 'placed');
});

test('S2-checkout 5: «Pagar en efectivo» while the old order is not yet safe_to_switch ⇒ the processing sheet + polling; never cash', async () => {
  const b = sdkDeclined({ cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, false) }], placeSdkStatus: ['network'] });
  await sdkCheckout(b); await sdkPlace(b);
  await b.click('#layer [data-act="decl-cash"]'); await settle();
  assert.equal(b.srv.of('createOrder').length, 0, '🔴 SDKUI-5: never cash before safe_to_switch');
  assert.equal(b.text('#layer .sheet.proc h2'), 'Procesando tu pago…', 'the processing sheet while it settles');
});

test('S2-checkout 6 / 7: an expired saved card ⇒ the gate well (add a card / cash); card payment unavailable ⇒ the well (member cash; never for a guest)', async () => {
  const e = bootSdk({ script: { listCards: [SDK_CARDS([{ card_id: 'c_x', brand: 'visa', last4: '4242', exp_month: 10, exp_year: 2026, expired: true }])] } });
  await sdkCheckout(e);
  assert.equal(e.text('.gate b'), 'Tu tarjeta guardada venció', '🔴 SDKUI-6: the well'); assert.ok(e.q('.gate [data-act="addcard"]') && e.q('.gate [data-act="decl-cash"]'));
  const u = bootSdk({ script: { sdkPayStatus: [SDK_AVAIL(false)] } });
  await sdkCheckout(u);
  assert.equal(u.text('.gate b'), 'El pago con tarjeta no está disponible ahora', '🔴 SDKUI-7: the well'); assert.ok(u.q('.gate [data-act="decl-cash"]'), 'a member: cash');
});

test('D4 F5 (UI): a cached «unavailable» for this restaurant shows frame 7 at FIRST paint — before any card entry, with the availability read still in flight', async () => {
  const storage = memStore();
  storage.setItem('capp:rid_a:sdk_pay:u:u1', JSON.stringify({ available: false, retry_after_s: 300, at: NOON().getTime() }));   // C-9a: the member's stamped entry
  const u = bootSdk({ storage, script: { sdkPayStatus: [() => new Promise(() => {})] } });   // the network never answers
  await sdkCheckout(u);
  assert.equal(u.text('.gate b'), 'El pago con tarjeta no está disponible ahora', '🔴 SDKUI-F5: frame 7 from the cache, no awaited call');
  assert.ok(new URL(u.srv.of('sdkPayStatus')[0].url).searchParams.get('restaurant_id'), 'the silent revalidation names the restaurant');
});

// C-9a (BUILD-capp-C9 r3 cell 13): the checkout's FIRST paint reads the entry of the identity now at the device — written by the REAL
// writer (capp-api's sdkPayStatus over the real sdkPayStatusCore) as that member; another identity's entry never seeds it
const { makeHonestDb: c9Db } = require('../xpizza-functions/_honest-rtdb-model.js');
const { sdkPayStatusCore: c9Core } = require('../xpizza-functions/payments/sdk/sdk-pay-flag.js');
// C-9b (rule 29): the seed is the REAL writer as the identity it names — a member's read carries HER Bearer (a member with no readable token is
// the public-fallback case, which would write a denial marker instead), answered by the REAL sdkPayStatus wrapper routed by the headers SENT
async function c9SeedUi(storage, uid, available) {
  const real = realSdkServer({ clock: { t: NOON().getTime() }, members: uid ? { [SDK_JWT_OF(uid)]: uid } : {}, rids: ['rid_a'] });
  await real.db.ref('platform_config/sdk_pay').update({ retry_after_s: 300, restaurants: { rid_a: available } });
  const sent = [], who = uid ? { uid, idToken: SDK_JWT_OF(uid) } : null;   // ONE member object
  const fetch = async (url, init) => { const headers = (init && init.headers) || {}; sent.push(headers); const r = await real.callHandler('sdkPayStatus', 'GET', headers, null, { restaurant_id: new URL(url).searchParams.get('restaurant_id') }); return { status: r.status, ok: true, json: async () => r.json }; };
  const api = require('./capp-api.js').createApi({ config: { restaurantId: 'rid_a', endpoints: { sdkPayStatus: 'https://fn.test/sdkPayStatus' } }, fetch, storage, now: () => NOON().getTime(), member: () => who });
  assert.equal((await api.sdkPayStatus()).available, available, 'premise: the real writer stored it');
  assert.equal(Object.keys(sent[0]).some((h) => /^authorization$/i.test(h)), !!uid, 'premise: a member\'s seed is her authenticated read; a guest\'s carries none');
  const e = JSON.parse(storage.getItem(`capp:rid_a:sdk_pay:${uid ? 'u:' + uid : 'guest'}`)); assert.equal(e.available, available, 'premise: a stamped ANSWER (never a denial marker)');
}
test('C9-13: the first paint reads the STAMPED entry — the member\'s own «unavailable» shows frame 7 with the read in flight; a guest\'s never does', async () => {
  { const storage = memStore(); await c9SeedUi(storage, 'u1', false);
    const u = bootSdk({ storage, script: { sdkPayStatus: [() => new Promise(() => {})] } });
    await sdkCheckout(u);
    assert.equal(u.text('.gate b'), 'El pago con tarjeta no está disponible ahora', '🔴 C9-13: the first paint reads the stamped entry'); }
  { const storage = memStore(); await c9SeedUi(storage, null, false);   // the guest's «false» on the same device: not this member's
    const u = bootSdk({ storage, script: { sdkPayStatus: [() => new Promise(() => {})] } });
    await sdkCheckout(u);
    assert.equal(u.q('.gate'), null, '🔴 C9-13: another identity\'s entry never seeds this member\'s first paint'); }
});

// C-9a (advisor 12-05, the condition on «a superseded read answers null»): null must never mean A's status stays on screen. The in-place
// identity change is ui.setMember — the shell's own call at an admission (a sign-out / switch RESTARTS the app: C9-4 / C9-5); the store's
// sdkIdentity resets the availability and voids A's read (SDK.gen), and A's late answer reaches the UI as null
test('C9-16: A sees its own «unavailable»; the identity changes in place; A\'s superseded read resolves null ⇒ nothing of A\'s status is shown', async () => {
  for (const next of [{ uid: 'u_b', name: 'Bea', phone: '96120000', email: 'bea@x.com', idToken: SDK_JWT_OF('u_b'), lastPay: 'online' }, null]) {
    const storage = memStore(); await c9SeedUi(storage, 'u1', false);
    let openA; const aRead = new Promise((r) => { openA = r; });
    const db = c9Db({ platform_config: { sdk_pay: { available: true, retry_after_s: 300, restaurants: { rid_a: false } } } });
    const realA = async (_body, url) => { await aRead; realA.answered = true; return { status: 200, json: await c9Core(db, new URL(url).searchParams.get('restaurant_id')) }; };   // C-9b: (body, url) — the late answer really arrives
    const u = bootSdk({ storage, script: { sdkPayStatus: [realA, () => new Promise(() => {})] } });   // A's read held; the next identity's never answers
    await sdkCheckout(u);
    assert.equal(u.text('.gate b'), 'El pago con tarjeta no está disponible ahora', 'premise: A sees its own «unavailable» (frame 7)');
    u.ui.setMember(next); await settle();
    openA(); await settle(); await settle();
    assert.equal(realA.answered, true, 'premise (C-9b fix): A\'s late answer was really delivered, not thrown');
    assert.equal(u.q('.gate'), null, `🔴 C9-16: nothing of A's status after the identity change (${next ? 'another member' : 'signed out'}), A's late read included`);
  }
});

// C-9b (BUILD-capp-C9 r3 cell 9, the RENDERED controls): a member whose token can't be read got the public «false» — the REAL writer
// (capp-api's sdkPayStatus over the REAL sdkPayStatus wrapper, routed by the headers it actually sent) stored her DENIAL MARKER. Every
// remount then shows frame 7 at first paint and KEEPS it — whatever the revalidation does — until HER authenticated answer arrives
const C9B_U1_NOTOKEN = () => ({ ...SDK_MEMBER(), idToken: null });
function c9bServer() {
  const clock = { t: NOON().getTime() }; const real = realSdkServer({ clock, members: { [SDK_JWT]: 'u1' }, rids: ['rid_a'] });
  const srv = { real, inflight: 0, answered: 0 };
  // every answer is awaited by the cell (c9bDrain) before it asserts: the real wrapper resolves over several ticks
  // a `scripted` answer: (body, url, headers) — routed by the headers the client SENT
  srv.status = async (_body, url, headers) => { srv.inflight++; try { const r = await real.callHandler('sdkPayStatus', 'GET', headers, null, { restaurant_id: new URL(url).searchParams.get('restaurant_id') }); return { status: r.status, json: r.json }; } finally { srv.inflight--; srv.answered++; } };
  return Object.assign(srv, { restrict: (uids) => real.db.ref('platform_config/sdk_pay').update({ admit_mode: 'restricted', admit_uids: uids }) });
}
async function c9bDrain(srv) { for (let i = 0; i < 200 && srv.inflight > 0; i++) await settle(); assert.equal(srv.inflight, 0, 'premise: every real answer arrived'); await settle(); await settle(); }
async function c9bMarked(storage, srv) {
  const fetch = async (url, init) => { const r = await srv.status(null, url, (init && init.headers) || {}); return { status: r.status, ok: true, json: async () => r.json }; };
  const api = require('./capp-api.js').createApi({ config: { restaurantId: 'rid_a', endpoints: { sdkPayStatus: 'https://fn.test/sdkPayStatus' } }, fetch, storage, now: () => NOON().getTime(), member: () => ({ uid: 'u1', idToken: null }) });
  assert.equal((await api.sdkPayStatus()).held, true, 'premise: the real writer marked her (the public «false», unauthenticated)');
  assert.equal(JSON.parse(storage.getItem('capp:rid_a:sdk_pay:u:u1')).denied, true, 'premise: her entry is the denial marker');
}
const C9B_GATE = 'El pago con tarjeta no está disponible ahora';
const c9bAuth = (b) => b.srv.of('sdkPayStatus').map((c) => Object.keys(c.headers).some((h) => /^authorization$/i.test(h)));
test('C9-9 (UI): a remount after a denied fallback is unavailable at FIRST paint and stays so — the revalidation deferred, failed, another public denial (also past its retry_after_s), a public «true»; only HER authenticated success lifts it', async () => {
  const srv = c9bServer(); await srv.restrict(['u1']);   // she IS the operator: the public answer says nothing about her
  const never = () => new Promise(() => {});
  for (const [label, script, advance] of [
    ['(a) the revalidation deferred', [never], 0],
    ['(b) the revalidation failed (network)', ['network'], 0],
    ['(c) another public denial', [srv.status], 0],
    ['(e) a public denial whose retry_after_s passes, then the revalidation deferred', [srv.status, never], 121e3],
    ['(e) a public denial whose retry_after_s passes, then the revalidation failed', [srv.status, 'network'], 121e3],
  ]) {
    const storage = memStore(); await c9bMarked(storage, srv); let t = NOON().getTime();
    const u = bootSdk({ storage, member: C9B_U1_NOTOKEN(), mountOpts: { now: () => new Date(t) }, script: { sdkPayStatus: script } });
    const a0 = srv.answered; await sdkCheckout(u); await c9bDrain(srv);
    if (script[0] === srv.status) assert.equal(srv.answered - a0, 1, `premise ${label}: the public denial was answered`);
    assert.equal(u.text('.gate b'), C9B_GATE, `🔴 C9-9b: a remount after a denied fallback is unavailable at first paint ${label}`);
    if (advance) { t += advance; u.timers.flush(); await settle(); u.timers.flush(); await settle(); await c9bDrain(srv); }
    assert.equal(u.text('.gate b'), C9B_GATE, `🔴 C9-9d: a marked member never decays to usable after retry_after ${label}`);
    assert.ok(c9bAuth(u).every((x) => x === false), `${label}: every read went out with no Authorization`);
    assert.equal(JSON.parse(storage.getItem('capp:rid_a:sdk_pay:u:u1')).denied, true, `🔴 C9-9c: only an authenticated success clears the marker ${label}`);
  }
  { // (f) a public «true» while she is marked
    const open = c9bServer(); const storage = memStore(); await c9bMarked(storage, srv);
    const u = bootSdk({ storage, member: C9B_U1_NOTOKEN(), script: { sdkPayStatus: [open.status] } });
    await sdkCheckout(u); await c9bDrain(open);
    assert.equal(open.answered, 1, 'premise: the public «true» was answered');
    assert.equal(u.srv.of('sdkPayStatus').length, 1, 'premise: the revalidation ran (public «true»)');
    assert.equal(u.text('.gate b'), C9B_GATE, '🔴 C9-9e: a public yes never reaches a marked member');
    assert.equal(JSON.parse(storage.getItem('capp:rid_a:sdk_pay:u:u1')).denied, true, '🔴 C9-9e: …and never clears her marker');
  }
  { // (d) her authenticated success (her token readable again): the controls follow her answer and the marker is gone
    const storage = memStore(); await c9bMarked(storage, srv);
    const u = bootSdk({ storage, script: { sdkPayStatus: [srv.status] } });
    await sdkCheckout(u); await c9bDrain(srv);
    assert.deepEqual(c9bAuth(u), [true], 'premise: authenticated');
    assert.equal(u.q('.gate'), null, `🔴 C9-9c: her authenticated success lifts frame 7`);
    assert.equal(JSON.parse(storage.getItem('capp:rid_a:sdk_pay:u:u1')).available, true, '🔴 C9-9c: …and replaces the marker');
  }
});

test('Codex r1 P2-6 (UI): a cached «unavailable» does not outlive its retry_after_s — at the expiry the mounted checkout revalidates and leaves frame 7 when the card path is back', async () => {
  const storage = memStore(); let t = NOON().getTime();
  storage.setItem('capp:rid_a:sdk_pay:u:u1', JSON.stringify({ available: false, retry_after_s: 120, at: t }));   // C-9a: the member's stamped entry
  const u = bootSdk({ storage, mountOpts: { now: () => new Date(t) }, script: { sdkPayStatus: ['network', SDK_AVAIL(true)] } });
  await sdkCheckout(u);
  assert.equal(u.text('.gate b'), 'El pago con tarjeta no está disponible ahora', 'premise: frame 7 from the cache (the read failed)');
  const n0 = u.srv.of('sdkPayStatus').length;
  t += 121e3; u.timers.flush(); await settle(); u.timers.flush(); await settle();
  assert.ok(u.srv.of('sdkPayStatus').length > n0, '🔴 SDKUI-P2-6: the availability is read again at the expiry');
  assert.equal(u.q('.gate'), null, '🔴 SDKUI-P2-6: frame 7 does not outlive retry_after_s');
});

test('Codex r2 P1 (UI): another account on a device holding an SDK order ⇒ the «otra cuenta» sheet, in the SDK hold\'s own copy (owner 11-13); no status, no cancel, no placement under its credentials', async () => {
  const storage = memStore();
  const b1 = bootSdk({ storage, script: { placeSdkOrder: ['network'], placeSdkStatus: ['network'] } });
  await sdkCheckout(b1); await sdkPlace(b1);
  assert.equal(JSON.parse(storage.getItem('capp:rid_a:pending_place')).owner, 'u1', 'premise: the SDK record is bound to its account');
  const B = { ...SDK_MEMBER(), uid: 'u2', name: 'Beto Díaz', idToken: SDK_JWT_OF('u2') };
  const b2 = bootSdk({ storage, member: B, script: {} });
  await settle(); b2.timers.flush(); await settle();
  assert.equal(b2.text('#layer .errsheet h2'), 'Hay un pago de otra cuenta pendiente en este teléfono', '🔴 HELDCOPY-sdk: the SDK hold\'s title at mount (owner 11-13)');
  assert.equal(b2.text('#layer .errsheet p'), 'Entrá con esa cuenta para terminarlo o cancelarlo.', '🔴 HELDCOPY-sdk: the SDK hold\'s body — never «esperá unos minutos»');
  assert.equal(b2.srv.of('placeSdkStatus').length + b2.srv.of('cancelSdkPending').length + b2.srv.of('placeSdkOrder').length, 0, '🔴 SDKUI-R2-P1: nothing under B\'s credentials');
});

test('HELDCOPY (owner 11-13): B dismisses the sheet and tries to place by card ⇒ the place-time refusal shows the SDK hold\'s copy too; nothing sent', async () => {
  const storage = memStore();
  const b1 = bootSdk({ storage, script: { placeSdkOrder: ['network'], placeSdkStatus: ['network'] } });
  await sdkCheckout(b1); await sdkPlace(b1);
  const B = { ...SDK_MEMBER(), uid: 'u2', name: 'Beto Díaz', idToken: SDK_JWT_OF('u2') };
  const b2 = bootSdk({ storage, member: B, script: {} });
  await settle(); b2.timers.flush(); await settle();
  await b2.click('#layer [data-act="lclose"]'); await settle();
  assert.equal(b2.q('#layer .errsheet'), null, 'premise: the mount sheet dismissed');
  assert.equal(b2.ui.state.screen, 'checkout', 'premise: the refusal left B over «Entrega & Pago»');
  b2.ui.cart.inc(b2.plain.key); b2.ui.render(); await settle();   // B's own cart (A's was frozen with A's order)
  await ctaPlace(b2); await settle();
  assert.equal(b2.text('#layer .errsheet h2'), 'Hay un pago de otra cuenta pendiente en este teléfono', '🔴 HELDCOPY-sdk-place: the place-time refusal\'s title');
  assert.equal(b2.text('#layer .errsheet p'), 'Entrá con esa cuenta para terminarlo o cancelarlo.', '🔴 HELDCOPY-sdk-place: the place-time refusal\'s body');
  assert.equal(b2.srv.of('placeSdkStatus').length + b2.srv.of('cancelSdkPending').length + b2.srv.of('placeSdkOrder').length, 0, 'nothing under B\'s credentials');
});

test('S2-checkout resume (advisor condition): a live SDK attempt on this device ⇒ the status FIRST at mount, the processing sheet — never a new placement', async () => {
  const storage = memStore();
  const b1 = bootSdk({ storage, script: { placeSdkOrder: ['network'], placeSdkStatus: ['network'] } });
  await sdkCheckout(b1); await sdkPlace(b1);
  assert.equal(b1.srv.of('placeSdkOrder').length, 1, 'premise: one placement, unknown');
  const b2 = bootSdk({ storage, script: { placeSdkStatus: [(_, url) => SDK_R('bank_pending', { order_id: new URL(url).searchParams.get('order_id'), attempt_id: recAtt(storage) })] } });
  await settle();
  assert.equal(b2.srv.of('placeSdkStatus').length >= 1, true, '🔴 SDKUI-resume: the status first');
  assert.equal(b2.srv.of('placeSdkOrder').length, 0, '🔴 SDKUI-resume: no placement');
  assert.equal(b2.text('#layer .sheet.proc h2'), 'Procesando tu pago…', '🔴 SDKUI-resume: the processing sheet');
});

test('S2-checkout 4 (advisor 11-08): the pending poll backs off — every 3 s for the first minute (20 polls), then every 10 s; never a second placement', async () => {
  let bRef = null; const pend = (_, url) => SDK_R('bank_pending', { order_id: new URL(url).searchParams.get('order_id'), attempt_id: recAtt(bRef.storage) });
  const b = bRef = bootSdk({ script: { placeSdkOrder: [(body) => SDK_R('bank_pending', { order_id: body.order_id, attempt_id: body.attempt_id })], placeSdkStatus: [pend] } });
  await sdkCheckout(b); await sdkPlace(b);
  const seen = () => [...b.timers.ms.values()].filter((d) => d === 3000 || d === 10000);
  for (let i = 0; i < 24; i++) { b.timers.flush(); await settle(); }
  const d = seen();
  assert.deepEqual(d.slice(0, 20), Array(20).fill(3000), '🔴 SDKUI-poll: 3 s for the first 20 polls');
  assert.ok(d.length > 21 && d.slice(21).every((x) => x === 10000), `🔴 SDKUI-poll: then 10 s (${d.slice(18).join(',')})`);
  assert.equal(b.srv.of('placeSdkOrder').length, 1, 'never a second placement');
});

test('S2-checkout 4: a settled outcome restarts the backoff — after a slow pending attempt is declined, the next attempt polls at 3 s again', async () => {
  let mode = 'pending';
  let att = null;   // the status answers about THE attempt in flight (the server's shape)
  const st = (_, url) => { const id = new URL(url).searchParams.get('order_id'); return mode === 'pending' ? SDK_R('bank_pending', { order_id: id, attempt_id: att }) : SDK_R('declined', { order_id: id, attempt_id: att, decline: 'retryable', pay_deadline_at: NOON().getTime() + 600e3 }); };
  const b = bootSdk({ script: { placeSdkOrder: [(body) => { att = body.attempt_id; return SDK_R('bank_pending', { order_id: body.order_id, attempt_id: att }); }], placeSdkStatus: [st] } });
  await sdkCheckout(b); await sdkPlace(b);
  for (let i = 0; i < 22; i++) { b.timers.flush(); await settle(); }
  mode = 'declined'; b.timers.flush(); await settle();
  assert.equal(b.text('#layer .errsheet h2'), 'Tu banco no autorizó el pago', 'premise: declined after a slow pending');
  mode = 'pending'; b.timers.ms.clear();
  await b.click('#layer [data-act="decl-other_card"]'); await b.click('#layer [data-act="paypick"][data-card="CV4242000000000000AB"]');
  await tipPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
  const d = [...b.timers.ms.values()].filter((x) => x === 3000 || x === 10000);
  assert.equal(d[0], 3000, `🔴 SDKUI-poll: the new attempt polls at 3 s (${d.join(',')})`);
});

// ── Codex HIGH r1 on S2-checkout — the UI reproducers ──
test('Codex r1 P1-4: a reload that finds the attempt PLACED (a fresh mount, no flow) lands on «Pedido recibido» — no crash, the sent order kept at dispatch', async () => {
  const storage = memStore();
  const b1 = bootSdk({ storage, script: { placeSdkOrder: ['network'], placeSdkStatus: ['network'] } });
  await sdkCheckout(b1); await sdkPlace(b1);
  const id = b1.srv.of('placeSdkOrder')[0].body.order_id;
  const errs = []; const b2 = bootSdk({ storage, mountOpts: { onError: (e) => errs.push(e) }, script: { placeSdkStatus: [() => SDK_R('placed', { order_id: id, tracking_token: 'tok_abcdefgh12', card: { brand: 'visa', last4: '4242' } })] } });
  await settle(); b2.timers.flush(); await settle();
  const placed = b2.events.find(([n]) => n === 'placed');
  assert.ok(placed, '🔴 SDKUI-reload: the placed outcome reaches the host');
  assert.ok(placed[1].order && Array.isArray(placed[1].order.lines) && placed[1].order.lines.length > 0, '🔴 SDKUI-reload: the sent order was kept at dispatch (keepSent)');
  assert.equal(placed[1].card && placed[1].card.last4, '4242', 'with its card');
});

// ── D4 F2 (UI): 409 attempt_unknown, the body the REAL placeSdkStatus core answers (status-endpoint.js over the honest RTDB model: an
// SDK order with no attempt and no PSP-call record) — the SAME attempt re-sent after 2 s; a reload (no card inputs) ⇒ the card sheet ──
const REAL_ATTEMPT_UNKNOWN = await (async () => {
  const { makeHonestDb } = require('../xpizza-functions/_honest-rtdb-model.js');
  const { placeSdkStatusCore } = require('../xpizza-functions/payments/sdk/status-endpoint.js');
  const t = NOON().getTime(), oid = 'sdk_261026-120000-ABCDEFGH';
  const db = makeHonestDb({ orders: { [oid]: { payment_flow: 'sdk_auth_v1', status: 'pending_payment', customer_uid: 'u1', restaurant_id: 'rid_a', total_cents: 31500, pay_deadline_at: t + 900e3 } } }, { now: () => t });
  const r = await placeSdkStatusCore({ db, clock: () => t, verifyIdToken: async () => ({ uid: 'u1' }) }, { headers: { authorization: 'Bearer x' }, query: { order_id: oid } });
  assert.equal(r.status, 409, 'premise: the real core answers 409 for an SDK order with no attempt');
  return { status: r.status, json: r.body };
})();
test('D4 F2 (UI): attempt_unknown ⇒ the processing sheet stays; after 2 s the SAME attempt is re-sent; placed ⇒ the order', async () => {
  const b = bootSdk({ script: { placeSdkOrder: ['network', (body) => SDK_R('placed', { order_id: body.order_id, tracking_token: 'tok_abcdefgh12', card: { brand: 'visa', last4: '4242' } })], placeSdkStatus: [REAL_ATTEMPT_UNKNOWN] } });
  await sdkCheckout(b); await sdkPlace(b);
  assert.equal(b.srv.of('placeSdkStatus').length, 1, 'premise: the status was asked');
  assert.equal(b.text('#layer .sheet.proc h2'), 'Procesando tu pago…', '🔴 SDKUI-F2: still processing — never a decline sheet');
  assert.ok([...b.timers.ms.values()].includes(2000), '🔴 SDKUI-F2: the first re-send waits 2 s');
  assert.equal(b.srv.of('placeSdkOrder').length, 1, 'premise: nothing re-sent yet');
  b.timers.flush(); await settle();
  const [a, c] = b.srv.of('placeSdkOrder').map((x) => x.body);
  assert.ok(c && c.order_id === a.order_id && c.attempt_id === a.attempt_id, '🔴 SDKUI-F2: the SAME order and attempt re-sent');
  b.timers.flush(); await settle();
  assert.ok(b.events.some(([n]) => n === 'placed'), '🔴 SDKUI-F2: placed');
});
test('D4 F2 / Q-B (UI): after a reload (no card inputs) attempt_unknown ⇒ the attempt settled, the card chooser open on the SAME order — nothing re-sent', async () => {
  const storage = memStore();
  const b1 = bootSdk({ storage, script: { placeSdkOrder: ['network'], placeSdkStatus: ['network'] } });
  await sdkCheckout(b1); await sdkPlace(b1);
  const id = b1.srv.of('placeSdkOrder')[0].body.order_id;
  const errs = []; const b2 = bootSdk({ storage, mountOpts: { onError: (e) => errs.push(e) }, script: { placeSdkStatus: [REAL_ATTEMPT_UNKNOWN],
    placeSdkOrder: [(body) => SDK_R('placed', { order_id: body.order_id, tracking_token: 'tok_abcdefgh12', card: { brand: 'visa', last4: '4242' } })] } });
  await settle(); b2.timers.flush(); await settle(); b2.timers.flush(); await settle();
  assert.deepEqual(errs, [], 'no crash');
  assert.equal(b2.srv.of('placeSdkOrder').length, 0, '🔴 SDKUI-QB: nothing re-sent without the card');
  const r = JSON.parse(storage.getItem('capp:rid_a:pending_place') || 'null');
  assert.ok(r && r.order_id === id && r.attempt_state === 'none' && r.unresolved === false, '🔴 SDKUI-QB: the attempt settled none, the same order kept');
  assert.ok(b2.q('#layer .paysheet, #layer [data-act="paypick"], #layer [data-act="addcard"]'), '🔴 SDKUI-QB: the card chooser is open');
  // Codex r1 P2-3: the checkout the server order is bound to, restored from the record into the UI (this rig is the direct mount: the cart
  // itself is the hosted shell's snapshot; the same-economics re-placement through the REAL server is capp-api-sdk's «Q-B through the REAL server»)
  const shown = b2.text('.screen');
  assert.ok(['Portón negro', 'Ana Pérez', '+504 9612-3344'].every((x) => shown.includes(x)), `🔴 SDKUI-QB-RESTORE: the recipient and the delivery details restored (${shown.slice(0, 160)})`);
  // (the tip is restored by the same flowFromBody the cash switch pins; the direct mount cannot reach the tip step without the shell's cart)
});

test('Codex r1 P1-3 (UI): «Probar otra tarjeta» → «Efectivo al entregar» → «Hacer pedido» goes through the switch — never createOrder on the SDK order\'s id', async () => {
  const b = bootSdk({ script: { placeSdkOrder: [(body) => SDK_R('declined', { order_id: body.order_id, attempt_id: body.attempt_id, decline: 'retryable', pay_deadline_at: NOON().getTime() + 600e3 })],
    cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, true) }], createOrder: [(body) => ({ status: 200, json: { ok: true, order_id: body.order_id, tracking_token: 'tt' } })] } });
  await sdkCheckout(b); await sdkPlace(b);
  const old = b.srv.of('placeSdkOrder')[0].body.order_id;
  await b.click('#layer [data-act="decl-other_card"]'); await b.click('#layer [data-act="paypick"][data-card="cash"]'); await settle();
  assert.equal(b.ui.state.screen, 'checkout', 'r7: picking cash returns to «Entrega & Pago» (no tip on cash)');
  await b.click('#cta'); await b.click('#layer [data-act="placing-go"]'); await settle();
  assert.equal(b.srv.of('cancelSdkPending').length, 1, '🔴 SDKUI-cash-fence: the switch first');
  const co = b.srv.of('createOrder')[0];
  assert.ok(co && co.body.order_id !== old && co.body.replaces_order_id === old, '🔴 SDKUI-cash-fence: a NEW cash order replacing the SDK one');
});

test('Codex r1 P2-9 (UI): «Pagar en efectivo» not yet safe ⇒ polling; a later «expired, safe» COMPLETES the switch (a NEW cash order with replaces_order_id)', async () => {
  const b = bootSdk({ script: { placeSdkOrder: [(body) => SDK_R('declined', { order_id: body.order_id, attempt_id: body.attempt_id, decline: 'retryable', pay_deadline_at: NOON().getTime() + 600e3 })],
    cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, false) }, { status: 200, json: SDKF.cancelPending(true, true) }], placeSdkStatus: [(_, url) => SDK_R('expired', { order_id: new URL(url).searchParams.get('order_id'), safe_to_switch: true })],
    createOrder: [(body) => ({ status: 200, json: { ok: true, order_id: body.order_id, tracking_token: 'tt' } })] } });
  await sdkCheckout(b); await sdkPlace(b);
  const old = b.srv.of('placeSdkOrder')[0].body.order_id;
  await b.click('#layer [data-act="decl-cash"]'); await settle();
  assert.equal(b.srv.of('createOrder').length, 0, 'premise: not yet safe ⇒ no cash');
  b.timers.flush(); await settle(); b.timers.flush(); await settle();
  const co = b.srv.of('createOrder')[0];
  assert.ok(co && co.body.order_id !== old && co.body.replaces_order_id === old, '🔴 SDKUI-switch-intent: the remembered switch completes');
});

test('Codex r1 P2-10: the native field host reports its STATES (onChange) — «Guardar tarjeta» enables once valid; the save switch shows the real choice', async () => {
  let push = null;
  const host = { input: () => '<span class="nf"></span>', onChange: (cb) => { push = cb; return () => { push = null; }; } };
  const b = bootSdk({ mountOpts: { paySdk: { fieldHost: host, tokenize: async () => ({ ok: false }) } } });
  await sdkCheckout(b);
  await b.click('.paybar.pay [data-act="paysheet"]'); await b.click('#layer [data-act="addcard"]');
  assert.ok(b.q('[data-act="addcard-save"][disabled]'), 'premise: disabled');
  assert.equal(typeof push, 'function', '🔴 SDKUI-host: the form subscribes to the host\'s states');
  push({ number: { state: 'valid', brand: 'visa' }, expiry: { state: 'valid' }, cvv: { state: 'valid' }, name: { state: 'valid' } }); await settle();
  assert.equal(b.q('[data-act="addcard-save"]').disabled, false, '🔴 SDKUI-host: valid states ⇒ «Guardar tarjeta» enabled');
  await b.click('[data-act="savecard"]');
  assert.equal(b.q('[data-act="savecard"]').getAttribute('aria-checked'), 'false', '🔴 SDKUI-host: the switch shows the real save choice');
});

test('Codex r1 P1-5: the page that ships (shell.html) loads the checkout modules — the packager derives the app from that list', () => {
  const src = [...readFileSync(join(HERE, 'shell.html'), 'utf8').matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  for (const f of ['capp-pay-card.js', 'capp-pay-checkout.js', 'capp-pay-sdk.js', 'capp-pay-adjust.js']) assert.ok(src.includes(f), `🔴 SDK-ship: shell.html loads ${f}`);
  assert.ok(src.indexOf('capp-pay-card.js') < src.indexOf('capp-pay-checkout.js'), 'the card logic before the markup that reads it');
});

// ── Codex narrow r2 — the UI ──
test('Codex r2 P2: «Probar otra tarjeta» → cash → «Hacer pedido» with the switch NOT yet safe ⇒ the SDK handler (processing + polling); a later «expired, safe» places the NEW cash order', async () => {
  const b = bootSdk({ script: { placeSdkOrder: [(body) => SDK_R('declined', { order_id: body.order_id, attempt_id: body.attempt_id, decline: 'retryable', pay_deadline_at: NOON().getTime() + 600e3 })],
    cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, false) }, { status: 200, json: SDKF.cancelPending(true, true) }], placeSdkStatus: [(_, url) => SDK_R('expired', { order_id: new URL(url).searchParams.get('order_id'), safe_to_switch: true })],
    createOrder: [(body) => ({ status: 200, json: { ok: true, order_id: body.order_id, tracking_token: 'tt' } })] } });
  await sdkCheckout(b); await sdkPlace(b);
  const old = b.srv.of('placeSdkOrder')[0].body.order_id;
  await b.click('#layer [data-act="decl-other_card"]'); await b.click('#layer [data-act="paypick"][data-card="cash"]'); await settle();
  await b.click('#cta'); await b.click('#layer [data-act="placing-go"]'); await settle();   // r7: cash places from «Entrega & Pago»
  assert.equal(b.text('#layer .sheet.proc h2'), 'Procesando tu pago…', '🔴 SDKUI-route: the SDK outcome is handled (the processing sheet)');
  b.timers.flush(); await settle(); b.timers.flush(); await settle();
  assert.ok(b.srv.of('cancelSdkPending').length >= 2, '🔴 SDKUI-route: the pending switch is re-resolved (its idempotent cancel re-sent — Codex r4)');
  const co = b.srv.of('createOrder')[0];
  assert.ok(co && co.body.order_id !== old && co.body.replaces_order_id === old, '🔴 SDKUI-route: the switch completes — a NEW cash order');
});

test('Codex r2 P2: a reload DURING a pending cash switch restores the checkout\'s inputs — the completed switch places the NEW cash order (pin, details, tip intact)', async () => {
  const storage = memStore(), HOST = HOSTED_KEYS;   // the shell's per-store keys (the cart persists)
  const b1 = bootSdk({ storage, config: HOST, script: { placeSdkOrder: [(body) => SDK_R('declined', { order_id: body.order_id, attempt_id: body.attempt_id, decline: 'retryable', pay_deadline_at: NOON().getTime() + 600e3 })],
    cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, false) }], placeSdkStatus: ['network'] } });
  // a REAL tap adds the dish (the store's persisting write — cart.inc() alone never persists, a test shortcut a reload would expose)
  await b1.click(`.qty-add-btn[data-id="${b1.plain.key}"]`); b1.ui.render(); await b1.click('#cart-bar'); await b1.click('[data-act="checkout"]'); await settle();
  await b1.type('#f-details', 'Portón negro'); await b1.click('[data-act="pin"]'); await b1.click('[data-act="pin-done"]'); await settle();
  await sdkPlace(b1);
  assert.ok(storage.getItem(HOSTED_KEYS.cartKey), 'premise: the placement froze the cart snapshot (hosted)');
  const old = b1.srv.of('placeSdkOrder')[0].body.order_id;
  await b1.click('#layer [data-act="decl-cash"]'); await settle();
  const b2 = bootSdk({ storage, config: HOST, script: { cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, true) }], placeSdkStatus: [(_, url) => SDK_R('expired', { order_id: new URL(url).searchParams.get('order_id'), safe_to_switch: true })], createOrder: [(body) => ({ status: 200, json: { ok: true, order_id: body.order_id, tracking_token: 'tt' } })] } });
  b2.ui.restore(JSON.parse(storage.getItem(HOSTED_KEYS.cartKey)));   // what the shell does on a reload: the persisted cart into the mounted store
  await settle(); b2.timers.flush(); await settle(); b2.timers.flush(); await settle();
  const co = b2.srv.of('createOrder')[0];
  assert.ok(co, '🔴 SDKUI-reload-switch: the completed switch places the cash order');
  assert.ok(co.body.replaces_order_id === old && co.body.order_id !== old && co.body.payment_method === 'cash', '🔴 SDKUI-reload-switch: a NEW cash order replacing the SDK one');
  assert.ok(Number.isFinite(co.body.lat) && Number.isFinite(co.body.lng), 'the restored inputs (the pin) rode along');
});

test('Codex r3 P2-4 repro (advisor r3 C): a member\'s cash switch completed after a reload places the stored recipient and notes — never the fresh member defaults', async () => {
  const storage = memStore(), HOST = HOSTED_KEYS;
  const b1 = bootSdk({ storage, config: HOST, script: { placeSdkOrder: [(body) => SDK_R('declined', { order_id: body.order_id, attempt_id: body.attempt_id, decline: 'retryable', pay_deadline_at: NOON().getTime() + 600e3 })],
    cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, false) }], placeSdkStatus: ['network'] } });
  // owner 11-16: pickup is card only (no cash switch) — the cash switch is exercised on a DELIVERY (same restore path)
  await sdkCheckout(b1); await b1.click('[data-act="editwho"]'); await b1.type('#f-name', 'Otra persona');
  await b1.click('[data-act="more"]'); await b1.type('#f-notes', 'Sin cebolla'); await settle();
  await sdkPlace(b1);
  assert.equal(b1.text('#layer .errsheet h2'), 'Tu banco no autorizó el pago', 'premise: declined');
  await b1.click('#layer [data-act="decl-cash"]'); await settle();
  const b2 = bootSdk({ storage, config: HOST, script: { cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, true) }], placeSdkStatus: [(_, url) => SDK_R('expired', { order_id: new URL(url).searchParams.get('order_id'), safe_to_switch: true })], createOrder: [(body) => ({ status: 200, json: { ok: true, order_id: body.order_id, tracking_token: 'tt' } })] } });
  b2.ui.restore(JSON.parse(storage.getItem(HOSTED_KEYS.cartKey)));
  await settle(); b2.timers.flush(); await settle(); b2.timers.flush(); await settle();
  const co = b2.srv.of('createOrder')[0];
  assert.ok(co, 'premise: the completed switch placed the cash order');
  assert.deepEqual([co.body.order_type, co.body.customer_name, co.body.notes], ['delivery', 'Otra persona', 'Sin cebolla'], '🔴 SDKUI-restore: the stored recipient and notes win over the fresh defaults');
});

// vclock step-8a F-1 (advisor 11-14): the two cells above cannot tell the switch's stored inputs from the card order's own (sdkRestore
// rebuilds the same checkout from sdkInputs). Here they DIFFER: the customer edits the recipient and notes AFTER the decline, then
// switches to cash — after a reload the completed switch places what the customer last saw (advisor r3 C: the switch's inputs win)
test('vclock F-1: the recipient and notes edited AFTER the decline ride the cash switch through a reload — never the card order\'s inputs', async () => {
  const storage = memStore(), HOST = HOSTED_KEYS;
  const b1 = bootSdk({ storage, config: HOST, script: { placeSdkOrder: [(body) => SDK_R('declined', { order_id: body.order_id, attempt_id: body.attempt_id, decline: 'retryable', pay_deadline_at: NOON().getTime() + 600e3 })],
    cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, false) }], placeSdkStatus: ['network'] } });
  // owner 11-16: pickup is card only (no cash switch) — the cash switch is exercised on a DELIVERY (same restore path)
  await sdkCheckout(b1); await b1.click('[data-act="editwho"]'); await b1.type('#f-name', 'Otra persona');
  await b1.click('[data-act="more"]'); await b1.type('#f-notes', 'Sin cebolla'); await settle();
  await sdkPlace(b1);
  assert.equal(b1.text('#layer .errsheet h2'), 'Tu banco no autorizó el pago', 'premise: declined');
  const old = b1.srv.of('placeSdkOrder')[0].body.order_id;
  assert.deepEqual([b1.srv.of('placeSdkOrder')[0].body.customer_name, b1.srv.of('placeSdkOrder')[0].body.notes], ['Otra persona', 'Sin cebolla'], 'premise: the card order carries the first inputs');
  // «Probar otra tarjeta» → the chooser, closed → the checkout: the customer changes the recipient and the notes, then picks cash
  await b1.click('#layer [data-act="decl-other_card"]'); await b1.click('#layer [data-act="paysheet-close"]'); await settle();
  if (b1.ui.state.screen === 'tip') { await b1.click('[data-act="back"]'); await settle(); }   // a card delivery declined on the tip step: «‹» back to «Entrega & Pago»
  assert.ok(b1.q('#f-name') && b1.q('#f-notes'), 'premise: back on the checkout, the recipient and notes fields still open');
  await b1.type('#f-name', 'Tercera persona');
  await b1.type('#f-notes', 'Sin tomate'); await settle();
  await b1.click('[data-act="paysheet"]'); await b1.click('#layer [data-act="paypick"][data-card="cash"]'); await settle();
  await b1.click('#cta'); await b1.click('#layer [data-act="placing-go"]'); await settle();
  assert.ok(b1.srv.of('cancelSdkPending').length >= 1 && !b1.srv.of('createOrder').length, 'premise: the switch is pending (not yet safe), nothing placed');
  const b2 = bootSdk({ storage, config: HOST, script: { cancelSdkPending: [{ status: 200, json: SDKF.cancelPending(true, true) }], placeSdkStatus: [(_, url) => SDK_R('expired', { order_id: new URL(url).searchParams.get('order_id'), safe_to_switch: true })], createOrder: [(body) => ({ status: 200, json: { ok: true, order_id: body.order_id, tracking_token: 'tt' } })] } });
  b2.ui.restore(JSON.parse(storage.getItem(HOSTED_KEYS.cartKey)));
  await settle(); b2.timers.flush(); await settle(); b2.timers.flush(); await settle();
  const co = b2.srv.of('createOrder')[0];
  assert.ok(co && co.body.replaces_order_id === old && co.body.payment_method === 'cash', 'premise: the completed switch placed the NEW cash order');
  assert.deepEqual([co.body.order_type, co.body.customer_name, co.body.notes], ['delivery', 'Tercera persona', 'Sin tomate'], '🔴 SDKUI-F1: the switch\'s stored inputs (edited after the decline) win over the card order\'s');
});


// ── PLAN-capp-tip-step r6 (owner-approved MOCKUP-capp-tip-step-r2, 11-09): the step opens WITH a choice — the member's last tip
// (server-side, user_private/{uid}/last_tip, one authenticated leaf read started at checkout open) else L 20; resolved BEFORE the
// step renders (the chip never moves); «Otro · L N»; tip_choice:true on the order. Guests: L 20, no read. ──
// rule 20 swap (advisor 11-13): the answer is 3a's getMyLastTip contract (my-last-tip.js @990cf8c4): 200 { ok, cents: int | null }
const leaf = (cents) => ({ status: 200, json: { ok: true, cents: cents == null ? null : cents } });
const pressedChips = (b) => b.qa('.tipchips .chip[aria-pressed="true"]').map((c) => c.textContent);
const TIP_MEMBER = (uid = 'u1') => ({ uid, name: 'Ana Pérez', phone: '96123344', email: 'ana@x.com', idToken: `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: uid, exp: Math.floor((NOON().getTime() + 3600e3) / 1000) })).toString('base64url')}.sig` });
const bootTip = ({ member = null, last, script = {}, storage } = {}) => bootCo({ member, storage, config: {}, script: { ...(last !== undefined ? { getMyLastTip: Array.isArray(last) ? last : [last] } : {}), ...script } });   // no rtdbBase: the read never needs it
async function memberToTip(b) { await toCheckout(b); await settle(); await b.type('#f-details', 'Portón negro'); await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]'); await b.click('[data-act="pay"][data-val="online"]'); await settle(); }   // r7: the tip is card-only

test('tip r6 F1: a guest opens the step with «L 20» pressed — no read; the step\'s quote is ONE new logical quote (tip 2000); «Hacer pedido» once it lands', async () => {
  const b = bootTip(); await filled(b, 'online'); await settle();
  const before = b.srv.of('quoteOrder').length;
  await b.click('#cta'); await settle();
  assert.ok(b.q('.screen .tipwrap'), 'premise: the tip step');
  assert.deepEqual(pressedChips(b), ['L 20'], '🔴 TIP-F1: «L 20» pressed on entry');
  assert.equal(b.text('.tipfoot .sumrow'), `Propina ${L_(2000)}`, 'TIP-F1: the footer shows the default');
  assert.equal(b.srv.of('quoteOrder').length - before, 1, '🔴 TIP-F1: exactly one new logical quote on entry');
  assert.equal(b.srv.of('quoteOrder').at(-1).body.tip_cents, 2000, 'TIP-F1: that quote carries the default tip');
  assert.equal(b.srv.of('getMyLastTip').length, 0, '🔴 TIP-F1: a guest never reads a last tip');
  assert.ok(!b.q('[data-act="tip-place"]').disabled, 'TIP-F1: «Hacer pedido» enabled once the quote landed');
});

test('tip r6 F2 / default (r7: card only): «Sin propina» ⇒ the card order carries tip_choice:true and no tip_cents; the L 20 default ⇒ tip_choice:true + tip_cents 2000', async () => {
  for (const [tap, want] of [['0', { tip_choice: true, tip_cents: undefined }], [null, { tip_choice: true, tip_cents: 2000 }]]) {
    const b = bootTip({ script: { chargeOnlineOrder: [{ status: 200, json: { checkout_url: 'https://pay.test/1', poll_token: 'pt_1', attempt_id: 'a1' } }] } });
    await filled(b, 'online'); await b.click('#cta'); await settle();
    if (tap) await b.click(`[data-act="tipc"][data-val="${tap}"]`);
    await settle(); await tipPlace(b); b.timers.flush(); await settle();
    const body = b.srv.of('chargeOnlineOrder')[0] && b.srv.of('chargeOnlineOrder')[0].body;
    assert.ok(body, `premise: placed (${tap})`);
    assert.deepEqual([body.payment_method, body.tip_choice, body.tip_cents], ['online', want.tip_choice, want.tip_cents], `🔴 TIP-F2 (${tap || 'default'}): the order body`);
  }
});

test('tip r6 F3 / 3b: «Otro» L 35 ⇒ the chip reads «Otro · L 35»; reopening shows 35; one re-quote with 3500', async () => {
  const b = bootTip(); await filled(b, 'online'); await b.click('#cta'); await settle();
  await b.click('[data-act="tipc"][data-val="other"]');
  for (const k of ['3', '5']) await b.click(`#layer [data-act="tk"][data-val="${k}"]`);
  const before = b.srv.of('quoteOrder').length;
  await b.click('#layer [data-act="tip-save"]'); await settle();
  assert.deepEqual(pressedChips(b), ['Otro · L 35'], '🔴 TIP-F3b: the chip reads «Otro · L 35»');
  assert.ok(b.q('.tipchips .chip.two[data-val="other"]'), '🔴 TIP-F3b: the amount-bearing «Otro» chip takes the double width (the mockup\'s .chip.two)');
  const css = readFileSync(join(HERE, 'capp.css'), 'utf8').replace(/\s+/g, ' ');
  assert.ok(css.includes('.tipchips .chip.two{flex:2 1 0;padding:0 6px}') && css.includes('.tipchips:has(.chip.two) .chip{min-width:48px}'), '🔴 TIP-F3b: the mockup\'s .chip.two rules (MOCKUP-capp-tip-step-r2)');
  assert.equal(b.srv.of('quoteOrder').length - before, 1, 'TIP-F3b: one re-quote');
  assert.equal(b.srv.of('quoteOrder').at(-1).body.tip_cents, 3500);
  await b.click('[data-act="tipc"][data-val="other"]');
  assert.equal(b.q('#layer [data-field="tipOther"]').value, '35', 'TIP-F3b: reopening shows 35');
});

test('tip r6 F4: a member\'s last tip preselects — 4000 ⇒ «L 40», 0 ⇒ «Sin propina», 3500 ⇒ «Otro · L 35», malformed / none ⇒ «L 20»; ONE read of the member\'s own leaf; nothing stored on the device', async () => {
  for (const [last, want] of [[leaf(4000), ['L 40']], [leaf(0), ['Sin propina']], [leaf(3500), ['Otro · L 35']], [leaf(null), ['L 20']], [{ status: 200, json: { ok: true, cents: '4000' } }, ['L 20']], [{ status: 200, json: { ok: false, cents: 4000 } }, ['L 20']], [{ status: 401, json: { ok: false, reason: 'unauthenticated' } }, ['L 20']], [{ status: 503, json: { ok: false, reason: 'unavailable' } }, ['L 20']], ['network', ['L 20']]]) {
    const storage = memStore();
    const b = bootTip({ member: TIP_MEMBER('u1'), last, storage });
    await memberToTip(b); await b.click('#cta'); await settle();
    assert.deepEqual(pressedChips(b), want, `🔴 TIP-F4: ${JSON.stringify(last.json)} ⇒ ${want}`);
    const reads = b.srv.of('getMyLastTip');
    assert.equal(reads.length, 1, 'TIP-F4: one read per mount');
    assert.equal(reads[0].url, 'https://fn.test/getMyLastTip?context=platform', `🔴 TIP-F4 (rule 20): getMyLastTip, NO token in the URL (${reads[0].url.slice(0, 80)})`);
    assert.equal(reads[0].headers['x-firebase-id-token'], TIP_MEMBER('u1').idToken, '🔴 TIP-F4 (rule 20): the ID token rides the header');
    assert.equal(reads[0].body, null, '🔴 TIP-F4 (rule 20): no body (a GET)');
    assert.ok(![...storage._m.keys()].some((k) => /tip/i.test(k)), '🔴 TIP-F4: no tip memory on the device');
  }
});

test('tip r6 resolve-before-render: a pending read holds «Continuar» (no step yet); its answer opens the step with that chip; no answer within 1.5 s ⇒ «L 20», and a late answer never moves the chip', async () => {
  const d = deferred(leaf(4000));
  const b = bootTip({ member: TIP_MEMBER('u1'), last: d.fn });
  await memberToTip(b); await b.click('#cta'); await settle();
  assert.equal(b.q('.screen .tipwrap'), null, '🔴 TIP-R: the step does not render while the default is unresolved');
  d.go(); await settle(); await settle();
  assert.deepEqual(pressedChips(b), ['L 40'], '🔴 TIP-R: the answer opens the step with its chip');
  const late = deferred(leaf(6000));
  const c = bootTip({ member: TIP_MEMBER('u1'), last: late.fn });
  await memberToTip(c); await c.click('#cta'); await settle();
  assert.ok([...c.timers.ms.values()].includes(1500), 'premise: the 1.5 s bound is armed');
  c.timers.flush(); await settle();
  assert.deepEqual(pressedChips(c), ['L 20'], '🔴 TIP-R: timeout ⇒ «L 20»');
  late.go(); await settle(); await settle();
  assert.deepEqual(pressedChips(c), ['L 20'], '🔴 TIP-R: a late answer never moves the chip');
});

test('tip r6 continuation: duplicate «Continuar» taps coalesce (one step); Back while the default is pending cancels it (the answer never navigates)', async () => {
  const d = deferred(leaf(4000));
  const b = bootTip({ member: TIP_MEMBER('u1'), last: d.fn });
  await memberToTip(b);
  const depth = b.ui.state.stack.length;
  await b.click('#cta'); await b.click('#cta'); await settle();
  d.go(); await settle(); await settle();
  assert.equal(b.ui.state.stack.length, depth + 1, '🔴 TIP-C: two taps ⇒ ONE navigation');
  const e = deferred(leaf(4000));
  const c = bootTip({ member: TIP_MEMBER('u1'), last: e.fn });
  await memberToTip(c); await c.click('#cta'); await settle();
  c.w.history.back(); await popped();
  e.go(); await settle(); await settle();
  assert.notEqual(c.ui.state.screen, 'tip', '🔴 TIP-C: Back cancelled the pending entry');
  const p = deferred(leaf(4000));
  const k = bootTip({ member: TIP_MEMBER('u1'), last: p.fn });
  await memberToTip(k); await k.click('#cta'); await settle();
  await k.click('[data-act="type"][data-val="pickup"]'); await settle();
  p.go(); await settle(); await settle();
  assert.notEqual(k.ui.state.screen, 'tip', '🔴 TIP-C: a switch to pickup cancelled the pending entry');
});

test('tip r6 identity: a DEFAULT applied for A is cleared when B signs in (B\'s own read decides); an EXPLICIT tap is kept; A\'s late answer never lands under B', async () => {
  const b = bootTip({ member: TIP_MEMBER('u1'), last: [leaf(4000), leaf(6000)] });
  await memberToTip(b); await b.click('#cta'); await settle();
  assert.deepEqual(pressedChips(b), ['L 40'], 'premise: A\'s default');
  await b.click('[data-act="back"]'); await settle();
  b.ui.setMember(TIP_MEMBER('u2')); await settle();
  assert.equal(b.ui.state.flow.tipChoice, null, '🔴 TIP-ID: A\'s DEFAULT is cleared on the identity change');
  await b.click('#cta'); await settle();
  assert.deepEqual(pressedChips(b), ['L 60'], '🔴 TIP-ID: B\'s own last tip');
  { const r = b.srv.of('getMyLastTip').at(-1); assert.equal(r.headers['x-firebase-id-token'], TIP_MEMBER('u2').idToken, '🔴 TIP-ID: B\'s own read (B\'s token, in the header)'); assert.ok(!/auth=|tok|\.sig/.test(r.url), '🔴 TIP-ID (rule 20): no token in the URL'); }
  const c = bootTip({ member: TIP_MEMBER('u1'), last: [leaf(4000), leaf(6000)] });
  await memberToTip(c); await c.click('#cta'); await settle();
  await c.click('[data-act="tipc"][data-val="20"]'); await c.click('[data-act="back"]'); await settle();
  c.ui.setMember(TIP_MEMBER('u2')); await settle();
  assert.deepEqual(J(c.ui.state.flow.tipChoice), { kind: 'preset', lempiras: 20 }, '🔴 TIP-ID: an EXPLICIT tap is the person\'s choice — kept');
  const a = deferred(leaf(4000));
  const g = bootTip({ member: TIP_MEMBER('u1'), last: [a.fn, leaf(6000)] });
  await memberToTip(g); await settle();
  g.ui.setMember(TIP_MEMBER('u2')); await settle();
  a.go(); await settle();
  await g.click('#cta'); await settle();
  assert.deepEqual(pressedChips(g), ['L 60'], '🔴 TIP-ID: A\'s delayed answer is dropped; B\'s read decides');
});

test('tip r6 pickup: never reaches the step and carries no tip_choice', async () => {
  const b = bootTip({ script: { chargeOnlineOrder: [CHECKOUT] } });
  await toCheckout(b); await b.click('[data-act="type"][data-val="pickup"]'); await settle();
  await b.type('#f-name', 'Ana'); await b.type('#f-phone', '9999 0000'); await settle();   // pickup is card only (owner 11-16)
  await b.click('#cta'); b.timers.flush(); await settle();
  assert.notEqual(b.ui.state.screen, 'tip', 'TIP-P: no tip step');   // the flushed timers already ran the «Realizando pedido…» card
  const body = b.srv.of('chargeOnlineOrder')[0] && b.srv.of('chargeOnlineOrder')[0].body;
  assert.ok(body, 'premise: the pickup card order was sent');
  assert.ok(!('tip_choice' in body), '🔴 TIP-P: pickup ⇒ no marker');
});


test('tip r7 (OWNER 11-09): a CASH delivery never reaches the tip step — the primary is «Hacer pedido · L X», placing directly; the order carries no tip', async () => {
  const b = bootTip({ script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } }] } });
  await filled(b, 'cash'); await settle();
  assert.match(b.text('#cta') || '', /^Hacer pedido · L [1-9]/, '🔴 R7: the checkout primary places (no «Continuar»)');
  await b.click('#cta'); await settle();
  assert.notEqual(b.ui.state.screen, 'tip', '🔴 R7: no tip step for cash');
  assert.ok(b.q('#layer .placing'), 'R7: the placing card (the order goes straight out)');
  b.timers.flush(); await settle();
  const body = b.srv.of('createOrder')[0].body;
  assert.ok(!('tip_cents' in body) && !('tip_choice' in body), '🔴 R7: the cash order carries no tip and no marker');
  assert.ok(b.srv.of('quoteOrder').every((q) => !('tip_cents' in q.body)), 'R7: no tip was ever quoted');
});

test('tip r7 Codex D-r1 P2a: «Continuar» while the preference read is pending, then a switch to CASH — the late answer never opens the step; the cash order places', async () => {
  const a = deferred(leaf(4000));
  const b = bootTip({ member: TIP_MEMBER('u1'), last: [a.fn], script: { createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt' } }] } });
  await memberToTip(b); await b.click('#cta'); await settle();
  assert.equal(b.ui.state.screen, 'checkout', 'premise: the entry is pending on the read');
  if (!b.q('[data-act="pay"][data-val="cash"]')) { await b.click('[data-act="showpay"]'); await settle(); }   // a returning member's collapsed row
  await b.click('[data-act="pay"][data-val="cash"]'); await settle();
  assert.equal(b.ui.state.tipEntry, null, '🔴 TIP-P2a: the cash selection cancels the pending entry');
  await b.click('#cta'); await settle();
  a.go(); await settle();
  b.timers.flush(); await settle();
  assert.notEqual(b.ui.state.screen, 'tip', '🔴 TIP-P2a: the late answer never opens the tip step for cash');
  assert.equal(b.srv.of('createOrder').length, 1, '🔴 TIP-P2a: the cash order is placed');
  const body = b.srv.of('createOrder')[0].body;
  assert.ok(!('tip_cents' in body) && !('tip_choice' in body), 'TIP-P2a: no tip on the cash order');
});

test('tip r7 Codex D-r2 (advisor: simplify) 1: an identity change A→B ON the tip step returns to the checkout with NO tip; the next «Continuar» resolves B\'s own default fresh', async () => {
  const b = bootTip({ member: TIP_MEMBER('u1'), last: [leaf(4000), leaf(6000)] });
  await memberToTip(b); await b.click('#cta'); await settle();
  assert.deepEqual(pressedChips(b), ['L 40'], 'premise: A\'s default on the step');
  b.ui.setMember(TIP_MEMBER('u2')); await settle();
  assert.equal(b.ui.state.screen, 'checkout', '🔴 TIP-ID2-1: back on the checkout');
  assert.deepEqual([b.ui.state.flow.tipChoice, b.ui.state.flow.tipCents], [null, 0], 'TIP-ID2-1: no tip carried');
  await b.click('#cta'); await settle();
  assert.deepEqual(pressedChips(b), ['L 60'], 'TIP-ID2-1: B\'s own last tip, resolved fresh');
});

test('tip r7 Codex D-r2 2: A→B→C in quick succession ON the step (after an EXPLICIT tap) lands on the checkout with no tip', async () => {
  const b = bootTip({ member: TIP_MEMBER('u1'), last: [leaf(4000), leaf(6000)] });
  await memberToTip(b); await b.click('#cta'); await settle();
  await b.click('[data-act="tipc"][data-val="20"]'); await settle();
  assert.deepEqual(pressedChips(b), ['L 20'], 'premise: an explicit tap on the step');
  b.ui.setMember(TIP_MEMBER('u2')); b.ui.setMember(TIP_MEMBER('u3')); await settle();
  assert.equal(b.ui.state.screen, 'checkout', 'TIP-ID2-2: on the checkout');
  assert.deepEqual([b.ui.state.flow.tipChoice, b.ui.state.flow.tipCents], [null, 0], '🔴 TIP-ID2-2: no tip carried across identities (not even an explicit tap)');
  await b.click('#cta'); await settle();
  assert.deepEqual(pressedChips(b), ['L 60'], 'TIP-ID2-2: C\'s own default');
});

test('tip r7 Codex D-r2 3: a «Realizando pedido…» confirmation open during the identity change is closed — nothing is sent', async () => {
  const b = bootTip({ member: TIP_MEMBER('u1'), last: [leaf(4000)] });
  await memberToTip(b); await b.click('#cta'); await settle();
  await b.click('[data-act="tip-place"]'); await settle();
  assert.ok(b.q('#layer .placing'), 'premise: the confirmation is open');
  b.ui.setMember(TIP_MEMBER('u2')); await settle();
  b.timers.flush(); await settle();
  assert.deepEqual([b.ui.state.layerKind, b.ui.state.screen], [null, 'checkout'], '🔴 TIP-ID2-3: the confirmation is closed, back on the checkout');
  assert.equal(b.srv.of('createOrder').length + b.srv.of('chargeOnlineOrder').length, 0, '🔴 TIP-ID2-3: nothing sent');
});

test('tip r7: switching to CASH on the tip step (its footer payment row) clears the tip and returns to the checkout', async () => {
  const b = bootSdk(); await sdkCheckout(b); await b.click('#cta'); await settle();
  assert.ok(b.q('.screen .tipwrap'), 'premise: on the tip step (card)');
  await b.click('.tipfoot [data-act="paysheet"]'); await settle();
  await b.click('#layer [data-act="paypick"][data-card="cash"]'); await settle();
  assert.equal(b.ui.state.screen, 'checkout', '🔴 R7: back on the checkout');
  assert.deepEqual([b.ui.state.flow.tipChoice, b.ui.state.flow.tipCents], [null, 0], '🔴 R7: the tip is cleared');
  assert.match(b.text('#cta') || '', /^Hacer pedido/, 'R7: the checkout now places directly');
});

// ── S3 (D4c-grill/item-s1/S3-DESIGN.md D2; OWNER-APPROVED MOCKUP-item-s3-refusals.html, capp frames A1 / B1 / B2 + the owner's change
//    (a): the app's own title «…recargá el menú», never the server's detail) — the item refusals, over «Entrega & Pago». Bodies from the
//    REAL writers (resolve-lines.js resolutionRefusal; extras-intake.js refusalStatus/refusalBody); pickup_only_item is S2's wire shape
//    (advisor-relayed 2026-11-10; S2 is not on this branch) ──
const S3RL = require(join(ROOT, 'xpizza-functions/catalog/resolve-lines.js'));
const S3EI = require(join(ROOT, 'xpizza-functions/catalog/extras-intake.js'));
async function s3Filled(b, d, exKeys) {   // a delivery cash checkout holding ONE configured dish (plus the harness's plain one)
  b.ui.cart.add(d.key, exKeys, 1);
  await filled(b, 'cash');
}
async function s3Place(b) { await ctaTip0(b); await tipPlace(b); await b.click('#layer [data-act="placing-go"]'); }   // placeVia after the fill
const s3Configurable = (b) => { const m = b.ui.menu; return m.dishes.find((x) => !x.launcher && !x.variantOf && !m.pickupOnlyCats.has(String(x.cat)) && m.extrasFor(x.key).length >= 2 && x.key !== b.plain.key); };
const s3ItemKey = (rid, d) => PROV[rid].envelope.menu.item_keys[String(d.id)];

test('S3 A1: menu_changed on the order ⇒ «El menú se actualizó, recargá el menú» + ONE «Recargar»; nothing sent or charged; the cart intact', async () => {
  const MC = S3RL.resolutionRefusal({ code: 'menu_changed' });
  const b = bootCo({ script: { createOrder: [{ status: MC.status, json: MC.body }] } });
  assert.ok(MC.body.detail !== 'El menú se actualizó, recargá el menú', 'premise: the server\'s detail is the FORMS\' copy — the app never shows it');
  await placeVia(b);
  assert.deepEqual(sheetOf(b), { label: 'El menú se actualizó, recargá el menú', h2: 'El menú se actualizó, recargá el menú',
    p: 'Tu pedido no se envió ni se cobró nada. Al recargar, tu pedido se arma de nuevo con el menú actual.', icon: 'icon warn', clock: true,
    acts: [['primary', 'Recargar', 'menu-reload']] }, '🔴 the A1 sheet, exactly as approved (S3-CAPP-A1)');
  assert.ok(b.q('#layer .errsheet .icon svg path[d="M12 8v5"]'), 'the alert glyph (the mockup\'s I:alert; `clock` above is only "an svg circle")');
  assert.ok(b.q('.screen .flow'), 'over «Entrega & Pago», as drawn');
  const lines = J(b.ui.cart.lines());
  await b.click('#layer [data-act="menu-reload"]');
  assert.equal(b.q('#layer').innerHTML, '', 'the sheet closes');
  assert.deepEqual(b.events.filter(([n]) => n === 'menu_reload').length, 1, '🔴 «Recargar» asks the shell for the fresh menu (S3-CAPP-A1-RELOAD)');
  assert.deepEqual(J(b.ui.cart.lines()), lines, 'the cart is untouched until the fresh menu is adopted');
  assert.equal(b.srv.of('createOrder').length, 1, 'nothing re-sent');
});

test('S3 A1 (quote): a menu_changed QUOTE at «Entrega & Pago» shows the same sheet — never the generic one', async () => {
  let refuse = false;
  const b = bootCo({ script: { quoteOrder: [(body) => (refuse ? { status: 200, json: { ok: false, error: 'menu_changed' } } : QUOTE(body))] } });
  await filled(b, 'cash'); await settle();
  assert.equal(b.q('#layer').innerHTML, '', 'premise: the checkout quoted cleanly');
  refuse = true;   // the menu changes under the open checkout: the next quote (a mode change re-quotes) is the server's menu_changed
  await b.click('[data-act="type"][data-val="pickup"]'); await settle();
  assert.ok(b.srv.of('quoteOrder').at(-1).body.mode === 'pickup', 'premise: the mode change re-quoted');
  assert.equal(b.text('#layer .errsheet h2'), 'El menú se actualizó, recargá el menú', '🔴 the quote refusal is the A1 sheet (S3-CAPP-A1-QUOTE)');
});

test('S3 B1 → B2: extra_not_allowed ⇒ «Un extra ya no está disponible», one naming line per denied extra, [Quitar extra y seguir][Cerrar]; the repair removes ONLY the denied extra, re-quotes, and shows the new total before any tap', async () => {
  const pre = bootCo(); const d = s3Configurable(pre); const [e1, e2] = pre.ui.menu.extrasFor(d.key);
  assert.ok(d && e1 && e2, 'premise: a delivery dish with two extras');
  const XR = { outcome: 'denied', denied: [{ item: s3ItemKey('x_pizza', d), extra: e1.name }] };
  let quotes = 0;
  const b = bootCo({ script: { createOrder: [{ status: S3EI.refusalStatus(XR), json: { ...S3EI.refusalBody(XR), order_id: 'X' } }],
    quoteOrder: [(body) => { quotes++; return QUOTE(body); }] } });
  await s3Filled(b, d, [e1.key, e2.key]);
  await s3Place(b);
  assert.deepEqual(sheetOf(b), { label: 'Un extra ya no está disponible', h2: 'Un extra ya no está disponible',
    p: 'Uno de los extras ya no está disponible para ese producto. Revisá tu pedido.', icon: 'icon warn', clock: true,
    acts: [['primary', 'Quitar extra y seguir', 'extra-remove'], ['btn2 wide', 'Cerrar', 'lclose']] }, '🔴 the B1 sheet, exactly as approved (S3-CAPP-B1)');
  assert.ok(b.q('#layer .errsheet .icon svg path[d="M12 8v5"]'), 'the alert glyph (I:alert)');
  assert.deepEqual(b.qa('#layer .errsheet p.note').map((p) => [p.querySelector('b').textContent, b.text(p)]), [[d.name, `${d.name} · extra: ${e1.name}`]], '🔴 one naming line per denied extra (S3-CAPP-B1-NOTE)');
  const before = quotes;
  await b.click('#layer [data-act="extra-remove"]'); await settle();
  assert.equal(b.q('#layer').innerHTML, '', 'the sheet closes');
  const line = J(b.ui.cart.lines()).find((l) => l.key === d.key);
  assert.deepEqual(line.ex, [{ [e2.key]: 1 }], '🔴 ONLY the denied extra is removed; the other stays (S3-CAPP-B2-REMOVE)');
  assert.ok(quotes > before, '🔴 the repair re-quotes (S3-CAPP-B2-REQUOTE)');
  const q = b.srv.of('quoteOrder').at(-1).body;
  assert.ok(q.items.every((it) => !it.extras.some((x) => x.name === e1.name)), 'the new quote no longer carries the denied extra');
  const total = QUOTE(q).json.net_total_cents;
  const L = (c) => 'L ' + (c % 100 === 0 ? (c / 100).toLocaleString('en-US') : (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  assert.equal(b.text('.flow .cartnote'), `Quitamos ${e1.name} de ${d.name}. Total nuevo: ${L(total)}.`, '🔴 the B2 note names what was removed and the NEW total (S3-CAPP-B2-NOTE)');
  assert.equal(b.w.getComputedStyle(b.q('.flow .fsec .cartnote')).marginLeft, '0px', '🔴 the B2 note sits flush in «Tu pedido», no sheet margins (S3-CAPP-B2-FLUSH, the SBS)');
  assert.ok(cta(b).includes(L(total)), `🔴 the primary carries the new total (S3-CAPP-B2-CTA): ${cta(b)}`);
  assert.equal(b.srv.of('createOrder').length, 1, '🔴 nothing is re-sent: the customer taps again (S3-CAPP-B2-NOSEND)');
});

test('S3 pickup_only_item on a DELIVERY order ⇒ the existing pickup-only state («Quitá los platos solo para Pickup»), no new copy', async () => {
  const pre = bootCo();
  const b = bootCo({ script: { createOrder: [{ status: 409, json: { ok: false, error: 'pickup_only_item', item_key: s3ItemKey('x_pizza', pre.plain) } }] } });
  await placeVia(b);
  assert.equal(cta(b), 'Quitá los platos solo para Pickup', '🔴 the CTA is the existing pickup-only copy (S3-CAPP-PICKUP)');
  assert.equal(b.q('#layer').innerHTML, '', 'no sheet: the existing gate state');
  assert.equal(b.srv.of('createOrder').length, 1);
});

// ── weekend_only (advisor 12-14: the approved mirror of v6's pickup-only gate, :1851 / :1815; no new chrome) — the server's 400
// weekend_only (test/weekend-refusal.mjs: the REAL gate + index.js's literal, PROVISIONAL until B12b FINAL) marks the refused dish's
// lines and returns to «Entrega & Pago», where the SAME .gate card shows the decided sentence «{Plato} solo se vende viernes, sábado y
// domingo.» ({Plato} = the menu's own name) + [Quitar del pedido] (+ [Elegir otro horario] only where scheduling is on, S4 N1's err-slot).
// The CTA reads «Quitá los platos de viernes a domingo» (option A, advisor 12-14). The gate clears when the marked lines leave the cart
// OR the time / slot changes (the next send lets the SERVER decide again: the phone never guesses the day). Every restaurant alike.
const { weekendRefusal: WKR } = await import('./test/weekend-refusal.mjs');
// 16b (slot A 12-14, WK-gate-360): «domingo.» was orphaned at 360 ⇒ the last two words are glued with ONE U+00A0 (noOrphan's rule)
const WK_SENT = (n) => `${n} solo se vende viernes, sábado y\u00a0domingo.`;
const otherDish = (b) => b.ui.menu.dishes.find((x) => !x.launcher && !x.variantOf && !b.ui.menu.pickupOnlyCats.has(String(x.cat)) && x.key !== b.plain.key && !b.ui.menu.extrasFor(x.key).length);
test('WK-UI-1 weekend_only on a delivery order ⇒ the pickup-only gate\'s mirror: the decided sentence, [Quitar del pedido], the CTA «Quitá los platos de viernes a domingo»; no sheet, nothing re-sent', async () => {
  const pre = bootCo();
  const b = bootCo({ script: { createOrder: [WKR(pre.plain.name)] } });
  const o = otherDish(b); assert.ok(o, 'premise: a second plain dish'); b.ui.cart.inc(o.key);
  await placeVia(b);
  assert.equal(b.q('#layer').innerHTML, '', '🔴 no sheet: the gate state on the checkout (WK-UI-NOSHEET)');
  assert.equal(b.ui.state.screen, 'checkout', 'back on «Entrega & Pago»');
  assert.equal(b.q('.gate b').textContent, WK_SENT(b.plain.name), '🔴 the decided sentence, the menu\'s own name (WK-UI-TITLE)');
  assert.deepEqual(b.qa('.gate button').map((x) => x.textContent), ['Quitar del pedido'], '🔴 scheduling off ⇒ [Quitar del pedido] only; no «Cambiar a Pickup» (WK-UI-ACTS)');
  assert.equal(cta(b), 'Quitá los platos de viernes a domingo', '🔴 the CTA copy, option A (WK-UI-CTA)'); assert.ok(b.q('#cta').disabled, '🔴 the CTA is blocked while the gate shows');
  await b.click('[data-act="type"][data-val="pickup"]');
  assert.equal(b.q('.gate b').textContent, WK_SENT(b.plain.name), '🔴 the mode does not change the day: the gate stays on Pickup (WK-UI-MODE)');
  await b.click('[data-act="type"][data-val="delivery"]');
  await b.click('.gate [data-act="rm-wk"]');
  assert.deepEqual(J(b.ui.cart.lines()).map((l) => l.key), [o.key], '🔴 «Quitar del pedido» removes ONLY the refused dish\'s lines (WK-UI-RM)');
  assert.equal(b.q('.gate'), null, '🔴 the gate clears with its lines'); assert.notEqual(cta(b), 'Quitá los platos de viernes a domingo');
  assert.equal(b.srv.of('createOrder').length, 1, 'nothing re-sent: the customer taps again');
});
test('WK-UI-2 scheduling on ⇒ [Quitar del pedido][Elegir otro horario]; «Elegir otro horario» ⇒ the picker, the slot cleared, the gate cleared (the server decides the new day)', async () => {
  const pre = bootS4();
  const b = bootS4({ script: { createOrder: [WKR(pre.plain.name)] } });
  await toCheckout(b); await schedFill(b);
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.equal(b.q('.gate b').textContent, WK_SENT(b.plain.name), '🔴 the gate on a scheduling restaurant (WK-UI-S4GATE)');
  assert.deepEqual(b.qa('.gate button').map((x) => x.textContent), ['Quitar del pedido', 'Elegir otro horario'], '🔴 scheduling on ⇒ S4 N1\'s second action (WK-UI-SLOTACT)');
  await b.click('.gate [data-act="wk-slot"]');
  assert.equal(b.ui.state.flow.time, 'schedule', '🔴 the picker (WK-UI-PICK)'); assert.equal(b.ui.state.flow.slot, null, 'the slot cleared');
  assert.ok(b.q('.slotgrid'), 'the slots drawn');
  assert.equal(b.q('.gate'), null, '🔴 a new time ⇒ the gate clears: the next send lets the server judge the new day (WK-UI-TIMECLEAR)');
  assert.equal(cta(b), 'Elegí un horario');
  assert.equal(b.ui.cart.count(), 1, 'the cart untouched');
});
test('WK-UI-3 a weekend_only that names no dish in this cart ⇒ the generic sheet (never a gate that removes nothing); cash + card release the hosted freeze', async () => {
  const b = bootCo({ script: { createOrder: [WKR('Plato que no está')] } });
  await placeVia(b);
  assert.equal(b.q('.gate'), null, '🔴 no gate for a dish the cart does not hold (WK-UI-NOMATCH)');
  assert.equal(b.text('#layer .errsheet h2'), 'No pudimos enviar tu pedido', '🔴 the generic sheet (WK-UI-NOMATCH)');
  const pre = bootCo();
  for (const pay of ['cash', 'online']) {
    const storage = memStore(); const ep = pay === 'cash' ? 'createOrder' : 'chargeOnlineOrder';
    const h = bootCo({ storage, config: HOSTED_KEYS, script: { [ep]: [WKR(pre.plain.name)] } });
    await placeVia(h, pay); await settle();
    assert.equal(h.srv.of(ep).length, 1, `premise: ${pay} sent once`);
    assert.equal(h.ui.lockedNow(), false, `🔴 ${pay}: the placement's lock is released (WK-UI-UNLOCK)`);
    assert.ok(!(JSON.parse(storage.getItem(HOSTED_KEYS.cartKey) || '{}').frozen_for), `🔴 ${pay}: the cart is no longer frozen (WK-UI-UNFROZEN)`);
    await h.click('.gate [data-act="rm-wk"]');
    assert.equal(h.ui.cart.count(), 0, `🔴 ${pay}: the repair lands on the released cart`);
  }
});
// Codex #874 P2: a cleared gate never comes back on its own — the stored refusal ENDS when the time / slot changes or its lines leave the
// cart (every ASAP selection shares one key, so a hidden-but-kept mark returned on «Lo antes posible» and blocked a valid order)
test('WK-UI-4 (Codex #874 P2) weekday refusal → «Elegir otro horario» → back to «Lo antes posible» (e.g. on Friday) ⇒ the old gate never returns; the next send asks the server', async () => {
  const pre = bootS4();
  const b = bootS4({ script: { createOrder: [WKR(pre.plain.name), { status: 400, json: { ok: false, error: 'closed' } }] } });
  await toCheckout(b); await schedFill(b);
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]');
  assert.ok(b.q('.gate [data-act="rm-wk"]'), 'premise: the weekday refusal\'s gate');
  await b.click('.gate [data-act="wk-slot"]');
  assert.equal(b.q('.gate'), null, 'premise: the picker cleared it');
  await b.click('[data-act="time"][data-val="asap"]');
  assert.equal(b.ui.state.flow.time, 'asap', 'premise: back on ASAP');
  assert.equal(b.q('.gate'), null, '🔴 the stale weekday gate does NOT return on ASAP (WK-UI-STALE-TIME)');
  assert.notEqual(cta(b), 'Quitá los platos de viernes a domingo', '🔴 the CTA is not blocked by the old refusal (WK-UI-STALE-TIME)');
  assert.equal(b.srv.of('createOrder').length, 1, 'nothing re-sent on its own');
});
test('WK-UI-5 (Codex #874 P2) refusal → the dish removed the ordinary way (the store\'s −) → re-added ⇒ no gate: the old refusal ended with its lines', async () => {
  const pre = bootCo();
  const b = bootCo({ script: { createOrder: [WKR(pre.plain.name)] } });
  const o = otherDish(b); b.ui.cart.inc(o.key);
  await placeVia(b);
  assert.ok(b.q('.gate [data-act="rm-wk"]'), 'premise: the gate');
  b.w.history.back(); await popped(); b.w.history.back(); await popped();
  assert.equal(b.ui.state.screen, 'store', 'premise: back on the store');
  await b.click(`[data-act="dec"][data-id="${b.plain.key}"]`); b.timers.flush(); await settle();
  assert.ok(!J(b.ui.cart.lines()).some((l) => l.key === b.plain.key), 'premise: removed the ordinary way');
  await b.click(`.qty-add-btn[data-id="${b.plain.key}"]`); b.timers.flush(); await settle();
  assert.ok(J(b.ui.cart.lines()).some((l) => l.key === b.plain.key), 'premise: re-added');
  await b.click('#cart-bar'); await b.click('[data-act="checkout"]'); await settle();
  assert.equal(b.ui.state.screen, 'checkout', 'premise: back on «Entrega & Pago»');
  assert.equal(b.q('.gate'), null, '🔴 the re-added dish carries no old gate (WK-UI-READD)');
  assert.notEqual(cta(b), 'Quitá los platos de viernes a domingo', '🔴 the CTA is not blocked by the ended refusal (WK-UI-READD)');
});

// ── S3 Codex r1 P1-1 (advisor ruling): an item refusal is DEFINITIVE and pre-mutation (nothing created, no checkout issued), and its
//    recovery CHANGES the cart (remove the extra, adopt the fresh menu, switch to pickup) — so the hosted freeze of that placement is
//    RELEASED (capp-api resolvePlace 'released'; the UI's reconcile unfreezes the cart), on the cash and the card send alike ──
test('S3 Codex r1 P1-1: menu_changed / extra_not_allowed / pickup_only_item release the hosted freeze (cash + card); each recovery acts', async () => {
  const pre = bootCo(); const d = s3Configurable(pre); const [e1, e2] = pre.ui.menu.extrasFor(d.key);
  const MC = S3RL.resolutionRefusal({ code: 'menu_changed' });
  const XR = { outcome: 'denied', denied: [{ item: s3ItemKey('x_pizza', d), extra: e1.name }] };
  const PO = { status: 409, json: { ok: false, error: 'pickup_only_item', item_key: s3ItemKey('x_pizza', pre.plain) } };
  const refusals = { menu_changed: { status: MC.status, json: MC.body }, extra_not_allowed: { status: S3EI.refusalStatus(XR), json: { ...S3EI.refusalBody(XR), order_id: 'X' } }, pickup_only_item: PO };
  for (const pay of ['cash', 'online']) for (const [kind, resp] of Object.entries(refusals)) {
    const storage = memStore();
    const ep = pay === 'cash' ? 'createOrder' : 'chargeOnlineOrder';
    const b = bootCo({ storage, config: HOSTED_KEYS, script: { [ep]: [resp] } });
    b.ui.cart.add(d.key, [e1.key, e2.key], 1);
    await filled(b, pay); await ctaTip0(b); await tipPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
    assert.equal(b.srv.of(ep).length, 1, `premise: ${pay} ${kind} sent once`);
    assert.equal(b.ui.lockedNow(), false, `🔴 ${pay} ${kind}: the placement's lock is released (S3-CAPP-P11-UNLOCK)`);
    assert.ok(!(JSON.parse(storage.getItem(HOSTED_KEYS.cartKey) || '{}').frozen_for), `🔴 ${pay} ${kind}: the cart is no longer frozen (S3-CAPP-P11-UNFROZEN)`);
    if (kind === 'extra_not_allowed') {
      await b.click('#layer [data-act="extra-remove"]'); await settle();
      assert.deepEqual(J(b.ui.cart.lines()).find((l) => l.key === d.key).ex, [{ [e2.key]: 1 }], `🔴 ${pay}: the repair lands on the cart (S3-CAPP-P11-REPAIR)`);
    } else if (kind === 'pickup_only_item') {
      await b.click('[data-act="type"][data-val="pickup"]'); await settle();
      assert.equal(b.ui.state.flow.mode, 'pickup', `🔴 ${pay}: switching to pickup lands (S3-CAPP-P11-PICKUP)`);
    } else {
      await b.click('#layer [data-act="menu-reload"]'); await settle();
      assert.equal(b.events.filter(([n]) => n === 'menu_reload').length, 1, `${pay}: «Recargar» asks the shell (its adoption needs the unfrozen cart — the A2 cell)`);
    }
  }
});

// ── G-A (NOTE-capp-3-gaps-vs-frames; advisor 11-13 option (b)): the cart carries v6's fee rows (cartInner → feeRows, V6:1736-1745) —
// Subtotal · Envío · Total — from the SAME quote as the checkout (the same requote(), debounced, only once an address exists); a
// stale or pending quote reads «—» in the reserved amount slots: never a guessed number ──
const cartRows = (b) => b.qa('#layer .ctot .sumrow').map((r) => b.text(r));
// the device back from the checkout (the phone draws no back control there), then the cart sheet if the back did not land on it
const backToCart = async (b) => { b.w.history.back(); await popped(); assert.equal(b.ui.state.screen, 'store', 'premise: back on the store'); if (!b.q('#layer .ctot')) await b.click('#cart-bar'); };
const revIn = (b, i, d) => b.click(b.qa('#layer .cline')[i].querySelector(`[data-rev="${d}"]`));
test('G-A1 v6 before an address: delivery ⇒ Subtotal · «Envío · según tu dirección» · Total = the subtotal; pickup ⇒ Subtotal · Total; nothing quoted', async () => {
  const b = bootCo(); b.ui.cart.inc(b.plain.key); b.ui.render(); await b.click('#cart-bar');
  const food = b.plain.price * 100;
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(food)}`, 'Envío · según tu dirección', `Total ${L_(food)}`], '🔴 G-A1: v6 feeRows before an address');
  b.timers.flush(); await settle();
  assert.equal(b.srv.of('quoteOrder').length, 0, '🔴 G-A1: no address ⇒ no quote');
  await b.click('#layer [data-act="cartclose"]'); await b.click('[data-act="mode"][data-val="pickup"]'); await b.click('#cart-bar');
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(food)}`, `Total ${L_(food)}`], '🔴 G-A1: pickup ⇒ no Envío row');
});
test('G-A2 the cart after the checkout priced it: Envío = the quote\'s, Total = the CHECKOUT\'s Total (one quote, one number)', async () => {
  const b = bootCo(); await toCheckout(b); await settle();
  const coTot = b.text('.ostot .sumrow.tot'), food = b.plain.price * 100;
  assert.equal(coTot, `Total ${L_(food + FEE + 7)}`, 'premise: the checkout is priced by the quote');
  await backToCart(b);
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(food)}`, `Envío ${L_(FEE)}`, coTot], '🔴 G-A2: the cart shows the checkout\'s Total');
});
test('G-A3 a cart edit makes the quote stale ⇒ «—» at once (no guess), rapid edits collapse to ONE quote, the amounts land in the same slots', async () => {
  const b = bootCo(); await toCheckout(b); await settle(); await backToCart(b);
  const food = b.plain.price * 100, n0 = b.srv.of('quoteOrder').length, shape0 = b.qa('#layer .ctot > *').length;
  await revIn(b, 0, 1); await revIn(b, 0, 1);
  assert.equal(b.srv.of('quoteOrder').length, n0, '🔴 G-A3: debounced — nothing asked while the customer is still tapping');
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(3 * food)}`, 'Envío —', 'Total —'], '🔴 G-A3: a stale quote ⇒ «—», never the old amount');
  assert.equal(b.qa('#layer .ctot > *').length, shape0, '🔴 G-A3: the pending rows hold the same slots (no reflow)');
  b.timers.flush(); await settle();
  assert.equal(b.srv.of('quoteOrder').length, n0 + 1, '🔴 G-A3: two edits ⇒ ONE quote');
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(3 * food)}`, `Envío ${L_(FEE)}`, `Total ${L_(3 * food + FEE + 7)}`], '🔴 G-A3: the matching quote lands in place');
  assert.equal(b.qa('#layer .ctot > *').length, shape0, '🔴 G-A3: the landed rows keep the slots (no reflow)');
});
test('G-A4 newer wins: an older cart quote answering AFTER a newer one never paints its numbers', async () => {
  let release = null, n = 0;
  const late = (body) => { n++; return n === 2 ? new Promise((r) => { release = () => r(QUOTE(body)); }) : QUOTE(body); };
  const b = bootCo({ script: { quoteOrder: [late] } }); await toCheckout(b); await settle(); await backToCart(b);
  const food = b.plain.price * 100;
  await revIn(b, 0, 1); b.timers.flush(); await settle();
  assert.ok(release, 'premise: the 2-dish quote is held');
  await revIn(b, 0, 1); b.timers.flush(); await settle();
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(3 * food)}`, `Envío ${L_(FEE)}`, `Total ${L_(3 * food + FEE + 7)}`], 'premise: the 3-dish quote landed');
  release(); await settle();
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(3 * food)}`, `Envío ${L_(FEE)}`, `Total ${L_(3 * food + FEE + 7)}`], '🔴 G-A4: the older answer never paints');
});
test('G-A5 (rule 10) the guest line «Creá tu cuenta y tu envío es gratis»: ONLY with the store\'s free-delivery promo AND a priced quote for this address — cart and checkout alike; its slot reserved while pending', async () => {
  const LINE = 'Creá tu cuenta y tu envío es gratis';
  const b = bootCo({ config: { promoFree: true }, mountOpts: { authState: () => 'guest' } }); await toCheckout(b); await settle();
  const co = b.q('.ostot .feelnk');
  assert.ok(co && b.text(co) === LINE && co.dataset.act === 'signin' && co.dataset.ctx === 'checkout' && !co.hasAttribute('aria-hidden'), '🔴 G-A5: the checkout line (v6 ctx checkout)');
  await backToCart(b);
  const ca = b.q('#layer .ctot .feelnk');
  assert.ok(ca && b.text(ca) === LINE && ca.dataset.ctx === 'cart' && !ca.hasAttribute('aria-hidden'), '🔴 G-A5: the cart line (v6 ctx cart)');
  await revIn(b, 0, 1);
  const pend = b.q('#layer .ctot .feelnk');
  assert.ok(pend && pend.getAttribute('aria-hidden') === 'true' && /visibility:hidden/.test(pend.getAttribute('style') || ''), '🔴 G-A5: pending ⇒ the slot reserved, not shown (no pop-in, no claim before the price)');
  await b.click(pend); assert.ok(!b.events.some(([nm, d]) => nm === 'signin' && d && d.ctx === 'cart'), '🔴 G-A5: a hidden line is not a control');
  for (const [config, auth, why] of [[{ promoFree: false }, 'guest', 'no promo'], [{ promoFree: true }, 'unresolved', 'not a guest']]) {
    const c = bootCo({ config, mountOpts: { authState: () => auth } }); await toCheckout(c); await settle();
    assert.equal(c.qa('.feelnk').length, 0, `🔴 G-A5: ${why} ⇒ no line in the checkout`);
    await backToCart(c);
    assert.equal(c.qa('.feelnk').length, 0, `🔴 G-A5: ${why} ⇒ no line in the cart`);
  }
});
test('G-A6 a chosen tip stays out of the cart (v6 draws no Propina row there): the cart Total = the quote\'s net MINUS its tip', async () => {
  const b = bootCo(); await filled(b, 'online'); await b.click('#cta'); await b.click('[data-act="tipc"][data-val="40"]');
  await b.click('[data-act="back"]');
  const food = b.plain.price * 100;
  assert.equal(b.text('.ostot .sumrow.tot'), `Total ${L_(food + FEE + 4000 + 7)}`, 'premise: the checkout Total carries the tip');
  await backToCart(b);
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(food)}`, `Envío ${L_(FEE)}`, `Total ${L_(food + FEE + 7)}`], '🔴 G-A6: the cart Total leaves the tip out');
});
// Codex backfill (asm10 reconciliation, P2 on ee6dedd6a): a store WITHOUT offers ignored an already-confirmed address — no flow before the
// checkout ⇒ cartAddr() false ⇒ zero quotes, «· según tu dirección» and a Total that silently left delivery out. The confirmed seed pin
// now prices the cart (the flow seeded exactly as openCheckout seeds it); an UNCONFIRMED seed is still «no address yet» (v6, G-A1)
test('G-A7 (Codex backfill P2): a CONFIRMED address prices the cart before the checkout — «—» for Envío AND Total until the quote lands; never the subtotal as Total', async () => {
  const b = bootCo({ mountOpts: { seedPin: { lat: 15.52, lng: -88.04, confirmed: true } } }); b.ui.cart.inc(b.plain.key); b.ui.render(); await b.click('#cart-bar');
  const food = b.plain.price * 100;
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(food)}`, 'Envío —', 'Total —'], '🔴 G-A7: a confirmed address ⇒ pending «—», never a Total without delivery');
  b.timers.flush(); await settle();
  assert.equal(b.srv.of('quoteOrder').length, 1, '🔴 G-A7: ONE quote for the confirmed address');
  assert.deepEqual(cartRows(b), [`Subtotal ${L_(food)}`, `Envío ${L_(FEE)}`, `Total ${L_(food + FEE + 7)}`], '🔴 G-A7: priced in place');
  const u = bootCo({ mountOpts: { seedPin: { lat: 15.52, lng: -88.04, confirmed: false } } }); u.ui.cart.inc(u.plain.key); u.ui.render(); await u.click('#cart-bar');
  u.timers.flush(); await settle();
  assert.deepEqual(cartRows(u), [`Subtotal ${L_(food)}`, 'Envío · según tu dirección', `Total ${L_(food)}`], '🔴 G-A7: an unconfirmed seed is no address yet (v6)');
  assert.equal(u.srv.of('quoteOrder').length, 0, '🔴 G-A7: nothing asked without a confirmed address');
});

// ── the DESK aside's totals (advisor 11-13 option (a), exact to D-3 r3 frame 2a): «Envío desde L {fee floor}» before a quote (the
// store fee cell's fact), the quote's amount once priced, Total as the cart; the member's struck «Gratis» only through the rule-10
// predicate; no guest line (frame 2a draws the card-only note there instead) ──
const DESK = { view: { desk: () => true } };
const asideRows = (b) => b.qa('.deskcart .ctot .sumrow').map((r) => b.text(r));
test('DA1 frame 2a, before a quote: the aside reads Subtotal · «Envío desde L 45» · Total = the subtotal; nothing quoted', async () => {
  const b = bootCo({ config: { feeFromCents: 4500 }, mountOpts: { ...DESK, authState: () => 'guest' } }); b.ui.cart.inc(b.plain.key); b.ui.render(); await settle();
  const food = b.plain.price * 100;
  assert.deepEqual(asideRows(b), [`Subtotal ${L_(food)}`, 'Envío Envío desde L 45', `Total ${L_(food)}`], '🔴 DA1: frame 2a\'s rows before a quote');
  b.timers.flush(); await settle(); assert.equal(b.srv.of('quoteOrder').length, 0, 'no address ⇒ no quote');
});
test('DA2 frame 2a once priced: the quote\'s Envío and the checkout\'s Total; an edit ⇒ the floor again + «—», then the new quote in place', async () => {
  const b = bootCo({ config: { feeFromCents: 4500 }, mountOpts: { ...DESK, authState: () => 'guest' } });
  await toCheckout(b); await settle(); const coTot = b.text('.ostot .sumrow.tot'), food = b.plain.price * 100;
  b.w.history.back(); await popped(); assert.equal(b.ui.state.screen, 'store', 'premise: back on the store');
  assert.deepEqual(asideRows(b), [`Subtotal ${L_(food)}`, `Envío ${L_(FEE)}`, coTot], '🔴 DA2: priced — the quote\'s Envío, the checkout\'s Total');
  await b.click(b.q('.deskcart .cline [data-rev="1"]'));
  assert.deepEqual(asideRows(b), [`Subtotal ${L_(2 * food)}`, 'Envío Envío desde L 45', 'Total —'], '🔴 DA2: stale ⇒ the floor (a fact) and «—» (never a guessed total)');
  b.timers.flush(); await settle();
  assert.deepEqual(asideRows(b), [`Subtotal ${L_(2 * food)}`, `Envío ${L_(FEE)}`, `Total ${L_(2 * food + FEE + 7)}`], '🔴 DA2: the new quote lands in the aside');
});
test('DA3 rule 10 in the aside: no free-delivery claim without the predicate (guest or member), and never the guest line', async () => {
  for (const [promoFree, auth] of [[false, 'guest'], [true, 'guest'], [false, 'unresolved']]) {
    const b = bootCo({ config: { feeFromCents: 4500, promoFree }, mountOpts: { ...DESK, authState: () => auth } }); b.ui.cart.inc(b.plain.key); b.ui.render(); await settle();
    const t = b.text('.deskcart .ctot');
    assert.ok(!/Gratis|envío es gratis/.test(t) && !b.q('.deskcart .feelnk'), `🔴 DA3 (${promoFree}, ${auth}): no claim, no guest line: ${t}`);
  }
  const p = bootCo({ config: { feeFromCents: 4500, promoFree: true }, mountOpts: { ...DESK, authState: () => 'guest' } });   // PRICED, promo, guest
  await toCheckout(p); await settle(); assert.ok(p.q('.ostot .feelnk'), 'premise: the checkout carries the guest line (v6)');
  p.w.history.back(); await popped();
  assert.ok(/Envío L /.test(p.text('.deskcart .ctot')) && !p.q('.deskcart .feelnk'), `🔴 DA3: priced — the aside never carries the guest line (frame 2a): ${p.text('.deskcart .ctot')}`);
});

// ── PLAN-capp-dish-stats r0 (2), the «%» badge (advisor 11-14: (c) now; «Más pedido» + the upsell wait for 3a's pricing-resolver context):
// D-3 r3 9.1 draws «97 % lo recomienda» (.pill.recp) in the dish's pills — the phone row after the price, the desk card beside its
// tag. N = round(100 × up / votes) from the served dish_stats (the producer's ≥ 20 votes); shown only at N ≥ 80 (advisor, rule 8). The
// fixture is 3a's real chain (fixtures/dish-stats): dish A 19/20 (95 %) in stats_a, 23/24 (96 %) in stats_b; dish B 15/20 (75 %) ──
const DSX = JSON.parse(readFileSync(join(HERE, 'fixtures/dish-stats/dish-stats.json'), 'utf8'));
const dsEnv = (k) => JSON.parse(JSON.stringify(DSX.scenarios[k].envelope));
const keyOfDish = (b, dishId) => { const d = b.ui.menu.dishes.find((x) => x.dish_id === dishId); assert.ok(d, `premise: the served dish ${dishId}`); return d.key; };
test('dish-stats (2) REC1 (9.1): «N % lo recomienda» in the dish\'s pills — the phone row after the price, the desk card — only at N ≥ 80; none below, none without stats', () => {
  for (const mount of [{}, DESK]) {
    const where = mount.view ? 'desk' : 'phone';
    const b = boot('x_pizza', { envelope: dsEnv('stats_a'), mount });
    const a = keyOfDish(b, DSX.ratings.dish_a), bb = keyOfDish(b, DSX.ratings.dish_b), c = keyOfDish(b, DSX.ratings.dish_c);
    const pill = b.q(`#dish-${a} .pills .pill.recp`);
    assert.ok(pill, `🔴 DS-REC1: the badge (${where})`);
    assert.equal(pill.textContent, '95 % lo recomienda', `🔴 DS-REC1: round(100 × 19 / 20) (${where})`);
    if (!mount.view) assert.ok(b.q(`#dish-${a} .prrow + .pills`), 'the phone: after the price (9.1)');
    assert.equal(b.q(`#dish-${bb} .pill.recp`), null, `🔴 DS-REC1: 75 % is no recommendation (${where})`);
    assert.equal(b.q(`#dish-${c} .pill.recp`), null, `🔴 DS-REC1: no stats (below the producer's 20 votes) ⇒ no badge (${where})`);
    assert.equal(boot('x_pizza', { envelope: dsEnv('plain'), mount }).q('.pill.recp'), null, `🔴 DS-REC1: no dish_stats ⇒ no badge anywhere (${where})`);
  }
  const b2 = boot('x_pizza', { envelope: dsEnv('stats_b') });
  assert.equal(b2.q(`#dish-${keyOfDish(b2, DSX.ratings.dish_a)} .pill.recp`).textContent, '96 % lo recomienda', '🔴 DS-REC1: 23 / 24 rounds to 96');
});
test('dish-stats (2) REC2 (rule 8 + frame 12): a dish SOLD OUT keeps the badge\'s slot but never shows it (no visible badge on a sold-out dish; the row never changes height mid-visit)', () => {
  const sold = new Set();
  const b = boot('x_pizza', { envelope: dsEnv('stats_a'), unavailable: sold });
  const a = keyOfDish(b, DSX.ratings.dish_a);
  assert.ok(b.q(`#dish-${a} .pill.recp`) && b.q(`#dish-${a} .pill.recp`).getAttribute('aria-hidden') !== 'true', 'premise: shown while orderable');
  sold.add(a); b.ui.render();
  const p = b.q(`#dish-${a} .pill.recp`);
  assert.ok(p, '🔴 DS-REC2: the slot is kept (the row keeps its height)');
  assert.equal(p.getAttribute('aria-hidden'), 'true', '🔴 DS-REC2: hidden from assistive tech');
  assert.equal(b.w.getComputedStyle(p).visibility, 'hidden', '🔴 DS-REC2: never visible on a sold-out dish');
});

// owed SBS 11-14 (rule 16b, advisor GO): the recommend pill is styled EXACTLY like «Más pedido» — the shot showed it UPPERCASE,
// letter-spaced, indented on its own line (a class collision with v6's «Recomendado» .rec label); the computed style decides
test('dish-stats (2) REC3 (9.1, 16b): «N % lo recomienda» is styled like «Más pedido» — sentence case, no letter-spacing, no indent, the same pill', () => {
  const b = boot('x_pizza', { envelope: dsEnv('xp_orders') }), O = DSX.orders;
  const row = b.q(`#dish-${keyOfDish(b, O.a)} .pills`), pop = row.querySelector('.pill.pop'), rec = row.querySelector('.pill:not(.pop)');
  assert.ok(pop && rec && rec.textContent === '95 % lo recomienda', 'premise: both pills in ONE .pills row');
  const cs = (e) => { const c = b.w.getComputedStyle(e); return { textTransform: c.textTransform, letterSpacing: c.letterSpacing, marginLeft: c.marginLeft, display: c.display, fontSize: c.fontSize, fontWeight: c.fontWeight }; };
  assert.deepEqual(cs(rec), cs(pop), '🔴 DS-REC3: the recommend pill computes the same text style as «Más pedido»');
  assert.equal(b.w.getComputedStyle(rec).textTransform, 'none', '🔴 DS-REC3: sentence case');
});
// ── dish-stats (2a/2b) (advisor 11-14: 3a's provisionContext ⇒ REAL orders' dish_qty through createOrder's dishQtyOf ⇒ the producer):
// D-3 r3 9.1 «Más pedido» (.pill.pop, before «N %») where the dish holds a top_rank; 9.5 «Suelen pedirse juntos» (cart only): the
// union of the cart dishes' pairs ranked by count, ON THE LIVE MENU orderable, not sold, under L 100, not in the cart — at most 3, the
// sheet and the desk aside, decided when the cart opens (no reflow while open); «+» = the store's own add path ──
const lmKey = (b, dishId) => keyOfDish(b, dishId);
test('dish-stats (2a) POP (9.1): «Más pedido» on the store\'s top-3 by 30-day orders (before «N %»), phone row and desk card; an orders_30d-only dish carries none; sold out ⇒ the slot kept hidden', () => {
  for (const mount of [{}, DESK]) {
    const where = mount.view ? 'desk' : 'phone', O = DSX.orders;
    const b = boot('x_pizza', { envelope: dsEnv('xp_orders'), mount });
    const pills = (id) => [...b.qa(`#dish-${keyOfDish(b, id)} .pills .pill`)].map((p) => p.textContent);
    assert.deepEqual(pills(O.a), ['Más pedido', '95 % lo recomienda'], `🔴 DS-POP: top_rank 1, «Más pedido» first (${where})`);
    assert.deepEqual(pills(O.b), ['Más pedido'], `🔴 DS-POP: top_rank 2 (75 % is no recommendation) (${where})`);
    assert.deepEqual(pills(O.d), ['Más pedido'], `🔴 DS-POP: top_rank 3 (${where})`);
    assert.deepEqual(pills(O.e), [], `🔴 DS-POP: 21 orders but not top 3 ⇒ none (${where})`);
  }
  const sold = new Set(); const b = boot('x_pizza', { envelope: dsEnv('xp_orders'), unavailable: sold }); const k = keyOfDish(b, DSX.orders.d);
  sold.add(k); b.ui.render();
  const p = b.q(`#dish-${k} .pill.pop`); assert.ok(p && p.getAttribute('aria-hidden') === 'true' && b.w.getComputedStyle(p).visibility === 'hidden', '🔴 DS-POP: sold out ⇒ kept, hidden');
});
const upsellCards = (b, scope = '#layer') => [...b.qa(`${scope} .upsell .ucard`)].map((c) => [c.dataset.id, c.querySelector('.nm').textContent, c.querySelector('.pr').textContent]);
function lmCart(extra = {}) {
  const b = boot('la_musa', { envelope: dsEnv('lm_pairs'), ...extra });
  b.ui.cart.inc(lmKey(b, DSX.la_musa.main)); b.ui.render();
  return b;
}
test('dish-stats (2b) UPS1 (9.5): the cart sheet\'s «Suelen pedirse juntos» = the main\'s pairs by count (Toña 17, Coca Cola 16, Salvavida 15), names + live prices, before the totals; «+» adds through the store\'s path and the list does NOT reflow; the next open drops the one now in the cart', () => {
  const b = lmCart(); const L = DSX.la_musa;
  b.click('#cart-bar');
  assert.equal(b.q('#layer .upsell h3') && b.q('#layer .upsell h3').textContent, 'Suelen pedirse juntos', '🔴 DS-UPS: 9.5\'s section');
  const ids = upsellCards(b).map((c) => c[0]), want = [L.toña, L.coca, L.salva].map((d) => lmKey(b, d));
  assert.deepEqual(ids, want, '🔴 DS-UPS: ranked by co-orders, at most 3');
  const kids = [...b.q('#layer .sheet').querySelectorAll('.upsell, .ctot')].map((e) => e.className.split(' ')[0]);
  assert.deepEqual(kids, ['upsell', 'ctot'], 'before the totals (9.5)');
  const before = b.ui.cart.count();
  b.click(`#layer .ucard[data-id="${lmKey(b, L.coca)}"]`);
  assert.equal(b.ui.cart.count(), before + 1, '🔴 DS-UPS: «+» adds ONE (the store\'s inc)');
  assert.deepEqual(upsellCards(b).map((c) => c[0]), want, '🔴 DS-UPS: no reflow while the sheet is open (Q3, rule 7)');
  b.click('#layer [data-act="cartclose"]'); b.click('#cart-bar');
  assert.deepEqual(upsellCards(b).map((c) => c[0]), [L.toña, L.salva].map((d) => lmKey(b, d)), '🔴 DS-UPS: the next open leaves out what the cart now holds');
});
// owed SBS 11-14 (advisor GO): the card's «+» overlaps the photo's bottom-right corner (it sat top-left: the base .qty-add-btn has no
// position — the store's thumb gives it), and a long name is CLAMPED to 2 lines with the 2-line height reserved on EVERY card (16b beats
// the mockup's ellipsis; the row stays even), the price on its own line
test('dish-stats (2b) UPS6 (9.5, 16b): the «+» pinned to the photo\'s bottom-right; the name a 2-line clamp, 2 lines reserved on every card; the price its own line', () => {
  const b = lmCart(); b.click('#cart-bar');
  const cards = b.qa('#layer .upsell .ucard'); assert.equal(cards.length, 3, 'premise: three cards');
  for (const c of cards) {
    const add = b.w.getComputedStyle(c.querySelector('.ph .qty-add-btn')), nm = b.w.getComputedStyle(c.querySelector('.nm')), pr = b.w.getComputedStyle(c.querySelector('.pr'));
    assert.deepEqual([add.position, add.right, add.bottom], ['absolute', '6px', '6px'], '🔴 DS-UPS6: «+» at the photo\'s bottom-right');
    assert.equal(nm.whiteSpace === 'nowrap', false, '🔴 DS-UPS6: the name may wrap (never a one-line ellipsis)');
    assert.equal(parseFloat(nm.minHeight), 2 * 1.25 * parseFloat(nm.fontSize), '🔴 DS-UPS6: two lines reserved on every card (line-height 1.25)');
    assert.equal(nm.getPropertyValue('-webkit-line-clamp'), '2', '🔴 DS-UPS6: at most two lines');
    assert.equal(pr.display, 'block', 'the price on its own line');
  }
});
test('dish-stats (2b) UPS2: no stats ⇒ no section; a SOLD partner and one whose LIVE price rose to L 100+ since the daily publish are left out', () => {
  const plain = boot('la_musa', { envelope: dsEnv('lm_plain') }); plain.ui.cart.inc(keyOfDish(plain, DSX.la_musa.main)); plain.ui.render(); plain.click('#cart-bar');
  assert.equal(plain.q('#layer .upsell'), null, '🔴 DS-UPS: no data ⇒ no section (never a placeholder)');
  const L = DSX.la_musa, sold = new Set();
  const s = lmCart({ unavailable: sold }); sold.add(lmKey(s, L.toña)); s.ui.render(); s.click('#cart-bar');
  assert.deepEqual(upsellCards(s).map((c) => c[0]), [L.coca, L.salva].map((d) => lmKey(s, d)), '🔴 DS-UPS: a sold partner is left out');
  const env = dsEnv('lm_pairs'); env.menu.dishes.find((d) => d.dish_id === L.toña).price = 120;   // the price moved since the publish (as the repriced cells do)
  const p = boot('la_musa', { envelope: env }); p.ui.cart.inc(keyOfDish(p, L.main)); p.ui.render(); p.click('#cart-bar');
  assert.deepEqual(upsellCards(p).map((c) => c[0]), [L.coca, L.salva].map((d) => keyOfDish(p, d)), '🔴 DS-UPS: a partner now at L 100+ is left out (the LIVE price)');
});
test('dish-stats (2b) UPS3 (9.5 desk): the desk aside carries the same section right before its totals', () => {
  const b = lmCart({ mount: DESK }); const L = DSX.la_musa;
  assert.deepEqual(upsellCards(b, '.deskcart').map((c) => c[0]), [L.toña, L.coca, L.salva].map((d) => lmKey(b, d)), '🔴 DS-UPS desk: the aside');
  const kids = [...b.q('.deskcart').children].map((e) => e.className.split(' ')[0]);
  assert.equal(kids.indexOf('upsell') + 1, kids.indexOf('ctot'), 'right before the totals (9.5)');
});
test('dish-stats (2b) UPS4: two mains in the cart ⇒ the UNION of their pairs, each partner at its best count, ranked (Sprite 18, Toña 17, Coca Cola 16 over Agua 16 by id) and capped at 3', () => {
  const L = DSX.la_musa, b = lmCart(); const m2 = lmKey(b, L.main2);
  assert.ok(m2 && b.q(`#dish-${m2} [data-act="inc"]`), 'premise: the second main is a plain dish (its own «+»)');
  b.ui.cart.inc(m2); b.ui.render(); b.click('#cart-bar');
  assert.deepEqual(upsellCards(b).map((c) => c[0]), [L.sprite, L.toña, L.coca].map((d) => lmKey(b, d)), '🔴 DS-UPS: the union, ranked, at most 3');
});
test('dish-stats (2b) UPS5: a partner that became a CHOICE item on the live menu since the publish (the real noodle_01 shape: variant_items + variantOf rows) is never upsold — its «+» would need the dialog', () => {
  // the real chain never SERVES a launcher partner (3a's producer drops partners at L 100+, and the only launcher, noodle_01, is L 307+;
  // a variant-keyed order pairs nothing) — the live case is the merchant making a served drink a choice item after the daily publish
  const L = DSX.la_musa, env = dsEnv('lm_pairs'), m = env.menu, real = m.dishes.find((d) => d.id === 'noodle_01_sin');
  assert.ok(real && m.variant_items && m.variant_items.noodle_01, 'premise: the served launcher shape');
  const coca = m.dishes.find((d) => d.dish_id === L.coca);
  assert.ok(coca && coca.price < 100, 'premise: the partner stays under L 100');
  const vids = ['355', '600'].map((ml) => `${coca.id}_${ml}`);
  m.variant_items[coca.id] = { label: 'Tamaño', basePrice: coca.price, variantIds: vids };
  vids.forEach((id, i) => m.dishes.push({ ...real, id, cat: coca.cat, name: `${coca.name} - ${['355', '600'][i]} ml`, price: coca.price + 10 * i, variantOf: coca.id, choice: `${['355', '600'][i]} ml`, dish_id: id }));
  const b = boot('la_musa', { envelope: env }); b.ui.cart.inc(keyOfDish(b, L.main)); b.ui.render();
  assert.ok(b.q(`#dish-${keyOfDish(b, L.coca)} [data-act="open"].qty-add-btn, #dish-${keyOfDish(b, L.coca)} .qty-add-btn[data-act="open"]`), 'premise: Coca Cola is now a choice launcher on the store');
  b.click('#cart-bar');
  assert.deepEqual(upsellCards(b).map((c) => c[0]), [L.toña, L.salva].map((d) => keyOfDish(b, d)), '🔴 DS-UPS: a launcher partner is never upsold');
});
// owed SBS 11-14 (advisor): the LONG-NAME upsell card through the REAL publish — 3a's provisionBrand inputTransform (2759d0f4c) renames
// la_musa soft_04 in the real candidate; the fixture's other scenarios are byte-identical to the 9ca6e61b7 generation
test('dish-stats (2b) UPS7 (16b): a long-named pair (published through the real path) reaches the upsell row, whole, in the 2-line clamped name', () => {
  assert.equal(DSX.source.commit, '2759d0f4ce1d796d0552977ce585e63392725c6d', 'the producing commit: 3a feat/capp-offers-3a (provisionBrand inputTransform)');
  const { execFileSync } = require('node:child_process');
  assert.equal(execFileSync('git', ['rev-parse', `${DSX.source.commit}:xpizza-functions/contract/capp/capture.mjs`], { cwd: ROOT, encoding: 'utf8' }).trim(), DSX.source.blobs['contract/capp/capture.mjs'], '🔴 UPS7: the generator\'s capture.mjs is the pinned blob');
  const L = DSX.scenarios.lm_pairs_long, LONG = L.long_name;
  assert.ok(LONG.length > 30 && JSON.stringify(L.envelope.menu).includes(LONG) && !JSON.stringify(DSX.scenarios.lm_pairs.envelope.menu).includes(LONG), 'premise: only the transformed publish serves it');
  const b = boot('la_musa', { envelope: J(L.envelope) }); b.ui.cart.inc(lmKey(b, DSX.la_musa.main2)); b.ui.render(); b.click('#cart-bar');
  const names = [...b.qa('#layer .upsell .ucard .nm')].map((n) => n.textContent);
  assert.ok(names.includes(LONG), `🔴 UPS7: the long name is the card's whole text (the clamp is CSS, never a cut string): ${names.join(' | ')}`);
  const nm = [...b.qa('#layer .upsell .ucard .nm')].find((n) => n.textContent === LONG);
  assert.equal(b.w.getComputedStyle(nm).getPropertyValue('-webkit-line-clamp'), '2', 'clamped to two lines');
});

// ── PLAN-capp-marketing-offers Slice A (advisor 11-14; owner-approved MOCKUP-capp-offers-calm-vs-loud 5 A + MOCKUP-capp-marketing-offers
// frames 1 / 2 / 4; copy approved 11-14): the quotes are 5f's REAL quoteOrder responses for THIS cart (fixtures/offer-quote) ──
const OQ = JSON.parse(readFileSync(join(HERE, 'fixtures/offer-quote/offer-quote.json'), 'utf8'));
const OQ_CART = JSON.parse(readFileSync(join(HERE, 'fixtures/offer-quote/cart.json'), 'utf8'));
const OCX2 = JSON.parse(readFileSync(join(HERE, 'fixtures/offer-changed/offer-changed.json'), 'utf8'));
const CAPP_OFF_BASE = 'ca2b4415c39da8a3968df4f9db49161b85a50345';   // feat/capp-offer-changed: the capp before Slice A (the OFF golden's «today»)
const { refLoader } = await import('./test/ref-require.mjs');
const { execFileSync } = await import('node:child_process');
// the quote answers ONLY the fixture's cart (the real body the capp sends), with the scenario for the body's mode
const oqServer = (pick) => (body) => {
  assert.deepEqual(body.items.map(({ name, qty, price, subtotal }) => ({ name, qty, price, subtotal })), OQ_CART.items.map(({ name, qty, price, subtotal }) => ({ name, qty, price, subtotal })), 'premise: the quoted cart is the fixture\'s');
  return { status: 200, json: OQ.scenarios[pick(body)] };
};
async function oqCheckout(b) { b.ui.cart.inc(OQ_CART.key); b.ui.cart.inc(OQ_CART.key); b.ui.render(); await b.click('#cart-bar'); await b.click('[data-act="checkout"]'); await settle(); }
const rowsOf = (b, sel) => b.qa(`${sel} .sumrow`).map((r) => b.text(r));
test('offers 5 A: the checkout\'s «Descuento · 2 por 1 − L 340» row between Envío and Total, from the quote; Subtotal GROSS; Total = the quote\'s net', async () => {
  const b = bootCo({ script: { quoteOrder: [oqServer(() => 'BOGO_DEL')] } });
  assert.equal(b.plain.key, OQ_CART.key, 'premise: the fixture\'s dish is the harness\'s plain dish');
  await oqCheckout(b);
  assert.deepEqual(rowsOf(b, '.ostot'), ['Subtotal L 680', 'Envío L 60', 'Descuento · 2 por 1 − L 340', 'Total L 400'], '🔴 OF-UI-ROW: the drawn rows, in order');
  const row = b.qa('.ostot .sumrow')[2];
  assert.deepEqual([row.querySelector('.lbl').firstChild.nodeValue, row.querySelector('.lbl .ty').textContent, row.lastElementChild.className], ['Descuento', ' · 2 por 1', 'free'], 'the word in ink, the type muted, the amount in the «Gratis» green');
  assert.ok(!b.text('.ostot').includes(OQ.scenarios.BOGO_DEL.offer.name), 'never the merchant-typed name');
});
test('offers 5 A: the lps / pct labels from the quote\'s own amounts (5f f992c28a7); the envío offer ⇒ no row, the v6 struck fee + «Gratis»', async () => {
  const l = bootCo({ script: { quoteOrder: [oqServer(() => 'LPS_DEL')] } }); await oqCheckout(l);
  assert.deepEqual(rowsOf(l, '.ostot'), ['Subtotal L 680', 'Envío L 60', 'Descuento · Pedido desde L 600 − L 50', 'Total L 690'], '🔴 OF-UI-LPS');
  const p = bootCo({ script: { quoteOrder: [oqServer(() => 'PCT_DEL')] } }); await oqCheckout(p);
  assert.deepEqual(rowsOf(p, '.ostot'), ['Subtotal L 680', 'Envío L 60', 'Descuento · 15 % − L 102', 'Total L 638'], '🔴 OF-UI-PCT');
  const e = bootCo({ script: { quoteOrder: [oqServer(() => 'ENVIO_DEL')] } }); await oqCheckout(e);
  assert.deepEqual(rowsOf(e, '.ostot'), ['Subtotal L 680', 'Envío L 60 Gratis', 'Total L 680'], '🔴 OF-UI-ENVIO: the envío offer is the Envío row, never a Descuento row');
  assert.ok(e.q('.ostot .strike') && !e.q('.ostot .lbl'), 'struck fee, no Descuento row');
});
test('offers 5 A: the cart sheet reads the SAME quote — the same Descuento row, Total = the quote\'s net', async () => {
  const b = bootCo({ script: { quoteOrder: [oqServer(() => 'BOGO_DEL')] } });
  await oqCheckout(b); b.w.history.back(); await popped();   // device back: «Entrega & Pago» → the cart sheet (S2b r2), the flow + its quote kept
  assert.deepEqual(rowsOf(b, '#layer .ctot'), ['Subtotal L 680', 'Envío L 60', 'Descuento · 2 por 1 − L 340', 'Total L 400'], '🔴 OF-UI-CART');
});
// THE OFF GOLDEN: with no offer in the quote (offers off, or none applying) every money surface is BYTE-IDENTICAL to the capp before
// Slice A — the base commit's own files (index.html, capp.css, capp-ui.js …, capp-checkout.js, capp-api.js), same script, same steps
test('offers OFF golden: no offer ⇒ the checkout and the cart sheet are byte-identical to the base commit\'s', async () => {
  const base = (f) => execFileSync('git', ['cat-file', 'blob', `${CAPP_OFF_BASE}:customer-app/${f}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
  const R = refLoader(ROOT, CAPP_OFF_BASE);
  const run = async (o) => {
    const b = bootCo({ script: { quoteOrder: [oqServer(() => 'OFF_DEL')] }, ...o });
    const store0 = b.q('#app').innerHTML; await b.click(`.qty-add-btn[data-id="${OQ_CART.key}"]`); b.timers.flush(); await settle(); const store1 = b.q('#app').innerHTML;
    const pq = b.srv.of('quoteOrder').length;
    await b.click('[data-act="mode"][data-val="pickup"]'); await b.click('#cart-bar'); const pick = b.q('#layer').innerHTML; b.w.history.back(); await popped();
    await b.click('[data-act="mode"][data-val="delivery"]'); b.ui.cart.inc(OQ_CART.key); b.ui.render(); await b.click('#cart-bar'); await b.click('[data-act="checkout"]'); await settle();
    const co = b.q('.screen').innerHTML; b.w.history.back(); await popped();
    return { store0, store1, pq, pick, co, cart: b.q('#layer').innerHTML };
  };
  for (const k of ['OFF_DEL', 'UNDER_DEL']) assert.ok(!('offer' in OQ.scenarios[k]), `premise: ${k} carries no offer`);
  const tip = await run({}), raw = await run({ src: base, CK: R.require('customer-app/capp-checkout.js'), CA: R.require('customer-app/capp-api.js') });
  assert.ok(raw.co.includes('Total') && raw.cart.includes('Total'), 'premise: both surfaces drawn');
  // rule 11 (aeb489237, merged in at 8839193d9) is the ONE proven difference from the base (advisor 11-15, the full-output diff): the
  // base's lone «≈ 30 min» is mapped to the tip's window, and the per-surface counts pin that nothing else can hide behind the mapping
  const ETA_WAS = '<span>≈ 30 min', ETA_NOW = '<span>30–45 min', SURF = ['store0', 'store1', 'pick', 'co', 'cart'];
  const cnt = (s, x) => s.split(x).length - 1;
  assert.deepEqual([SURF.map((k) => cnt(raw[k], ETA_WAS)), SURF.map((k) => cnt(tip[k], ETA_NOW))], [[1, 1, 0, 1, 0], [1, 1, 0, 1, 0]], '🔴 OF-OFF-ETA: the rule-11 window is the only mapped span, once per surface that draws it');
  // the offers-SBS follow-up NB-1 (advisor 11-15) is the other mapped difference: «3D Secure»'s no-break space, once, on the checkout
  // (LF-1 changes nothing here: this world has no logo, so its chip is already the initials plate)
  const NB_WAS = '3D Secure', NB_NOW = '3D&nbsp;Secure';
  assert.deepEqual([SURF.map((k) => cnt(raw[k], NB_WAS)), SURF.map((k) => cnt(tip[k], NB_NOW))], [[0, 0, 0, 1, 0], [0, 0, 0, 1, 0]], '🔴 OF-OFF-NB: NB-1 is the only other mapped span');
  const was = { ...raw, ...Object.fromEntries(SURF.map((k) => [k, raw[k].replace(ETA_WAS, ETA_NOW).replace(NB_WAS, NB_NOW)])) };
  assert.equal(tip.store0, was.store0, '🔴 OF-OFF-GOLDEN: the store page');
  assert.equal(tip.store1, was.store1, '🔴 OF-OFF-GOLDEN: the store page after an add');
  assert.deepEqual([tip.pq, was.pq], [0, 0], '🔴 OF-OFF-NOQUOTE: a store without offers asks nothing on the store page');
  assert.equal(tip.pick, was.pick, '🔴 OF-OFF-GOLDEN: the pickup cart sheet');
  assert.equal(tip.co, was.co, '🔴 OF-OFF-GOLDEN: the checkout');
  assert.equal(tip.cart, was.cart, '🔴 OF-OFF-GOLDEN: the cart sheet');
});
// NB-1 (the offers SBS 11-15, defect B, rule 16b): at 390 the card option broke as «PixelPay (3D / Secure).» — the name is ONE unit
test('NB-1 (16b): «3D Secure» never breaks across lines — the checkout joins it with a no-break space', async () => {
  const b = bootCo({ script: { quoteOrder: [oqServer(() => 'OFF_DEL')] } });
  await oqCheckout(b);
  const t = b.q('.screen').textContent;
  assert.ok(t.includes('PixelPay (3D'), 'premise: the card option is drawn');
  assert.ok(t.includes('(3D Secure).') && !t.includes('3D Secure'), '🔴 NB-1: the card option joins «3D Secure» with a no-break space');
  assert.ok(!readFileSync(join(HERE, 'capp-ui.js'), 'utf8').includes('3D Secure'), '🔴 NB-1: no breakable «3D Secure» left in capp-ui.js (the saved-tender row too)');
});
// Q3 (frame 4): the order refused offer_changed (5f's REAL bodies) ⇒ the checkout re-quotes; a HIGHER Total asks «Confirmar» / «Volver»
async function ocFilled(b) {
  await oqCheckout(b);
  await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  await b.type('#f-details', 'Portón negro'); await b.type('#f-name', 'Ana'); await b.type('#f-phone', '9999 0000');
  await b.click('[data-act="pay"][data-val="cash"]');
}
for (const form of ['cash_cap', 'gate']) test(`offers Q3 (${form}): offer_changed ⇒ re-quote ⇒ «La oferta ya no está disponible · Tu total ahora es L 740.»; «Confirmar» places at THAT Total; a second one is the generic sheet`, async () => {
  let phase = 'BOGO_DEL';
  const refusal = { status: OCX2.scenarios[form].status || 409, json: OCX2.scenarios[form].body };
  const b = bootCo({ script: { quoteOrder: [oqServer(() => phase)], createOrder: [refusal, refusal] } });
  await ocFilled(b);
  assert.equal(b.text('.ostot .sumrow.tot'), 'Total L 400', 'premise: priced with the offer');
  phase = 'UNDER_DEL';   // the offer is gone: the server's next quote has none
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
  assert.equal(b.srv.of('createOrder')[0].body.expected_net_cents, 40000, 'premise: sent at the offer\'s Total');
  const { clock: _alertIcon, ...sh } = sheetOf(b);   // the warn icon (v6 .errsheet, #i-alert)
  assert.deepEqual(sh, { label: 'La oferta ya no está disponible', h2: 'La oferta ya no está disponible', p: 'Tu total ahora es L 740.', icon: 'icon warn',
    acts: [['primary', 'Confirmar', 'oc-confirm'], ['btn2 wide', 'Volver', 'lclose']] }, '🔴 OF-SHEET: frame 4, the re-quoted Total');
  assert.deepEqual(rowsOf(b, '.ostot'), ['Subtotal L 680', 'Envío L 60', 'Total L 740'], 'under the sheet: the checkout re-rendered without the Descuento row');
  assert.equal(b.srv.of('createOrder').length, 1, '🔴 OF-NORESEND: nothing re-sent before «Confirmar»');
  await b.click('#layer [data-act="oc-confirm"]'); await b.click('#layer [data-act="placing-go"]'); await settle();
  assert.equal(b.srv.of('createOrder').length, 2, 'Confirmar places');
  assert.equal(b.srv.of('createOrder')[1].body.expected_net_cents, 74000, '🔴 OF-CONFIRM: at the re-quoted Total, never the old one');
  assert.equal(b.text('#layer .errsheet h2'), 'No pudimos enviar tu pedido', '🔴 OF-NOLOOP: a second offer_changed for the same order is the generic sheet');
});
test('offers Q3: «Volver» closes the sheet over the re-priced checkout; an equal-or-lower re-quote shows no sheet at all', async () => {
  let phase = 'BOGO_DEL';
  const refusal = { status: 409, json: OCX2.scenarios.cash_cap.body };
  const b = bootCo({ script: { quoteOrder: [oqServer(() => phase)], createOrder: [refusal] } });
  await ocFilled(b); phase = 'UNDER_DEL';
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
  await b.click('#layer [data-act="lclose"]');
  assert.equal(b.q('#layer').innerHTML, '', 'Volver closes the sheet');
  assert.equal(b.text('.ostot .sumrow.tot'), 'Total L 740', 'the checkout shows the re-quoted Total');
  const s = bootCo({ script: { quoteOrder: [oqServer(() => 'BOGO_DEL')], createOrder: [refusal] } });
  await ocFilled(s); await ctaPlace(s); await s.click('#layer [data-act="placing-go"]'); await settle();
  assert.equal(s.q('#layer .errsheet'), null, '🔴 OF-LOWER: the same (or a lower) Total ⇒ no sheet, just the checkout');
  assert.equal(s.text('.ostot .sumrow.tot'), 'Total L 400');
});
test('offers fixture cart: cart.json is still the capp\'s REAL quote-body items for 2× the plain dish (re-derived, no drift)', async () => {
  const { cartOf } = await import('./fixtures/offer-quote/cart-of.mjs');
  assert.deepEqual(await cartOf(), OQ_CART, '🔴 OQ-CART: regenerate cart.json and the offer-quote fixture');
});

// ── Slice A part 2: the store page of a store WITH offers — the menu's `offers` are 3a's REAL selectOffers (capp-offers-3a 9a6d4a78d,
// loaded from its ref) over the marketing_live mirror 5f's world left (fixtures/offer-quote `live`) ──
const A3 = execFileSync('git', ['rev-parse', '9a6d4a78d'], { cwd: ROOT, encoding: 'utf8' }).trim();
const SERVE = refLoader(ROOT, A3).require('xpizza-functions/catalog/offers-serve.js');
const offersEnv = (live) => { const L = OQ.live[live]; const offers = SERVE.selectOffers({ on: true, live: L.raw }, L.now_ms); assert.ok(Array.isArray(offers) && offers.length, `premise: 3a serves ${live}`);
  const e = PROV.x_pizza.envelope; return { ...e, menu: { ...e.menu, offers } }; };
const OF_SEED = { lat: 15.52, lng: -88.04, confirmed: true };
const addTwo = async (b) => { await b.click(`.qty-add-btn[data-id="${OQ_CART.key}"]`); await b.click(`.qty-ctrl-btn[data-act="inc"][data-id="${OQ_CART.key}"]`); };
const nudge = (b) => { const el = b.q('#offer-nudge'); return el ? { on: el.classList.contains('on'), text: b.text(el), tag: !!el.querySelector('path[d^="M3 11V4"]') } : null; };
const quoteLand = async (b) => { b.timers.flush(); await settle(); };
test('offers part 2: the served `offers` pin — 3a\'s offers-serve.js blob at its ref; the capp reads the key, never 3a\'s files', () => {
  assert.equal(A3, execFileSync('git', ['rev-parse', '9a6d4a78d^{commit}'], { cwd: ROOT, encoding: 'utf8' }).trim());
  assert.equal(refLoader(ROOT, A3).blob('xpizza-functions/catalog/offers-serve.js'), '8f907530763cfda3ac60b650317d59be4405dce0', '🔴 OF-3A-PIN: offers-serve.js at 9a6d4a78d');
  const m = require('./capp-menu.js').adaptMenu(offersEnv('BOGO'));
  assert.deepEqual(m.offers.map((o) => o.type), ['bogo'], 'the adapted menu carries the served offers');
  assert.deepEqual(require('./capp-menu.js').adaptMenu(PROV.x_pizza.envelope).offers, [], 'no key ⇒ none');
});
test('offers 3 A met: a store with an offer quotes its cart on the store page (debounced) ⇒ «Ahorrás L 340 · 2 por 1» above the pill, the slot reserved', async () => {
  const b = bootCo({ envelope: offersEnv('BOGO'), mountOpts: { seedPin: OF_SEED }, script: { quoteOrder: [oqServer(() => 'BOGO_DEL')] } });
  assert.deepEqual(nudge(b), { on: false, text: '', tag: false }, 'the reserved slot, empty (no reflow when it fills)');
  assert.ok(b.q('.storewrap').classList.contains('offers'), 'the content keeps its padding for the line');
  await addTwo(b);
  assert.equal(b.srv.of('quoteOrder').length, 0, '🔴 OF-DEBOUNCE: nothing asked before the timer');
  await quoteLand(b);
  assert.equal(b.srv.of('quoteOrder').length, 1, 'ONE request for the burst');
  assert.deepEqual(nudge(b), { on: true, text: 'Ahorrás L 340 · 2 por 1', tag: false }, '🔴 OF-NUDGE-MET');
  assert.equal(b.qa('#cart-bar .cart-pill-text')[1].textContent, 'L 680', '🔴 OF-PILL-GROSS: the pill stays the cart\'s GROSS subtotal in the met state (advisor 11-14 (i), rule 7)');
});
test('offers 3 A under the minimum: «Agregá L 320 para L 50 menos» from the quote\'s offer_next (the tag icon)', async () => {
  const b = bootCo({ envelope: offersEnv('LPS_UNDER'), mountOpts: { seedPin: OF_SEED }, script: { quoteOrder: [oqServer(() => 'UNDER_DEL')] } });
  await addTwo(b); await quoteLand(b);
  assert.deepEqual(nudge(b), { on: true, text: 'Agregá L 320 para L 50 menos', tag: true }, '🔴 OF-NUDGE-NEXT');
});
test('offers 3 A perf: the previous line stays ONLY while the newer quote is in flight; a settled newer quote (failed) leaves no stale line', async () => {
  let release; const held = new Promise((r) => { release = r; });
  const b = bootCo({ envelope: offersEnv('BOGO'), mountOpts: { seedPin: OF_SEED }, script: { quoteOrder: [oqServer(() => 'BOGO_DEL'), async () => { await held; return { status: 503, json: { ok: false } }; }] } });
  await addTwo(b); await quoteLand(b);
  assert.equal(nudge(b).text, 'Ahorrás L 340 · 2 por 1', 'premise: met');
  await b.click('[data-act="mode"][data-val="pickup"]'); await quoteLand(b);
  assert.equal(b.srv.of('quoteOrder').length, 2, 'premise: the newer quote is in flight');
  assert.deepEqual(nudge(b), { on: true, text: 'Ahorrás L 340 · 2 por 1', tag: false }, 'in flight: the previous text holds (no blink)');
  release(); await settle(); b.timers.flush(); await settle();
  assert.deepEqual(nudge(b), { on: false, text: '', tag: false }, '🔴 OF-NUDGE-STALE: a stale line never survives a settled newer quote');
});
test('offers (b): a pickup cart of a store with an offer quotes like delivery — «—» until it lands, then the cart Total = the checkout Total (BOGO pickup)', async () => {
  const b = bootCo({ envelope: offersEnv('BOGO'), script: { quoteOrder: [oqServer((body) => (body.mode === 'pickup' ? 'BOGO_PICK' : 'BOGO_DEL'))] } });
  await b.click('[data-act="mode"][data-val="pickup"]');
  await addTwo(b); await b.click('#cart-bar');
  assert.equal(b.text('#layer .ctot .sumrow.tot'), 'Total —', '🔴 OF-PICK-CART: the Total reserved «—» until the quote lands');
  await quoteLand(b);
  assert.deepEqual(rowsOf(b, '#layer .ctot'), ['Subtotal L 680', 'Descuento · 2 por 1 − L 340', 'Total L 340'], '🔴 OF-PICK-CART');
  await b.click('[data-act="checkout"]'); await settle();
  assert.equal(b.text('.ostot .sumrow.tot'), 'Total L 340', '🔴 OF-PICK-EQ: the pickup cart Total = the checkout Total');
});
test('offers part 2: the menu fingerprint leaves out `offers` (an offers-only refresh is the SAME menu); no key ⇒ the same bytes as before', async () => {
  const base = PROV.x_pizza.envelope, on = offersEnv('BOGO');
  const fp = (e) => CK.menuFingerprint(e);
  assert.equal(await fp(on), await fp(base), '🔴 OF-FP: offers never change the menu content');
  const R = refLoader(ROOT, CAPP_OFF_BASE).require('customer-app/capp-checkout.js');
  assert.equal(await fp(base), await R.menuFingerprint(base), 'no offers ⇒ the base commit\'s fingerprint');
  assert.notEqual(await fp({ ...base, menu: { ...base.menu, categories: [] } }), await fp(base), 'premise: content still counts');
});
// ── 4 B3 (advisor 11-14 scope): the strike needs the SERVER's own rules (OfferRules = 5f's marketing/offer-rules.js, synced) — until
// that module is on the page the sheet is today's, byte for byte; the strike cells follow the module's SHA ──
const OR = require('./offer-rules.js');   // the synced copy of 5f's marketing/offer-rules.js (fed4eb9ce)
const B3_NOW = () => new Date(OQ.live.BOGO.now_ms);   // inside the fixture offer's window (5f's world clock)
const sheetAt2 = async (b) => { await b.click(`.txtbtn[data-id="${OQ_CART.key}"]`); await b.click('#detail-step [data-delta="1"]'); return { body: b.q('#detail-scroll').innerHTML, cta: b.text('#detail-cta') }; };
test('offers 4 B3: no OfferRules on the page ⇒ no pill, no strike — the offered dish\'s sheet at 2 is today\'s (never a guessed price)', async () => {
  const b = bootCo({ envelope: offersEnv('BOGO'), noRules: true, now: B3_NOW }), s = await sheetAt2(b);
  assert.equal(b.q('#detail-scroll .detail-pricerow'), null, '🔴 B3-NORULES: no price row without the server\'s rules');
  assert.equal(s.cta, `Agregar · L ${2 * OQ_CART.items[0].price}`, 'the button: today\'s gross pair');
  const base = (f) => execFileSync('git', ['cat-file', 'blob', `${CAPP_OFF_BASE}:customer-app/${f}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
  const R = refLoader(ROOT, CAPP_OFF_BASE);
  const was = await sheetAt2(bootCo({ envelope: offersEnv('BOGO'), now: B3_NOW, src: base, CK: R.require('customer-app/capp-checkout.js'), CA: R.require('customer-app/capp-api.js') }));
  assert.deepEqual(s, was, '🔴 B3-NORULES: byte-identical to the base commit\'s sheet');
});
test('offers 4 B3 model: bogoPreview without rules / with several offers / not offered ⇒ null (the provable case only)', () => {
  const offers = offersEnv('BOGO').menu.offers, key = OQ_CART.items[0].item_key, base = { offers, key, priceCents: 34000, n: 2, cartUnits: [], nowMs: OQ.live.BOGO.now_ms };
  assert.equal(CK.bogoPreview({ ...base, rules: null }), null, '🔴 B3-NORULES-MODEL');
  assert.ok(CK.bogoPreview({ ...base, rules: OR }).strike, 'premise: the provable case strikes');
  assert.equal(CK.bogoPreview({ ...base, rules: OR, offers: [...offers, ...offers] }), null, '🔴 B3-ONE: two served offers ⇒ no strike');
  assert.equal(CK.bogoPreview({ ...base, rules: OR, key: 'Otra' }), null, 'a dish outside the offer');
  assert.equal(CK.pricingKeyOf({ item_key: 'K', name: 'N', id: 7 }, 'id'), 'K', 'item_key wins');
  assert.deepEqual([CK.pricingKeyOf({ name: 'N', id: 7 }, 'id'), CK.pricingKeyOf({ name: 'N', id: 7 }, 'name'), CK.pricingKeyOf({ name: 'N', id: 7 }, null)], ['7', 'N', null], 'else the availIdentity field; unknown ⇒ none');
});
test('offers 4 B3: offer-rules.js is 5f\'s server module BYTE-IDENTICAL (fed4eb9ce, blob pinned) — rule 4, never a client copy', () => {
  const F5 = 'fed4eb9ce7ba2e28d48f9812ab3d968006b0f40e', blob = execFileSync('git', ['hash-object', join(HERE, 'offer-rules.js')], { cwd: ROOT, encoding: 'utf8' }).trim();
  assert.equal(blob, 'd496d1f456e74ba75659039db3bec786c72a8d7d', '🔴 OR-PIN: the synced copy\'s blob');
  assert.equal(blob, execFileSync('git', ['rev-parse', `${F5}:xpizza-functions/marketing/offer-rules.js`], { cwd: ROOT, encoding: 'utf8' }).trim(), '🔴 OR-PIN: = the server module at 5f');
  for (const f of ['index.html', 'shell.html']) assert.ok(readFileSync(join(HERE, f), 'utf8').includes('<script src="offer-rules.js"></script>'), `${f} loads it`);
});
test('offers 4 B3 parity: the sheet\'s saving = what 5f\'s REAL offerFor discounts for the cart + n units minus the cart alone (fixture live offer)', () => {
  const F5 = 'fed4eb9ce7ba2e28d48f9812ab3d968006b0f40e', OP = refLoader(ROOT, F5).require('xpizza-functions/marketing/offer-price.js');
  const L = OQ.live.BOGO, line = OQ_CART.items[0], price = Math.round(line.price * 100), tables = { restaurantId: 'x_pizza', menu: OQ_CART.menu, extras: {} };
  const server = (k) => { if (!k) return 0; const items = Array.from({ length: k }, () => ({ ...line })); const o = OP.offerFor({ cfg: { offers_enabled: true }, live: L.raw, nowMs: L.now_ms, items, rid: 'x_pizza', tables, baseTotalL: k * line.price }); return o ? o.discount_cents : 0; };
  const offers = offersEnv('BOGO').menu.offers; let checked = 0;
  for (let k = 0; k <= 3; k++) for (let n = 1; n <= 6; n++) {
    const p = CK.bogoPreview({ rules: OR, offers, key: line.item_key, priceCents: price, n, cartUnits: Array.from({ length: k }, () => ({ key: line.item_key, unit: price })), nowMs: L.now_ms });
    const marginal = server(k + n) - server(k);
    const want = n % 2 === 0 && marginal > 0 ? { pay: n * price - marginal, was: n * price } : null;
    assert.deepEqual(p && p.strike, want, `🔴 B3-PARITY: cart ${k} + staged ${n}`); checked++;
  }
  assert.equal(checked, 24);
});
test('offers 4 B3 parity: OfferRules.inWindow ≡ 3a\'s inWindowNow (9a6d4a78d) over the week, windows and overnight wraps', () => {
  const A = refLoader(ROOT, A3).require('xpizza-functions/catalog/offers-serve.js');
  const start = Date.UTC(2026, 10, 1), scheds = [{ start, end: null, days: [0, 1, 2, 3, 4, 5, 6] }, { start, end: start + 20 * 864e5, days: [5, 6], window: { from: 1260, to: 0 } },
    { start, end: null, days: [1, 3], window: { from: 690, to: 900 } }, { start: start + 5 * 864e5, end: null, days: [0], window: { from: 1380, to: 120 } }, OQ.live.BOGO.raw[Object.keys(OQ.live.BOGO.raw)[0]].schedule];
  let n = 0, inside = 0;
  for (const sc of scheds) for (let t = start - 864e5; t < start + 21 * 864e5; t += 37 * 60e3) { const a = OR.inWindow(sc, t), b = A.inWindowNow({ window: null, end: null, ...sc }, t); assert.equal(a, b, `🔴 B3-WINDOW: ${JSON.stringify(sc)} @ ${t}`); n++; if (a) inside++; }
  assert.ok(n > 4000 && inside > 0 && inside < n, `premise: both sides seen (${inside}/${n})`);
});
test('offers 4 B3: the provable case on the sheet — 2 ⇒ «L 340 ~~L 680~~ · 2 por 1» and «Agregar · L 340»; odd ⇒ the pill, no strike; out of its window ⇒ today\'s sheet', async () => {
  const b = bootCo({ envelope: offersEnv('BOGO'), now: B3_NOW }); const p = OQ_CART.items[0].price;
  await sheetAt2(b);
  assert.equal(b.text('#detail-scroll .detail-pricerow'), `L ${p} L ${2 * p} 2 por 1`, '🔴 B3-STRIKE: the pair price, the struck gross, the pill');
  assert.equal(b.q('#detail-scroll .detail-price s.was').textContent, `L ${2 * p}`);
  assert.equal(b.text('#detail-cta'), `Agregar · L ${p}`, '🔴 B3-CTA: the clean button at the pair price (v6 label)');
  await b.click('#detail-step [data-delta="1"]');
  assert.equal(b.q('#detail-scroll .detail-price s.was'), null, '🔴 B3-ODD: 3 ⇒ no strike');
  assert.ok(b.q('#detail-scroll .tag-offer-fill'), 'the pill stays (the dish is offered)');
  assert.equal(b.text('#detail-cta'), `Agregar · L ${(3 * p).toLocaleString('en-US')}`, 'odd ⇒ today\'s gross button');
  await b.click('#detail-step [data-delta="1"]');
  assert.equal(b.text('#detail-scroll .detail-price'), `L ${(3 * p).toLocaleString('en-US')} L ${(4 * p).toLocaleString('en-US')}`, 'free_per_order 1: 4 ⇒ one free');
  const o = bootCo({ envelope: offersEnv('BOGO') });   // NOON: before the offer starts
  await sheetAt2(o);
  assert.equal(o.q('#detail-scroll .detail-pricerow'), null, '🔴 B3-WINDOW-UI: outside its window ⇒ no pill, no strike');
});
// ── Codex offers-ui r1 (REVISE) — P1-1 / P1-2 / P1-3 / P2 ──
// Codex r2 P2: a CONTRACT cell — the client cannot see usage caps; the real fix is 3a's served-headroom rule (only offers with cap headroom
// are in menu.offers). This pins the client's half of that contract: no served offer ⇒ no strike
test('Codex r1 P1-1 (CONTRACT): the strike comes ONLY from a served offer — an offer missing from menu.offers (e.g. at its cap, not served) ⇒ no strike, today\'s button', async () => {
  for (const [what, env] of [['no offers key', PROV.x_pizza.envelope], ['only another offer served', offersEnv('LPS_UNDER')]]) {
    const b = bootCo({ envelope: env, now: B3_NOW }); const s = await sheetAt2(b);
    assert.equal(b.q('#detail-scroll .detail-pricerow'), null, `🔴 B3-SERVED: ${what} ⇒ no pill, no strike`);
    assert.equal(s.cta, `Agregar · L ${2 * OQ_CART.items[0].price}`, `${what}: today's gross button`);
  }
});
test('Codex r1 P1-2: a quote that settles while the checkout is open settles the store line too — back on the store, no stale «Ahorrás»', async () => {
  let release; const held = new Promise((r) => { release = r; });
  const b = bootCo({ envelope: offersEnv('BOGO'), mountOpts: { seedPin: OF_SEED }, script: { quoteOrder: [oqServer(() => 'BOGO_DEL'), async (body) => { await held; return oqServer(() => 'OFF_DEL')(body); }] } });
  await addTwo(b); await quoteLand(b);
  assert.equal(nudge(b).text, 'Ahorrás L 340 · 2 por 1', 'premise: met');
  await b.click('[data-act="mode"][data-val="pickup"]'); await quoteLand(b);
  assert.equal(b.srv.of('quoteOrder').length, 2, 'premise: the newer (pickup) quote is in flight');
  await b.click('#cart-bar'); await b.click('[data-act="checkout"]'); await settle();
  assert.equal(b.ui.state.screen, 'checkout', 'premise: in the checkout while it is pending');
  release(); await settle(); b.timers.flush(); await settle();
  b.w.history.back(); await popped(); b.w.history.back(); await popped();
  assert.equal(b.ui.state.screen, 'store', 'premise: back on the store');
  assert.deepEqual(nudge(b), { on: false, text: '', tag: false }, '🔴 OF-SETTLE-CO: the offer-less quote settled the line (no stale saving)');
});
test('Codex r1 P1-2: an identity change clears the line AT ONCE and re-quotes the cart for the new identity', async () => {
  const b = bootCo({ envelope: offersEnv('BOGO'), mountOpts: { seedPin: OF_SEED }, script: { quoteOrder: [oqServer(() => 'BOGO_DEL')] } });
  await addTwo(b); await quoteLand(b);
  assert.equal(nudge(b).on, true, 'premise: met'); const n0 = b.srv.of('quoteOrder').length;
  b.ui.setMember({ uid: 'u_other', name: 'Otra', phone: '50499990001' });
  assert.deepEqual(nudge(b), { on: false, text: '', tag: false }, '🔴 OF-IDENT: cleared at once (never a saving priced for someone else)');
  await quoteLand(b);
  assert.equal(b.srv.of('quoteOrder').length, n0 + 1, '🔴 OF-IDENT: re-quoted for the new identity');
});
test('Codex r1 P1-3: a FAILED pickup quote keeps the cart\'s Total «—» — never the client subtotal as a total', async () => {
  const b = bootCo({ envelope: offersEnv('BOGO'), script: { quoteOrder: [{ status: 200, json: { ok: false, error: 'pricing_unavailable' } }] } });
  await b.click('[data-act="mode"][data-val="pickup"]'); await addTwo(b); await b.click('#cart-bar'); await quoteLand(b);
  assert.ok(b.srv.of('quoteOrder').length >= 1, 'premise: the quote was asked (and refused)');
  assert.equal(b.text('#layer .ctot .sumrow.tot'), 'Total —', '🔴 OF-PICK-FAIL: no client total');
});
test('Codex r1 P2: a RESTORED cart asks the same debounced store-page offers quote as an edit', async () => {
  const a = bootCo({ envelope: offersEnv('BOGO') }); a.ui.cart.inc(OQ_CART.key); a.ui.cart.inc(OQ_CART.key); const snap = J(a.ui.snapshot());
  const b = bootCo({ envelope: offersEnv('BOGO'), mountOpts: { seedPin: OF_SEED }, script: { quoteOrder: [oqServer(() => 'BOGO_DEL')] } });
  b.ui.restore(snap); await settle();
  assert.equal(b.srv.of('quoteOrder').length, 0, 'debounced');
  await quoteLand(b);
  assert.equal(b.srv.of('quoteOrder').length, 1, '🔴 OF-RESTORE: the restored cart is quoted');
  assert.equal(nudge(b).text, 'Ahorrás L 340 · 2 por 1', '🔴 OF-RESTORE: its line');
});

// ── Codex offers-ui r2 (REVISE, narrow) ──
test('Codex r2 P1: a menu_changed quote settled in the checkout ALSO settles the store line — back on the store, no stale «Ahorrás»', async () => {
  let refuse = false;
  const b = bootCo({ envelope: offersEnv('BOGO'), mountOpts: { seedPin: OF_SEED }, script: { quoteOrder: [(body) => (refuse ? { status: 200, json: { ok: false, error: 'menu_changed' } } : oqServer(() => 'BOGO_DEL')(body))] } });
  await addTwo(b); await quoteLand(b);
  assert.equal(nudge(b).text, 'Ahorrás L 340 · 2 por 1', 'premise: met');
  await b.click('#cart-bar'); await b.click('[data-act="checkout"]'); await settle();
  refuse = true; await b.click('[data-act="type"][data-val="pickup"]'); await settle(); b.timers.flush(); await settle();
  assert.ok(b.q('#layer .errsheet'), 'premise: the menu_changed sheet over the checkout');
  assert.notEqual(b.ui.state.nudge, 'Ahorrás L 340 · 2 por 1', '🔴 OF-SETTLE-MC: the refused quote settled the line (the state the store repaints from — no stale saving)');
});
test('Codex r2 P1: the offer_changed re-quote settles the store line BEFORE its sheet — no stale «Ahorrás L 340»', async () => {
  let phase = 'BOGO_DEL';
  const b = bootCo({ envelope: offersEnv('BOGO'), mountOpts: { seedPin: OF_SEED }, script: { quoteOrder: [oqServer(() => phase)], createOrder: [{ status: 409, json: OCX2.scenarios.cash_cap.body }] } });
  await addTwo(b); await quoteLand(b);
  assert.equal(nudge(b).text, 'Ahorrás L 340 · 2 por 1', 'premise: met');
  await b.click('#cart-bar'); await b.click('[data-act="checkout"]'); await settle();
  await b.click('[data-act="pin"]'); await b.click('[data-act="pin-done"]');
  await b.type('#f-details', 'Portón negro'); await b.type('#f-name', 'Ana'); await b.type('#f-phone', '9999 0000'); await b.click('[data-act="pay"][data-val="cash"]');
  phase = 'UNDER_DEL';
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
  assert.equal(b.text('#layer .errsheet h2'), 'La oferta ya no está disponible', 'premise: the offer-changed sheet');
  assert.notEqual(b.ui.state.nudge, 'Ahorrás L 340 · 2 por 1', '🔴 OF-SETTLE-OC: the re-quote (no offer) settled the line before the sheet returned (the state the store repaints from)');
});
test('Codex r2 P1: a store with a served offer never shows a client Total — delivery with NO pin yet ⇒ «—», zero quotes; no offers ⇒ today\'s subtotal Total (OFF)', async () => {
  const b = bootCo({ envelope: offersEnv('BOGO'), geo: GEO_NO });
  await addTwo(b); await b.click('#cart-bar'); await settle(); b.timers.flush(); await settle();
  assert.equal(b.srv.of('quoteOrder').length, 0, 'premise: no address ⇒ nothing asked');
  assert.equal(b.text('#layer .ctot .sumrow.tot'), 'Total —', '🔴 OF-NOPIN: no client total with an offer live');
  const o = bootCo({ geo: GEO_NO }); o.ui.cart.inc(OQ_CART.key); o.ui.cart.inc(OQ_CART.key); o.ui.render(); await o.click('#cart-bar');
  assert.equal(o.text('#layer .ctot .sumrow.tot'), `Total L ${2 * OQ_CART.items[0].price}`, 'no offers ⇒ today\'s subtotal Total (OFF byte-identical)');
});

// ── rule 11 (owner; owed SBS 11-14, advisor ruling — a RECORDED deviation from v6:1276-1277's single figure): every time the customer
// reads is an ARRIVAL WINDOW «{a}–{b} min» (pickup «Listo en {a}–{b} min»), never a lone «≈ N min» / «N min». The guard scans the
// rendered store (phone + desk, delivery + pickup) and the checkout («Lo antes posible», delivery + pickup) ──
const loneTimes = (s) => (s.replace(/\s+/g, ' ').match(/(?:\d+\s*–\s*)?≈?\s*\d+\s*min\b/g) || []).filter((m) => !/\d+\s*–\s*\d+\s*min/.test(m));
test('rule 11 guard: no lone «≈ N min» / «N min» on the store (phone + desk, delivery + pickup) or the checkout card — the window only', async () => {
  const DESKV = { view: { desk: () => true } };
  for (const mount of [{}, DESKV]) for (const mode of ['delivery', 'pickup']) {
    const b = boot('x_pizza', { mount });
    if (mode === 'pickup') b.click('[data-act="mode"][data-val="pickup"]');
    const t = b.q('#app').textContent;
    assert.deepEqual(loneTimes(t), [], `🔴 R11-STORE: ${mount.view ? 'desk' : 'phone'} ${mode}`);
    assert.ok(t.includes(mode === 'delivery' ? '30–45 min' : 'Listo en 15–20 min'), `the window from the config (${mode})`);
  }
  for (const mode of ['delivery', 'pickup']) {
    const b = bootCo(); await toCheckout(b); await settle();
    if (mode === 'pickup') await b.click('[data-act="type"][data-val="pickup"]');
    const card = b.text('[data-act="time"][data-val="asap"]');
    assert.deepEqual(loneTimes(card), [], `🔴 R11-CHECKOUT: «Lo antes posible» ${mode}: ${card}`);
    assert.ok(/\d+–\d+ min/.test(card), `the card carries the window (${mode}): ${card}`);
  }
});

// ── PICKUP IS CARD ONLY (owner 11-16; MOCKUP-capp-pickup-card-only, advisor rulings 11-16). ONE choke point: a pickup flow is never
//    cash — the mode switch, a new flow, a restore, a reorder. A member's lastPay stays stored; back at delivery it is offered, not
//    re-selected. The member's pickup «Pago» = guest frame 1's single open row + «Para recoger se paga con tarjeta.» (no «Recomendado»).
const PK_MEMBER = () => ({ ...MEMBER_LIKE(), lastPay: 'cash' });
const payOpts = (b) => b.qa('[aria-label="Pago"] [data-act="pay"]').map((x) => [x.dataset.val, x.getAttribute('aria-pressed')]);
test('PICKUP-CARD-1: a cash member who switches to Pickup sees ONE open option (card, selected), no «Recomendado», and the line «Para recoger se paga con tarjeta.»', async () => {
  const b = bootCo({ member: PK_MEMBER() });
  await toCheckout(b); await settle();
  assert.equal(b.ui.state.flow.pay, 'cash', 'premise: the member\'s last method (cash) is preselected at delivery');
  await b.click('[data-act="type"][data-val="pickup"]'); await settle();
  assert.equal(b.ui.state.flow.pay, 'online', '🔴 PICKUP-CARD-1: a pickup flow is never cash');
  assert.deepEqual(payOpts(b), [['online', 'true']], '🔴 PICKUP-CARD-1: cash ABSENT at pickup (not dimmed), card selected, the row open');
  assert.equal(b.text('[aria-label="Pago"] [data-act="pay"] .txt b'), 'Pagar en línea', 'one option ⇒ no «Recomendado»');
  assert.equal(b.text('[aria-label="Pago"] .paynote'), 'Para recoger se paga con tarjeta.', '🔴 PICKUP-CARD-1: the why-line');
  assert.ok(!/efectivo/i.test(b.text('[aria-label="Pago"]')), 'no cash anywhere in «Pago» at pickup');
  assert.ok(!b.q('[aria-label="Pago"] .paynote [data-act="signin"]'), 'a member\'s line has no sign-up link');
});
test('PICKUP-CARD-2: back to Delivery, cash is OFFERED again but not re-selected (the state is what the screen shows)', async () => {
  const b = bootCo({ member: PK_MEMBER() });
  await toCheckout(b); await settle();
  await b.click('[data-act="type"][data-val="pickup"]'); await settle();
  await b.click('[data-act="type"][data-val="delivery"]'); await settle();
  assert.equal(b.ui.state.flow.pay, 'online', '🔴 PICKUP-CARD-2: no hidden flip back to cash');
  if (b.q('[aria-label="Pago"] [data-act="showpay"]')) { await b.click('[aria-label="Pago"] [data-act="showpay"]'); await settle(); }
  assert.deepEqual(payOpts(b), [['online', 'true'], ['cash', 'false']], '🔴 PICKUP-CARD-2: cash offered at delivery, card still selected');
  assert.ok(!b.q('[aria-label="Pago"] .paynote'), 'the pickup line is gone at delivery');
});
test('PICKUP-CARD-3: a pickup flow carrying cash (a restore, a reorder, a stale tender) is card at the next render — and the send is the card charge, never a cash createOrder', async () => {
  const b = bootCo({ member: PK_MEMBER(), script: { chargeOnlineOrder: [CHECKOUT] } });
  await toCheckout(b); await settle();
  await b.click('[data-act="type"][data-val="pickup"]'); await settle();
  b.ui.state.flow.pay = 'cash'; b.ui.render(); await settle();   // as a restore / reorder / stale state would leave it
  assert.equal(b.ui.state.flow.pay, 'online', '🔴 PICKUP-CARD-3: the choke point');
  await ctaPlace(b); await b.click('#layer [data-act="placing-go"]'); await settle();
  assert.equal(b.srv.of('createOrder').length, 0, '🔴 PICKUP-CARD-3: no cash order is sent');
  assert.equal(b.srv.of('chargeOnlineOrder').length, 1, 'the card charge');
  assert.equal(b.srv.of('chargeOnlineOrder')[0].body.payment_method, 'online');
});
test('PICKUP-CARD-4: a card declined at pickup ⇒ the card-only «Pago no completado» (payFailedGuest): NO «Pagar en efectivo»', async () => {
  const storage = memStore();
  const a = bootCo({ storage, member: PK_MEMBER(), script: { chargeOnlineOrder: [CHECKOUT] } });
  await toCheckout(a); await settle(); await a.click('[data-act="type"][data-val="pickup"]'); await settle();
  await ctaPlace(a); await a.click('#layer [data-act="placing-go"]'); await settle();
  assert.equal(a.srv.of('chargeOnlineOrder').length, 1, 'premise: the pickup card send');
  const id = a.srv.of('chargeOnlineOrder')[0].body.order_id; const snap = J(a.ui.cart.snapshot()); a.ui.destroy();
  const c = bootCo({ storage, member: PK_MEMBER(), search: RET('cancel', id), script: { paymentStatus: [{ status: 200, json: { ok: true, state: 'failed' } }] } });
  c.ui.restore(snap); await c.ui.returning; await settle();
  assert.equal(c.text('#layer .errsheet h2'), 'Pago no completado', 'premise: the decline sheet');
  assert.equal(c.ui.state.flow.mode, 'pickup', 'premise: the pickup checkout restored');
  assert.deepEqual(c.qa('#layer .errsheet button').map((x) => [x.textContent, x.dataset.act]), [['Usar otra tarjeta', 'err-card']], '🔴 PICKUP-CARD-4: no cash exit at pickup');
  assert.ok(!/efectivo/i.test(c.text('#layer')), 'no cash anywhere on the sheet');
});
test('PICKUP-CARD-5: the in-app card chooser at pickup lists NO «Efectivo» (cashAllowed = mode !== pickup); at delivery it does', async () => {
  const b = bootSdk({ member: { ...SDK_MEMBER(), lastPay: 'cash' } });
  await sdkCheckout(b);
  await b.click('[data-act="type"][data-val="pickup"]'); await settle();
  assert.equal(b.ui.state.flow.pay, 'online', '🔴 PICKUP-CARD-5: the SDK flow at pickup is card');
  b.ui.state.flow.pay = '';   // no card chosen yet ⇒ the bar opens the chooser
  b.ui.render(); await settle();
  await b.click('.paybar.pay [data-act="paysheet"]'); await settle();
  assert.equal(b.text('#layer .sheet .topbar h2'), 'Elegí cómo pagar', 'premise: the chooser');
  assert.equal(b.q('#layer [data-act="paypick"][data-card="cash"]'), null, '🔴 PICKUP-CARD-5: no cash in the chooser at pickup');
  await b.click('#layer [data-act="paysheet-close"]'); await settle();
  await b.click('[data-act="type"][data-val="delivery"]'); await settle();
  await b.click('.paybar.pay [data-act="paysheet"]'); await settle();
  assert.ok(b.q('#layer [data-act="paypick"][data-card="cash"]'), 'at delivery the chooser offers cash again');
});

// ── EXTRA REMOVED, the cart note (OWNER-APPROVED MOCKUP-capp-extra-removed, owner 11-16 final copy). The adoption path the shell takes
//    after «Recargar» (adoptInto: the carried snapshot restored on the fresh body, then openCart) — here the fresh body is the REAL
//    x_pizza envelope with one extra left out, as getPublicMenu serves it once the restaurant deletes it.
const XM = () => require('./capp-menu.js').adaptMenu(PROV.x_pizza.envelope);
const xTrimDish = () => { const m = XM(); const d = m.dishes.find((x) => !x.launcher && m.extrasFor(x.key).length >= 1); return { d, e: m.extrasFor(d.key)[0] }; };
const envWithout = (key) => { const env = PROV.x_pizza.envelope; return { ...env, menu: { ...env.menu, extras: env.menu.extras.filter((e) => String(e.extra_id) !== key) } }; };
const noteTexts = (b) => b.qa('#layer .cartnote').map((n) => n.textContent.trim());
async function adoptedWithout(config, extraLines = []) {
  const { d, e } = xTrimDish();
  const a = bootCo({ config }); a.ui.cart.add(d.key, [e.key], 1);
  const carried = J(a.ui.snapshot()); a.ui.destroy();
  carried.lines.push(...extraLines);
  const b = bootCo({ config, envelope: envWithout(e.key) });
  b.ui.restore(carried); await settle(); b.ui.openCart(); await settle();
  return { b, d, e };
}
test('TRIM-NOTE-B: the restaurant deleted an extra ⇒ the dish stays in the cart and ONE note names both: «{Extra} ya no está disponible. Actualizamos tu {Plato}.»', async () => {
  const { b, d, e } = await adoptedWithout(HOSTED_KEYS);
  assert.equal(b.ui.cart.count(), 1, 'the dish is still in the cart');
  assert.deepEqual(noteTexts(b), [`${e.name} ya no está disponible. Actualizamos tu ${d.name}.`], '🔴 TRIM-NOTE-B: the named note, owner 11-16 final');
  // owner 11-16 «one sentence per line where it fits» (the SBS caught a mid-line join at 390): each sentence is its own block
  assert.deepEqual(b.qa('#layer .cartnote .cn-s').map((x) => x.textContent), [`${e.name} ya no está disponible.`, `Actualizamos tu ${d.name}.`], '🔴 TRIM-NOTE-SENTENCES: one block per sentence');
  assert.ok(!/platos? ya no est/.test(b.text('#layer')), 'never the dish-gone note for a kept dish');
});
test('TRIM-NOTE-A: a cart saved without the extra\'s name (the S2 / link cart) ⇒ «Un extra de tu {Plato} ya no está disponible. Lo quitamos del pedido.»', async () => {
  const { b, d } = await adoptedWithout({});
  assert.equal(b.ui.cart.count(), 1);
  assert.deepEqual(noteTexts(b), [`Un extra de tu ${d.name} ya no está disponible. Lo quitamos del pedido.`], '🔴 TRIM-NOTE-A: the fallback note');
});
test('TRIM-NOTE-STACK: a deleted dish AND a deleted extra ⇒ the existing dish-gone pill first, then the extra pill (two pills, mockup «stack»)', async () => {
  const { b, d, e } = await adoptedWithout(HOSTED_KEYS, [{ key: 'gone', qty: 1, ex: [{}], added: 99 }]);
  assert.deepEqual(noteTexts(b), ['1 plato ya no está disponible', `${e.name} ya no está disponible. Actualizamos tu ${d.name}.`], '🔴 TRIM-NOTE-STACK: both pills, in order');
});

// ── Codex #117 P2 (advisor 11-16): a PENDING trim disclosure survives until the customer has seen the cart — every checkout entry
//    goes through the cart first while it is pending, and an unrelated layer (the store search) never clears it ──
const TRIM_SNAP = () => { const d = PROV.x_pizza.envelope.menu.dishes.find((x) => x.name === 'Carnivora');
  return { v: 2, lines: [{ key: String(d.dish_id), qty: 1, ex: [{ GONE_EXTRA: 1 }], added: 1, xn: { GONE_EXTRA: 'Queso extra' } }], mode: 'delivery' }; };
const TRIM_TEXT = 'Queso extra ya no está disponible. Actualizamos tu Carnivora.';
test('TRIM-NAV-PROGRAMAR: «Programar» on a closed store with a pending trim opens the CART (the note) first — never straight to «Entrega & Pago»; then «Ir al checkout» proceeds', async () => {
  const b = bootS4({ at: hnT(20, 3, 0), config: HOSTED_KEYS });
  b.ui.restore(TRIM_SNAP()); await settle();
  assert.ok(b.q('[data-act="closed-sched"]'), 'premise: the closed store offers «Programar»');
  await b.click('[data-act="closed-sched"]'); await settle();
  assert.notEqual(b.ui.state.screen, 'checkout', '🔴 TRIM-NAV-PROGRAMAR: not straight to checkout while the trim is unseen');
  assert.deepEqual(noteTexts(b), [TRIM_TEXT], '🔴 TRIM-NAV-PROGRAMAR: the cart opens with the note');
  await b.click('#layer [data-act="checkout"]'); await settle();
  assert.equal(b.ui.state.screen, 'checkout', 'reviewed ⇒ the checkout opens');
});
test('TRIM-NAV-SEARCH: opening and closing the store search keeps a pending trim — the cart opened afterwards still shows the note', async () => {
  const b = bootCo({ config: HOSTED_KEYS });
  b.ui.restore(TRIM_SNAP()); await settle();
  await b.click('[data-act="ssearch"]'); await settle();
  assert.equal(b.ui.state.layerKind, 'ssearch', 'premise: the search is open');
  await b.click('#layer [data-act="lclose"]'); await settle();
  b.ui.openCart(); await settle();
  assert.deepEqual(noteTexts(b), [TRIM_TEXT], '🔴 TRIM-NAV-SEARCH: an unrelated layer never clears the pending note');
});
test('TRIM-NAV-DESK: on the desk the aside IS the cart — the note shows there, and its «Ir al checkout» proceeds (no cart sheet stacked over the page)', async () => {
  const b = bootCo({ config: HOSTED_KEYS, mountOpts: { view: { desk: () => true } } });
  b.ui.restore(TRIM_SNAP()); await settle();
  assert.deepEqual(b.qa('.deskcart .cartnote').map((n) => n.textContent.trim()), [TRIM_TEXT], 'premise: the aside shows the note');
  await b.click('.deskcart [data-act="checkout"]'); await settle();
  assert.equal(b.ui.state.screen, 'checkout', '🔴 TRIM-NAV-DESK: the aside\'s checkout proceeds');
  assert.notEqual(b.ui.state.layerKind, 'cart', 'no cart sheet over the desk page');
});
// ── PAY LABELS (owner 11-17; MOCKUP-capp-pay-labels r0): the «Pago» rows' bold label is ink, not grey — `.opt span{color:var(--mute)}`
//    also matched the .txt wrapper (the <b> inherited the grey) and out-specified `.rec` (13 px grey «Recomendado»). jsdom runs the REAL
//    stylesheet's cascade (boot inlines capp.css); the sub-lines stay muted 13 px. Strings unchanged (payOpts) ──
const payLook = (b) => b.qa('[aria-label="Pago"] .opt').map((o) => { const cs = (e) => (e ? b.w.getComputedStyle(e) : null), lb = cs(o.querySelector('.txt b')), sub = cs(o.querySelector('.txt > span')), rec = cs(o.querySelector('.txt .rec'));
  return { val: o.dataset.val, label: lb && [lb.color, lb.fontSize], sub: sub && [sub.color, sub.fontSize], rec: rec && [rec.color, rec.fontSize] }; });
test('PAY-LABELS-1 (delivery, member): «Pagar en línea» and «Efectivo al entregar» in ink 15 px; «Recomendado» the accent at 11 px; the sub-lines muted 13 px', async () => {
  const b = bootCo({ member: MEMBER_LIKE() });
  await toCheckout(b); await settle(); await b.click('[data-act="showpay"]'); await settle();
  const L = payLook(b);
  assert.deepEqual(L.map((x) => x.val), ['online', 'cash'], 'premise: the member\'s two delivery rows');
  assert.equal(b.w.getComputedStyle(b.q('[aria-label="Pago"] .opt')).color, 'var(--ink)', 'premise: the row itself is ink');
  for (const x of L) assert.deepEqual(x.label, ['var(--ink)', '15px'], `🔴 PAY-LABELS-ink: the ${x.val} label is ink, not the muted sub-line colour`);
  assert.deepEqual(L[0].rec, ['var(--acc)', '11px'], '🔴 PAY-LABELS-rec: «Recomendado» is the accent at 11 px');
  for (const x of L) assert.deepEqual(x.sub, ['var(--mute)', '13px'], `the ${x.val} sub-line stays muted 13 px`);
});
test('PAY-LABELS-2 (pickup, member): the one card row\'s «Pagar en línea» in ink; its sub-line muted; no «Recomendado»', async () => {
  const b = bootCo({ member: PK_MEMBER() });
  await toCheckout(b); await settle();
  await b.click('[data-act="type"][data-val="pickup"]'); await settle();
  const L = payLook(b);
  assert.deepEqual(L.map((x) => [x.val, x.rec]), [['online', null]], 'premise: pickup = the one card row, no «Recomendado»');
  assert.deepEqual(L[0].label, ['var(--ink)', '15px'], '🔴 PAY-LABELS-ink: the pickup label is ink');
  assert.deepEqual(L[0].sub, ['var(--mute)', '13px'], 'the sub-line stays muted 13 px');
});

// ── Codex #145 P2 (11-18): the client FAILS CLOSED on dish_stats below the producer's thresholds (rule 8, no fake data). The server
// filters today; the adapter must too. The thresholds are the producer's own (xpizza-functions/ratings/aggregate.js T) — the client's
// copy (CappMenu.DS_T) is pinned to it by DS-T below, never retyped free. Inputs: 3a's real envelopes with ONE decoration degraded ──
const dsWith = (k, edit) => { const e = dsEnv(k); edit(e.menu.dish_stats); return e; };
test('dish-stats fail-closed (Codex #145) REC: a «%» from under 20 votes is never drawn — 1/1 is not «100 % lo recomienda», 19/19 neither; a malformed vote set neither', () => {
  for (const mount of [{}, DESK]) {
    const where = mount.view ? 'desk' : 'phone', R = DSX.ratings;
    const b = boot('x_pizza', { envelope: dsWith('stats_a', (ds) => { ds[R.dish_a] = { up: 1, down: 0, votes: 1 }; ds[R.dish_b] = { up: 19, down: 0, votes: 19 }; ds[R.dish_c] = { up: 25, down: 0, votes: 20 }; }), mount });
    for (const d of [R.dish_a, R.dish_b, R.dish_c]) assert.equal(b.q(`#dish-${keyOfDish(b, d)} .pill.recp`), null, `🔴 DS-FC-REC: below 20 votes / votes ≠ up + down ⇒ no badge (${d}, ${where})`);
    const ok = boot('x_pizza', { envelope: dsEnv('stats_a'), mount });
    assert.ok(ok.q(`#dish-${keyOfDish(ok, R.dish_a)} .pill.recp`), `premise: the real 19/20 still badges (${where})`);
  }
});
test('dish-stats fail-closed (Codex #145) POP: «Más pedido» needs the producer\'s ≥ 20 orders behind its top_rank — top_rank with 0 / 19 / no orders is never drawn', () => {
  for (const mount of [{}, DESK]) {
    const where = mount.view ? 'desk' : 'phone', O = DSX.orders;
    const b = boot('x_pizza', { envelope: dsWith('xp_orders', (ds) => { ds[O.a] = { top_rank: 1, orders_30d: 0 }; ds[O.b] = { top_rank: 2, orders_30d: 19 }; ds[O.d] = { top_rank: 3 }; ds[O.e] = { top_rank: 4, orders_30d: 21 }; }), mount });
    for (const d of [O.a, O.b, O.d, O.e]) assert.equal(b.q(`#dish-${keyOfDish(b, d)} .pill.pop`), null, `🔴 DS-FC-POP: a rank without ≥ 20 orders, or past the top 3 ⇒ no «Más pedido» (${d}, ${where})`);
    const ok = boot('x_pizza', { envelope: dsEnv('xp_orders'), mount });
    assert.ok(ok.q(`#dish-${keyOfDish(ok, O.a)} .pill.pop`), `premise: the real top_rank 1 still badges (${where})`);
  }
});
test('dish-stats fail-closed (Codex #145) UPS: a pair under 15 co-orders (or a non-integer count) is never upsold; more than 3 real pairs show 3', () => {
  const L = DSX.la_musa;
  const low = boot('la_musa', { envelope: dsWith('lm_pairs', (ds) => { ds[L.main].pairs = [{ dishId: L.toña, count: 14 }, { dishId: L.coca, count: '16' }, { dishId: L.salva, count: 0 }]; }) });
  low.ui.cart.inc(lmKey(low, L.main)); low.ui.render(); low.click('#cart-bar');
  assert.deepEqual(upsellCards(low), [], '🔴 DS-FC-UPS: pairs under 15 / malformed ⇒ no «Suelen pedirse juntos» card');
  const four = boot('la_musa', { envelope: dsWith('lm_pairs', (ds) => { ds[L.main].pairs = [L.toña, L.coca, L.salva, L.agua].map((dishId, i) => ({ dishId, count: 20 - i })); }) });
  four.ui.cart.inc(lmKey(four, L.main)); four.ui.render(); four.click('#cart-bar');
  assert.equal(upsellCards(four).length, 3, 'the sheet draws at most 3 (9.5; the renderer\'s own UPSELL_MAX)');
  const env4 = dsWith('lm_pairs', (ds) => { ds[L.main].pairs = [L.toña, L.coca, L.salva, L.agua].map((dishId, i) => ({ dishId, count: 20 - i })); });
  assert.equal(require('./capp-menu.js').adaptMenu(env4).dishStats[L.main].pairs.length, 3, '🔴 DS-FC-PAIRS: the model keeps at most the producer\'s PAIRS_MAX (3)');
});
test('dish-stats DS-T (rule 4, one source): the client\'s thresholds ARE the producer\'s — CappMenu.DS_T equals ratings/aggregate.js T for every key it carries', () => {
  const { T } = require('../xpizza-functions/ratings/aggregate.js'), { DS_T } = require('./capp-menu.js');
  assert.ok(DS_T && typeof DS_T === 'object' && Object.isFrozen(DS_T), '🔴 DS-T: the client exports its frozen copy');
  assert.deepEqual(Object.keys(DS_T).sort(), ['DISH_ORDERS', 'DISH_VOTES', 'PAIR', 'PAIRS_MAX', 'TOP'], 'the keys the adapter reads');
  for (const k of Object.keys(DS_T)) assert.equal(DS_T[k], T[k], `🔴 DS-T: ${k} drifted from the producer's (aggregate.js ${T[k]})`);
});

// C3-12 (PLAN-capp-C3-card-removal-r2, Q4 «no checkout invalidation hook»): every exit from a store destroys its mount, so the NEXT checkout
// reads the member's cards again — a card removed in Cuenta (the REAL removeCard; s7a2 C3-09 drives it through the step) is absent from
// it and never selected. The list answers are the REAL listCards handler's for this member
test('C3-12: a card removed in Cuenta is gone from the next checkout — the new store mount reads listCards again; the removed card absent, never selected', async () => {
  const clock = { t: Date.UTC(2026, 9, 1) };
  const real = realSdkServer({ clock, members: { [SDK_JWT]: 'u1' } });
  const H = { Authorization: `Bearer ${SDK_JWT}` };
  await real.saveCard('u1', { brand: 'mastercard', last4: '2222', exp_month: 12, exp_year: 2030 }, 'tok_m'); clock.t += 1000;
  const visa = await real.saveCard('u1', { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 }, 'tok_v');   // the newest: listed first
  const listed = async () => { const r = await real.callHandler('listCards', 'GET', H); return { status: r.status, json: r.json }; };
  const storage = memStore();
  const a = bootSdk({ storage, script: { listCards: [listed] } }); await sdkCheckout(a);
  assert.equal(a.text('.paybar.pay .urow.payrow .t b'), 'Visa ···· 4242', 'premise: the visa is listed and preselected');
  const rm = await real.callHandler('removeCard', 'POST', H, { card_id: visa });
  assert.deepEqual([rm.status, rm.json], [200, { removed: true }], 'premise: the real removal');
  a.w.close();
  const b = bootSdk({ storage, script: { listCards: [listed] } }); await sdkCheckout(b);
  assert.equal(b.srv.of('listCards').length, 1, '🔴 C3-12: the next store mount did not read the cards again');
  assert.equal(b.text('.paybar.pay .urow.payrow .t b'), 'Mastercard ···· 2222', '🔴 C3-12: the removed card is still the selection');
  await b.click('.paybar.pay [data-act="paysheet"]'); await settle();
  assert.ok(!/4242/.test(b.text('#layer') || ''), '🔴 C3-12: the removed card is still in the chooser');
});

// Codex #408 P2 (rule 27): the checkout's saved-card read keeps its pre-C-3 transport — C-3's 12 s bound (cardsRead) is Cuenta's only.
// node's setTimeout is mocked (capp-api.js is required here, so a bound would run on it); the rig's settle runs on setImmediate
test('C3-36: the checkout\'s listCards is unchanged by C-3 — a list that answers long after 12 s still lands as the selected card (no bound, no «no saved cards»)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release; const held = new Promise((r) => { release = r; });
  const b = bootSdk({ script: { listCards: [async () => { await held; return SDK_CARDS(); }] } }); await sdkCheckout(b);
  assert.equal(b.srv.of('listCards').length, 1, 'premise: the checkout\'s list is in flight');
  t.mock.timers.tick(60_000);   // far past C-3's 12 s
  await settle();
  release(); await settle(); await settle();
  assert.equal(b.text('.paybar.pay .urow.payrow .t b'), 'Visa ···· 4242', '🔴 C3-36: a slow checkout list no longer lands (a C-3 bound reached the checkout)');
  assert.equal(b.srv.of('listCards').length, 1, 'one read, as before C-3');
});

// V-5 (PLAN-capp-v6-gaps-r4; owner 11-27): the checkout's reward clause follows the SELECTED restaurant's own rewards section (the shell
// passes its directory row's `rewards`) — on ⇒ today's sentence byte for byte; off / absent ⇒ the same sentence, the clause removed
test('V5-SEL: the guest paynote promises rewards ONLY when this restaurant\'s rewards are on', async () => {
  const on = bootCo({ config: GUEST, mountOpts: { rewards: true } }); await toCheckout(on); await settle();
  assert.equal(on.text('.paynote'), 'Pagás con tarjeta. Creá una cuenta para pagar en efectivo y sumar recompensas.', '🔴 V5-SEL: a restaurant with rewards ON lost its clause');
  const off = bootCo({ config: GUEST }); await toCheckout(off); await settle();
  assert.equal(off.text('.paynote'), 'Pagás con tarjeta. Creá una cuenta para pagar en efectivo.', '🔴 V5-SEL: a restaurant with rewards OFF promises rewards');
  const str = bootCo({ config: GUEST, mountOpts: { rewards: 'true' } }); await toCheckout(str); await settle();
  assert.ok(!str.text('.paynote').includes('recompensas'), 'only a literal true turns the clause on');
});

// ── the checkout arrival window (owner 12-13; mockup GgaCRCbiV2bBRx6VDczuGe frames 1, 2, 7; advisor 12-13 D) under config.promiseWindow (the
// shell's configFor, dark flag): the «Lo antes posible» card reads the SERVER's window (2f's real handler body, fixtures/arrival); cold ⇒
// an empty fixed-height line (never «Hora por confirmar» while loading); no-time ⇒ «Hora por confirmar» + the frame-7 note; the quote
// fires beside quoteOrder; the placing sheet reads the same window; the placement carries promise_token
const AFX = JSON.parse(readFileSync(join(HERE, 'fixtures/arrival/arrival.json'), 'utf8'));
const PWC = { promiseWindow: { endpoint: EP.quotePromise, tzOffsetMin: AFX.tz_offset_min } };
const AQ = (k) => ({ status: 200, json: AFX.quote[k].body });
const atFx = () => new Date(AFX.now);
const ARJS = (w) => w.eval(readFileSync(join(HERE, 'capp-arrival.js'), 'utf8'));   // the page loads it as a script (shell.html), before capp-api / capp-ui
const asap = (b) => b.q('.opts .opt[data-val="asap"] span');
test('AWU-1 flag OFF: the ASAP card is today\'s, no quotePromise is sent', async () => {
  const b = bootCo({ now: atFx }); await toCheckout(b);
  assert.equal(b.srv.of('quotePromise').length, 0, '🔴 dark');
  assert.ok(!/Hora por confirmar|Llega hoy/.test(b.text('.opts')), 'today\'s card');
});
test('AWU-2 frame 1: «Lo antes posible» · «Llega hoy» + the bold server window; asked beside quoteOrder, once per state', async () => {
  const b = bootCo({ now: atFx, pre: ARJS, config: PWC, script: { quotePromise: [AQ('delivery_asap')] } }); await toCheckout(b);
  assert.equal(b.srv.of('quotePromise').length, 1, '🔴 asked once');
  assert.ok(b.srv.of('quoteOrder').length >= 1, 'the price quote too (in parallel)');
  const sp = asap(b);
  assert.equal(b.text(sp), 'Llega hoy 7:40 – 7:55 p.m.', '🔴 frame 1');
  assert.equal(sp.querySelector('b') && sp.querySelector('b').textContent, '7:40 – 7:55 p.m.', '🔴 the window is its own bold line (16b: never split mid-time)');
  b.ui.render(); await settle();
  assert.equal(b.srv.of('quotePromise').length, 1, 'a re-render does not ask again (cached-first)');
});
test('AWU-3 cold (advisor D): while the read is in flight the line is EMPTY at its height — never «Hora por confirmar», never a guessed time', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const b = bootCo({ now: atFx, pre: ARJS, config: PWC, script: { quotePromise: [async () => { await gate; return AQ('delivery_asap'); }] } }); await toCheckout(b);
  const sp = asap(b);
  assert.ok(sp && sp.classList.contains('pw-wait'), '🔴 the reserved line');
  assert.equal(b.text(sp), '', '🔴 nothing shown while loading');
  // rule 7 (slot B 12-14 measured 82 → 93 px with a min-height): the cold line has the landed line's OWN structure (lead line + the
  // block <b>), blank, so its height equals the landed height in every font / theme / width
  assert.ok(sp.querySelector('b') && sp.getAttribute('aria-hidden') === 'true', '🔴 the cold line mirrors the landed two-line structure (hidden from readers)');
  assert.ok(!/Hora por confirmar/.test(b.text('.screen')), '🔴 never the no-time copy while loading');
  release(); await settle();
  assert.equal(b.text(asap(b)), 'Llega hoy 7:40 – 7:55 p.m.', 'painted when it lands');
});
test('AWU-4 frame 7: no-time ⇒ «Hora por confirmar» + the WhatsApp note; offline after the retries ⇒ the same (final)', async () => {
  for (const r of [AQ('notime_prep'), 'network']) {
    const b = bootCo({ now: atFx, pre: ARJS, config: PWC, script: { quotePromise: [r] } }); await toCheckout(b);
    assert.equal(b.text(asap(b)), 'Hora por confirmar', `🔴 ${r === 'network' ? 'offline' : 'no_prep'}`);
    assert.ok(b.qa('.fsec .note').some((n) => b.text(n) === 'Te confirmamos la hora de llegada por WhatsApp cuando salga tu pedido.'), '🔴 the frame-7 note');
  }
  const ok = bootCo({ now: atFx, pre: ARJS, config: PWC, script: { quotePromise: [AQ('delivery_asap')] } }); await toCheckout(ok);
  assert.ok(!ok.qa('.fsec .note').some((n) => /Te confirmamos la hora/.test(n.textContent)), 'no note with a window');
});
test('AWU-5 frame 2: pickup reads «Listo hoy» + its window; switching mode asks for the pickup window', async () => {
  const b = bootCo({ now: atFx, pre: ARJS, config: PWC, script: { quotePromise: [AQ('delivery_asap'), AQ('pickup_asap')] } }); await toCheckout(b);
  await b.click('[data-act="type"][data-val="pickup"]');
  assert.equal(b.srv.of('quotePromise').at(-1).body.mode, 'pickup', '🔴 re-asked for pickup');
  assert.match(b.text(asap(b)), /^Listo hoy \d{1,2}:\d{2} – \d{1,2}:\d{2} p\.m\.$/, '🔴 frame 2');
});
test('AWU-6 the «Realizando pedido» sheet reads the same server window; the placement carries promise_token', async () => {
  const b = bootCo({ now: atFx, pre: ARJS, config: PWC, script: { quotePromise: [AQ('delivery_asap')], createOrder: [{ status: 200, json: { ok: true, order_id: 'X', tracking_token: 'tt', ...AFX.placement.delivery_asap.body } }] } });
  await filled(b);
  await b.click('#cta');
  assert.ok(b.qa('.placing .prow b').some((e) => e.textContent === 'Llega hoy 7:40 – 7:55 p.m.'), `🔴 the placing row (${b.qa('.placing .prow b').map((e) => e.textContent).join(' | ')})`);
  await b.click('[data-act="placing-go"]');
  const sent = b.srv.of('createOrder')[0];
  assert.ok(sent, 'premise: placed');
  assert.equal(sent.body.promise_token, AFX.quote.delivery_asap.body.promise_token, '🔴 the snapshotted token rides the placement');
});

// ── flag-OFF equivalence (advisor 12-14): with no config.promiseWindow the store page, the cart sheets, the checkout (delivery + pickup)
// are BYTE-IDENTICAL to the lane's base (1402a9a81) — the base's own capp-ui / capp-checkout / capp-api
// / capp.css loaded from git, same script, same steps (the offers OFF golden's harness)
const AW_OFF_BASE = '1402a9a81cb4111a3368a676668ed38aa2e24d2b';
// Codex #865 P2-7: the cold line reserves two line boxes; the FINAL no-time outcomes (a no-time answer, the read failing for good) keep the
// same two-box structure, so the card never shrinks when «Hora por confirmar» lands (rule 7). jsdom has no layout: the structure is the
// cell; the SBS measures the pixels (scene AW-cold-notime)
test('AWU-7 (Codex #865 P2-7): cold → no-time and cold → offline keep the reserved two-line structure (never one line)', async () => {
  for (const r of [AQ('notime_prep'), 'network']) {
    let release; const gate = new Promise((x) => { release = x; });
    const b = bootCo({ now: atFx, pre: ARJS, config: PWC, script: { quotePromise: [async () => { await gate; if (r === 'network') throw new TypeError('Failed to fetch'); return r; }] } }); await toCheckout(b);
    const cold = asap(b); assert.ok(cold.querySelector('b'), 'premise: the cold two-line structure');
    release(); await settle();
    const sp = asap(b), what = r === 'network' ? 'offline' : 'no_prep';
    assert.equal(b.text(sp).trim(), 'Hora por confirmar', `premise: ${what} landed`);
    const bb = sp.querySelector('b');
    assert.ok(bb, `🔴 AWU-7 ${what}: the second line box is kept (the card does not shrink)`);
    assert.equal(bb.getAttribute('aria-hidden'), 'true', 'the spacer line is silent');
    assert.equal(bb.textContent.trim(), '', 'and empty');
  }
});

// Codex #865 P2-6: «Lo antes posible» shows the ASAP quote — never the selected slot's («Llega mañana …» under ASAP)
test('AWU-8 (Codex #865 P2-6): a future slot selected ⇒ the ASAP card still reads the ASAP window; the «Programar» card the slot', async () => {
  const c = { t: hnT(20, 13, 1).getTime() };
  const b = bootCo({ member: S4_MEMBER, config: { ...S4_CFG, ...PWC }, pre: (w) => { loadSched(w); ARJS(w); }, mountOpts: { now: () => new Date(c.t) },
    script: { quoteOrder: [S4_QUOTE], quotePromise: [(body) => (body.slot == null ? AQ('delivery_asap') : AQ('delivery_scheduled'))] } });
  await toCheckout(b); await schedFill(b); await b.click('[data-act="time"][data-val="schedule"]'); await b.click('.slotgrid .chip'); await settle();
  assert.ok(b.srv.of('quotePromise').some((x) => x.body.slot != null), 'premise: the slot was quoted');
  const A = require('./capp-arrival.js'), at = (k) => A.lines({ lo: AFX.quote[k].body.display_window.lo, hi: AFX.quote[k].body.display_window.hi }, { where: 'checkout', mode: 'delivery', nowMs: c.t, tzOffsetMin: AFX.tz_offset_min });
  const sp = asap(b), want = at('delivery_asap'), wrong = at('delivery_scheduled');
  assert.notEqual(want.range, wrong.range, 'premise: two different windows');
  assert.equal(sp.querySelector('b') && sp.querySelector('b').textContent, want.range, '🔴 AWU-8: the ASAP card shows the ASAP window, never the slot\'s');
});

test('AWU-OFF flag OFF: the store page, both cart sheets and the checkout (both modes) are byte-identical to the base', async () => {
  const base = (f) => execFileSync('git', ['cat-file', 'blob', `${AW_OFF_BASE}:customer-app/${f}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
  const R = refLoader(ROOT, AW_OFF_BASE);
  const run = async (o) => {
    const b = bootCo({ now: atFx, script: { quoteOrder: [oqServer(() => 'OFF_DEL')] }, ...o });
    const store0 = b.q('#app').innerHTML; await b.click(`.qty-add-btn[data-id="${OQ_CART.key}"]`); b.timers.flush(); await settle(); const store1 = b.q('#app').innerHTML;
    await b.click('[data-act="mode"][data-val="pickup"]'); await b.click('#cart-bar'); const pick = b.q('#layer').innerHTML;
    await b.click('[data-act="checkout"]'); await settle(); const coPick = b.q('.screen').innerHTML; b.w.history.back(); await popped(); b.w.history.back(); await popped();
    await b.click('[data-act="mode"][data-val="delivery"]'); await b.click('#cart-bar'); const cart = b.q('#layer').innerHTML;
    await b.click('[data-act="checkout"]'); await settle(); const co = b.q('.screen').innerHTML;
    return { store0, store1, pick, coPick, cart, co, quotePromise: b.srv.of('quotePromise').length };
  };
  const tip = await run({}), was = await run({ src: base, CK: R.require('customer-app/capp-checkout.js'), CA: R.require('customer-app/capp-api.js') });
  assert.ok(was.co.includes('Lo antes posible') && was.coPick.includes('Lo antes posible'), 'premise: both checkouts drawn');
  assert.equal(tip.quotePromise, 0, '🔴 AWU-OFF: no window read');
  for (const k of ['store0', 'store1', 'pick', 'coPick', 'cart', 'co']) assert.equal(tip[k], was[k], `🔴 AWU-OFF: ${k}`);
});
