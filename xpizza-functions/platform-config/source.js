'use strict';
// CONVERGENCE §1 — the PORTAL SOURCE STORE for platform config: Firestore restaurants/{rid}/meta/platform_source
//   { schema_version, version, fields, updated_at, updated_by, updated_by_name }   (server-only: firestore.rules meta/* is default-deny)
//   updated_by_name (G6 S2): the saving Sherpa admin's DISPLAY NAME, or null — stamped with the save, in its transaction. A name only.
// writePlatformSource is the ONE shared source writer — whichever authoring surface owner Q1 picks (a Sherpa-admin portal area or an
// owner-run tool) calls it. A compare-and-set on `version` (create ⇔ expectedVersion null), every field validated BEFORE the write,
// version + 1 per accepted write (the projection's monotonic source_version). readPlatformSource validates on the way out too.
const S = require('./schema');
const RID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;   // platform-manifest RID_RE
const sourceRef = (fs, rid) => {
  if (typeof rid !== 'string' || !RID_RE.test(rid)) throw new Error('platform_source: bad restaurant id');
  return fs.collection('restaurants').doc(rid).collection('meta').doc('platform_source');
};

// The AUDIT companion (G6 S2, admin/audit.js): a Sherpa-admin write passes `audit: { ref }`, a Firestore document of its own. In
// the SAME transaction as the source write that document becomes the commit proof { state: 'proof', prior_rev, new_rev }; if the
// audit sweep has already voided the attempt ({ state: 'void' }) the write is refused `audit_voided` and nothing is written. A
// caller that passes no `audit` (the owner CLI) runs exactly the transaction it ran before.
const conflict = (code, msg) => { const e = new Error(msg || code); e.code = code; return e; };
async function auditGate(tx, audit) {
  if (!audit) return;
  const p = await tx.get(audit.ref);
  if (!p.exists) return;
  const d = p.data();
  // a VOID: the sweep closed this attempt as not committed — refuse. Anything else under this key (a proof: the key already
  // committed once) is not a refusal the caller may report: it throws un-coded, and the sweep settles the attempt from the proof.
  throw d && d.state === 'void' ? conflict('audit_voided') : new Error('platform_source: audit key already used');
}
const auditProof = (tx, audit, prior, next) => { if (audit) tx.set(audit.ref, { state: 'proof', prior_rev: prior, new_rev: next }); };

const nameOf = (n) => (typeof n === 'string' && n ? n : null);
async function writePlatformSource(fs, rid, fields, { expectedVersion, by, byName, now = Date.now(), audit } = {}) {
  const clean = S.validateFields(fields);                       // throws platform_config_invalid — nothing written
  if (typeof by !== 'string' || !by) throw new Error('platform_source: author required');
  const ref = sourceRef(fs, rid);
  return fs.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    await auditGate(tx, audit);
    const cur = snap.exists ? snap.data() : null;
    const curV = cur && Number.isSafeInteger(cur.version) ? cur.version : null;
    if ((expectedVersion ?? null) !== curV) { const e = new Error(`platform_source_conflict: expected ${expectedVersion ?? null}, found ${curV}`); e.code = 'platform_source_conflict'; throw e; }
    const next = { schema_version: S.SCHEMA_VERSION, version: (curV || 0) + 1, fields: clean, updated_at: now, updated_by: by, updated_by_name: nameOf(byName) };
    tx.set(ref, next);
    auditProof(tx, audit, curV, next.version);
    return { version: next.version };
  });
}

// G6 S2 D-11 — replace ONE section of an EXISTING source. ONE transaction: read the document, swap only that section, re-validate
// the WHOLE document with the schema, write with the version compare-and-set. The sibling sections are written back exactly as
// read. No source ⇒ `platform_source_missing` (the admin initialises first); a moved version ⇒ `platform_source_conflict`; an
// invalid value or a stored document that no longer validates ⇒ `platform_config_invalid` — nothing written in any of them.
async function mergePlatformSection(fs, rid, section, value, { expectedVersion, by, byName, now = Date.now(), audit } = {}) {
  if (!S.SECTIONS.includes(section)) throw conflict('platform_config_invalid', 'platform_config_invalid: section');
  if (typeof by !== 'string' || !by) throw new Error('platform_source: author required');
  const ref = sourceRef(fs, rid);
  return fs.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    await auditGate(tx, audit);
    if (!snap.exists) throw conflict('platform_source_missing');
    const cur = snap.data();
    if (!cur || cur.schema_version !== S.SCHEMA_VERSION || !Number.isSafeInteger(cur.version) || cur.version < 1) throw conflict('platform_config_invalid', 'platform_source_invalid');
    if (expectedVersion !== cur.version) throw conflict('platform_source_conflict', `platform_source_conflict: expected ${expectedVersion ?? null}, found ${cur.version}`);
    const clean = S.validateFields({ ...cur.fields, [section]: value });   // throws platform_config_invalid: <path>
    const next = { schema_version: S.SCHEMA_VERSION, version: cur.version + 1, fields: clean, updated_at: now, updated_by: by, updated_by_name: nameOf(byName) };
    tx.set(ref, next);
    auditProof(tx, audit, cur.version, next.version);
    return { version: next.version };
  });
}

// → { rid, version, fields, saved_at, saved_by } | null (absent). saved_at / saved_by = the stamp of the save that wrote this version.
// A present-but-invalid source THROWS (fail-closed).
async function readPlatformSource(fs, rid) {
  const snap = await sourceRef(fs, rid).get();
  if (!snap.exists) return null;
  const d = snap.data();
  if (!d || d.schema_version !== S.SCHEMA_VERSION || !Number.isSafeInteger(d.version) || d.version < 1) { const e = new Error('platform_source_invalid'); e.code = 'platform_config_invalid'; throw e; }
  return { rid, version: d.version, fields: S.validateFields(d.fields), saved_at: Number.isFinite(d.updated_at) ? d.updated_at : null, saved_by: nameOf(d.updated_by_name) };
}

module.exports = { writePlatformSource, mergePlatformSection, readPlatformSource, sourceRef, RID_RE };
