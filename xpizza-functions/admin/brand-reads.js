'use strict';
// THE «RESTAURANTES» ADMIN READS (G6 S1, PLAN-5f-G6-B13-admin-cores r0 §3 + advisor D3 / D5 2026-12-02). Read-only; admitted and
// shaped by admin/endpoint.js.
//
//   adminListBrands({ after? })  → 200 { brands: [row], next }      one page of ≤ 50 brands by key; `next` = the `after` of the next page | null
//     row = { brand_id, name, chip, activation_state, ever_activated, generation, branches: { total, staged, member }, owners }
//           branches.total  = every non-retired branch, drafts included (the «N sucursales» of the list) | null for a brand over CAP
//           branches.staged / .member = the brand record's own words (a new brand's first branch is `staged` while still a draft)
//           | { brand_id, invalid: true }                            (a record the brand validator refuses: listed, never interpreted)
//     `owners` is a COUNT (rule 20). No readiness here: the summary arrives with the activation evaluator (S5).
//   adminGetBrand({ brand_id })  → 200 { brand, branches, team, last_change? } | 404 not_found | 409 brand_invalid | 409 brand_too_large
//     brand    { brand_id, name, chip, activation_state, ever_activated, generation }
//     last_change { kind, at } — the newest COMMITTED Sherpa-admin operation that CHANGED the restaurant («Creado por Sherpa ·
//              fecha», portal G6-b frame 7): kind ∈ admin/change-kinds.js CHANGE_KINDS (a sent mark or a plain resend of the
//              owner's invitation is audited and does NOT move it; a resend that corrects the address does), at = its time. Never who: no uid, no name, no email. ABSENT when no admin
//              change was ever recorded for the brand (absent = «not yet», never null-as-data).
//     branches [{ rid, lifecycle: 'draft', name, is_founding, draft_token, config }
//               | { rid, lifecycle: 'staged' | 'inactive' | 'active', name, is_founding, identity_version, location, off_since, config }
//               | { rid, lifecycle: 'retired', name }]                 sorted by rid
//     config   { whatsapp_copy, ready_time, source_rev, saved_at, saved_by, drift, published_at, published_rev }       per branch; never the rewards section (economics: the brand's, B6)
//     team     { owners, managers, people }                            COUNTS; people = distinct persons (an owner may also manage); no name or contact
//
// THE CHIP (owner-approved drawing G6-a v5, frames 8–9; advisor ruling 2026-12-02) — derived HERE so no client computes it:
//   active  = activation 'on' | 'legacy'            off     = 'off' and ever activated
//   pending = 'off', never activated, ≥ 1 MATERIALIZED branch (an identity exists; owner acceptance is a checklist item, not an input)
//   draft   = anything else
// A new brand's record lists its first branch as `staged` from creation, while it is still only a draft — so «materialized» is
// «staged in the brand record AND not a bound draft», never the record's word alone.
//
// BOUNDED READS (Codex #610, advisor 2026-12-03). A brand's 2nd+ drafts exist only in its op-id mappings, so both reads take ONE
// bounded read of branch_op_ids/{brand} (≤ CAP + 1 entries):
//   list   — no per-branch read at all: total = distinct rids in (the record's non-retired locations ∪ the mappings that carry a
//            rid), minus the retired. (The writers keep that exact: deleting a draft removes its mapping; materializing lists the
//            rid in the record; a founder has no mapping and is in the record. A create still in flight — rid allocated, draft
//            not yet written — already counts: it is a branch being created.) The chip needs at most one more read (below).
//            ≤ 3 reads per brand, whatever its size. Over CAP the row says total: null — never a wrong number.
//   detail — drafts are discovered from those same mappings, skipping (with no read) every rid the record already lists as
//            member / retired. Over CAP it refuses brand_too_large — never a partial answer.
// No live-order count here: the writes that care refuse `branch_has_live_orders` under the brand lock, the one right place.
const F1 = require('../brands/brand-model');
const BRANDS = require('../brands/brand-store');   // G6-b: the projection's own source stamp + comparison (one definition)
const P = require('../branches/branch-ops');
const { draftsOfBrand } = require('../branches/drafts');
const { locationOf } = require('../portal/branch-read-model');
const { readPlatformSource } = require('../platform-config/source');
const { driftState, readProjection } = require('../platform-config/drift');
const { exactBody, reply } = require('./endpoint');
const AUDIT = require('./audit');

