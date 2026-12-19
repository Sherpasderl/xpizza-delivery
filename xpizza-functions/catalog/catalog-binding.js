'use strict';
// G7a A1 (PLAN-5f-G7a-catalog-foundation r0 D-1 / D-2, r1 §6) — THE BINDING of a location to its catalog. ONE module.
//
// The catalog id IS the brand id, stored in today's layout (restaurants/{catalog id}/meta/…, …/versions/…): for a brand that is
// `off` or `on` every listed location binds to the brand's ONE catalog. Everything else is TODAY'S path — the catalog id is the
// rid the request already carried: a founder (a validated `legacy` record, whose brand id IS its rid), a STAGED SIBLING of a legacy
// founder (it keeps its own separate id and joins the brand catalog only at the legacy cutover), and a location whose brand does
// not resolve. There is no new refusal here and no generic fallback id.
//
// PURE: a function of what access/membership.js resolveLocation already returned ({ brandId, state, rec }) and the addressed rid.
// It performs no read and has no clock, cache or failure mode — on a founder's path nothing is added.
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const LISTED = new Set(['member', 'staged', 'retired']);   // resolveLocation's reciprocal states (anything else is 'unknown')

function bindCatalog(loc, rid) {
  if (typeof rid !== 'string' || !rid) throw new Error('catalog-binding: a rid is required');
  if (!isObj(loc)) throw new Error('catalog-binding: a resolved location is required');
  const activation = activationOf(loc);
  const brand = (activation === 'off' || activation === 'on') && LISTED.has(loc.state) && typeof loc.brandId === 'string' && loc.brandId;
  return brand ? { id: loc.brandId, legacy: false } : { id: rid, legacy: true };
}
// the brand record's activation state as the resolver read it (null: no resolved brand)
const activationOf = (loc) => (isObj(loc) && isObj(loc.rec) && isObj(loc.rec.activation) && typeof loc.rec.activation.state === 'string' ? loc.rec.activation.state : null);

// THE ID A HANDLER STORES AT (plan r1 §6): taken from the authorization result of THIS request, never from the client. A handler
// authorizes on the requested LOCATION (`rid`) and reads / writes the catalog at the returned id.
//   · the result carries a binding (authorizeCatalogEdit always does) ⇒ that binding, checked: a legacy binding IS the addressed
//     rid; a malformed one throws (the handler answers 5xx, never a guessed id);
//   · a role-only result (it names no location facts at all) ⇒ today's path: the catalog of the addressed rid.
function catalogOf(auth, rid) {
  if (typeof rid !== 'string' || !rid) throw new Error('catalog-binding: a rid is required');
  const c = isObj(auth) ? auth.catalog : undefined;
  if (c === undefined) return { id: rid, legacy: true };
  if (!isObj(c) || typeof c.id !== 'string' || !c.id || typeof c.legacy !== 'boolean') throw new Error('catalog-binding: a malformed catalog binding');
  if (auth.rid !== undefined && auth.rid !== rid) throw new Error('catalog-binding: the binding belongs to another location');
  if (c.legacy && c.id !== rid) throw new Error('catalog-binding: a legacy binding must be the addressed rid');
  return { id: c.id, legacy: c.legacy };
}
module.exports = { bindCatalog, activationOf, catalogOf };
