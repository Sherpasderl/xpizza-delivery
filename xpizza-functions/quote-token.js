'use strict';
// ---------------------------------------------------------------------------
// Portal 1C Task 2 — THE SIGNED QUOTE TOKEN.
//
// The confirmed-quote gate rests on one question the server must be able to answer at charge time:
// "is this net total one I issued, for THIS cart, recently?" — without trusting anything the client
// sends. The token is how it answers: the server signs the net it computed, the client carries the
// token back, and the charge path verifies the signature and re-derives the cart fingerprint. A client
// that edits the amount invalidates the signature; a client that changes the cart invalidates the
// fingerprint. Neither needs the client to be honest.
//
// Pure and dependency-free on purpose: no network, no clock, no config. `nowMs` is passed in rather
// than read, so expiry is testable at the boundary instead of approximately.
//
// 🔴 THE SECRET IS SERVER-ONLY. It is passed in (env-managed by the caller) and never leaves this
// process. A token is not a capability the client may mint — it is one the server hands out.
// ---------------------------------------------------------------------------
const crypto = require('node:crypto');
/* The brand's authoritative pricing key — imported, never reimplemented. See normalizeCartForFingerprint. */
const { itemPricingKey, extraPricingKey } = require('./menu-pricing');
/* The key rule — imported, never restated (quote-key.js is its one statement; tools/quote-key-wiring.guard.test.js pins this import). */
const { usableKey } = require('./quote-key');

const b64u = (buf) => Buffer.from(buf).toString('base64url');

/* THE CART FINGERPRINT — what makes a token specific to one cart rather than to one amount.
 *
 * 🔴 IT BINDS THE REWARD, AND THAT IS NOT A DETAIL. Task 1 established that a la_musa reward is
 * NET-INVARIANT: add_free adds a free line rather than discounting, and la_musa has no ISV split, so a
 * reward-active cart and its no-reward twin produce the SAME net_total_cents. If the fingerprint
 * ignored the reward those two carts would be indistinguishable to the gate — a token issued for the
 * plain cart would verify for the reward-active one, and the customer would collect a free item the
 * quote never priced. The amount cannot carry that difference, so the fingerprint must.
 *
 * CANONICALISED BY STRUCTURE, NOT BY STRING-JOINING. The obvious implementation — join the fields with
 * a separator and hash the string — collides the moment a separator can appear inside a field: an item
 * named "a|b" hashes identically to two items "a" and "b". JSON of a normalised structure has no such
 * ambiguity, because the delimiters are outside the values rather than between them.
 *
 * Order-independent by construction (both items and their extras are sorted), because the same cart
 * assembled in a different order is the same cart — and a fingerprint that disagreed would refuse
 * honest customers at the charge, which is the failure nobody reports as a bug.
 */
/* 🔴 THE ONE CART NORMALISATION — the seam between issuing a token and honouring it.
 *
 * The issuer (Task 3) and the charge verifiers (Tasks 4/5) see the same cart through DIFFERENT
 * endpoint shapes, and they must arrive at the same fingerprint or an honest customer is refused at
 * the charge. That agreement cannot come from two functions that "do the same thing" — it has to be
 * one function, called from both, which is why this lives beside cartFingerprint rather than at either
 * call site.
 *
 * It also keeps raw client edges away from the hash. cartFingerprint takes what it is given faithfully
 * (T2 removed its defaults, because repairing a value is how two carts become one hash) — which means
 * something upstream has to guarantee the values are sane. This is that something:
 *   • a qty that is not a finite number makes the whole cart unfingerprintable, rather than hashing as
 *     NaN → null and quietly colliding with every other invalid qty;
 *   • a key that cannot be stringified — `{ toString: null }` throws on String() — is caught here
 *     rather than thrown at an endpoint holding whatever the client sent.
 * Returns null for a cart it cannot normalise, and null means "do not issue a token": the price is
 * still served, and the client falls back to the unsigned floor. Refusing to fingerprint garbage is
 * not the same as refusing the customer.
 */