const PAGE = 50;
const CAP = 100;   // op-id mappings (branch records) of ONE brand either read will work through
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const text = (v) => (typeof v === 'string' && v.trim() ? v : null);
const people = (m) => (isObj(m) ? Object.keys(m).filter((uid) => isObj(m[uid])) : []);

function chipOf(rec, materialized) {
  const state = rec.activation.state;
  if (state === 'on' || state === 'legacy') return 'active';
  if (rec.ever_activated === true) return 'off';
  return materialized > 0 ? 'pending' : 'draft';
}

const headOf = (brandId, rec, materialized) => ({ brand_id: brandId, name: rec.name, chip: chipOf(rec, materialized), activation_state: rec.activation.state,
  ever_activated: rec.ever_activated === true, generation: Number.isInteger(rec.projection_gen) ? rec.projection_gen : 0 });
const by = (rec, st) => Object.keys(rec.locations).filter((rid) => rec.locations[rid] === st);

// the brand's op-id mappings, ONE bounded read → { maps, over } (over: more than CAP mappings). The mappings bound the record too:
// every listed location was born through a mapping (create_draft), except a founder's single one.
async function mappingsOf(db, brandId) {
  const snap = await db.ref(`branch_op_ids/${brandId}`).orderByKey().limitToFirst(CAP + 1).once('value');
  const maps = {}; let n = 0;
  snap.forEach((c) => { n += 1; maps[c.key] = c.val(); });
  return { maps, over: n > CAP };
}

// every non-retired branch, drafts included — from the record and the mappings alone (no per-branch read)
function branchTotal(rec, maps) {
  const rids = new Set(Object.keys(rec.locations).filter((rid) => rec.locations[rid] !== 'retired'));
  for (const mp of Object.values(maps)) if (isObj(mp) && F1.isBrandId(mp.rid) && rec.locations[mp.rid] !== 'retired') rids.add(mp.rid);
  return rids.size;
}

// how many of the record's staged branches are MATERIALIZED, as far as the chip needs it (0 or ≥ 1). The record lists a draft as
// staged only for a new brand's FIRST branch, so two or more staged ⇒ at least one is materialized; exactly one ⇒ it is
// materialized iff its identity exists (the one read).
async function materializedForChip(db, rec) {
  const staged = by(rec, 'staged');
  if (staged.length !== 1) return staged.length === 0 ? 0 : 1;
  return (await val(db, `restaurants/${staged[0]}/identity`)) != null ? 1 : 0;
}

const parseList = (body) => {
  if (!exactBody(body, [], ['after'])) return { ok: false };
  if (body.after !== undefined && !F1.isBrandId(body.after)) return { ok: false, field: 'after' };
  return { ok: true, args: { after: body.after === undefined ? null : body.after } };
};

async function listBrandsCore({ db }, { after }) {
  // two whole chains (not a query built up in a variable): each read names its node, so the database-read scan resolves it
  const snap = after === null
    ? await db.ref('brands').orderByKey().limitToFirst(PAGE + 1).once('value')
    : await db.ref('brands').orderByKey().startAfter(after).limitToFirst(PAGE + 1).once('value');
  const found = [];
  snap.forEach((c) => { found.push([c.key, c.val()]); });
  const page = found.slice(0, PAGE);
  const brands = await Promise.all(page.map(async ([brandId, rec]) => {
    if (!F1.validateBrand(brandId, rec).ok) return { brand_id: brandId, invalid: true };
    const [m, materialized, owners] = await Promise.all([mappingsOf(db, brandId), materializedForChip(db, rec), val(db, `brand_members/${brandId}/owners`)]);
    return { ...headOf(brandId, rec, materialized), branches: { total: m.over ? null : branchTotal(rec, m.maps), staged: by(rec, 'staged').length, member: by(rec, 'member').length },
      owners: people(owners).length };
  }));
  return reply(200, { brands, next: found.length > PAGE ? page[page.length - 1][0] : null });
}

