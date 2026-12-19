'use strict';
// PLAN-portal-membership r3 §2–§4 — the ONE membership resolver for the merchant surfaces (portal + handheld H1).
//
// STORAGE (authoritative = forward):
//   brand_members/{brandId}/owners/{uid}            = { granted_at, granted_by }   brand owner (every MEMBER location of the brand)
//   brand_members/{brandId}/managers/{rid}/{uid}    = { granted_at, granted_by }   location manager
//   restaurants/{rid}/kitchen_staff/{uid}           (unchanged — KDS rules depend on it)
//   dispatchers/{uid}                               (unchanged — platform ops)
//   member_of/{uid}/{brands|locations}/{id}         DISCOVERY ONLY — never authorizes (§4.1)
//
// resolveAccess takes a VERIFIED auth context ({ uid, token }) and refuses customer AND handheld tokens itself, before any
// read. It returns independent FACTS (never a single winner), the CAPABILITIES those facts grant at this location's state, a
// presentation tier, and the location's brand + state. A read that throws is `unavailable` — never a lower role.
//
// THE CAPABILITY TABLE below is the single place the owner's role decisions live (O1–O7, PLAN §0/§3.2). Every endpoint asks
// can(access, '<operation>'); none compares tiers.
const F1 = require('../brands/brand-model');
const { bindCatalog, activationOf } = require('../catalog/catalog-binding');

// columns: owner (member location) · owner_retired · manager («Gerente de sucursal», member location) · manager_menu (a
// manager whose per-manager setting brand_members/{b}/manager_perms/{uid}.can_edit_menu is on: «Puede editar el menú y los
// precios», toggled by the owner) · dispatcher · staff.
// The dispatcher and staff columns hold NO catalog row (CATALOG_RULE, owner 2026-12-12); they never depended on the brand record.
// FISCAL (advisor ruling): catalog.fiscal_ack stays OWNER-only — for a platform-factura brand every publish also needs the
// owner's fiscal acknowledgement.
// G7a A1 (PLAN-5f-G7a-catalog-foundation r1 §7; OWNER 2026-12-12, P2-13 = A) — WHO MAY EDIT AND PUBLISH A MENU: ONE parameter
// set, the SAME for every restaurant (no founder exception). The owner publishes; a manager holding the per-manager menu
// permission edits and sends the draft to the owner; nobody else (dispatcher, kitchen staff, a plain manager) holds a catalog
// capability. `catalogRuleFor` is the one place a different rule per catalog would live — it returns the same object for all.
const CATALOG_RULE = Object.freeze({ edit: Object.freeze(['owner', 'manager']), publish: Object.freeze(['owner']), request: Object.freeze(['manager']) });
const catalogRuleFor = (_catalog) => CATALOG_RULE;
const RULE = catalogRuleFor(null);
// a rule's roles → this table's columns: the owner column, and manager_menu (a manager WITH the menu permission; never a plain one)
const catalogRow = (roles) => Object.freeze({ ...(roles.includes('owner') ? { owner: true } : {}), ...(roles.includes('manager') ? { manager_menu: true } : {}) });
const CAPABILITIES = Object.freeze({
  // the catalog rows are DRIVEN by CATALOG_RULE (below this table's comment): never edited here by hand
  'catalog.read_editor': catalogRow(RULE.edit),
  'catalog.edit':        catalogRow(RULE.edit),
  'catalog.add_product': catalogRow(RULE.edit),
  'catalog.reset_draft': catalogRow(RULE.edit),
  'catalog.publish':     catalogRow(RULE.publish),
  'catalog.request_publish': catalogRow(RULE.request),                             // «Enviar al dueño» (catalog/publish-request.js)
  'catalog.fiscal_ack':  { owner: true },                                         // gate applies when usesPlatformFactura(rid)
  'stats.read':          { owner: true, owner_retired: true, manager: true },     // the manager's own branch; retired: history read-only
  'availability.set':    { owner: true, manager: true },                          // O1
  'device.pair':         { owner: true, manager: true },
  'device.revoke':       { owner: true, manager: true },
  'device.list':         { owner: true, manager: true },
  'location.hours':      { owner: true, manager: true },                          // O1
  'location.prep':       { owner: true, manager: true },                          // O1
  'location.pause':      { owner: true, manager: true },                          // O1
  'location.contact':    { owner: true, manager: true },                          // the branch WhatsApp (portal-ui, additive)
  'location.profile':    { owner: true },                                         // branch address / zone / name (portal-ui, additive)
  'team.invite':         { owner: true },                                         // only the owner invites / revokes / sets roles
  'team.revoke':         { owner: true, owner_retired: true },                   // cleanup (revoke / cancel an invite / list) survives the last location retiring
  'brand.settings':      { owner: true },
  'marketing.read':      { owner: true, owner_retired: true, manager: true },     // PLAN-3a-marketing-server §3.1: stats.read's columns
  'marketing.edit':      { owner: true },                                         // Q1 (advisor 11-14): restaurant-funded discounts are money → owner only
});
const CAP_NAMES = Object.freeze(Object.keys(CAPABILITIES));
// ORCHESTRATION O1b T1 (plan r3.2 §3, PLAN-orch-o1b r3): a STAGED branch (materialized, not yet opened) — pairing, its team, its
// profile / hours / prep / contact and availability; never pause (meaningless before opening), stats or catalog. Device list +
// revoke ride with pair (advisor: a manager who can pair can see and revoke).
const STAGED_CAPS = Object.freeze({
  owner: Object.freeze(['availability.set', 'device.pair', 'device.revoke', 'device.list', 'location.hours', 'location.prep', 'location.contact', 'location.profile', 'team.invite', 'team.revoke']),
  manager: Object.freeze(['availability.set', 'device.pair', 'device.revoke', 'device.list', 'location.hours', 'location.prep', 'location.contact']),
});
// BRAND-scope capabilities (O1b T1): a SEPARATE table — never derived from a location (capsFor) nor from a role (can's fallback).
const BRAND_CAPABILITIES = Object.freeze({
  'brand.locations': { owner: true },   // create / activate / deactivate branches, drafts (PLAN-orch-o1b §2)
});

