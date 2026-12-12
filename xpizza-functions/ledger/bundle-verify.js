'use strict';
// PAYOUTS S8b (PLAN-payouts-s8b r5 §5.2, Codex #612-5) — THE verified-bundle path, ONE module shared by the Pagos reads
// (payouts/pagos-core.js) and the fiscal worker (payouts/fiscal-worker.js); it was S11's pagos-core.verifiedBundle (moved, not copied).
//   1. chain-selected: the caller passes the chain entry of (payee, W); its build_id names the ONLY bundle that may be read
//   2. the root digest is RECOMPUTED over the stored form (seal-core.rootDigestOf) and must equal bundle.digest AND the chain's digest
//   3. the fiscal manifest is decided by its persisted discriminator (v / complete), never by the presence of factura / ncs
//   4. a frozen document re-derives its doc_key and input_digest, and its payee / week / type / NC original belong to THIS bundle
// Pure except `readVerified` (one read of the chain-selected bundle). Codes only, never values.
const SC = require('./seal-core');

const ROOT = 'ledger/payout';
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const DOC_TYPES = new Set(['factura', 'nc']);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();

// steps 1–2 ⇒ { ok: true, bundle } | { ok: false, code: 'not_found' | 'bundle_mismatch' }
async function readVerified(db, payee, week, entry) {
  if (!isObj(entry) || typeof entry.build_id !== 'string' || !ID_RE.test(entry.build_id)) return { ok: false, code: 'not_found' };
  const b = await val(db, `${ROOT}/bundle/${payee}/${week}/${entry.build_id}`);
  if (!isObj(b) || typeof b.digest !== 'string' || b.digest !== entry.digest || SC.rootDigestOf(b) !== b.digest) return { ok: false, code: 'bundle_mismatch' };
  return { ok: true, bundle: b };
}

// every rid the bundle attributes money (or a stated order) to — S11's bundle_rid_unknown check
function attributedRids(b) {
  const st = isObj(b.statement) ? b.statement : {};
  return [...Object.keys(isObj(st.branches) ? st.branches : {}),
    ...Object.values(isObj(b.applications) ? b.applications : {}).map((a) => a && a.rid).filter((r) => r !== undefined),
    ...Object.values(isObj(b.orders) ? b.orders : {}).map((o) => o && o.attribution && o.attribution.rid)];
}

// step 3 ⇒ null (a pre-S8b bundle: no manifest) | { factura: doc | null, ncs: [doc] } (NCs by original week, newest first, then key) |
// 'bad' (an unknown version or an incomplete manifest: fail closed)
function documentsOf(b) {
  if (!isObj(b) || b.manifest === undefined) return null;
  const m = b.manifest;
  if (!isObj(m) || !SC.manifestVersionOk(m.v) || m.complete !== true) return 'bad';   // v1, or v2 (an Anuncio section: anuncio-ledger r5 §6)
  const ncs = Object.values(isObj(m.ncs) ? m.ncs : {});
  ncs.sort((x, y) => {
    const a = isObj(x) && typeof x.original_week === 'string' ? x.original_week : ''; const c = isObj(y) && typeof y.original_week === 'string' ? y.original_week : '';
    if (a !== c) return a < c ? 1 : -1;
    return String(x && x.doc_key) < String(y && y.doc_key) ? -1 : 1;
  });
  return { factura: isObj(m.factura) ? m.factura : null, ncs };
}

// step 4 ⇒ null | the first problem code. The doc is read back in its STORED form (nulls dropped); its digest was taken over that form.
function docProblem(doc, payee, week) {
  if (!isObj(doc)) return 'doc';
  if (!DOC_TYPES.has(doc.doc_type)) return 'doc_type';
  if (doc.payee_id !== payee || !isObj(doc.period) || doc.period.week !== week) return 'membership';
  const nc = doc.doc_type === 'nc';
  if (nc) {
    if (typeof doc.original_week !== 'string' || !(doc.original_week <= week) || typeof doc.original_input_digest !== 'string' || !HEX64.test(doc.original_input_digest)) return 'original';
    if (doc.original !== SC.docKeyOf('factura', payee, doc.original_week)) return 'original';
  } else if (doc.original !== undefined && doc.original !== null) return 'original';
  if (doc.doc_key !== SC.docKeyOf(doc.doc_type, payee, week, nc ? doc.original : undefined)) return 'doc_key';
  if (typeof doc.input_digest !== 'string' || doc.input_digest !== SC.docDigestOf(doc)) return 'input_digest';
  return null;
}

module.exports = { ROOT, ID_RE, readVerified, attributedRids, documentsOf, docProblem };
