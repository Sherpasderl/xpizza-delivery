'use strict';
// PAYOUTS S2 (PLAN-payouts-golive r2 §1.2, r4 §3.2 recipient snapshot; BUILD-ORDER S2) — the PAYEE RECORD, PURE: the legal entity paid
// per week. `ledger_settings/payees/records/{payee}/revs/{key}` = { razon_social, rtn, address, billing_email, bank, recorded_at, actor }:
// APPEND-ONLY revisions — a correction is a NEW revision and never changes a frozen input (a seal / an issued factura snapshots the
// revision it used, payee_rev). KEYS are `r` + 6 digits (r000001, …), never bare integers (RTDB serves integer keys as an ARRAY —
// Codex #452 #1). Written ONLY by the owner CLI; server-only (no rule grants a client). The bank account is stored whole (the transfer
// needs it) and MASKED on every read that leaves the server (S11 uses `masked`). Refusals are value-free CODES (Codex #452 #8).
const NODE = 'ledger_settings/payees/records';
const KEY_RE = /^r\d{6}$/;
const RTN_RE = /^\d{14}$/;                        // Honduras RTN: 14 digits
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,24}$/;
const ACCOUNT_RE = /^\d{6,20}$/;
const ACCOUNT_TYPES = new Set(['ahorro', 'cheques']);
const FIELDS = ['razon_social', 'rtn', 'address', 'billing_email', 'bank'];
const BANK_FIELDS = ['bank_name', 'account_type', 'account_number', 'holder'];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => typeof v === 'string';
const text = (v, max) => str(v) && v.trim() === v && v.length >= 1 && v.length <= max;
const keyOf = (i) => `r${String(i).padStart(6, '0')}`;

// the record's fields (no recorded_at / actor) ⇒ the first problem CODE, or null. Identifiers must be STRINGS (Codex #452 #7).
function invalidRecord(r) {
  if (!isObj(r)) return 'not_an_object';
  if (Object.keys(r).some((k) => !FIELDS.includes(k)) || FIELDS.some((k) => !(k in r))) return 'fields';
  if (!text(r.razon_social, 120)) return 'razon_social';
  if (!str(r.rtn) || !RTN_RE.test(r.rtn)) return 'rtn';
  if (!text(r.address, 200)) return 'address';
  if (!str(r.billing_email) || !EMAIL_RE.test(r.billing_email)) return 'billing_email';
  const b = r.bank;
  if (!isObj(b) || Object.keys(b).some((k) => !BANK_FIELDS.includes(k)) || BANK_FIELDS.some((k) => !(k in b))) return 'bank_fields';
  if (!text(b.bank_name, 60) || !ACCOUNT_TYPES.has(b.account_type) || !str(b.account_number) || !ACCOUNT_RE.test(b.account_number) || !text(b.holder, 120)) return 'bank';
  return null;
}
const pick = (v) => ({ ...Object.fromEntries(FIELDS.filter((k) => k !== 'bank').map((k) => [k, v[k]])), bank: Object.fromEntries(BANK_FIELDS.map((k) => [k, v.bank && v.bank[k]])) });
const revsOf = (revs) => Object.entries(isObj(revs) ? revs : {}).filter(([k, v]) => KEY_RE.test(k) && isObj(v) && !invalidRecord(pick(v))).map(([k, v]) => ({ key: k, ...v })).sort((a, b) => (a.key < b.key ? -1 : 1));
const currentRev = (revs) => { const all = revsOf(revs); return all.length ? all[all.length - 1] : null; };
// S8b (r5 §1.3): the fiscal RECIPIENT of a seal attempt — the newest valid revision recorded strictly BEFORE the attempt's sealed_at (the
// payee map's own `before` rule), whitelisted to the fiscal fields + its revision key. Never billing_email, never the bank. null ⇒ none.
const recipientAt = (revs, cut) => {
  const all = revsOf(revs).filter((r) => Number.isSafeInteger(r.recorded_at) && Number.isSafeInteger(cut) && r.recorded_at < cut);
  const r = all.length ? all[all.length - 1] : null;
  return r ? { rev: r.key, razon_social: r.razon_social, rtn: r.rtn, address: r.address } : null;
};
const nextKey = (revs) => keyOf(Object.keys(isObj(revs) ? revs : {}).filter((k) => KEY_RE.test(k)).reduce((m, k) => Math.max(m, Number(k.slice(1))), 0) + 1);
// what may leave the server: the account masked to its last 4 (S11's reads use this ONE function)
const masked = (rec) => (rec ? { ...pick(rec), bank: { bank_name: rec.bank.bank_name, account_type: rec.bank.account_type, account_last4: rec.bank.account_number.slice(-4), holder: rec.bank.holder } } : null);

// plan ONE revision ⇒ { key, refusals: [code] }: valid, and a real change from the current revision
function planRev(revs, record) {
  const why = invalidRecord(record);
  if (why) return { key: null, refusals: [why] };
  const cur = currentRev(revs);
  // owner 12-08: the RTN IS the company — a different RTN is a different company, onboarded as a new payee (razón social, address, billing
  // email and bank stay editable, by this owner CLI only)
  if (cur && cur.rtn !== record.rtn) return { key: null, refusals: ['rtn_change_onboard_as_new'] };
  if (cur && JSON.stringify(pick(cur)) === JSON.stringify(pick(record))) return { key: null, refusals: ['no_change'] };
  return { key: nextKey(revs), refusals: [] };
}

module.exports = { NODE, KEY_RE, RTN_RE, ACCOUNT_TYPES, FIELDS, BANK_FIELDS, keyOf, invalidRecord, revsOf, currentRev, nextKey, masked, planRev, recipientAt };
