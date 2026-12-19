// Customer app S2a (PLAN-capp-S2-r4 §5.1) — the CHECKOUT FLOW MODEL: «Entrega & Pago» + the tip step, as pure data. Pure, UMD,
// brand-agnostic (no restaurant id or name in this file — guarded). No DOM, no network: capp-api.js sends, S2b renders.
//
//   state    the prototype's S.flow (APPROVED-v6 freshFlow :1801-1805) for ONE restaurant: mode, pin, details, name, phone,
//            email, rtn, razon, rtnNum, notes, pay, tendered, tipChoice (null = nothing chosen yet), tipCents. It survives the
//            cart ↔ checkout round trip (rail ES 1022): the host keeps the object.
//   gates    missingStep (:1812-1824), in order, the same copy — preceded by G0, the closed store (Q2: ASAP only in S2).
//   money    (finding #1) Subtotal = the quote's FOOD total_cents (== the cart subtotal, else re-quote); Envío = the quote's
//            delivery_cents; Total = the net_total_cents of the quote issued FOR THE SELECTED TIP — never net + tip here.
//   cartSig  sha256(canonicalJson({restaurant_id, items, order_type, pin, uid, tip_cents})): a token never rides a different
//            restaurant / cart / mode / pin / auth / tip (the ported capp-confirm-quote.js attaches on a signature match only).
//   bodies   deterministic quote + order bodies (§5.1); quote_token / expected_net_cents are attached ONLY by the ported
//            module's send(). Every quote body (cash AND card) carries entry_mode:'app' (§3.6).
//   geo      S2b-geo (MOCKUP-capp-S2b-geo-address.html; PLAN-colonia r1 §1): the reverse-geocode of a CONFIRMED pin, bound to
//            the pin's version (pinV). Every pin change bumps pinV and clears geo SYNCHRONOUSLY; a reply applies only to the
//            version it was asked for. The order body carries address_area (PLAN-colonia §1) ONLY for a delivery whose CONFIRMED pin
//            has a non-empty area bound to its current version — raw (the server's privacy filter is the only authority); pending,
//            superseded, failed or pickup ⇒ no key. Never in the quote body or the cart signature.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CappCheckout = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TIP_PRESETS = [0, 20, 40, 60];   // lempiras — the platform's fixed presets (prototype SH.tips :1148, ruling 12)
  const TIP_MAX_LEMPIRAS = 2000;          // the server's TIP_MAX_CENTS / 100 (owner Q7; the functions' tip.js) — pinned by a test
  const TIP_DEFAULT_LEMPIRAS = 20;        // r6 (owner 11-09): the step's preselected chip for guests / first orders — one of the presets
  const ENTRY_MODE = 'app';
  // G0 (Q2, finding #11): the closed store's CTA — the prototype's own ASAP-card copy (checkoutHtml :1838)
  const COPY = {
    closed: 'No disponible · cerrado',
    pickSlot: 'Elegí un horario',             // S4 (P:1814)
    noSlots: 'Sin horarios disponibles',      // S4 (P:1814)
    pickupOnly: 'Quitá los platos solo para Pickup',
    weekendOnly: 'Quitá los platos de viernes a domingo',   // the weekend_only gate (advisor 12-14, option A: the pickup label's analogue)
    outZone: 'Fuera de la zona de delivery',
    pin: 'Ajustá el pin a tu dirección',
    details: 'Agregá Detalles adicionales',
    name: 'Escribí tu nombre',
    phone: 'Escribí tu WhatsApp',
    email: 'Revisá tu correo',
    pay: 'Elegí cómo pagar',
    rtn: 'Completá tu RTN (14 dígitos)',
  };
  // the closure-refusal sheet (placeTap :1974). OWNER 2026-10-26 (DECISIONS.md): S2 DROPS the sentence promising «Programar»
  // (hidden until S4); it is kept here as `scheduleHint` so S4 re-enables it by appending it to `body` again
  const CLOSED_SHEET = {
    title: (name, closes) => `${name} cerró a las ${closes}`,
    body: 'Tu pedido no se envió.',
    scheduleHint: 'Podés programarlo para el próximo horario disponible.',   // S4 only
  };
  // PLAN-capp-marketing-offers Slice A (owner-approved MOCKUP-capp-offers-calm-vs-loud 3 A / 5 A + MOCKUP-capp-marketing-offers frame 4;
  // the COPY owner-approved 11-14 as recommended: Q2 the derived labels, Q3 the offer-changed sheet, Q8 ONE row style for the offer and
  // the loyalty «Descuento»). The label is derived from the quote's type and amounts, never the merchant-typed name. pct / lps render
  // their label only once the quote carries `pct` / `min_cents`; until then «Descuento» alone (honest, no guessed type)
  const OFFER_COPY = Object.freeze({
    row: 'Descuento', bogo: '2 por 1', pct: (pct) => `${pct} %`, lps: (min) => `Pedido desde ${min}`, nuevos: 'Primer pedido', loyalty: 'Recompensa', envio: 'Envío gratis',
    saved: (amt, label) => (label ? `Ahorrás ${amt} · ${label}` : `Ahorrás ${amt}`),
    nudge: (amt, reward) => `Agregá ${amt} para ${reward}`, nextOff: (amt) => `${amt} menos`, nextEnvio: 'envío gratis',   // 3 A under the minimum (frame 3 A)
    sheetTitle: 'La oferta ya no está disponible', sheetBody: (total) => `Tu total ahora es ${total}.`, sheetConfirm: 'Confirmar', sheetBack: 'Volver',
  });
  const OFFER_COPY_PENDING = Object.freeze([]);   // the SHIP GATE: every key the owner has not approved (none since 11-14)
  const offerLabel = (o, moneyC) => {
    const t = o && o.type;
    if (t === 'bogo' || t === 'nuevos' || t === 'loyalty' || t === 'envio') return OFFER_COPY[t];
    if (t === 'pct') return Number.isSafeInteger(o.pct) && o.pct > 0 && o.pct < 100 ? OFFER_COPY.pct(o.pct) : null;
    if (t === 'lps') return Number.isSafeInteger(o.min_cents) && o.min_cents > 0 && typeof moneyC === 'function' ? OFFER_COPY.lps(moneyC(o.min_cents)) : null;
    return null;
  };
  const cents0 = (v) => Number.isSafeInteger(v) && v >= 0;
  // the quote's offer block, as sent (index.js quoteOrder: { type, discount_cents, waived_envio_cents }) — only a well-formed one with a
  // saving; anything else is no offer (no row, never a guessed amount)
  function offerOf(resp) {
    const o = resp && resp.offer;
    if (!o || typeof o !== 'object' || typeof o.type !== 'string' || !cents0(o.discount_cents) || !cents0(o.waived_envio_cents)) return null;
    if (o.discount_cents + o.waived_envio_cents <= 0) return null;
    return { type: o.type, discount_cents: o.discount_cents, waived_envio_cents: o.waived_envio_cents,
      ...(Number.isSafeInteger(o.pct) ? { pct: o.pct } : {}), ...(Number.isSafeInteger(o.min_cents) ? { min_cents: o.min_cents } : {}) };   // the label's amounts, once 5f sends them
  }
  // the quote's offer_next (5f f992c28a7: ONLY on a quote with no applied offer) — { type, remaining_cents, off_cents? | waived_envio_cents? };
  // only a well-formed one with something left and ONE reward (lps → off_cents, envio → waived_envio_cents); anything else is no line
  function nextOf(resp) {
    const n = resp && resp.offer_next;
    if (!n || typeof n !== 'object' || typeof n.type !== 'string' || !Number.isSafeInteger(n.remaining_cents) || n.remaining_cents <= 0) return null;
    const off = Number.isSafeInteger(n.off_cents) && n.off_cents > 0, env = Number.isSafeInteger(n.waived_envio_cents) && n.waived_envio_cents > 0;
    if (off === env) return null;
    return { type: n.type, remaining_cents: n.remaining_cents, ...(off ? { off_cents: n.off_cents } : { waived_envio_cents: n.waived_envio_cents }) };
  }
  // 3 A met state: «Ahorrás L x · {label}» — x = the quote's own saving (food discount + the waived envío), never client arithmetic on a rule
  const savedLine = (T, moneyC) => (T && T.ready && T.offer ? OFFER_COPY.saved(moneyC(T.offer.discount_cents + T.offer.waived_envio_cents), offerLabel(T.offer, moneyC)) : null);
  // 3 A, the ONE line above the cart pill: met ⇒ «Ahorrás …»; under the minimum ⇒ «Agregá L {remaining} para {reward}» — every amount the quote's
  const nudgeLine = (T, moneyC) => {
    if (!T || !T.ready) return null;
    if (T.offer) return savedLine(T, moneyC);
    const n = T.next;
    return n ? OFFER_COPY.nudge(moneyC(n.remaining_cents), n.off_cents ? OFFER_COPY.nextOff(moneyC(n.off_cents)) : OFFER_COPY.nextEnvio) : null;
  };
  // 4 B3 (MOCKUP-capp-offers-calm-vs-loud declutter B3; advisor 11-14 scope): the dish sheet's «L 299 ~~L 598~~» + «2 por 1», ONLY in
  // the provable case — exactly ONE served offer, a bogo whose items hold this dish's pricing key, in its window NOW, the staged n even
  // ≥ 2 and a MARGINAL saving > 0 over the current cart's eligible units. The pairing and the window are the SERVER's own rules (`rules`
  // = OfferRules, 5f's marketing/offer-rules.js synced byte-identical — never a client copy); no rules ⇒ null (today's sheet).
  // null ⇒ not offered (no pill); { strike: null } ⇒ the pill only; { strike: { pay, was } } (cents) ⇒ the struck price
  const pricingKeyOf = (d, availIdentity) => (!d ? null : d.item_key ? d.item_key : availIdentity === 'id' ? String(d.id) : availIdentity === 'name' ? d.name : null);   // ≡ menu-pricing itemPricingKey (item_key wins)
  function bogoPreview({ rules, offers, key, priceCents, n, cartUnits, nowMs }) {
    if (!rules || typeof rules.bogoSaving !== 'function' || typeof rules.inWindow !== 'function') return null;
    if (!Array.isArray(offers) || offers.length !== 1) return null;
    const f = offers[0], p = f && f.params;
    if (!f || f.type !== 'bogo' || !p || !Array.isArray(p.items) || !Number.isSafeInteger(p.free_per_order) || p.free_per_order < 1) return null;
    if (typeof key !== 'string' || !key || !p.items.includes(key) || !f.schedule || rules.inWindow(f.schedule, nowMs) !== true) return null;
    if (!Number.isSafeInteger(priceCents) || priceCents <= 0) return null;
    if (!Number.isSafeInteger(n) || n < 2 || n % 2 !== 0) return { strike: null };
    const items = new Set(p.items), held = (Array.isArray(cartUnits) ? cartUnits : []).filter((u) => items.has(u.key)).map((u) => u.unit);
    const marginal = rules.bogoSaving([...held, ...Array(n).fill(priceCents)], p.free_per_order) - rules.bogoSaving(held, p.free_per_order);
    return { strike: Number.isSafeInteger(marginal) && marginal > 0 && marginal < n * priceCents ? { pay: n * priceCents - marginal, was: n * priceCents } : null };
  }
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;   // the prototype's check (:1821)
  const localPhone = (p) => String(p || '').replace(/\D/g, '').replace(/^504/, '');
  // S-picker (PLAN-intl-phone r2.3): a flow with a chosen country (f.cc — set only by the UI's picker, behind the runtime intlPhone)
  // validates that country's national length and sends E.164; a flow without one is exactly today's +504 path
  let PH = null;
  const phoneMod = () => PH || (PH = (typeof self !== 'undefined' && self.CappPhone) || require('./capp-phone.js'));
  const validEmail = (e) => { const t = String(e || '').trim(); return t && EMAIL_RE.test(t) ? t : ''; };

  // ── state ──
  // member: the optional host context { uid, idToken, name, phone, email, lastPay, details } (§5.4)
  function freshFlow(member) {
    const m = member || null;
    return {
      mode: 'delivery', pin: { lat: null, lng: null, confirmed: false },
      details: m && m.details ? String(m.details) : '', name: m ? String(m.name || '') : '', phone: m ? String(m.phone || '') : '',
      email: m ? String(m.email || '') : '', rtn: false, razon: '', rtnNum: '', notes: '',
      pay: m && (m.lastPay === 'cash' || m.lastPay === 'online') ? m.lastPay : '', tendered: '', editWho: false,
      tipChoice: null, tipCents: 0,
      pinV: 0, geo: null,   // S2b-geo: the pin's version and its reverse-geocode { v, street, area } (null = none yet)
    };
  }
  // switching to pickup clears the tip (prototype :1891, :1909-1913); pickup never reaches the tip step
  function setMode(f, mode) {
    f.mode = mode === 'pickup' ? 'pickup' : 'delivery';
    if (f.mode === 'pickup') { f.tipChoice = null; f.tipCents = 0; }
    return f;
  }
  function setPin(f, lat, lng, confirmed) {
    const p = { lat: Number(lat), lng: Number(lng), confirmed: confirmed === true };
    const o = f.pin;
    if (o && o.lat === p.lat && o.lng === p.lng && o.confirmed === p.confirmed) return f;   // the same pin keeps its version (one geocode)
    f.pin = p; f.pinV = (Number(f.pinV) || 0) + 1; f.geo = null;   // a NEW pin: its old street / area are gone at once
    return f;
  }

  // ── S2b-geo: the reverse-geocode of the confirmed pin (Google Geocoder results, address_components) ──
  const compsOf = (results) => (Array.isArray(results) ? results : []).flatMap((r) => (r && Array.isArray(r.address_components) ? r.address_components : []));
  const nameOf = (c) => (c && typeof c.long_name === 'string' ? c.long_name.trim() : '');
  const hasType = (c, t) => !!(c && Array.isArray(c.types) && c.types.includes(t));
  // PLAN-colonia §1: neighborhood, else sublocality_level_1, else sublocality — never locality / route / street_number. Raw:
  // the server's privacy filter is the only authority over what is kept.
  function areaFromGeocode(results) {
    const cs = compsOf(results);
    for (const t of ['neighborhood', 'sublocality_level_1', 'sublocality']) { const c = cs.find((x) => hasType(x, t) && nameOf(x)); if (c) return nameOf(c); }
    return '';
  }
  // the street: the route's long_name ONLY (no street_number, no plus_code); Google's «Unnamed Road» is no street
  function routeFrom(results) {
    const c = compsOf(results).find((x) => hasType(x, 'route') && nameOf(x));
    const n = c ? nameOf(c) : '';
    return /^unnamed road$/i.test(n) ? '' : n;
  }
  // a reply for version v: applied ONLY if the pin is still that version (a superseded reply is discarded); a failed or empty
  // reply settles the version with nothing (no retry: one geocode per confirmed pin)
  function applyGeocode(f, v, results) {
    if (v !== f.pinV) return false;
    f.geo = { v, street: routeFrom(results), area: areaFromGeocode(results) };
    return true;
  }
  // display only (advisor ruling 2026-10-26, a truth rule): an area name that already says what it is — Colonia / Col. / Barrio /
  // Bo. / Residencial / Res., as a whole word — is shown as given (never «Col. Barrio …»); otherwise «Col. {X}». address_area stays raw.
  const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const displayArea = (a) => (/^(colonia|col|barrio|bo|residencial|res)(\.|\s)/.test(fold(a) + ' ') ? a : 'Col. ' + a);
  // PLAN-colonia §1 at submit: the area of THIS confirmed pin version, or '' (pending / superseded / none — submit never waits)
  function areaOf(f) {
    const g = f && f.geo;
    return g && g.v === f.pinV && f.pin && f.pin.confirmed === true && typeof g.area === 'string' ? g.area : '';
  }
  // the delivery line (A1 «{street}, Col. {X}» · b «{street}» · b2 «Col. {X}»); '' = today's row (c: none, pending, stale)
  function addrLine(f) {
    const g = f && f.geo;
    if (!g || g.v !== f.pinV || !(f.pin && f.pin.confirmed === true)) return '';
    const a = g.area ? displayArea(g.area) : '';
    return g.street && a ? g.street + ', ' + a : g.street || a;
  }
  // a preset (lempiras, one of TIP_PRESETS) or «Otro» { other: lempiras }. 0 either way = «Sin propina» (a CHOICE, not null)
  function chooseTip(f, choice) {
    let l = null; let kind = null;
    if (typeof choice === 'number' && TIP_PRESETS.includes(choice)) { l = choice; kind = 'preset'; }
    else if (choice && typeof choice === 'object' && Number.isInteger(choice.other) && choice.other >= 0 && choice.other <= TIP_MAX_LEMPIRAS) { l = choice.other; kind = 'other'; }
    if (l === null || f.mode !== 'delivery') return false;
    f.tipChoice = l === 0 ? { kind: 'none', lempiras: 0 } : { kind, lempiras: l };
    f.tipCents = l * 100;
    return true;
  }
  // OWNER 11-09 (PLAN-capp-tip-step r7): the in-app tip is CARD-ONLY (as Uber Eats: a cash customer tips the courier in hand) — a cash
  // delivery counts no tip, needs no choice, and never reaches the step
  const tipped = (f) => f.mode === 'delivery' && f.pay !== 'cash';
  const tipCentsOf = (f) => (tipped(f) && f.tipChoice ? f.tipCents : 0);
  const tipChosen = (f) => !tipped(f) || f.tipChoice !== null;   // «Hacer pedido» disabled until a preset or «Sin propina» (card deliveries)
  // PLAN-capp-tip-step r6 (MOCKUP-capp-tip-step-r2, owner 11-09): the step OPENS with a choice — the member's last tip (server-side,
  // user_private/{uid}/last_tip, read by the host) else the platform default; a redeemed flow opens on «Sin propina» (tip + reward is
  // refused server-side). Returns a chooseTip choice: a preset (lempiras) or { other: lempiras }.
  function tipDefault({ lastCents, redeem } = {}) {
    if (redeem) return 0;
    const c = lastCents;
    if (!Number.isSafeInteger(c) || c < 0 || c > TIP_MAX_LEMPIRAS * 100 || c % 100 !== 0) return TIP_DEFAULT_LEMPIRAS;
    const l = c / 100;
    return TIP_PRESETS.includes(l) ? l : { other: l };
  }

  // ── hours (the store config's [h1,m1,h2,m2] | null ×7, Sun..Sat — the same reader capp-ui.js uses) ──
  const rangeOf = (hours, day) => { const h = hours && hours[day]; return Array.isArray(h) && h.length === 4 ? [h[0] * 60 + h[1], h[2] * 60 + h[3]] : null; };
  function isOpenAt(hours, d) { const o = rangeOf(hours, d.getDay()); const m = d.getHours() * 60 + d.getMinutes(); return !!o && m >= o[0] && m < o[1]; }
  // the closing instant (ms) of the business day of `d`, or null when the hours cannot be read / the day is closed
  function closingAt(hours, d) {
    const o = rangeOf(hours, d.getDay());
    if (!o) return null;
    const c = new Date(d.getTime()); c.setHours(0, 0, 0, 0);
    return c.getTime() + o[1] * 60000;
  }

  // ── gates ── ctx: { open, closedRefused, weekendOnlyCount, pickupOnlyCount, outZone, member } → '' | the CTA copy (in order)
  function missingStep(f, ctx) {
    const c = ctx || {};
    const del = f.mode === 'delivery';
    // S4 (PLAN-capp-S4 r1 §3.2): the closure gate is ASAP-only; a scheduled order (f.time — set only by the picker, behind the runtime
    // schedulingLive) needs a slot instead (P:1814). No time choice ⇒ exactly today's gate
    if (f.time !== 'schedule' && (c.open === false || c.closedRefused === true)) return COPY.closed;
    if (f.time === 'schedule') { if (!c.anySlot) return COPY.noSlots; if (!Number.isFinite(f.slot)) return COPY.pickSlot; }
    if ((c.weekendOnlyCount || 0) > 0) return COPY.weekendOnly;   // the server's weekend_only refusal, either mode (the day, not the mode)
    if (del && (c.pickupOnlyCount || 0) > 0) return COPY.pickupOnly;
    if (del && c.outZone === true) return COPY.outZone;
    if (del && !(f.pin && f.pin.confirmed === true && Number.isFinite(f.pin.lat) && Number.isFinite(f.pin.lng))) return COPY.pin;
    if (del && (f.details || '').trim().length < 3) return COPY.details;
    if (!c.member || f.editWho) {
      if (!(f.name || '').trim()) return COPY.name;
      if (f.cc ? !phoneMod().valid(f.cc, f.phone) : localPhone(f.phone).length !== 8) return COPY.phone;
    }
    // S-picker: with a country (intl on) a MEMBER's number is checked too — the member path never sends a number it could not read
    if (f.cc && c.member && !f.editWho && !phoneMod().valid(f.cc, f.phone)) return COPY.phone;
    if (f.email && !EMAIL_RE.test(String(f.email).trim())) return COPY.email;
    // PLAN-capp-signin-required §4b: an app GUEST must leave a valid email (format only; never a code) — the shell's own «Revisá tu
    // correo»; a server refusal (guest_email_required) keeps it until the field is edited
    if (c.guestEmail === true && (!validEmail(f.email) || c.emailRefused === true)) return COPY.email;
    if (!f.pay) return COPY.pay;
    if (f.rtn && !/^\d{14}$/.test((f.rtnNum || '').trim())) return COPY.rtn;
    return '';
  }

  // ── canonical JSON + the cart signature ──
  function canonicalJson(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
    if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
    return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(v[k])).join(',') + '}';
  }
  // ctx: { restaurantId, items (the S1 serializer's), member }
  function sigInput(f, ctx) {
    const del = f.mode === 'delivery';
    return { restaurant_id: ctx.restaurantId, items: ctx.items, order_type: f.mode,
      pin: del ? { lat: f.pin.lat, lng: f.pin.lng, confirmed: f.pin.confirmed === true } : null,
      uid: ctx.member && ctx.member.uid ? String(ctx.member.uid) : null, tip_cents: tipCentsOf(f) };
  }
  async function cartSig(f, ctx, subtle) {
    const s = subtle || (typeof crypto !== 'undefined' && crypto.subtle);
    const bytes = new TextEncoder().encode(canonicalJson(sigInput(f, ctx)));
    const h = new Uint8Array(await s.digest('SHA-256', bytes));
    return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ── bodies (deterministic) ──
  const fullPhone = (p) => { const d = localPhone(p); return d ? '+504 ' + (d.length > 4 ? d.slice(0, 4) + '-' + d.slice(4) : d) : ''; };   // the forms' fullPhone (504)
  function quoteBody(f, ctx) {
    const del = f.mode === 'delivery';
    const b = { restaurant_id: ctx.restaurantId, items: ctx.items, mode: f.mode, entry_mode: ENTRY_MODE };
    if (del) b.pin = { lat: f.pin.lat, lng: f.pin.lng, confirmed: f.pin.confirmed === true };
    const t = tipCentsOf(f); if (t > 0) b.tip_cents = t;
    return b;
  }
  // ctx: { restaurantId, items, itemsText, orderId } — every app order (cash AND card) carries entry_mode:'app': the server prices the
  // app's distance delivery fee only on it (owner ruling 11-10; the forms stay fee-free)
  function orderBody(f, ctx) {
    const del = f.mode === 'delivery';
    const b = { restaurant_id: ctx.restaurantId, order_id: ctx.orderId, customer_name: (f.name || '').trim(), customer_phone: f.cc ? phoneMod().toE164(f.cc, f.phone) : fullPhone(f.phone),
      items: ctx.items, items_text: ctx.itemsText, notes: (f.notes || '').trim() || '—', order_type: f.mode,
      payment_method: f.pay === 'online' ? 'online' : 'cash', entry_mode: ENTRY_MODE, razon_social: f.rtn ? (f.razon || '').trim() : '', rtn_cliente: f.rtn ? (f.rtnNum || '').trim() : '' };
    if (del) { b.lat = f.pin.lat; b.lng = f.pin.lng; b.pin_confirmed = true; b.address_details = (f.details || '').trim(); const a = areaOf(f); if (a) b.address_area = a; }
    const em = validEmail(f.email); if (em) b.customer_email = em;
    const t = tipCentsOf(f); if (t > 0) b.tip_cents = t;
    if (tipped(f) && f.tipChoice) b.tip_choice = true;   // never on cash (r7)   // r6: an explicit tip-step choice (incl. «Sin propina») — the server's last-tip preference marker
    if (b.payment_method === 'cash') { const ct = Number(f.tendered); if (Number.isFinite(ct) && ct > 0) b.cash_tendered = ct; }
    // S4: the slot START (epoch ms) only for a scheduled order — never in the quote body, never in the cart signature
    if (f.time === 'schedule' && Number.isFinite(f.slot)) b.scheduled_for = f.slot;
    return b;
  }

  // ── money (finding #1) ── q: the quote record { resp, sig, tipCents } for the CURRENT signature, or null
  function totals(f, q, cartSubtotalCents, currentSig) {
    if (!q || !q.resp || q.resp.ok !== true) return { ready: false, reason: 'no_quote' };
    if (currentSig != null && q.sig !== currentSig) return { ready: false, reason: 'stale_quote' };
    if (q.tipCents !== tipCentsOf(f)) return { ready: false, reason: 'tip_requote' };
    const r = q.resp;
    if (r.total_cents !== cartSubtotalCents) return { ready: false, reason: 'subtotal_mismatch' };   // re-quote; never show a guess
    const d = f.mode === 'delivery' && r.delivery ? r.delivery : null;
    const promo = d && Number(d.promo_discount_cents) > 0;
    const offer = offerOf(r), next = offer ? null : nextOf(r);   // Slice A: present only with an offer / an offer_next (neither ⇒ today's exact object)
    return { ready: true, subtotal: r.total_cents, envio: d ? d.delivery_cents : 0, envioFree: !!promo, promoCents: promo ? d.promo_discount_cents : 0,
      tip: tipCentsOf(f), total: r.net_total_cents, ...(offer ? { offer } : {}), ...(next ? { next } : {}) };
  }
  // cash change against the QUOTED Total (lempiras in, cents out); null when nothing / too little was entered
  function changeCents(f, totalCents) {
    const ct = Math.round(Number(f.tendered) * 100);
    return Number.isFinite(ct) && ct >= totalCents && ct > 0 ? ct - totalCents : null;
  }

  // PLAN-capp-S7a r3.3-F2 [r2] (Codex perf r2 New-2): "is the served menu unchanged?" is a CONTENT FINGERPRINT of the RAW envelope —
  // sha-256 over THIS file's canonicalJson (one canonical form in the app) — never deep equality of adapted models (they carry
  // functions). The envelope body carries no transport metadata (the etag is an HTTP header). WebCrypto, so async.
  // PLAN-capp-dish-stats r0 (1): the menu CONTENT leaves out `menu.dish_stats` (1d.4, a daily-moving decoration): a stats-only refresh
  // is the SAME menu — nothing adopted mid-visit (no remount at checkout entry); the new stats show at the next store entry (rule 7)
  // PLAN-capp-marketing-offers Slice A (3a Q1 d688d8378): the menu CONTENT leaves out `menu.offers` (a minute-moving decoration, the
  // dish-stats pattern): an offers-only refresh is the SAME menu — nothing adopted mid-visit; no `offers` key ⇒ the same bytes as before
  async function menuFingerprint(envelope) {
    if (!envelope || typeof envelope !== 'object' || !envelope.menu || typeof envelope.menu !== 'object') throw new Error('capp-checkout: no menu in the envelope');
    const subtle = typeof crypto !== 'undefined' && crypto ? crypto.subtle : null;
    if (!subtle) throw new Error('capp-checkout: no WebCrypto');
    const { dish_stats: _stats, offers: _offers, ...content } = envelope.menu;   // merge-forward 11-18: both decorations out
    // C-8 Part A (D-9, advisor 12-11 (1)): the envelope's `server_now` is transport time, not content — a clock-only difference is the SAME
    // menu; no key ⇒ the bytes as before
    const { server_now: _now, ...env } = envelope;
    const buf = await subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson({ ...env, menu: content })));
    return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  // PLAN 5 (owner-approved repriced-cart pattern, DECISIONS 2026-10-26 (1)) — the notice copy, ONE source with the forms: this
  // body is pinned byte-equal to the forms' priceNoticeText (fixtures/price-notice-text.body.txt, from b8ba8467; S7a r3.4-2).
  // Unit prices in LEMPIRAS (the caller converts cents). Rendered by capp-ui's cart sheet (frame 13, approved 2026-10-27).
  function priceNoticeText(e){ return 'Cambió el precio de ' + e.name + ': antes L ' + Number(e.from).toFixed(0) + ', ahora L ' + Number(e.to).toFixed(0) + '.'; }

  return { TIP_PRESETS, TIP_MAX_LEMPIRAS, TIP_DEFAULT_LEMPIRAS, tipDefault, tipped, ENTRY_MODE, COPY, CLOSED_SHEET, freshFlow, setMode, setPin, chooseTip, tipCentsOf, tipChosen,
    isOpenAt, closingAt, missingStep, canonicalJson, sigInput, cartSig, quoteBody, orderBody, totals, changeCents, fullPhone,
    areaFromGeocode, routeFrom, applyGeocode, displayArea, addrLine, menuFingerprint, priceNoticeText, validEmail,
    OFFER_COPY, OFFER_COPY_PENDING, offerLabel, offerOf, nextOf, savedLine, nudgeLine, pricingKeyOf, bogoPreview };
});
