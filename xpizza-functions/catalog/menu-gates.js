'use strict';
// ---------------------------------------------------------------------------
// Portal Phase 2a Task 5 — the availability GATES, sourced from the catalog rather than a static Set.
//
// `weekendOnlyViolation` decided which items may be ordered on which days from a hard-coded list of
// item NAMES in menu-pricing.js. After the portal ships, a merchant moving the weekend restriction
// would change the catalog and the gate would keep enforcing yesterday's menu — the silent-drift
// landmine this phase exists to kill. The gate now derives its key set from the catalog's
// `weekend_only_cats` × the dishes' categories.
//
// MONEY-ADJACENT: this is a PRE-CHARGE gate, so its failure modes matter as much as its verdicts.
// Two properties follow from that:
//   • FAIL-SAFE TO TODAY, never open. If the catalog read fails, we fall back to the static code set —
//     which is exactly today's behaviour. Falling back to "no restrictions" would let a weekday order
//     through for a weekend-only item, which is worse than being briefly stale.
//   • BOUNDED. A hung read must never hang an order; the deadline expires into the same fallback.
//
// The cache is keyed by VERSION, not by time: published versions are immutable, so one read serves
// every order on that version and a new version re-reads by construction.
// ---------------------------------------------------------------------------
const { X_PIZZA_WEEKEND_ONLY, MENU_BY_RESTAURANT, EXTRAS_BY_RESTAURANT, itemPricingKey } = require('../menu-pricing');   // FALLBACK ONLY — never the live authority
const { weekendRule, pickupRule, redeemRule, untypedUnion } = require('./policy-primitive');
const { groupIndexFrom } = require('./group-index');   // 1D add-product B (rev 6): bare launchers + variant parents, every brand

const GATE_READ_DEADLINE_MS = 1500;
const MAX_CACHED_VERSIONS = 8;
const POINTER_TTL_MS = 45000;   // matches the pricing reader's pointer TTL — a publish propagates in seconds

// Derive the weekend-only KEY set from a built catalog: the gate categories, expanded through the
// dishes that live in them. Categories are the editable unit; keys are what an order line carries.
// AUTHORED vs ABSENT is the difference between "no restrictions" and "we don't know". A version whose
// menu_structure predates the field would derive an EMPTY set, which reads as "release everything" — a
// fail-OPEN on a pre-charge gate. Only an explicit array (including []) counts as authored; anything else
// sends the reader to the static fallback.
function gateAuthored(built, field) {
  return Array.isArray(built && built.structure && built.structure[field]);
}

// D4-a: the derivation lives in the shared TYPED primitive (policy-primitive.js); this is its legacy
// UNTYPED projection, byte-identical in members and insertion order to the body it replaced.
function weekendOnlyKeysFrom(restaurantId, built) {
  return untypedUnion(weekendRule(built));
}

// The same derivation for the pickup-only gate — same shape, same editability.
function pickupOnlyKeysFrom(restaurantId, built) {
  return untypedUnion(pickupRule(built));
}

// ── Portal 2a Task 6 — REDEMPTION ELIGIBILITY, derived from the same built catalog ─────────────
// Returns a restaurant-TAGGED { restaurantId, allow:Set } (PIN B — an untagged set could be applied to
// the wrong brand, and x_pizza keys are NAMES while la_musa keys are IDS, so a cross-brand mix-up is
// silent). `allow` is the set of keys eligible WITHOUT a menu lookup, mirroring exactly what the two
// code constants do today: for x_pizza it is the complete answer; for la_musa it is the acompanamiento
// allowlist, with the non-alcohol MENU half still coming from the guarded pricing tables.
function redeemEligibleFrom(restaurantId, built) {
  // Three authored sources, unioned into ONE complete answer — the same shape for every brand:
  //   • whole CATEGORIES        — the unit a merchant thinks in, and how x_pizza expresses all of it
  //   • individual ITEMS        — for categories that are MIXED (la_musa's `bebidas`: 8 beers + 4 softs)
  //   • EXTRAS                  — the acompanamientos, which live in a separate namespace
  // Union, never subtraction. There is deliberately no exclude rule: a denylist cannot know about a
  // namespace invented after it was written, which is exactly how a new `wine_*` dish would have become
  // silently redeemable. Anything unauthored is simply not in the set.
  // D4-a: derived by the typed primitive (dish and extra kept apart there) and flattened here, in the
  // same order the three sources were always unioned.
  return { restaurantId, allow: untypedUnion(redeemRule(built)) };
}

