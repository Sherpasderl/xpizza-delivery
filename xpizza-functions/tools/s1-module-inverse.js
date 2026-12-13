'use strict';
// S-1 admission (PLAN-capp-S1-admission r4, capp) — the test-only INVERSE of the slice's same-line edits to files older layers pin
// byte-for-byte: index.js (GENERATED from `git diff -U0 e6ba1065e -- index.js`, zero context) and payments/sdk/cards.js (memberToken,
// and its own export line — the exports line older layers pin is left byte-identical). Every hunk is unique on disk; applying every
// hunk returns each file to e6ba1065e byte-for-byte (payments/sdk/s1-admission.test.js S1-PEEL pins both). Consumers:
//   - index.js: the own pins of the per-site layers that landed before it (entry-mode-wiring, psweep-wiring, bdisc-wiring,
//     p2aiso-wiring, delivery-pin-decision) peel this NEWEST layer first; every older pin sees index.js without it through
//     tools/post-asm11-layers (the s1-admission INNER swaps).
//   - cards.js: no INNER swap covers it; privacy-wiring.guard peels it AFTER the privacy layer (privacy stays innermost on the raw
//     read), through unapplyS1NonInner (NON_INNER_FILES only, so index.js keeps its one peel path).
const BASE = '98915908e';   // asm18 (2e, the asm17 g6-s1 precedent): re-based from e6ba1065e to the assembly tip before S-1 merged (asm17 + 3a + 5f landed first, also in index.js); the hunks are unchanged
const HUNKS = Object.freeze([
 {
  "file": "index.js",
  "now": "\n          return require('./member-auth').cappEligibleUid(getDatabase(), entryMode.mode, dec);   // S-1: THE eligibility step (S-3: app orders only, the RESOLVED mode)\n",
  "was": "\n          if (dec && dec.customer === true && dec.uid) {\n            const tomb = await require('./lib/rtdb-gate').gatedGet(getDatabase().ref('deleted_uids/' + dec.uid));\n            return require('./member-auth').cappMemberUid(getDatabase(), entryMode.mode, attributionUid(dec, tomb.exists()));   // S-3: app orders only (the RESOLVED mode)\n          }\n          return null;\n"
 },
 {
  "file": "index.js",
  "now": "\n      || (await SDKI.admit(sdkDeps, { restaurantId, scheduledFor: Number.isFinite(sf) ? sf : null, uid: customer_uid }));   // S-1: the SAME eligible identity\n",
  "was": "\n      || (await SDKI.admit(sdkDeps, { restaurantId, scheduledFor: Number.isFinite(sf) ? sf : null }));\n"
 },
 {
  "file": "payments/sdk/cards.js",
  "now": "\n// the caller's verified Bearer token, DECODED (S-1: the status read feeds it to member-auth.cappEligibleUid), or null\nasync function memberToken(deps, headers = {}) {\n  const a = headers.authorization;\n  if (typeof a !== 'string' || !/^Bearer\\s+\\S+$/.test(a)) return null;\n  try { const d = await deps.verifyIdToken(a.replace(/^Bearer\\s+/, '')); return d && typeof d.uid === 'string' ? d : null; } catch (_) { return null; }\n}\nasync function memberUid(deps, headers = {}) { const d = await memberToken(deps, headers); return d ? d.uid : null; }   // one source\n",
  "was": "\nasync function memberUid(deps, headers = {}) {\n  const a = headers.authorization;\n  if (typeof a !== 'string' || !/^Bearer\\s+\\S+$/.test(a)) return null;\n  try { const d = await deps.verifyIdToken(a.replace(/^Bearer\\s+/, '')); return d && typeof d.uid === 'string' ? d.uid : null; } catch (_) { return null; }\n}\n"
 },
 {
  "file": "payments/sdk/cards.js",
  "now": "\nmodule.exports.memberToken = memberToken;   // S-1: its own line, so the exports line older layers pin stays byte-identical\n",
  "was": "\n"
 }
]);
const FILES = Object.freeze([...new Set(HUNKS.map((h) => h.file))]);
function unapplyS1Admission(file, src) {
  src = require('./b5-module-inverse').peelB5(file, src);   // B5: the newest layer, peeled FIRST; safe to call again further out (tools/b5-module-inverse.js)
  if (!FILES.includes(file)) return src;
  let out = src;
  for (const h of HUNKS) {
    if (h.file !== file) continue;
    const n = out.split(h.now).length - 1;
    if (n !== 1) throw new Error(`s1-module-inverse: ${file}: a hunk occurs ${n} times (expected exactly 1)`);
    out = out.replace(h.now, () => h.was);
  }
  return out;
}
const NON_INNER_FILES = Object.freeze(['payments/sdk/cards.js']);
const unapplyS1NonInner = (file, src) => (NON_INNER_FILES.includes(file) ? unapplyS1Admission(file, src) : src);
module.exports = { BASE, HUNKS, FILES, NON_INNER_FILES, unapplyS1Admission, unapplyS1NonInner };