const parseGet = (body) => (exactBody(body, ['brand_id']) && F1.isBrandId(body.brand_id) ? { ok: true, args: { brandId: body.brand_id } } : { ok: false, field: 'brand_id' });

// one branch's platform-config view: the two Sherpa-edited sections of its SOURCE + where its projection stands. ONE source read
// and one projection read; the state is derived from that same source snapshot, so the fields and `drift` never describe two revisions.
async function configOf({ db, fs }, rid) {
  let src;
  let invalid = false;
  try { src = await readPlatformSource(fs, rid); } catch (_) { invalid = true; }
  const proj = await readProjection(db, rid);   // AFTER the source, as before S2: the one projection read `drift`, `published_at` and `published_rev` come from
  const published_at = proj !== null && typeof proj === 'object' && Number.isFinite(proj.generated_at) ? proj.generated_at : null;   // when the generator last wrote the projection; null = not projected
  // the source revision the app is running on («… la app sigue usando la versión N»); null = not projected (a node holding only audit keys included: it has no revision)
  const published_rev = proj !== null && typeof proj === 'object' && Number.isSafeInteger(proj.source_version) ? proj.source_version : null;
  if (invalid) return { whatsapp_copy: null, ready_time: null, source_rev: null, saved_at: null, saved_by: null, drift: 'source_invalid', published_at, published_rev };
  const drift = driftState(src, proj);
  return { whatsapp_copy: src ? src.fields.whatsapp_copy : null, ready_time: src ? src.fields.ready_time : null, source_rev: src ? src.version : null,
    saved_at: src ? src.saved_at : null, saved_by: src ? src.saved_by : null,   // «Versión N · guardada por … el …»: the stamp of the save that wrote source_rev (saved_by: a display name or null ⇒ «Sherpa»)
    drift, published_at, published_rev };
}

// G6 S4: the brand's owner invite, for «Reenviar invitación» — present only for a brand created with one (a founder has none).
//   { name, email_masked, status: 'sent' | 'failed' | 'accepted', sent_at, accepted_at, invite_rev }
// status: accepted once the roster has its owner; failed when the admin's portal reported its email did not go out; otherwise sent
// (sent_at null until the portal reports it). The email is MASKED (first letter + domain); the invite id never leaves the server here.
const maskEmail = (e) => { const [u, d] = String(e).split('@'); return u && d ? `${u.slice(0, 1)}•••@${d}` : null; };
async function ownerInviteOf(db, brandId, roster) {
  const oi = isObj(roster) && isObj(roster.owner_invite) ? roster.owner_invite : null;
  if (!oi || typeof oi.current !== 'string' || !/^[A-Za-z0-9_-]{22,64}$/.test(oi.current) || !Number.isSafeInteger(oi.seq)) return null;
  const inv = await val(db, `member_invites/${oi.current}`);
  if (!isObj(inv) || inv.kind !== 'owner' || inv.brandId !== brandId) return null;
  const applied = isObj(roster.invite_applied) && isObj(roster.invite_applied[oi.current]) ? roster.invite_applied[oi.current] : null;
  const accepted = people(roster.owners).length > 0;
  const sent = isObj(oi.sent) ? oi.sent : null;
  return { name: text(inv.name), email_masked: typeof inv.email === 'string' ? maskEmail(inv.email) : null,
    status: accepted ? 'accepted' : (sent && sent.ok === false ? 'failed' : 'sent'),
    sent_at: !accepted && sent && sent.ok === true && Number.isFinite(sent.at) ? sent.at : null,
    accepted_at: accepted && applied && Number.isFinite(applied.at) ? applied.at : null, invite_rev: oi.seq };
}

