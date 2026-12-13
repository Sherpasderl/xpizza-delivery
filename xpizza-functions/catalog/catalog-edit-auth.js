'use strict';
// ---------------------------------------------------------------------------
// Portal Phase 2b-1 Task 2 — the FRONT DOOR to the catalog write path.
//
// Everything downstream (validate → diff → token → publish) assumes the caller had the right to be
// there, and nothing else establishes that. So this helper is written around its failure modes rather
// than its success case: an authorization check that answers "yes" because a backend was unreachable is
// not an authorization check. Only an affirmative, verified membership grants; every other path denies.
//
// WHO (G7a A1; OWNER 2026-12-12, P2-13 = A — ONE rule for every restaurant, access/membership.js CATALOG_RULE):
//   • the RESTAURANT'S OWNER — edits and publishes; the person legally responsible for that restaurant's SAR fiscal
//     representation, and the ONLY one who may acknowledge a menu edit which changes the factura
//   • a MANAGER the owner gave the menu permission — edits and sends the draft to the owner; never publishes
//   • nobody else: a Sherpa dispatcher (`/dispatchers/{uid}`) and a restaurant's kitchen staff
//     (`/restaurants/{rid}/kitchen_staff/{uid}`) — the two ways in before that ruling — hold no catalog capability.
// (The notes below on the owner node and on per-restaurant ownership are the original reasoning and still hold; the
// «DOGFOOD NOTE» describes the dispatcher path that ruling closed.)
//
// THE OWNER NODE IS DELIBERATELY NOT MODELLED ON THE OTHERS. `dispatchers/{uid}` and
// `kitchen_staff/{uid}` are both DISPATCHER-WRITABLE in database.rules.json, so copying that pattern
// would let any dispatcher add themselves as an owner and then sign their own fiscal acknowledgement —
// the gate would read as enforced while being fully bypassable. `restaurants/{rid}/owners` has no rule
// at all, which under RTDB's deny-by-default makes it server/console-write-only. That is the correct
// state and it needs NO rules change; ADDING a rule here would be the mistake.
//
// It is PER-RESTAURANT, not global: a fiscal acknowledgement is a statement by the party responsible
// for one taxpayer's documents. A platform-wide owner is not merchant #3's fiscal representative. It
// sits beside factura_config, which is already per-restaurant and locked to {read:false, write:false}.
//
// DOGFOOD NOTE: per-rid staff membership is not curated yet (the seed puts all staff in both brands),
// so for our two brands the dispatcher-global path is the operative one. The per-rid branch is written
// and tested now because it is what a real merchant will use, and retrofitting an authorization
// boundary after onboarding starts is how boundaries get skipped. Curation + a merchant claim is
// merchant-#3 work.
//
// NO SHARED-SECRET PATH, deliberately. authorizeDispatcherAction accepts RECON_SECRET as a bearer for
// server-to-server use; that is not copied here. A static secret able to rewrite live prices and the
// SAR factura has a far larger blast radius than a reconciliation action, and it authenticates no
// PERSON — which would make the Task 4 fiscal acknowledgement meaningless, since a script could hold
// the credential. A catalog edit always identifies a human.
// ---------------------------------------------------------------------------

// The restaurant id is interpolated into an RTDB path, so it is validated as an identifier before it
// gets anywhere near a ref. Same shape the 2a registry accepts, so a merchant the registry can onboard
// is a merchant this can authorize.
const RID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

const { resolveAccess, can } = require('../access/membership');
const deny = (status, error) => ({ ok: false, status, error });

async function authorizeCatalogEdit({ db, verifyIdToken }, req, restaurantId) {
  if (typeof restaurantId !== 'string' || !RID_RE.test(restaurantId)) {
    return deny(400, 'bad_restaurant_id');            // a bad request, not a permissions decision
  }

  const header = (req && typeof req.get === 'function' && req.get('authorization')) || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return deny(401, 'missing_bearer_token');

  let decoded;
  try {
    decoded = await verifyIdToken(token);
  } catch (_) {
    return deny(401, 'invalid_credentials');          // fail-closed: an unverifiable token is never a caller
  }
  if (!decoded || typeof decoded.uid !== 'string' || !decoded.uid) return deny(401, 'invalid_credentials');

  // BEFORE any membership read, and the order matters. A customer token must not be able to probe
  // whether some uid is staff, and if this ran after the lookup it would GRANT for any uid that happens
  // to sit in both namespaces. Customers are minted through the OTP path with this claim; they have no
  // business on a path that moves prices. PLAN-portal-membership r3 §3.1: a HANDHELD device token is
  // refused here too (it was missing) — a device never edits a catalog.
  if (decoded.customer === true || decoded.handheld === true) return deny(403, 'not_authorized');

  // PLAN-portal-membership r3 §3: the ONE resolver. Independent facts (owner / manager / dispatcher /
  // staff) → capabilities from the single table. A read that THROWS is `unavailable` and never falls
  // through to a lower tier — denied as 503 so an outage is not misdiagnosed as a permissions problem.
  const a = await resolveAccess({ db }, { uid: decoded.uid, token: decoded }, restaurantId);
  if (!a.ok) {
    if (a.code === 'unavailable') {
      console.warn('catalog_edit_auth_unavailable', JSON.stringify({ restaurantId }));
      return deny(503, 'authorization_unavailable');
    }
    return deny(403, 'not_authorized');
  }
  if (!a.caps.length) return deny(403, 'not_authorized');
  // `role` is the label the cores log and the legacy stubs speak; every gate asks can(auth, op). HIGHEST TIER FIRST:
  // a uid that is both an owner and a dispatcher reads as owner (the fiscal classification is owner-first).
  const role = can(a, 'catalog.fiscal_ack') ? 'owner' : a.facts.dispatcher ? 'dispatcher' : a.facts.staff ? 'staff' : a.tier;
  // G7a A1 (plan r1 §6): the ONE trusted result carries the addressed location and its catalog binding; every handler stores at
  // catalog.id from this object (catalog-binding.js catalogOf) and none accepts a catalog id from the client.
  return { ok: true, uid: decoded.uid, role, actor: decoded.email || decoded.uid, caps: a.caps, rid: a.rid, brandId: a.brandId, catalog: a.catalog };
}

module.exports = { authorizeCatalogEdit, RID_RE };