// UID_RE gates NEW membership grants (writers). The resolver accepts any verified uid that is safe to put in a path
// (dispatchers / kitchen staff are authorized today whatever their uid shape — no regression).
const UID_RE = /^[A-Za-z0-9]{6,128}$/;
const isUid = (v) => typeof v === 'string' && UID_RE.test(v);
const isPathUid = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 128 && !/[\x00-\x1F\x7F/.#$[\]]/.test(v);   // Codex #270: the RTDB key rules — no ASCII control, none of / . # $ [ ]; spaces are legitimate uid characters
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isLoc = (v) => F1.isBrandId(v);   // PLAN §9: supported location ids = the full isBrandId (reserved names, no all-digit)

// The capabilities a set of facts grants at a location state. Pure.
function capsFor(facts, state, brandCatalog = null) {
  const cols = [];
  if (facts.owner && state === 'member') cols.push('owner');
  if (facts.owner && state === 'retired') cols.push('owner_retired');
  if (facts.manager && state === 'member') cols.push('manager');
  if (facts.manager && facts.manager_menu && state === 'member') cols.push('manager_menu');
  if (facts.dispatcher) cols.push('dispatcher');
  if (facts.staff) cols.push('staff');
  const staged = new Set(state === 'staged' ? [...(facts.owner ? STAGED_CAPS.owner : []), ...(facts.manager ? STAGED_CAPS.manager : [])] : []);
  // G7a A1 — the BRAND CATALOG of a non-legacy brand (`brandCatalog` = brandCatalogFacts' result; never part of `facts`): its
  // owner from a member or a STAGED location (pre-activation authoring); a manager whose permitted grant sits on ANY member
  // location, from any member location. CATALOG rows only — never an operational capability of the addressed location.
  const bc = brandCatalog || {};
  const brandCols = [...(bc.catalog_owner ? ['owner'] : []), ...(bc.catalog_manager ? ['manager_menu'] : [])];
  return CAP_NAMES.filter((c) => staged.has(c) || cols.some((col) => CAPABILITIES[c][col] === true) || (c.startsWith('catalog.') && brandCols.some((col) => CAPABILITIES[c][col] === true)));
}
// The brand-catalog facts of a NON-legacy brand at an addressed location state. Pure. `grantOnMember` = the caller holds a
// manager grant on some CURRENT member location of the brand; `menu` = the per-manager permission.
function brandCatalogFacts({ catalog, state, owner, grantOnMember, menu }) {
  if (!catalog || catalog.legacy !== false) return null;
  return { catalog_owner: owner === true && (state === 'member' || state === 'staged'), catalog_manager: grantOnMember === true && menu === true && state === 'member' };
}

// For an authorization result that carries only a legacy `role` (test stubs, older callers): the role's column at a member
// location. Keeps every core on can() while a stub still says { ok, role }.
const ROLE_COLUMN = { owner: 'owner', dispatcher: 'dispatcher', staff: 'staff', manager: 'manager' };   // a role-only stub never implies manager_menu
function can(auth, cap) {
  if (!auth || !auth.ok) return false;
  if (Array.isArray(auth.caps)) return auth.caps.includes(cap);
  const col = ROLE_COLUMN[auth.role];
  return !!(col && CAPABILITIES[cap] && CAPABILITIES[cap][col] === true);
}

const deny = (code) => ({ ok: false, code });
const val = async (db, p) => (await db.ref(p).once('value')).val();

// A location's brand and its state in that brand's roster: F1's brandIdOf over the identity + the legacy singleton record,
// then the resolved brand record must validate and list the location (checkMembership), the identity naming that brand.
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// what the roster writer stores for a grant (access/roster.js): { granted_at, granted_by }
const isGrantRecord = (g) => isObj(g) && Number.isFinite(g.granted_at);

// Same derivation as merchant/merchant-brand.js, plus the roster STATE. → { brandId, state: 'member'|'retired'|'staged'|'unknown', rec }
async function resolveLocation(db, rid) {
  if (!isLoc(rid)) return { brandId: F1.UNKNOWN, state: 'unknown', rec: null };
  // least privilege: only the brand_id leaf (never the identity node — it carries the hub, phone and WhatsApp instance)
  const bid = await val(db, `restaurants/${rid}/identity/brand_id`);
  const identity = bid === null ? {} : { brand_id: bid };
  const own = await val(db, `brands/${rid}`);
  const b = F1.brandIdOf(rid, identity, own === null ? {} : { [rid]: own });
  if (b === F1.UNKNOWN) return { brandId: F1.UNKNOWN, state: 'unknown', rec: null };
  const rec = b === rid ? own : await val(db, `brands/${b}`);
  if (rec === null) return { brandId: F1.UNKNOWN, state: 'unknown', rec: null };
  const findings = F1.checkMembership({ [b]: rec }, { [rid]: identity })
    .filter((f) => f.code === 'brand_invalid' || f.rid === rid);
  if (findings.length) return { brandId: F1.UNKNOWN, state: 'unknown', rec: null };
  const st = isObj(rec.locations) ? rec.locations[rid] : undefined;
  return { brandId: b, state: st === 'member' || st === 'retired' || st === 'staged' ? st : 'unknown', rec };
}

// The verified-context precondition, shared by every entry point. Before any read.
function refuseContext(ctx) {
  if (!ctx || typeof ctx.uid !== 'string' || !ctx.uid) return deny('unauthenticated');
  if (!isPathUid(ctx.uid)) return deny('forbidden');
  const t = ctx.token || {};
  if (t.customer === true || t.handheld === true) return deny('forbidden');
  return null;
}

const TIER_ORDER = ['owner', 'manager', 'dispatcher', 'staff'];   // manager_menu is a permission on the manager, not a tier

async function resolveAccess({ db }, ctx, rid) {
  const refused = refuseContext(ctx);
  if (refused) return refused;
  const uid = ctx.uid;
  try {
    const loc = await resolveLocation(db, rid);
    const known = loc.brandId !== F1.UNKNOWN;
    const grant = known ? await val(db, `brand_members/${loc.brandId}/managers/${rid}/${uid}`) : null;
    // «Puede editar el menú y los precios» is ONE per-manager setting (codex build r1 P2-3), never per branch grant
    const perms = grant != null ? await val(db, `brand_members/${loc.brandId}/manager_perms/${uid}`) : null;
    const facts = {
      owner: known ? (await val(db, `brand_members/${loc.brandId}/owners/${uid}`)) != null : false,
      manager: grant != null,
      manager_menu: isObj(perms) && perms.can_edit_menu === true,
      dispatcher: (await val(db, `dispatchers/${uid}`)) != null,
      staff: typeof rid === 'string' && rid ? (await val(db, `restaurants/${rid}/kitchen_staff/${uid}`)) != null : false,
    };
    const catalog = typeof rid === 'string' && rid ? bindCatalog(loc, rid) : null;   // no rid (today: answered from the dispatcher fact alone) ⇒ no catalog, never a refusal
    let brandCatalog = null;
    if (catalog && catalog.legacy === false) {
      // NON-legacy only (a founder's path reads nothing more): the brand's manager grants, ONE read. A grant counts toward the
      // brand catalog only where it sits on a CURRENT member location of this brand (staged, retired and foreign ones are ignored).
      const all = await val(db, `brand_members/${loc.brandId}/managers`);
      const locs = isObj(loc.rec.locations) ? loc.rec.locations : {};
      // Codex #824 — a grant QUALIFIES only as the caller's OWN stored grant record on a location the brand lists as a member
      // (own properties throughout: a uid or rid that matches an inherited name finds nothing), and it COUNTS only where that
      // origin branch is itself a reciprocal member of this brand (its identity names the brand — the same validation as the
      // addressed location; an orphaned or foreign-identity origin gives nothing). EVERY qualifying origin is validated, so an
      // origin that cannot be read throws ⇒ 'unavailable' below, before any catalog capability exists.
      const origins = isObj(all) ? Object.keys(all).sort().filter((r) => locs[r] === 'member' && isObj(all[r]) && hasOwn(all[r], uid) && isGrantRecord(all[r][uid])) : [];
      let grantOnMember = false;
      for (const r of origins) {
        const o = r === rid ? loc : await resolveLocation(db, r);
        if (o.brandId === loc.brandId && o.state === 'member') grantOnMember = true;
      }
      // the ONE per-manager setting: already read above when the grant is on the addressed rid; read here when it sits elsewhere
      const menuPerms = !grantOnMember ? null : (grant != null ? perms : await val(db, `brand_members/${loc.brandId}/manager_perms/${uid}`));
      brandCatalog = brandCatalogFacts({ catalog, state: loc.state, owner: facts.owner, grantOnMember, menu: isObj(menuPerms) && menuPerms.can_edit_menu === true });
    }
    const caps = capsFor(facts, loc.state, brandCatalog);
    const tier = TIER_ORDER.find((t) => facts[t]) || null;
    // G7a A1: the ONE trusted result also carries the addressed location, the brand's activation state and the catalog binding
    // (catalog/catalog-binding.js — pure, from the location resolved above: no added read)
    return { ok: true, uid, facts, caps, tier, brandId: loc.brandId, state: loc.state, rid, activation: activationOf(loc), catalog };
  } catch (_) {
    return deny('unavailable');
  }
}

// "My locations" (PLAN §4.1): member_of DISCOVERS candidates (one read); the FORWARD grants authorize them; each location is
// validated through resolveLocation (brand record + reciprocal roster + identity). Stale index entries are dropped and
// reported via onStale (never an authorization). Owner + manager of the same location → one entry (owner wins).
// → [{ rid, brand_id, role: 'owner'|'manager', state, caps }] sorted by rid. A failure THROWS (callers map it to 503 /
// 'unavailable' — an empty list is a confident answer, never an outage).
async function myLocations({ db, onStale = () => {} }, ctx) {
  const refused = refuseContext(ctx);
  if (refused) { const e = new Error(refused.code); e.code = refused.code; throw e; }
  const uid = ctx.uid;
  const idx = (await val(db, `member_of/${uid}`)) || {};
  const out = new Map();
  const brands = isObj(idx.brands) ? idx.brands : {};
  for (const b of Object.keys(brands).sort()) {
    if (!F1.isBrandId(b) || brands[b] !== 'owner') { onStale({ kind: 'malformed_brand_entry', id: b }); continue; }
    if ((await val(db, `brand_members/${b}/owners/${uid}`)) == null) { onStale({ kind: 'stale_owner', id: b }); continue; }
    const rec = await val(db, `brands/${b}`);
    if (!rec || !F1.validateBrand(b, rec).ok) { onStale({ kind: 'invalid_brand', id: b }); continue; }
    for (const rid of Object.keys(rec.locations).sort()) {
      const loc = await resolveLocation(db, rid);
      if (loc.brandId !== b || loc.state === 'unknown') { onStale({ kind: 'roster_mismatch', id: rid }); continue; }
      out.set(rid, { rid, brand_id: b, role: 'owner', state: loc.state, caps: capsFor({ owner: true }, loc.state, brandCatalogFacts({ catalog: bindCatalog(loc, rid), state: loc.state, owner: true })) });
    }
  }
  const locs = isObj(idx.locations) ? idx.locations : {};
  for (const rid of Object.keys(locs).sort()) {
    if (!isLoc(rid) || locs[rid] !== 'manager') { onStale({ kind: 'malformed_location_entry', id: rid }); continue; }
    const loc = await resolveLocation(db, rid);
    if (loc.brandId === F1.UNKNOWN) { onStale({ kind: 'roster_mismatch', id: rid }); continue; }
    const grant = await val(db, `brand_members/${loc.brandId}/managers/${rid}/${uid}`);
    if (grant == null) { onStale({ kind: 'stale_manager', id: rid }); continue; }
    if (out.has(rid)) continue;                       // owner already lists it (dedup; owner wins)
    if (loc.state !== 'member' && loc.state !== 'staged') continue;   // a manager of a retired location has no capability there
    const perms = await val(db, `brand_members/${loc.brandId}/manager_perms/${uid}`);
    out.set(rid, { rid, brand_id: loc.brandId, role: 'manager', state: loc.state,
      caps: capsFor({ manager: true, manager_menu: isObj(perms) && perms.can_edit_menu === true }, loc.state) });
  }
  return [...out.values()].sort((a, z) => (a.rid < z.rid ? -1 : a.rid > z.rid ? 1 : 0));
}

// "My brands" (O1b T1b): the brands this uid OWNS — member_of.brands DISCOVERS, the forward grant brand_members/{b}/owners/{uid}
// AUTHORIZES, the brand record must validate. Independent of locations, so a brand whose only branch is a draft is listed.
// Stale / malformed entries are dropped via onStale. → [{ brand_id, activation }] sorted. A failure THROWS (an outage).
async function myOwnerBrands({ db, onStale = () => {} }, ctx) {
  const refused = refuseContext(ctx);
  if (refused) { const e = new Error(refused.code); e.code = refused.code; throw e; }
  const idx = (await val(db, `member_of/${ctx.uid}`)) || {};
  const brands = isObj(idx.brands) ? idx.brands : {};
  const out = [];
  for (const b of Object.keys(brands).sort()) {
    if (!F1.isBrandId(b) || brands[b] !== 'owner') { onStale({ kind: 'malformed_brand_entry', id: b }); continue; }
    if ((await val(db, `brand_members/${b}/owners/${ctx.uid}`)) == null) { onStale({ kind: 'stale_owner', id: b }); continue; }
    const rec = await val(db, `brands/${b}`);
    if (!isObj(rec) || !F1.validateBrand(b, rec).ok) { onStale({ kind: 'invalid_brand', id: b }); continue; }
    out.push({ brand_id: b, activation: isObj(rec.activation) && typeof rec.activation.state === 'string' ? rec.activation.state : null });
  }
  return out;
}

// BRAND scope (O1b T1): the brand's OWNER by the forward grant brand_members/{b}/owners/{uid}, over a VALID brand record —
// independent of locations, so a brand whose only branch is staged / a draft resolves. A read failure → 'unavailable'.
async function resolveBrandAccess({ db }, ctx, brandId) {
  const refused = refuseContext(ctx);
  if (refused) return refused;
  if (!F1.isBrandId(brandId)) return deny('bad_brand');
  try {
    const rec = await val(db, `brands/${brandId}`);
    if (!isObj(rec) || !F1.validateBrand(brandId, rec).ok) return deny('forbidden');
    if ((await val(db, `brand_members/${brandId}/owners/${ctx.uid}`)) == null) return deny('forbidden');
    const activation = isObj(rec.activation) && typeof rec.activation.state === 'string' ? rec.activation.state : null;
    return { ok: true, uid: ctx.uid, brandId, caps: Object.keys(BRAND_CAPABILITIES).filter((c) => BRAND_CAPABILITIES[c].owner === true), activation };
  } catch (_) {
    return deny('unavailable');
  }
}

module.exports = { CATALOG_RULE, catalogRuleFor, brandCatalogFacts, CAPABILITIES, CAP_NAMES, STAGED_CAPS, BRAND_CAPABILITIES, capsFor, can, resolveAccess, resolveBrandAccess, resolveLocation, myLocations, myOwnerBrands, refuseContext, isUid, isPathUid, UID_RE };
