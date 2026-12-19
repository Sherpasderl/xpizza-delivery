'use strict';
// PLATFORM F1 — the brand store: plan (pure) → apply (one path) → read back. Over an INJECTED RTDB handle, so the owner CLI adds
// only the project guard and argv. Admin SDK bypasses RTDB rules, so every record is re-validated here before a write.
const { isDeepStrictEqual } = require('util');
const { isRoutingValid } = require('../restaurant-config');
const { brandText } = require('../pickup-label');
const { validateBrand, isBrandId } = require('./brand-model');
const { buildPublicBrand } = require('./brand-projection');

const brandPath = (b) => `brands/${b}`;
const publicPath = (b) => `public/brands/${b}`;

async function readNode(rtdb, path) { return (await rtdb.ref(path).once('value')).val(); }

// ONE read of /restaurants (RTDB only — no Firestore registry): rid → identity, for every node that has one.
async function readIdentities(rtdb) {
  const all = (await readNode(rtdb, 'restaurants')) || {};
  const out = {};
  for (const [rid, node] of Object.entries(all)) if (node && node.identity) out[rid] = node.identity;
  return out;
}

// A legacy-singleton brand record for an EXISTING restaurant: brandId === rid, locations {rid: member}, state legacy.
function planSeedLegacy({ rid, identity, existing, nowMs }) {
  if (!isBrandId(rid)) return { ok: false, error: `not a brand id: ${JSON.stringify(rid)}` };
  if (!isRoutingValid(identity)) return { ok: false, error: `${rid}: identity missing or not routing-valid — refusing to seed a brand for it` };
  if (identity.brand_id !== undefined && identity.brand_id !== rid) return { ok: false, error: `${rid}: identity.brand_id is ${JSON.stringify(identity.brand_id)} — it already belongs to another brand` };
  const to = { name: brandText(identity.display_name) || identity.name, active: identity.active, locations: { [rid]: 'member' }, activation: { state: 'legacy', since: nowMs } };
  const v = validateBrand(rid, to);   // the GENERATED record — Admin bypasses rules, so this is the only shape check before the write
  if (!v.ok) return { ok: false, error: `${rid}: the seeded record would be invalid — ${v.errors.join('; ')}` };
  if (existing !== null && existing !== undefined) {
    const same = validateBrand(rid, existing).ok && existing.activation.state === 'legacy' && existing.name === to.name && existing.active === to.active;
    return same ? { ok: true, noop: true } : { ok: false, error: `${rid}: /brands/${rid} already exists with a different record — not overwritten` };
  }
  return { ok: true, row: { path: brandPath(rid), to } };
}

async function applySeedLegacy(rtdb, plan) {
  const r = await rtdb.ref(plan.row.path).transaction((cur) => (cur === null ? plan.row.to : undefined));   // create-only
  if (!r.committed) return { ok: false, error: 'the node appeared after the plan — aborted, nothing written' };
  const back = await readNode(rtdb, plan.row.path);
  return isDeepStrictEqual(back, plan.row.to) ? { ok: true } : { ok: false, error: 'read-back mismatch', back };
}

// Orchestration §6 — fenced publication. Every projected input is versioned: brands/{b}/projection_gen (bumped in every membership /
// activation brand transaction) and each member identity's `version`. The projection carries source = {gen, versions}; a publish
// commits only over an OLDER source, so a late publisher that read older inputs can never overwrite a newer projection.
const finiteOr = (v, d) => (Number.isFinite(v) ? v : d);
function projectionSource(brand, identities) {
  const versions = {};
  for (const [rid, st] of Object.entries((brand && brand.locations) || {})) if (st === 'member') versions[rid] = finiteOr(identities[rid] && identities[rid].version, 0);
  const gen = finiteOr(brand && brand.projection_gen, 0);
  return Object.keys(versions).length ? { gen, versions } : { gen };   // RTDB drops an empty object: write what reads back
}
// component-wise over gen + the member versions both sides share (a member added / removed moves gen, so gen covers it)
function compareSource(next, cur) {
  if (!cur || typeof cur !== 'object') return 'newer';   // a pre-v2 (unstamped) projection
  const a = { gen: finiteOr(next.gen, -1), v: next.versions || {} };
  const b = { gen: finiteOr(cur.gen, -1), v: cur.versions || {} };
  const ka = Object.keys(a.v).sort(); const kb = Object.keys(b.v).sort();
  if (a.gen === b.gen && !isDeepStrictEqual(ka, kb)) return 'incomparable';
  let ge = a.gen >= b.gen; let le = a.gen <= b.gen;
  for (const k of ka) if (k in b.v) { ge = ge && a.v[k] >= b.v[k]; le = le && a.v[k] <= b.v[k]; }
  if (ge && le) return 'equal';
  return ge ? 'newer' : (le ? 'older' : 'incomparable');
}

// G6-b: `published_at` (server ms) is stamped by the SAME transaction that writes the projection — when it was written, never
// part of its content: a plan is compared without it, and a publish that changes nothing (equal / older source) leaves it alone.
const unstamped = (p) => { if (!p || typeof p !== 'object' || !('published_at' in p)) return p; const { published_at: _at, ...rest } = p; return rest; };
function planPublish({ brandId, brand, identities, current }) {
  const b = buildPublicBrand(brandId, brand, identities);
  if (!b.ok) return { ok: false, errors: b.errors };
  const to = { ...b.projection, source: projectionSource(brand, identities) };
  const from = current === undefined ? null : current;
  return { ok: true, row: { path: publicPath(brandId), from, to }, changed: !isDeepStrictEqual(unstamped(from), to) };
}

