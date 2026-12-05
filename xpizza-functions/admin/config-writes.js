'use strict';
// G6 S2 D-11 (PLAN-5f-G6-B13-admin-cores r0 §1 D-11, r2 §5; advisor rulings 2026-12-02) — the Sherpa-admin writes of ONE branch's
// platform config: the portal SOURCE (Firestore restaurants/{rid}/meta/platform_source) and its publication (the generator).
//
//   adminInitConfig({ rid, expected_rev: null, value: { whatsapp_copy, ready_time } })   create-only
//       both sections admin-authored and complete; `rewards` is null, set by the server (economics are the brand's — B6).
//       → 200 { ok, source_rev, outcome } | 409 stale (a source exists) | 400 platform_config_invalid { field }
//   adminSetConfigSection({ rid, section, value, expected_rev })                          an EXISTING source only
//       section ∈ whatsapp_copy | ready_time; the sibling sections are written back exactly as read.
//       → 200 { ok, source_rev, outcome } | 409 init_required | 409 stale | 400 platform_config_invalid { field }
//   adminPublishConfig({ rid, expected_rev })                                              «Publicar ahora»: the generator only
//       → 200 { ok, source_rev, outcome } | 409 init_required | 409 stale (the source moved since the admin's read) | 409 projection_conflict
//   every one: 404 not_found (the rid is no branch) · 503 audit_voided, retryable (the audit sweep closed this attempt)
//
// outcome = 'committed' (the projection now carries source_rev) | 'committed_publication_deferred' (the source is committed; the
// projection is behind until the admin publishes again — status 200: the save stands).
// The audit proof of the two source writes is their companion document, written in the SAME Firestore transaction
// (platform-config/source.js). adminPublishConfig changes no source: it is recorded by what the generator answered.
const SRC = require('../platform-config/source');
const SCH = require('../platform-config/schema');
const G = require('../platform-config/generate');
const AUDIT = require('./audit');
const { brandOfRid } = require('../branches/branch-store');
const { exactBody, reply } = require('./endpoint');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ADMIN_SECTIONS = ['whatsapp_copy', 'ready_time'];   // never `rewards`
const isRev = (v) => Number.isSafeInteger(v) && v >= 1;
const BY = 'sherpa-admin';   // the author stamp on the source: a role, never a uid or a name (the audit record carries the actor)

const refuse = (status, code, extra = {}) => ({ status, body: { error: code, ...extra }, audit: { committed: false, code } });
const voided = () => ({ status: 503, body: { error: 'audit_voided', retryable: true }, audit: { committed: false, code: 'audit_voided' } });
// `platform_config_invalid: whatsapp_copy.ready_line` → the field path (names only)
const invalidField = (e) => { const m = /^platform_config_invalid: ([a-z0-9_.]{1,80})$/.exec(String(e && e.message)); return m ? m[1] : null; };
// a write's refusal, from the source store's coded errors; anything else is an outage (thrown on)
function sourceRefusal(e) {
  if (e && e.code === 'audit_voided') return voided();
  if (e && e.code === 'platform_source_conflict') return refuse(409, 'stale');
  if (e && e.code === 'platform_source_missing') return refuse(409, 'init_required');
  if (e && e.code === 'platform_config_invalid') { const f = invalidField(e); return refuse(f ? 400 : 409, f ? 'platform_config_invalid' : 'source_invalid', f ? { field: f } : {}); }
  throw e;
}

// the generator after a committed source write → 'published' | 'deferred'. Never throws: the save already stands.
async function publish({ db, fs, now }, rid, rev) {
  try {
    const r = await G.generatePlatformConfig({ fs, db, now: now() }, rid);
    // written / unchanged at THIS revision or a later one: published. Anything else (a conflict, a projection that claims a newer
    // revision than the source) is deferred — the read shows the drift state.
    return (r.outcome === 'written' || r.outcome === 'unchanged') && r.source_version >= rev ? 'published' : 'deferred';
  } catch (_) { return 'deferred'; }
}
const done = (rev, publication, prior) => ({ status: 200, body: { ok: true, source_rev: rev, outcome: publication === 'published' ? 'committed' : 'committed_publication_deferred' },
  audit: { committed: true, priorRev: prior, newRev: rev } });

async function isBranch(db, rid) { return (await brandOfRid(db, rid)) !== null; }

// ── adminInitConfig ─────────────────────────────────────────────────────────────────────────────────────────────────────────
function parseInit(body) {
  if (!exactBody(body, ['rid', 'expected_rev', 'value'])) return { ok: false };
  if (typeof body.rid !== 'string' || !SRC.RID_RE.test(body.rid)) return { ok: false, field: 'rid' };
  if (body.expected_rev !== null) return { ok: false, field: 'expected_rev' };
  if (!isObj(body.value) || !exactBody(body.value, ADMIN_SECTIONS)) return { ok: false, field: 'value' };   // a request carrying `rewards` is refused here
  return { ok: true, args: { rid: body.rid, value: body.value } };
}
async function initCore(ctx, { rid, value }) {
  if (!(await isBranch(ctx.db, rid))) return refuse(404, 'not_found');
  let r;
  try {
    r = await SRC.writePlatformSource(ctx.fs, rid, { whatsapp_copy: value.whatsapp_copy, rewards: null, ready_time: value.ready_time },
      { expectedVersion: null, by: BY, byName: ctx.actorName, now: ctx.now(), audit: { ref: AUDIT.proofDoc(ctx.fs, ctx.audit.key) } });
  } catch (e) { return sourceRefusal(e); }
  return done(r.version, await publish(ctx, rid, r.version), null);
}