// Which structure field carries this brand's authored eligibility. Absent ⇒ UNAUTHORED ⇒ static.
const REDEEM_FIELDS = ['redeem_eligible_cats', 'redeem_eligible_items', 'redeem_eligible_extras'];
const redeemAuthored = (built) => REDEEM_FIELDS.some((f) => gateAuthored(built, f));

function withDeadline(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label}_timeout`)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// createGateReader({ getMenu, deadlineMs }) — getMenu(rid) returns a BUILT catalog ({items, structure}).
// §3 r2: the dish names in menu order (structure.item_order → each item's display name); null when the snapshot cannot say
function menuNamesOf(built) {
  try {
    const order = built && built.structure && built.structure.item_order;
    if (!Array.isArray(order)) return null;
    const byKey = new Map((built.items || []).map((it) => [it && it.key, it]));
    const names = order.map((k) => { const it = byKey.get(k); return it && it.display && typeof it.display.name === 'string' ? it.display.name : null; });
    return names.every((n) => typeof n === 'string' && n) ? Object.freeze(names) : null;
  } catch (_) { return null; }
}

function createGateReader({ getMenu, getVersionId = null, deadlineMs = GATE_READ_DEADLINE_MS, pointerTtlMs = POINTER_TTL_MS, nowMs = Date.now } = {}) {
  const cache = new Map();   // `${rid}::${versionId}` -> { weekend: Set, pickup: Set }

  async function gatesFor(restaurantId, versionId) {
    const key = `${restaurantId}::${versionId == null ? 'flat' : versionId}`;
    const hit = cache.get(key);
    if (hit) return hit;
    let built = null;
    try {
      const p = Promise.resolve(getMenu ? getMenu(restaurantId, versionId) : null);
      if (p && typeof p.catch === 'function') p.catch(() => {});
      built = await withDeadline(p, deadlineMs, 'gate_read');
    } catch (e) {
      // FALLBACK TO TODAY — the static set. Not cached, so the next order retries the catalog.
      console.warn('menu_gates_read_failed', JSON.stringify({ restaurantId, versionId: versionId || null, error: String((e && e.message) || e).slice(0, 160) }));
      return { weekend: staticWeekendFallback(restaurantId), pickup: null, redeem: null, fallback: true, readFailed: true, known: staticKnownFallback(restaurantId), knownExtras: staticKnownExtrasFallback(restaurantId), groups: staticGroupsFallback(restaurantId) };
    }
    if (!built || !built.structure) return { weekend: staticWeekendFallback(restaurantId), pickup: null, redeem: null, fallback: true, readFailed: true, known: staticKnownFallback(restaurantId), knownExtras: staticKnownExtrasFallback(restaurantId), groups: staticGroupsFallback(restaurantId) };
    // 1D add-product B (rev 6, §0b.4): the group index comes from the SAME snapshot as `known`. A variant map that cannot
    // be read is NEVER "no launchers": it is reported as groups:null (UNCLASSIFIABLE), and the group rules — which run
    // only once the platform RENDER capability is on — refuse retryably on it. Every other gate is untouched, so a
    // dormant PB-1 changes nothing.
    const groups = groupIndexFrom(built);
    if (!groups.ok) console.warn('menu_gates_groups_unreadable', JSON.stringify({ restaurantId, versionId: versionId || null }));
    // PER-GATE authored checks. A gate the store has not authored falls back on ITS OWN and never drags
    // the others down with it. This was a shared early-return, and it was wrong in a way no direct
    // derivation test could see: la_musa has NO weekend categories at all, so every la_musa read
    // short-circuited on the weekend gate and returned redeem:null — leaving la_musa's redemption
    // eligibility permanently on the code denylist in production while every unit test passed.
    const weekendAuthored = gateAuthored(built, 'weekend_only_cats');
    const weekendStated = require('./weekend-policy').isStatement(built.structure.weekend_policy) && built.structure.weekend_only_cats === undefined;   // B5: a stated policy with no list = «none», known
    if (!weekendAuthored && restaurantId === 'x_pizza') {
      // Only worth reporting where a weekend gate is expected; la_musa legitimately has none.
      console.warn('menu_gates_unauthored', JSON.stringify({ restaurantId, versionId: versionId || null, field: 'weekend_only_cats' }));
    }
    const gates = {
      /* B5 (PLAN r4 §4): what THIS healthy read knows of the weekend policy, apart from the static fallback below — the
         authored list's keys, or a stated «none»; null = this version says nothing (unknown). Additive: in commit A only the
         pricing shadow reads it; `weekend` below is untouched. */
      weekendPolicy: weekendAuthored ? { known: true, keys: weekendOnlyKeysFrom(restaurantId, built) } : (weekendStated ? { known: true, keys: new Set() } : null),
      // Unknown ⇒ today's static restriction. Never an open gate.
      weekend: weekendAuthored ? weekendOnlyKeysFrom(restaurantId, built) : staticWeekendFallback(restaurantId),
      pickup: gateAuthored(built, 'pickup_only_cats') ? pickupOnlyKeysFrom(restaurantId, built) : null,
      // UNAUTHORED ⇒ null ⇒ the caller falls back to the static allowlist. Never an empty set: on the
      // redemption gate an empty set means "nothing is redeemable", which wrongly REJECTS every
      // legitimate redemption — the opposite error from the weekend gate but just as wrong.
      redeem: redeemAuthored(built) ? redeemEligibleFrom(restaurantId, built) : null,
      fallback: !weekendAuthored,
      // 1D add-product A §0b.1 — the COMPLETE set of dish keys this snapshot knows (same version as the gates).
      // A key outside it is one the gates cannot classify (a product added after this snapshot) → refused upstream.
      known: new Set((built.items || []).map((it) => it && it.key).filter((k) => typeof k === 'string')),
      // 1D add-product B (codex PB-1 r1 P1-1): the extra (option) keys of the SAME snapshot — a reward may name an extra
      // (la_musa's acompañamientos), so a reward key is classifiable iff it is a known dish OR a known extra.
      knownExtras: new Set((built.extras || []).map((e) => e && e.key).filter((k) => typeof k === 'string')),
      // 1D add-product B (rev 6): { launchers:Set<key>, parentOf:Map<variantKey,launcherKey> } from this same version.
      groups: groups.ok ? { launchers: groups.launchers, parentOf: groups.parentOf } : null,
      // MENU-ORDERING §3 r1 (fiscal): the version's item_order, from the SAME cached snapshot — the factura puts its lines in
      // the menu order of the version that priced the order (catalog/menu-order.js) without a read of its own
      itemOrder: built.structure && Array.isArray(built.structure.item_order) ? Object.freeze(built.structure.item_order.slice()) : null,
      snapshotVersion: versionId == null ? null : String(versionId),   // the version this snapshot was read FOR (getMenu(rid, versionId))
      // §3 r2: the dish NAMES in menu order (item_order → each item's display name) — what a pre-§3 client serialized in,
      // so the content-dedup guards can rebuild a legacy stamp's text from a cart of any line order (order-dedup.js)
      menuNames: menuNamesOf(built),
    };
    if (cache.size >= MAX_CACHED_VERSIONS) cache.delete(cache.keys().next().value);   // bounded
    cache.set(key, gates);
    return gates;
  }

  // ── The PRODUCTION entry point ────────────────────────────────────────────────────────────────
  // The gate needs the version id to key its cache, but the serving path deliberately carries only
  // {menu, extras} and the resolver is money-path-frozen. Rather than widen it, the gate probes the
  // active_version pointer itself on the same short TTL the pricing reader uses — one small read per
  // TTL window per instance, then a version-cache hit. A pointer failure is just another fallback.
  const pointer = new Map();   // rid -> { at, versionId }
  async function activeVersionOf(restaurantId) {
    const hit = pointer.get(restaurantId);
    if (hit && (nowMs() - hit.at) < pointerTtlMs) return hit.versionId;
    const p = Promise.resolve(getVersionId(restaurantId));
    if (p && typeof p.catch === 'function') p.catch(() => {});
    const versionId = await withDeadline(p, deadlineMs, 'gate_pointer');
    pointer.set(restaurantId, { at: nowMs(), versionId });
    return versionId;
  }

  /* 1D add-product A §0b.1 — the INTAKE gates, from ONE snapshot: the weekend set (exactly as weekendOnlyKeysFor)
     and the known-key membership. NEVER THROWS: every failure path lands on the static sets — the code weekend
     set and every code-known dish — so an existing item behaves exactly as today, and a key the gate cannot
     classify (a product added since this snapshot, or any portal addition while the read fails) is refused by
     the caller with a retryable "menu updating". */
  async function intakeGatesFor(restaurantId) {
    const fallback = () => ({ weekend: staticWeekendFallback(restaurantId), known: staticKnownFallback(restaurantId), knownExtras: staticKnownExtrasFallback(restaurantId), groups: staticGroupsFallback(restaurantId), fallback: true });
    if (!getVersionId) return fallback();
    let versionId;
    try {
      versionId = await activeVersionOf(restaurantId);
    } catch (e) {
      console.warn('menu_gates_pointer_failed', JSON.stringify({ restaurantId, error: String((e && e.message) || e).slice(0, 160) }));
      return fallback();
    }
    if (versionId == null) return fallback();
    try {
      const g = await gatesFor(restaurantId, versionId);
      return { weekend: g.weekend, weekendPolicy: g.weekendPolicy || null, known: g.known || staticKnownFallback(restaurantId), knownExtras: g.knownExtras || staticKnownExtrasFallback(restaurantId),
        groups: g.groups === undefined ? staticGroupsFallback(restaurantId) : g.groups, fallback: !!g.fallback, version: g.readFailed ? undefined : String(versionId), livePointer: () => withDeadline(Promise.resolve().then(() => getVersionId(restaurantId)), deadlineMs, 'gate_pointer_live') };   // S3 D3: the snapshot's version + ONE fresh pointer read (no TTL), bounded
    } catch (e) {
      console.error('menu_gates_unexpected', JSON.stringify({ restaurantId, error: String((e && e.message) || e).slice(0, 160) }));
      return fallback();
    }
  }

  // NEVER THROWS. Every failure path lands on the static set = today's behaviour.
  async function weekendOnlyKeysFor(restaurantId) {
    if (!getVersionId) return staticWeekendFallback(restaurantId);
    let versionId;
    try {
      versionId = await activeVersionOf(restaurantId);
    } catch (e) {
      console.warn('menu_gates_pointer_failed', JSON.stringify({ restaurantId, error: String((e && e.message) || e).slice(0, 160) }));
      return staticWeekendFallback(restaurantId);
    }
    if (versionId == null) return staticWeekendFallback(restaurantId);   // flat layout — no published version
    try { return (await gatesFor(restaurantId, versionId)).weekend; }
    catch (e) {   // defence in depth: gatesFor already catches, so reaching here is a bug, not an outage
      console.error('menu_gates_unexpected', JSON.stringify({ restaurantId, error: String((e && e.message) || e).slice(0, 160) }));
      return staticWeekendFallback(restaurantId);
    }
  }

  return {
    gatesFor,
    weekendOnlyKeysFor,
    intakeGatesFor,
    getWeekendOnlyKeys: async (rid, versionId) => (await gatesFor(rid, versionId)).weekend,
    // NEVER THROWS. null ⇒ "use the static allowlist" — today's exact answer, which is neither
    // over-permissive (no free NY pie) nor over-restrictive (no refused legitimate redemption).
    redeemEligibleFor: async (restaurantId) => {
      if (!getVersionId) return null;
      try {
        const versionId = await activeVersionOf(restaurantId);
        if (versionId == null) return null;                     // flat / un-migrated → static
        return (await gatesFor(restaurantId, versionId)).redeem;
      } catch (e) {
        console.warn('redeem_eligibility_read_failed', JSON.stringify({ restaurantId, error: String((e && e.message) || e).slice(0, 160) }));
        return null;                                            // static allowlist = today
      }
    },
    getPickupOnlyKeys: async (rid, versionId) => (await gatesFor(rid, versionId)).pickup, pickupGateFor: async (rid, versionId) => { if (versionId == null) return { state: 'unauthored' }; const g = await gatesFor(rid, versionId); return g.readFailed === true ? { state: 'unavailable' } : (g.pickup instanceof Set ? { state: 'ok', keys: g.pickup } : { state: 'unauthored' }); },   // S2-8: the PRICED version's pickup gate in three states — a read failure (readFailed, never the weekend fallback flag) is never read as «unauthored»
    // §3 r1: the version's item_order (null when the snapshot could not be read — a static fallback carries none)
    // §3 r2: the menu-ordered dish names of a snapshot ALREADY cached — for the version that priced an order, or for the
    // version the gate reader currently holds as active (its pointer cache). Neither ever reads; null when not cached.
    peekMenuNames: (rid, versionId) => { const g = cache.get(`${rid}::${versionId == null ? 'flat' : versionId}`); return g && Array.isArray(g.menuNames) ? g.menuNames : null; },
    // §3 r1: the item_order of a snapshot ALREADY cached for (rid, versionId) — NEVER reads (the intake gates loaded it earlier
    // in the request). Returns { itemOrder, versionId } — versionId = the version the snapshot was read for — or null.
    peekItemOrder: (rid, versionId) => { const g = cache.get(`${rid}::${versionId == null ? 'flat' : versionId}`); return g && Array.isArray(g.itemOrder) ? { itemOrder: g.itemOrder, versionId: g.snapshotVersion } : null; },
    // 1D D4-a: a result ALREADY cached for (rid, versionId), or null. NEVER reads — the context's policy
    // shadow diagnostic compares against this only when it is already there (plan rev 9 step 10).
    peek: (restaurantId, versionId) => cache.get(`${restaurantId}::${versionId == null ? 'flat' : versionId}`) || null,
    _cache: cache,
  };
}

// 1D add-product A §0b.1 — fallback membership = every CODE-known dish (the static pricing table). A brand with no
// code table knows nothing in fallback mode, so its portal additions are refused while the gate cannot be read.
function staticKnownFallback(restaurantId) {
  return new Set(Object.keys(MENU_BY_RESTAURANT[restaurantId] || {}));
}

// 1D add-product B (codex PB-1 r1 P1-1): fallback extra membership = every CODE-known extra key (the static table).
function staticKnownExtrasFallback(restaurantId) {
  return new Set(Object.keys(EXTRAS_BY_RESTAURANT[restaurantId] || {}));
}

// 1D add-product B (rev 6, §0b.4): the CODE catalogs' groups (baked, catalog/fallback-groups.generated.js), so the read-
// failure fallback still recognises a code-defined bare launcher. A brand with no entry has no code groups.
function staticGroupsFallback(restaurantId) {
  const table = require('./fallback-groups.generated');
  const e = Object.prototype.hasOwnProperty.call(table, restaurantId) ? table[restaurantId] : null;
  if (!e) return { launchers: new Set(), parentOf: new Map() };
  return { launchers: new Set(e.launchers), parentOf: new Map(Object.entries(e.parentOf)) };
}

// The order's lines whose pricing key the snapshot does not know (deduplicated, in order).
function absentFromMenu(items, restaurantId, known, keyMode) {
  const out = [];
  for (const it of Array.isArray(items) ? items : []) {
    const k = itemPricingKey(it, restaurantId, keyMode);
    if (typeof k === 'string' && !(known instanceof Set && known.has(k)) && !out.includes(k)) out.push(k);
  }
  return out;
}
const MENU_UPDATING = Object.freeze({ error: 'menu_updating', detail: 'El menú se está actualizando — probá de nuevo en un momento', retryable: true });

// The pre-portal behaviour, preserved exactly: only x_pizza has weekend-only items today.
function staticWeekendFallback(restaurantId) {
  return restaurantId === 'x_pizza' ? new Set(X_PIZZA_WEEKEND_ONLY) : new Set();
}

module.exports = { createGateReader, weekendOnlyKeysFrom, pickupOnlyKeysFrom, redeemEligibleFrom, gateAuthored, staticWeekendFallback, staticKnownFallback, staticKnownExtrasFallback, staticGroupsFallback, absentFromMenu, MENU_UPDATING, GATE_READ_DEADLINE_MS, POINTER_TTL_MS };
