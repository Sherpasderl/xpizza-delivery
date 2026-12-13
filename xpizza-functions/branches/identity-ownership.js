'use strict';
// B7 (PLAN-5f-B7-identity-ownership r0 §1, r1 §3 / §5) — WHO owns each field of restaurants/{rid}/identity. The one list: the
// release preflight flags any stored key outside it, and the ownership cells derive from it. It grants nothing by itself — the
// portal's profile endpoint admits a field through its own capability map, and no client writes the node at all (rules).
//   merchant  edited by the restaurant in the portal (owner + the branch's manager): the profile endpoint
//   sherpa    set by Sherpa only: materialize, the location / rename / display-name tools, the WhatsApp binding, branding.
//             `active` is toggled through its own endpoint (first launch: Sherpa; later: the owner) — never by a profile patch.
//             `location_name` is supplied once by the owner when the branch DRAFT is created; any later rename is Sherpa's.
//   internal  written by the server writers themselves
const OWNERSHIP = Object.freeze({
  phone: 'merchant', hours: 'merchant', prep_default_min: 'merchant',
  location_name: 'sherpa', name: 'sherpa', display_name: 'sherpa', display_mark: 'sherpa',
  hub_lat: 'sherpa', hub_lng: 'sherpa', address_line: 'sherpa', address_reference: 'sherpa', zone: 'sherpa', delivery_radius_km: 'sherpa',
  active: 'sherpa', whatsapp_enabled: 'sherpa', whatsapp_instance: 'sherpa',
  brand_color: 'sherpa', brand_color_dark: 'sherpa',   // reserved (`#rrggbb`); authored by the Sherpa-admin area — no writer yet
  uses_platform_factura: 'sherpa',
  brand_id: 'internal', version: 'internal', active_changed_at: 'internal',
  brand_name_gen: 'internal',   // G6 S3: the brand generation this identity's `name` came from — the fence of a brand rename (branch-store rename_brand)
  // merit delta 12-07: the go-live day (HN date). WRITE: stamped ONLY by branch-ops goLivePatch, create-once — never a profile / Sherpa field
  // (this map is write ownership; 'merchant' here would admit profile edits). READ: MERCHANT-VISIBLE through the existing identity read
  // grant, by design — the merchant's own «Tu nivel» shows it («Tus pedidos cuentan desde el…»); a go-live date, not money or PII (Codex #809
  // #1, advisor ruling 12-12).
  onboarded_at: 'internal',
  audit_keys: 'internal',   // G6 S2: the Sherpa-admin audit's proofs / voids of the writes to this identity (admin/audit.js); pruned 24 h later
});
const of = (owner) => Object.keys(OWNERSHIP).filter((f) => OWNERSHIP[f] === owner);
const merchantFields = () => of('merchant');
const sherpaFields = () => of('sherpa');
const internalFields = () => of('internal');
module.exports = { OWNERSHIP, merchantFields, sherpaFields, internalFields };
