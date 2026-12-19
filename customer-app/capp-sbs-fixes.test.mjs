// The asm9 SBS defects (the SBS review's CLASSIFICATION-asm9, D1–D6), each pinned where the DOM can show it; the re-shoot of the
// frames is the next Chrome turn's. RED first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '..');
const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(join(ROOT, 'xpizza-functions/x.js'))('jsdom');
const CSS = readFileSync(join(HERE, 'capp.css'), 'utf8');
const dom = (html) => new JSDOM(`<!doctype html><body>${html}</body>`).window.document;

test('D3 (C-2, 16b/16c): the comment hint is NOT the global bordered `.opt` box — it sits beside «Comentario» as plain hint text', () => {
  const R = require('./capp-rate.js');
  const d = dom(R.sheetHtml({ storeName: 'X. Pizza', num: 4821, dishes: [{ id: 'd1', name: 'Margherita' }], delivery: true, value: null, initial: null, editable: true }));
  const hint = [...d.querySelectorAll('label.lbl span')].find((s) => /opcional, lo lee el restaurante/.test(s.textContent));
  assert.ok(hint, 'premise: the hint beside the label');
  assert.equal(d.querySelectorAll('.rate .opt').length, 0, '🔴 D3: no element of the rate sheet carries the global `.opt` (a 64 px bordered option box)');
  assert.ok(/\.opt\{[^}]*border:/.test(CSS), 'premise: `.opt` IS the bordered option box');
});

test('D6 (robustness / 16b): a logo that FAILS to load becomes the initials plate — never the broken-image glyph + overflowing alt text', () => {
  const H = require('./capp-home.js');
  assert.equal(typeof H.logoFallback, 'function', '🔴 D6: the ONE fallback (installed once by the shell)');
  const d = dom('<div class="avatar"><img src="x.png" alt="X Pizza" data-initials="XP"></div><span class="logo"><img src="y.png" alt="" data-initials="LM"></span><img class="other" src="z.png">');
  H.logoFallback(d);
  for (const img of [...d.querySelectorAll('img[data-initials]')]) img.dispatchEvent(new d.defaultView.Event('error'));
  const [av, lg] = [d.querySelector('.avatar'), d.querySelector('.logo')];
  assert.ok(av.classList.contains('txt') && av.textContent === 'XP' && !av.querySelector('img'), '🔴 D6: the store avatar ⇒ «XP» plate');
  assert.ok(lg.classList.contains('txt') && lg.textContent === 'LM' && !lg.querySelector('img'), '🔴 D6: the card chip ⇒ «LM» plate');
  assert.equal(av.getAttribute('aria-hidden'), 'true', 'the plate is decorative (the name is beside it)');
  assert.ok(d.querySelector('img.other'), 'an unrelated image is never touched');
  const src = readFileSync(join(HERE, 'capp-ui.js'), 'utf8') + readFileSync(join(HERE, 'capp-home.js'), 'utf8');
  // every logo image (store avatar, card chip, the checkout's chip — LF-1, the offers SBS 11-15) carries its initials
  const logos = [...src.matchAll(/<img src="\$\{esc\((?:cfg|r)\.logo\)\}" alt="[^"]*"( data-initials=)?/g)];
  assert.equal(logos.length, 3, 'premise: the three logo images');
  assert.deepEqual(logos.filter((m) => !m[1]).map((m) => m[0]), [], '🔴 D6: EVERY logo image carries its initials');
  assert.ok(/CappHome\.logoFallback\(doc\)/.test(readFileSync(join(HERE, 'capp-shell-ui.js'), 'utf8')), '🔴 D6: the shell installs it');
});

test('D2 (C-6c desk, 16b) + Codex P2: «Envío desde L 45» stays on ONE line (f2a) and the cells NEVER overflow the tools column — when they do not fit beside the Delivery/Pickup toggle they move below it, full width', () => {
  const row = CSS.match(/\.app\.desk \.sinfo \.toolrow\{[^}]*\}/)[0], cells = CSS.match(/\.app\.desk \.cells\{[^}]*\}/)[0], b = CSS.match(/\.app\.desk \.cells b\{[^}]*\}/)[0];
  assert.ok(/white-space:nowrap/.test(b), '🔴 D2: the bold line never breaks');
  assert.ok(/flex-wrap:wrap/.test(row), '🔴 P2: the tools row wraps (the cells go below the toggle instead of overflowing)');
  assert.ok(/min-width:fit-content/.test(cells) && /flex:1 1 auto/.test(cells), '🔴 P2: the cells box is never narrower than its content, and fills its line');
  assert.ok(!/flex:1 0 auto/.test(cells), '🔴 P2: no non-shrinking box forced beside the toggle');
});