// ── adminSetConfigSection ───────────────────────────────────────────────────────────────────────────────────────────────────
function parseSection(body) {
  if (!exactBody(body, ['rid', 'section', 'value', 'expected_rev'])) return { ok: false };
  if (typeof body.rid !== 'string' || !SRC.RID_RE.test(body.rid)) return { ok: false, field: 'rid' };
  if (!ADMIN_SECTIONS.includes(body.section)) return { ok: false, field: 'section' };
  if (!isRev(body.expected_rev)) return { ok: false, field: 'expected_rev' };
  if (!isObj(body.value)) return { ok: false, field: 'value' };
  return { ok: true, args: { rid: body.rid, section: body.section, value: body.value, expectedRev: body.expected_rev } };
}
async function sectionCore(ctx, { rid, section, value, expectedRev }) {
  if (!(await isBranch(ctx.db, rid))) return refuse(404, 'not_found');
  let r;
  try {
    r = await SRC.mergePlatformSection(ctx.fs, rid, section, value, { expectedVersion: expectedRev, by: BY, byName: ctx.actorName, now: ctx.now(), audit: { ref: AUDIT.proofDoc(ctx.fs, ctx.audit.key) } });
  } catch (e) { return sourceRefusal(e); }
  return done(r.version, await publish(ctx, rid, r.version), expectedRev);
}

// ── adminPublishConfig ──────────────────────────────────────────────────────────────────────────────────────────────────────
// The source is not changed, so there is no source transaction to carry a proof. The proof must prove the PUBLICATION (Codex #636
// P2-2): the generator runs FIRST, and the attempt's companion document is created only after the projection carries the source's
// revision (written, or already equal). A generator failure, a 503 or a dead worker ⇒ no proof ⇒ the sweep voids the attempt and
// records it refused. A projection conflict, or a projection that did not reach the revision, is REFUSED — never committed.
// A void already there when the proof is due ⇒ audit_voided (the sweep closed this attempt first; the generator is idempotent, the
// next «Publicar ahora» is recorded as itself).
function parsePublish(body) {
  if (!exactBody(body, ['rid', 'expected_rev'])) return { ok: false };
  if (typeof body.rid !== 'string' || !SRC.RID_RE.test(body.rid)) return { ok: false, field: 'rid' };
  if (!isRev(body.expected_rev)) return { ok: false, field: 'expected_rev' };
  return { ok: true, args: { rid: body.rid, expectedRev: body.expected_rev } };
}
async function publishCore(ctx, { rid, expectedRev }) {
  if (!(await isBranch(ctx.db, rid))) return refuse(404, 'not_found');
  let src;
  try { src = await SRC.readPlatformSource(ctx.fs, rid); } catch (e) { if (e && e.code === 'platform_config_invalid') return refuse(409, 'source_invalid'); throw e; }
  if (!src) return refuse(409, 'init_required');
  if (src.version !== expectedRev) return refuse(409, 'stale');
  if ((await AUDIT.proofDoc(ctx.fs, ctx.audit.key).get()).exists) return voided();   // the sweep already closed this attempt: project NOTHING (its record says refused)
  const r = await G.generatePlatformConfig({ fs: ctx.fs, db: ctx.db, now: ctx.now() }, rid);   // a throw ⇒ 503 with NO proof: the sweep voids and records refused
  if (r.outcome === 'conflict') return refuse(409, 'projection_conflict');
  if (!((r.outcome === 'written' || r.outcome === 'unchanged') && r.source_version >= src.version)) return refuse(409, 'stale');   // the projection is not at this revision
  const ref = AUDIT.proofDoc(ctx.fs, ctx.audit.key);
  const mine = await ctx.fs.runTransaction(async (tx) => {
    const p = await tx.get(ref);
    if (p.exists) return false;
    tx.set(ref, { state: 'proof', prior_rev: src.version, new_rev: src.version });
    return true;
  });
  if (!mine) return voided();
  return { status: 200, body: { ok: true, source_rev: r.source_version, outcome: 'committed' }, audit: { committed: true, priorRev: src.version, newRev: src.version } };
}

// ── the audit specs: ids and field NAMES only ───────────────────────────────────────────────────────────────────────────────
const fieldNames = (section, value) => SCH.SECTION_FIELDS[section].filter((k) => isObj(value) && Object.prototype.hasOwnProperty.call(value, k)).map((k) => `${section}.${k}`);   // the schema's own names — never a key the request invented
async function target(ctx, { rid }) { const b = await brandOfRid(ctx.db, rid); return b && SRC.RID_RE.test(b) ? { rid, brand_id: b } : { rid }; }
const audit = (summary) => ({ store: 'firestore', target, targetPath: () => 'admin_audit_proofs', summary });

const ENDPOINTS = {
  adminInitConfig: { name: 'adminInitConfig', kind: 'write', parse: parseInit, core: initCore,
    audit: audit(({ value }) => ({ fields: ADMIN_SECTIONS.flatMap((s) => fieldNames(s, value[s])) })) },
  adminSetConfigSection: { name: 'adminSetConfigSection', kind: 'write', parse: parseSection, core: sectionCore,
    audit: audit(({ section, value, expectedRev }) => ({ fields: fieldNames(section, value), expected_rev: expectedRev })) },
  adminPublishConfig: { name: 'adminPublishConfig', kind: 'write', parse: parsePublish, core: publishCore,
    audit: { ...audit(({ expectedRev }) => ({ expected_rev: expectedRev })), projection: ({ rid, expectedRev }) => ({ rid, rev: expectedRev }) } },
};

module.exports = { ENDPOINTS, ADMIN_SECTIONS };