function normalizeCartForFingerprint(items, rid, keyMode) {
  /* 🔴 THE IDENTITY IS THE BRAND'S PRICING KEY, TAKEN FROM THE PRICING ITSELF.
     This used to prefer `id` and fall back to `name`, which is not what either brand does: x_pizza
     prices by NAME and la_musa by ID (itemPricingKey, menu-pricing.js). For x_pizza that made the
     fingerprint blind to exactly what it exists to catch — a crafted request carrying a stable `id`
     with a swapped `name` fingerprints identically while pricing as a different dish, and a swap
     between two same-priced items or options leaves no net signal either, so nothing at all would
     notice. The fingerprint is the only witness there, and it was looking at the wrong field.
     itemPricingKey is IMPORTED rather than reimplemented: the brand keying is one fact, it already
     lives in the pricing module, and a second copy of it here is how the two silently diverge the next
     time a brand's strategy changes. It reads .id or .name off whatever record it is given, so the
     same call serves options — which key the same way their brand's items do. */
  const key = (o) => {
    try {
      const raw = itemPricingKey(o, rid, keyMode);
      if (raw === undefined || raw === null) return null;
      const k = String(raw);
      return k === '' ? null : k;
    } catch (_) { return null; }        // a value whose String() throws is not an identifier
  };
  const qty = (v) => {
    try {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    } catch (_) { return null; }        // Number({toString:null}) throws
  };

  /* 🔴 THE WHOLE BODY IS GUARDED, not just the helpers. The guarantee this seam offers T4/T5 is
     "returns null, never throws" — and it did not hold: a property ACCESSOR that throws
     (`get qty(){ throw }`) escaped, because reading `e.qty` to test it against undefined happened
     outside any try. Not reachable from plain JSON, but a guarantee with an exception is not a
     guarantee, and both charge verifiers are about to rely on this one. */
  try {
    if (!Array.isArray(items) || items.length === 0) return null;

    const out = [];
    for (const it of items) {
      const k = key(it);
      const q = qty(it && it.qty);
      if (k === null || q === null) return null;
      const rawExtras = (it && Array.isArray(it.extras)) ? it.extras : [];
      const extras = [];
      for (const e of rawExtras) {
        const ek = (() => { try { const r = extraPricingKey(e, rid, keyMode); return r === undefined || r === null || String(r) === '' ? null : String(r); } catch (_) { return null; } })();   // S2b §2.4: an extra binds by the key it is priced by
        // An option with no explicit qty means one of it — x_pizza's options are a 0/1 toggle and carry
        // no qty at all, so defaulting HERE (where the shape is known) is right, while defaulting inside
        // cartFingerprint (where it is not) was the collision T2 removed.
        const eq = (e && e.qty === undefined) ? 1 : qty(e && e.qty);
        if (ek === null || eq === null) return null;
        extras.push({ id: ek, qty: eq });
      }
      out.push({ id: k, qty: q, extras });
    }
    return out;
  } catch (_) {
    return null;                        // a throwing accessor anywhere above is an unfingerprintable cart
  }
}

/* 1D D4-b: `opts.v` (canonical only) adds a VERSION to the hashed object — `{v:"c1", i, r}` — so a canonical
   fingerprint can never equal a legacy one by construction (PLAN-D4b §B). Legacy callers pass no opts and
   hash exactly `{i, r}`, byte-identical to before (pinned by catalog/d4b-legacy-hashes.golden.json). */
function cartFingerprint(normItems, reward, opts) {
  const keyOf = (o) => (o && o.id !== undefined && o.id !== null ? String(o.id) : String(o && o.name));

  /* 🔴 SORTED ON THE COMPLETE NORMALISED ENTRY, not on a chosen prefix of it. The first version
     compared key then quantity, which leaves two lines of the SAME dish at the SAME quantity tied —
     and that is an ordinary x_pizza cart: two Carnívoras, one with extra cheese, one with pepperoni.
     Array.prototype.sort is stable, so a tie preserves input order, so the two orderings of that cart
     produced two different hashes. The module claimed order-independence "by construction" while the
     comparator had a hole in it.
     The failure direction matters: it REFUSES AN HONEST CUSTOMER at the charge — the cart is the cart
     they were quoted, and the gate says no. That is the kind of defect nobody reports as a bug; they
     just fail to order.
     Sorting on the serialised entry cannot tie unless the entries are genuinely identical, in which
     case their order is immaterial by definition. */
  const bySerial = (a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; };

  /* 🔴 NO `|| 1` / `|| 0` DEFAULT ON QUANTITY. A default made 0 fingerprint identically to 1, so a cart
     claiming zero of something matched a token issued for one of it. Quantities are validated upstream
     (computeServerTotal rejects anything that is not an integer in 1..50 before a net exists to sign),
     so the fingerprint's job is to record what it was given FAITHFULLY, not to repair it — repairing it
     is precisely how two different carts become one hash. */
  const items = (Array.isArray(normItems) ? normItems : []).map((it) => ({
    k: keyOf(it),
    q: Number(it && it.qty),
    x: (Array.isArray(it && it.extras) ? it.extras : [])
      .map((e) => ({ k: keyOf(e), q: Number(e && e.qty) }))
      .sort(bySerial),
  })).sort(bySerial);

  // The reward's IDENTITY, not its value: which model, which items, how many of each. The price is
  // included because the reward path validates it against the live menu, so a reward priced against a
  // different menu is a different reward.
  const r = reward ? {
    m: String(reward.model || ''),
    f: (Array.isArray(reward.freeItems) ? reward.freeItems : [])
      .map((fi) => ({ k: String(fi && fi.item_id), q: Number(fi && fi.qty), p: Number(fi && fi.price_cents) }))
      .sort(bySerial),
  } : null;

  const hashed = (opts && opts.v) ? { v: String(opts.v), i: items, r } : { i: items, r };
  return crypto.createHash('sha256').update(JSON.stringify(hashed)).digest('hex');
}

/* SIGN — base64url(json).base64url(HMAC-SHA256(json, secret)).
 * The HMAC covers the EXACT BYTES that are transmitted, not a re-serialisation of the parsed payload:
 * verify hashes the decoded body buffer as received, so a payload that re-serialises differently
 * (key order, number formatting) can never verify against a signature computed over a different
 * encoding of "the same" object. */