test('Codex P3: logoFallback returns its cleanup and the shell\'s destroy() removes it — mounting twice leaves ONE listener', () => {
  const H = require('./capp-home.js');
  const d = dom('<div class="avatar"><img src="x.png" data-initials="XP"></div>');
  let n = 0; const add = d.addEventListener.bind(d), rem = d.removeEventListener.bind(d);
  d.addEventListener = (t, f, o) => { if (t === 'error') n++; return add(t, f, o); }; d.removeEventListener = (t, f, o) => { if (t === 'error') n--; return rem(t, f, o); };
  const off = H.logoFallback(d);
  assert.equal(typeof off, 'function', '🔴 P3: logoFallback returns its cleanup'); assert.equal(n, 1);
  off(); assert.equal(n, 0, '🔴 P3: the cleanup removes the listener');
  d.querySelector('img').dispatchEvent(new d.defaultView.Event('error'));
  assert.ok(d.querySelector('img'), 'removed ⇒ inert');
  assert.ok(/logoOff\(\)/.test(readFileSync(join(HERE, 'capp-shell-ui.js'), 'utf8')), '🔴 P3: the shell\'s destroy() calls it');
});

// slot-owed 11-18 (rule 16b, advisor GO 1–4 + 10): text-fit defects the SBS showed at 390 and 1440, light and dark — CSS only.
// The DOM cannot measure a wrap; these pin the rules, and the SBS fit probe (orphan count 0) is the gate at the next slot.
const CSS_NC = CSS.replace(/\/\*[\s\S]*?\*\//g, '');   // comments stripped (a trailing comment would join the next selector)
const ruleBody = (sel) => { const m = [...CSS_NC.matchAll(/(?<=^|[{}])\s*([^{}@]+)\{([^{}]*)\}/g)].filter((x) => x[1].split(',').map((s) => s.trim()).includes(sel)); return m.map((x) => x[2]).join(';'); };
const wraps = (sel) => /(^|;)\s*text-wrap\s*:\s*(balance|pretty)\b/.test(ruleBody(sel));

test('slot-owed 11-18 (16b): the WhatsApp number in «Ingresá el código» never breaks at its hyphen («+504 9612-» / «3344.»)', () => {
  const src = readFileSync(join(HERE, 'capp-signup.js'), 'utf8') + readFileSync(join(HERE, 'capp-ui.js'), 'utf8');
  assert.equal([...src.matchAll(/<p class="sub">Te lo enviamos por WhatsApp al <b>\$\{esc\(/g)].length, 2, 'premise: both code sheets put the number in a <b> of .sg .sub');
  assert.ok(/(^|;)\s*white-space\s*:\s*nowrap\b/.test(ruleBody('.sg .sub b')), '🔴 TF-PHONE: `.sg .sub b` is white-space:nowrap');
});

test('slot-owed 11-18 (16b): no orphaned last word — the sign-in subtitle («vez.»), the desk guest line («tarjeta.»), the desk dish cards («Chili» / «sauce»)', () => {
  for (const sel of ['.sg .sub', '.app.desk .guestline', '.app.desk .icard .nm', '.app.desk .icard .ds', '.fld .note']) assert.ok(wraps(sel), `🔴 TF-ORPHAN: \`${sel}\` balances its lines (text-wrap)`);
});

// slot 11-18 (Chrome, R11-store-desk-1440): `text-wrap: pretty` is NOT applied to the 2-line CLAMPED description (a -webkit-box) — «…fresh
// / mozzarella» still orphaned; the clamped box takes `balance`. The phone checkout's field hint «…sobre este / pedido.» (OF-disc-390) is a
// .fld .note — balanced too (advisor 11-18: in scope). The Chrome proof is the SBS fit probe at the next slot.
test('slot 11-18 (16b, Chrome-proven): the clamped desk dish description BALANCES (pretty is ignored on a -webkit-box); the field hint balances', () => {
  assert.ok(/(^|;)\s*text-wrap\s*:\s*balance\b/.test(ruleBody('.app.desk .icard .ds')), '🔴 TF-CLAMP: `.app.desk .icard .ds` is text-wrap:balance (pretty left «mozzarella» alone in Chrome)');
  assert.ok(/(^|;)\s*text-wrap\s*:\s*balance\b/.test(ruleBody('.fld .note')), '🔴 TF-NOTE: `.fld .note` is text-wrap:balance («pedido.» alone at 390)');
});

test('slot-owed 11-18 (advisor GO 10): the centred desktop modal shows no drag handle (a phone-sheet affordance)', () => {
  assert.ok(/(^|;)\s*display\s*:\s*none\b/.test(ruleBody('.app.desk .sheet .grab')), '🔴 TF-GRAB: `.app.desk .sheet .grab` is display:none');
  assert.ok(!/display\s*:\s*none/.test(ruleBody('.grab')), 'the phone sheet keeps its handle');
});

// SBS DIR3 slot 11-22 (16b; OWNER «fix everywhere»): a row subtitle never leaves its last word alone on a line («Portón de metal
// / negro»). ONE helper (capp-text.js, shared by capp-home + capp-push) glues the last two words with a no-break space AFTER
// escaping; the CSS keeps balance + pretty. The census below makes every `.rowbtn .t` subtitle go through it.
test('ORPHAN-1 (16b): noOrphan glues the last two words with U+00A0 — on ESCAPED text, entities intact, never markup', () => {
  const T = require('./capp-text.js');
  assert.equal(T.noOrphan('Portón de metal negro'), 'Portón de metal\u00a0negro', '🔴 ORPHAN-1: the last word never stands alone');
  assert.equal(T.noOrphan('Casa &amp; Jardín'), 'Casa &amp;\u00a0Jardín', '🔴 ORPHAN-1: an escaped entity stays whole');
  assert.ok(!/&nbsp;|</.test(T.noOrphan('a b c')), 'ORPHAN-1: a character, never an entity or markup');
  assert.equal(T.noOrphan('Pedidos'), 'Pedidos', 'one word: unchanged');
  assert.equal(T.noOrphan(''), '', 'empty: unchanged');
  assert.equal(T.noOrphan('Frente al estacionamiento subterráneo'), 'Frente al estacionamiento\u00a0subterráneo', '🔴 ORPHAN-1 (Codex #260 P2-2): a long pair that FITS is glued too (no cutoff; the CSS breaks a pair wider than the line)');
  assert.equal(T.noOrphan('Portón de metal  negro'), 'Portón de metal\u00a0negro', '🔴 ORPHAN-1 (Codex #260 P2-1): a run of spaces before the last word collapses to ONE U+00A0');
  assert.equal(T.noOrphan('Portón de metal\t negro'), 'Portón de metal\u00a0negro', '🔴 ORPHAN-1 (Codex #260 P2-1): a tab in the run too');
});

test('ORPHAN-2 (16b, the real writer): the «Direcciones» row of the SBS frame renders «… metal\u00a0negro»', () => {
  const H = require('./capp-home.js');
  const d = dom(H.addressesHtml({ dir: { rows: [{ id: 'a1', label: 'Casa', detected: 'Col. Palmira, Calle 5', details: 'Portón de metal  negro' }], sel: 'a1' } }));   // Codex #260: two spaces typed
  const sub = d.querySelector('.rowbtn[data-id="a1"] .t > span');
  assert.equal(sub.textContent, 'Col. Palmira, Calle 5 · Portón de metal\u00a0negro', '🔴 ORPHAN-2: the address subtitle is glued');
  assert.ok(/\.rowbtn \.t span\{[^}]*text-wrap:balance;text-wrap:pretty/.test(CSS), '🔴 ORPHAN-2: balance, then pretty where the WebView has it');
  assert.ok(/\.rowbtn \.t span\{[^}]*overflow-wrap:break-word/.test(CSS), '🔴 ORPHAN-2 (Codex #260 P2-2): a glued pair wider than the line breaks inside the word, never overflows');
});

// CONSENT text is never glued (advisor 11-23): push's offers sub-line (PUSH_OFFERS_COPY_VERSION) and G7's email + WhatsApp consent
// line render byte-identical. Codex #260 P2-3: the exemptions are the two NAMED consent rows — the promos row's own
// `${COPY.promosSub}`, and push's row() ONLY at its call that passes COPY.offersSub (every other row() call passes noOrphan(…)).
test('ORPHAN-CENSUS (16b): EVERY `.rowbtn .t` subtitle in the app goes through noOrphan — a new row cannot skip it', () => {
  const files = readdirSync(HERE).filter((f) => f.endsWith('.js') && /class=\\?"rowbtn/.test(readFileSync(join(HERE, f), 'utf8')));
  assert.deepEqual(files.sort(), ['capp-home.js', 'capp-push.js'], 'ORPHAN-CENSUS: the files that draw a .rowbtn (a new one joins this census)');
  const CONSENT = { 'capp-push.js': ['${COPY.promosSub}</span>', '${sub}</span>'] };
  const skipped = [];
  let n = 0;
  for (const f of files) {
    const src = readFileSync(join(HERE, f), 'utf8');
    for (const m of src.matchAll(/<span class="t">/g)) {
      const opens = [...src.slice(0, m.index).matchAll(/<(?:button|div) class="([^"]*)"/g)];
      if (!opens.length || !/(^| )rowbtn( |$)/.test(opens[opens.length - 1][1])) continue;   // the row this .t sits in
      // the .t element itself: walk its span tags to the one that closes it; each span opened INSIDE it (any attributes) is a subtitle
      const tags = /<span\b[^>]*>|<\/span>/g; tags.lastIndex = m.index + m[0].length;
      for (let depth = 1, t; depth && (t = tags.exec(src));) {
        if (t[0] === '</span>') { depth--; continue; }
        depth++; n++;
        const e = src.slice(t.index + t[0].length);
        if (!e.startsWith('${noOrphan(') && !(CONSENT[f] || []).some((c) => e.startsWith(c))) skipped.push(`${f}: ${src.slice(t.index, t.index + 70)}`);
      }
    }
  }
  assert.ok(n >= 13, `premise: the census sees the subtitles (${n})`);
  assert.deepEqual(skipped, [], '🔴 ORPHAN-CENSUS: a .rowbtn subtitle that skips noOrphan');
  const push = readFileSync(join(HERE, 'capp-push.js'), 'utf8'), calls = [...push.matchAll(/\brow\('(\w+)', ([^,]+),/g)].map((c) => [c[1], c[2]]);
  assert.ok(calls.length >= 2, `premise: push's row() calls (${calls.length})`);
  assert.deepEqual(calls.filter(([, a]) => a === 'COPY.offersSub').map(([k]) => k), ['promociones'], 'ORPHAN-CENSUS: the ONE consent call of row() is the phone offers row');
  assert.deepEqual(calls.filter(([, a]) => a !== 'COPY.offersSub' && !a.startsWith('noOrphan(')), [], '🔴 ORPHAN-CENSUS: a non-consent row() call passes its subtitle unglued');
});

test('ORPHAN-CONSENT (advisor 11-23): consent text renders BYTE-IDENTICAL — never glued — while the other «Notificaciones» sub-lines are', () => {
  const P = require('./capp-push.js');
  const sub = (h, sel) => [...dom(h).querySelectorAll(`${sel} .t > span`)].map((x) => x.textContent);
  for (const vm of [{ app: true, granted: true, pedidos: true, promociones: false, promos: true, settled: true }, { app: true, denied: true, promos: false, settled: true }, { app: true, granted: true }]) {
    const subs = sub(P.screenHtml(vm), '.rowbtn');
    assert.ok(subs.includes(P.COPY.offersSub), '🔴 ORPHAN-CONSENT: the push-offers consent text, byte-identical');
    assert.ok(subs.includes(P.COPY.promosSub), '🔴 ORPHAN-CONSENT: the email + WhatsApp consent text, byte-identical');
    assert.ok(subs.includes('Cuando cambie el\u00a0estado') && subs.includes('Siempre activo: es como te\u00a0avisamos'), '🔴 ORPHAN-CONSENT: the non-consent sub-lines are glued (the census exempts push\'s row() — its orders caller glues)');
  }
});

// DOT-360 (advisor 12-14, 16b; found in the fit360 SBS, FT-title-delivered-360): the receipt toggle «Resumen del pedido · {tienda}» was a
// space-between flex row, so «· X Pizza» floated mid-row, detached from its title. Fixed in CSS only (capp-order.js's markup stays
// byte-identical: the arrival lane's AW-OFF-1 golden compares orderHtml with base 1402a9a81). The title and the store name are ONE
// text flow; «· {tienda}» moves as one unit (the dot never ends a line); the chevron sits outside the flow, in reserved room.
// jsdom has no layout: this pins the structure; the SBS (`--set dot`) measures the pixels at 360 / 390, light + dark.
test('DOT-360 (16b): «· {tienda}» follows «Resumen del pedido» in one text flow — never floated mid-row by a space-between flex row', () => {
  const O = require('./capp-order.js');
  const ord = { order_id: 'XP-1', mode: 'delivery', status: 'delivered', storeName: 'X. Pizza', lines: [{ n: 1, name: 'Carnívora', extras: '', total: 340 }],
    fee: 45, tip: 0, total: 385, pay: 'cash', addr: 'Tu ubicación', details: 'Portón negro', notes: '', whenText: 'Lo antes posible', phoneText: '+504 9612-3344' };
  const d = dom(O.orderHtml(ord, { entry: 'app', now: Date.UTC(2026, 9, 22), dark: false, offerHtml: '', helpOk: false, shareOk: false, past: true }));
  const tg = d.querySelector('.receipt .toggle');
  assert.ok(tg, 'premise: the past receipt toggle (the real writer)');
  const kids = [...tg.childNodes].filter((n) => n.nodeType !== 3 || n.textContent.trim());
  assert.deepEqual(kids.map((n) => (n.nodeType === 3 ? '#text' : n.nodeName.toLowerCase())), ['#text', 'span', 'svg'], 'premise: title text, the store span, the chevron');
  assert.ok(/^\s*Resumen del pedido\s+$/.test(kids[0].textContent) && /^· X\. Pizza$/.test(kids[1].textContent), 'premise: «Resumen del pedido » + «· X. Pizza»');
  const rule = (sel) => { const m = CSS.match(new RegExp(`(?:^|[}\\n])${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`)); return m ? m[1] : null; };
  const t = rule('.receipt .toggle'), s = rule('.receipt .toggle span'), i = rule('.receipt .toggle svg.i');
  assert.ok(t && s && i, 'premise: the three rules');
  assert.ok(!/justify-content:\s*space-between/.test(t) && !/display:\s*(inline-)?flex/.test(t), `🔴 DOT-360: the toggle is not a space-between flex row (title + store are one text flow): ${t}`);
  assert.ok(/display:\s*inline-block/.test(s), `🔴 DOT-360: «· {tienda}» is one inline unit — the dot never ends a line alone: ${s}`);
  assert.ok(/position:\s*absolute/.test(i) && /padding:\s*14px\s+44px\s+14px\s+16px/.test(t), `🔴 DOT-360: the chevron sits outside the flow, in reserved room: ${i} | ${t}`);
  assert.ok(/position:\s*relative/.test(t), '🔴 DOT-360: the chevron is placed against the toggle');
});