async function applyPublish(rtdb, plan, { stampAt } = {}) {
  const to = Number.isSafeInteger(stampAt) && stampAt > 0 ? { ...plan.row.to, published_at: stampAt } : plan.row.to;
  let verdict = null;
  await rtdb.ref(plan.row.path).transaction((cur) => {
    if (isTombstone(cur)) { verdict = 'deleted'; return undefined; }   // terminal (B13 S5b): never overwritten, at ANY generation
    verdict = compareSource(plan.row.to.source, cur && cur.source);
    return verdict === 'newer' ? to : undefined;
  });
  if (verdict === 'deleted') return { ok: false, error: 'brand_deleted' };
  if (verdict === 'equal') return { ok: true, unchanged: true };
  if (verdict === 'older') return { ok: false, error: 'superseded' };
  if (verdict !== 'newer') return { ok: false, error: 'incomparable' };
  const back = await readNode(rtdb, plan.row.path);   // read-back compares source (a newer publisher may already have landed)
  if (back && isDeepStrictEqual(back.source, plan.row.to.source)) return isDeepStrictEqual(back, to) ? { ok: true } : { ok: false, back };
  return { ok: true, superseded_after_write: true };
}

// B13 S5b (plan r3 §2) — THE TOMBSTONE of a deleted brand: public/brands/{b} = { deleted: true, source: { gen } } and nothing else
// (no name, no branch). It is written whatever the node holds (a projection, or nothing: a draft-only brand never had one), is
// never removed and never overwritten: applyPublish refuses a tombstone at any generation, and the brand id is retired, so no
// publish for it can exist again. Readers see a brand with no location — exactly an absent one. → true when the tombstone stands
const isTombstone = (cur) => !!cur && typeof cur === 'object' && cur.deleted === true;
async function tombstoneProjection(rtdb, brandId, gen) {
  if (!isBrandId(brandId) || !Number.isSafeInteger(gen) || gen < 0) throw new Error('brand-store: a brand id and a generation are required');
  const r = await rtdb.ref(publicPath(brandId)).transaction((cur) => (isTombstone(cur) ? undefined : { deleted: true, source: { gen } }));
  return isTombstone(r.snapshot.val());
}

// O1b T7 (Codex r2 P2): ONE per-brand stale-projection alert. A portal mutation whose publish failed / threw / timed out upserts it
// (the LAST reason and time; first_at kept; count); ANY successful publish clears it (only when present — no write otherwise).
const staleAlertPath = (brandId) => `dispatcher_alerts/projection_stale_${brandId}`;
async function raiseProjectionStale(rtdb, brandId, { rid, reason, at }) {
  await rtdb.ref(staleAlertPath(brandId)).transaction((cur) => (cur && typeof cur === 'object'
    ? { ...cur, rid: rid || null, reason, at, count: (Number.isInteger(cur.count) ? cur.count : 1) + 1 }
    : { type: 'projection_stale', brand_id: brandId, rid: rid || null, reason, first_at: at, at, count: 1 }));
}
// Clear ONLY the alert this publish observed BEFORE it read the identities (Codex build r1 #2): that alert's failure is covered
// by this publish; an alert raised (or re-raised) after the observation reports a later write this publish may not include, so it
// is kept. One transaction: delete iff the stored alert still equals the observed one (null-first safe).
async function clearProjectionStale(rtdb, brandId, observed) {
  if (observed == null) return false;
  let cleared = false;
  await rtdb.ref(staleAlertPath(brandId)).transaction((cur) => {
    cleared = false;
    if (cur === null) return null;   // speculative / already gone: no-op (the server re-runs with a real value)
    if (!isDeepStrictEqual(cur, observed)) return undefined;   // a newer alert: keep it
    cleared = true; return null;
  });
  return cleared;
}
const observeProjectionStale = (rtdb, brandId) => readNode(rtdb, staleAlertPath(brandId));

const PUBLISH_TRIES = 3;
async function publishBrandProjection(rtdb, brandId, { now }) {
  for (let i = 0; i < PUBLISH_TRIES; i += 1) {
    const observed = await observeProjectionStale(rtdb, brandId);   // BEFORE the identities: what this publish may clear
    const brand = await readNode(rtdb, brandPath(brandId));
    if (brand === null || brand === undefined) return { ok: false, error: 'brand_not_found' };
    const plan = planPublish({ brandId, brand, identities: await readIdentities(rtdb), current: null });
    if (!plan.ok) return { ok: false, error: 'refused', errors: plan.errors };
    const r = await applyPublish(rtdb, plan, { stampAt: now });
    if (r.error === 'incomparable') continue;   // a mixed-timing read: re-read
    if (r.error === 'superseded') { await clearProjectionStale(rtdb, brandId, observed); return { ok: true, superseded: true }; }
    if (r.ok) await clearProjectionStale(rtdb, brandId, observed);
    return r.ok ? { ...r, source: plan.row.to.source } : r;
  }
  await rtdb.ref(`dispatcher_alerts/projection_unfenced_${brandId}`).transaction((cur) => (cur == null ? { type: 'projection_unfenced', brand_id: brandId, created_at: now } : undefined));
  return { ok: false, error: 'projection_unfenced' };
}

module.exports = { isTombstone, tombstoneProjection, brandPath, publicPath, readNode, readIdentities, planSeedLegacy, applySeedLegacy, planPublish, applyPublish, projectionSource, compareSource, publishBrandProjection, raiseProjectionStale, clearProjectionStale, observeProjectionStale, staleAlertPath };