async function getBrandCore({ db, fs }, { brandId }) {
  const rec = await val(db, `brands/${brandId}`);
  if (rec === null) return reply(404, { error: 'not_found' });
  if (!F1.validateBrand(brandId, rec).ok) return reply(409, { error: 'brand_invalid' });
  const m = await mappingsOf(db, brandId);
  if (m.over) return reply(409, { error: 'brand_too_large' });
  const drafts = await draftsOfBrand(db, brandId, { maps: m.maps, skip: (rid) => rec.locations[rid] === 'member' || rec.locations[rid] === 'retired' });
  const draftRids = new Set(drafts.map((d) => d.rid));
  const staged = by(rec, 'staged').filter((rid) => !draftRids.has(rid));
  const last = await AUDIT.lastRestaurantChange(db, 'brand', brandId);   // the audit's own index: one leaf, no month scan
  const f = { head: headOf(brandId, rec, staged.length), last, drafts, staged, members: by(rec, 'member'), retired: by(rec, 'retired') };
  const branches = [];
  // «Primera sucursal · siempre incluida»: the brand record's own founding_rid — present only until the brand's first activation
  // (brands/brand-model.js). Never creation order, never the position in this list.
  const founding = (rid) => typeof rec.founding_rid === 'string' && rec.founding_rid === rid;
  for (const { rid, draft } of f.drafts) {
    branches.push({ rid, lifecycle: 'draft', name: text(draft.location_name), is_founding: founding(rid), draft_token: P.draftToken(draft), config: await configOf({ db, fs }, rid) });
  }
  const read = {};   // the identities this reply was built from (G6-b: the projection's state is judged on the SAME ones)
  for (const rid of [...f.staged, ...f.members]) {
    const identity = await val(db, `restaurants/${rid}/identity`);
    if (!isObj(identity)) { const e = new Error('identity_missing'); e.code = 'identity_missing'; throw e; }   // a listed branch with no identity: an outage, never a guessed row
    read[rid] = identity;
    const staged = rec.locations[rid] === 'staged';
    branches.push({ rid, lifecycle: staged ? 'staged' : (identity.active === true ? 'active' : 'inactive'), name: text(identity.location_name), is_founding: founding(rid),
      identity_version: Number.isInteger(identity.version) ? identity.version : null, location: locationOf(identity),
      off_since: !staged && identity.active !== true && Number.isFinite(identity.active_changed_at) ? identity.active_changed_at : null,
      config: await configOf({ db, fs }, rid) });
  }
  for (const rid of f.retired) branches.push({ rid, lifecycle: 'retired', name: text(await val(db, `restaurants/${rid}/identity/location_name`)) });
  branches.sort((a, z) => (a.rid < z.rid ? -1 : a.rid > z.rid ? 1 : 0));
  const roster = await val(db, `brand_members/${brandId}`);
  const managers = new Set();
  for (const m of Object.values(isObj(roster) && isObj(roster.managers) ? roster.managers : {})) for (const uid of people(m)) managers.add(uid);
  const owners = people(isObj(roster) ? roster.owners : null);
  const owner_invite = await ownerInviteOf(db, brandId, roster);
  // G6-b — where the brand's PUBLIC projection stands. The projection records what it was built from (the brand generation and
  // each member identity's version: brands/brand-store.js projectionSource); `published` = that equals what this reply read, so
  // it is true only when the projection carries the latest committed names. Read LAST: a publish that lands during this read
  // can only make the answer «not yet». `at` = when the stored projection was written, WHATEVER `published` says (a projection
  // that is behind still has its time; null only when no time is recorded — Codex #823 P3).
  const pub = await val(db, BRANDS.publicPath(brandId));
  const published = isObj(pub) && BRANDS.compareSource(BRANDS.projectionSource(rec, read), pub.source) === 'equal';
  const projection = { published, at: isObj(pub) && Number.isSafeInteger(pub.published_at) && pub.published_at > 0 ? pub.published_at : null };
  return reply(200, { brand: { ...f.head, projection }, branches, ...(owner_invite ? { owner_invite } : {}), ...(f.last ? { last_change: { kind: f.last.kind, at: f.last.at } } : {}), team: { owners: owners.length, managers: managers.size, people: new Set([...owners, ...managers]).size } });
}

const ENDPOINTS = Object.freeze({
  adminListBrands: { name: 'adminListBrands', kind: 'read', parse: parseList, core: listBrandsCore },
  adminGetBrand: { name: 'adminGetBrand', kind: 'read', parse: parseGet, core: getBrandCore },
});

module.exports = { ENDPOINTS, PAGE, CAP, chipOf, branchTotal, listBrandsCore, getBrandCore };
