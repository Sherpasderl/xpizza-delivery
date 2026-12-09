'use strict';
// PAYOUTS S8b (PLAN-payouts-s8b r5 §6.1, Codex #612-6 / #613-1 / #613-4 / #613-5) — THE fail-closed binding verifier, shared by getStatement
// and getFiscalDoc. A frozen document is shown ISSUED only when its binding matches it exactly (type, input_digest, a renderer version, an
// integer number; an NC's binding names its own original) AND the binding's IMMUTABLE version (types/{doc_type}/versions/{cv}) exists; an
// NC additionally needs its ORIGINAL's binding to be a factura with the input_digest frozen in the NC. Anything else — no binding, a held
// doc, the issuer's own `conflict` shape — is `pending`, with nothing shown as issued. The CAI details come ONLY through the binding's cv,
// formatted by the issuer's own formatNumber(VERSION, n). Versions are cached per request by (doc_type, cv).
const ISS = require('./sherpa-issuer');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const int = (x) => Number.isSafeInteger(x);
const PENDING = Object.freeze({ status: 'pending', number: null, issued_at: null, cai: null, range: null, fecha_limite: null, issuer: null, original: null });

function matches(doc, binding) {
  if (!isObj(doc) || !isObj(binding)) return false;
  if (binding.doc_type !== doc.doc_type || binding.input_digest !== doc.input_digest || typeof binding.renderer_v !== 'string' || !int(binding.number) || typeof binding.cv !== 'string') return false;
  if (doc.doc_type === 'nc') return isObj(binding.original) && binding.original.doc_key === doc.original && typeof binding.original.cv === 'string' && int(binding.original.number);
  return binding.original === undefined;
}
const versionOk = (v) => isObj(v) && typeof v.prefix === 'string' && typeof v.cai === 'string' && int(v.range_start) && int(v.range_end) && typeof v.fecha_limite === 'string';
const issuerOf = (v) => (isObj(v.issuer) ? { razon_social: v.issuer.razon_social, rtn: v.issuer.rtn, address: v.issuer.address } : null);

// a per-request reader: bindings by doc_key, versions by (doc_type, cv) — each read at most once per request
function reader(db) {
  const val = async (p) => (await db.ref(p).once('value')).val();
  const bindings = new Map(); const versions = new Map();
  const binding = (key) => { if (!bindings.has(key)) bindings.set(key, val(`${ISS.NODE}/bound/${key}`)); return bindings.get(key); };
  const version = (type, cv) => { const k = `${type}|${cv}`; if (!versions.has(k)) versions.set(k, val(`${ISS.NODE}/types/${type}/versions/${cv}`)); return versions.get(k); };
  return { binding, version };
}

// an NC's ORIGINAL factura, verified IN FULL (r5 §5.2 step 7 / §6.1; Codex #621-5): its binding is a factura binding of the NC's
// frozen original_input_digest with an integer number, and its IMMUTABLE version (types/factura/versions/{cv}) exists. THE one check, shared
// by the read side (viewOf) and the issuer side (the worker's step 7) — never a second copy. ⇒ { binding, version } | null
async function originalBound(rd, nc) {
  if (!isObj(nc) || nc.doc_type !== 'nc' || typeof nc.original !== 'string') return null;
  const ob = await rd.binding(nc.original);
  if (!isObj(ob) || ob.doc_type !== 'factura' || ob.input_digest !== nc.original_input_digest || ob.original !== undefined || typeof ob.renderer_v !== 'string' || !int(ob.number) || typeof ob.cv !== 'string') return null;
  const ov = await rd.version('factura', ob.cv);
  return versionOk(ov) ? { binding: ob, version: ov } : null;
}

// an NC's ORIGINAL factura's formatted number, by the original's state ONLY (originalBound) — the NC's own state is not consulted
// (portal U1 «Corrige la factura {número}», advisor 12-08). null on a non-NC and while the original is pending or unverified.
async function originalNumberOf(rd, doc) {
  const o = await originalBound(rd, doc);
  return o ? ISS.formatNumber(o.version, o.binding.number) : null;
}

// ONE document ⇒ its fiscal view: PENDING, or { status: 'issued', number, issued_at, cai, range, fecha_limite, issuer, original }
async function viewOf(rd, doc) {
  if (!isObj(doc) || doc.hold !== undefined) return PENDING;
  const b = await rd.binding(doc.doc_key);
  if (!matches(doc, b)) return PENDING;
  const v = await rd.version(doc.doc_type, b.cv);
  if (!versionOk(v)) return PENDING;
  let original = null;
  if (doc.doc_type === 'nc') {
    const o = await originalBound(rd, doc);
    if (!o || o.binding.cv !== b.original.cv || o.binding.number !== b.original.number) return PENDING;   // the NC's binding names THIS original
    original = { doc_ref: doc.original, number: ISS.formatNumber(o.version, o.binding.number) };
  }
  return { status: 'issued', number: ISS.formatNumber(v, b.number), issued_at: int(b.issued_at) ? b.issued_at : null, cai: v.cai,
    range: { from: ISS.formatNumber(v, v.range_start), to: ISS.formatNumber(v, v.range_end) }, fecha_limite: v.fecha_limite, issuer: issuerOf(v), original };
}

module.exports = { PENDING, matches, reader, originalBound, originalNumberOf, viewOf };