function signQuoteToken(payload, secret) {
  /* 🔴 THE SIGNER'S BACKSTOP (PLAN-quote-token-secret r3 §2.2): nothing is signed under a key that is not usable — before
     any HMAC. The issuer never reaches this with one (it issues no token instead); this is what holds if a caller ever does. */
  if (usableKey(secret) === null) throw new Error('quote_key_unusable');
  const body = Buffer.from(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', secret).update(body).digest();
  return `${b64u(body)}.${b64u(sig)}`;
}

/* VERIFY — { ok, reason, payload }, reason ∈ {ok, key_unavailable, bad_format, bad_signature, expired, bad_clock}.
 *
 * ⚠️ `bad_clock` EXTENDS the reason enum the plan specified, deliberately and additively. The
 * alternative was reporting a broken clock as `expired`, which would tell a caller something false
 * about the token; callers switching on the documented four still fall through to their refusal
 * branch, because ok is false. Flagged for the gate rather than slipped in.
 *
 * 🔴 THE ORDER OF THE CHECKS IS THE SECURITY PROPERTY. `expires_at` lives INSIDE the payload, which
 * means it is the attacker's field right up until the signature is verified. Checking expiry first
 * would be reading an untrusted number to decide whether to trust the token — and a forged token with
 * a far-future expiry would be reported as anything other than a forgery. Signature first, always;
 * the payload is not believed until it is.
 *
 * NEVER THROWS. The caller is an endpoint holding whatever the client sent, so garbage must be a typed
 * refusal rather than an exception — a verifier that throws is a denial of service on the charge path.
 */
function verifyQuoteToken(token, secret, nowMs) {
  /* 🔴 THE VERIFIER'S BACKSTOP, FIRST — before parsing and before any HMAC (PLAN-quote-token-secret r3 §2.3). With no usable
     key there is nothing to verify AGAINST: under the old falsy test an empty key computed a real HMAC, and a token signed
     with the empty key (which anyone can produce) verified. `key_unavailable` is not an opinion about the token; callers
     treat it as a refusal (token-gate.js) or as «no evidence» (marketing/offer-wire.js). Everything below is unchanged. */
  if (usableKey(secret) === null) return { ok: false, reason: 'key_unavailable', payload: null };
  const bad = (reason) => ({ ok: false, reason, payload: null });
  try {
    if (typeof token !== 'string' || !token) return bad('bad_format');
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return bad('bad_format');
    if (!/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return bad('bad_format');

    const body = Buffer.from(parts[0], 'base64url');
    const given = Buffer.from(parts[1], 'base64url');
    const expected = crypto.createHmac('sha256', secret).update(body).digest();

    /* Constant-time compare. The length check in front of it is NOT constant-time and cannot be —
       timingSafeEqual throws on a length mismatch — but a length is not a secret: it is fixed at 32
       bytes for every genuine token, so learning it tells an attacker nothing they could not read from
       this file. What must not leak is WHERE two same-length digests first differ, because that turns
       forgery into 32 guesses instead of 2^256, and that is exactly what timingSafeEqual prevents. */
    if (given.length !== expected.length) return bad('bad_signature');
    if (!crypto.timingSafeEqual(given, expected)) return bad('bad_signature');

    let payload;
    try { payload = JSON.parse(body.toString('utf8')); } catch (_) { return bad('bad_format'); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return bad('bad_format');

    /* 🔴 THE CLOCK IS VALIDATED BEFORE IT IS USED TO JUDGE FRESHNESS, and the failure was FAIL-OPEN.
       `NaN >= expires_at` is false, so an undefined, NaN or non-numeric clock read as "not expired"
       and an expired token verified OK. A clock we cannot trust is not evidence a token is fresh — it
       is the absence of evidence, and the safe reading of that at a charge boundary is refusal.
       Checked with a strict type test rather than Number(): Number(null) is 0, which is perfectly
       finite and would have sailed through a coercing guard while meaning "no clock was supplied". */
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
      return { ok: false, reason: 'bad_clock', payload: null };
    }
    // Signed, therefore believable — and only now is expires_at worth reading. `>=` so a token is dead
    // AT its expiry rather than one millisecond later: the boundary belongs to the closed side.
    if (!Number.isFinite(Number(payload.expires_at)) || nowMs >= Number(payload.expires_at)) {
      /* offer-audience (PLAN r4.1 §3): an expired token that SIGNED an audience block surfaces THAT block — only after the HMAC verified
         above, never the rest of the payload — so the gate can refuse it offer_changed instead of the grace / stale paths (an expired
         token never grants its discount). A token with no aud returns exactly what it always did. */
      return { ok: false, reason: 'expired', payload: null, ...('aud' in payload ? { expired_aud: payload.aud } : {}) };
    }
    return { ok: true, reason: 'ok', payload };
  } catch (_) {
    return bad('bad_format');
  }
}

module.exports = { cartFingerprint, normalizeCartForFingerprint, signQuoteToken, verifyQuoteToken };
