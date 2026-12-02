// slice3-freeze.guard.test.js — FREEZE-BY-CONSTRUCTION guard for the driver visual-refresh slice 3.
// Run: `node slice3-freeze.guard.test.js`  (ESM, no framework — repo idiom; mirrors slice2-freeze.guard).
//
// Slice 3 is a pure, bounded delta over the slice-2 LANDED tip (07e5ab38, where slice2-freeze is green). Like
// slice 2, it verifies by RESTORATION: strip each SLICE3:* region and, for the REPLACE regions, splice the EXACT
// pinned baseline statement back in; the result — plus every other file frozen to 07e5ab38 — must equal 07e5ab38
// byte-for-byte. Slice 3 is IN PROGRESS, so the region set is a WHITELIST: any SUBSET of the named regions may be
// present (none at the guard commit), but NOTHING outside the named set, and nothing nested in / overlapping a
// SLICE2 region. The region contract lives in slice3-regions.js, shared with slice2-freeze's coexistence splice.
//
//   1. FROZEN FILES — every path tracked at 07e5ab38 under xpizza-driver/ is byte-identical on disk now, EXCEPT
//      index.html (region-only, below), the slice-3-editable builder/test set, and this guard commit's coexistence
//      edit to slice2-freeze.guard.test.js.
//   2. index.html REGION-ONLY — strip the PRESENT SLICE3 regions + restore the pinned spans for the REPLACE
//      regions → recover 07e5ab38 BYTE-FOR-BYTE. Proves every slice-3 index.html change is inside a SLICE3 region.
//   3. MARKERS WELL-FORMED — only names from the whitelist, each a paired START+END, ordered, non-nested,
//      non-duplicated; AND no SLICE3 marker falls inside (nests in / overlaps) any SLICE2 region or replace-span.
//   4. FILE-LEVEL — only the allowed MODIFY set changed; only the slice-3 allowlist added; nothing deleted/renamed.
//   5. REPLACE-SPAN SAFETY — each SLICE3 replace span is byte-identical in BOTH e2266b24 AND 07e5ab38 (so a single
//      shared restore list recovers EITHER baseline — this is what lets slice2-freeze reuse it; proven, not stated).
//   6. NEGATIVE PROOFS — an unnamed/extra region, a SLICE3 region nested in a SLICE2 region, and an out-of-region
//      mutation each turn the recovery/markers checks RED (shown by in-test injection, since no real violation exists).
//
// Mutating ANY byte outside a SLICE3 region — a frozen file, or index.html outside the regions — turns this RED.
//
// ACCEPTED RESIDUAL (Codex r2): this guard cannot independently protect its OWN bytes — it is an allowed ADD and is
// self-editable, the same standalone posture slice2-freeze had. External review — the HIGH-effort Codex gate on
// every change to this file — is the protector. (slice2-freeze additionally gains this guard's independent sha pin.)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

const __dir = dirname(fileURLToPath(import.meta.url));
const PFX = 'xpizza-driver/';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// INDEPENDENT contract pins (Codex r1 P1): the contract is pinned HERE as hardcoded constants — NOT trusted from the
// module. It is loaded as NON-EXECUTABLE DATA (slice3-regions.json), sha-verified BEFORE parse, never imported, so a
// `process.exit(0)` appended to it cannot short-circuit this guard (Codex r2 P1). A tampered contract (widened/
// dropped restore, added/removed/shrunk region, changed kind) is caught even though the file is editable.
const SLICE3_PINS = {
  names: ['PRESENTATION-3', 'IMPORT-3', 'LOGIC-3', 'IDLE-3', 'OFFLINE-INIT-3', 'OFFLINE-TEARDOWN-3', 'GPSOFF-RESUME-3', 'GPSOFF-DENIED-3', 'OFFLINE-START-GEN-3', 'RENDER-OFFLINE-3', 'RENDER-BOARD-3', 'HELP-HANDLER', 'CUADRE-CSS', 'CUADRE-DOM', 'CUADRE-RENDER', 'CUADRE-SUBMIT', 'CHIME-FRESH', 'OFFER-TAKEOVER', 'PRESENTATION-INICIO', 'INICIO-LOGIN', 'INICIO-ESPERANDO', 'INICIO-CHECKLIST-FLAG', 'INICIO-POSTACT-ROUTE', 'INICIO-PERFIL', 'INICIO-CHECKLIST', 'INICIO-PRACTICA', 'INICIO-DEMO', 'INICIO-DEMO-TEARDOWN', 'TABBAR-SHOW', 'TABBAR-BOARD', 'DISP-HEADER', 'RETURN-TARGET-CAPTURE', 'SOLO-CANCEL', 'ARRIVAL-ACTION', 'PAUSE-BOARD', 'PRESENTATION-REVERIFY', 'CUENTA-CARD', 'INICIO-DESACTIVADA', 'MONEY-VUELTO', 'MONEY-TERMINAR', 'MONEY-CERRADO', 'MONEY-FINALIZE-RET', 'MONEY-RATE', 'MONEY-RATE-SUB', 'PAYRATE-SCRIPT', 'GANANCIAS-CSS', 'GANANCIAS-DOM', 'GANANCIAS-SHOW', 'GANANCIAS-REFRESH', 'GANANCIAS-STAY', 'ENDSHIFT-REENTRY-GUARD', 'ACCEPT-INC-LABEL', 'SLIDE-COMMIT-CALL', 'TAP-NUDGE', 'SLIDE-A11Y', 'NUDGE-BANNER-CSS', 'NOTIF-TITLE', 'NOTIF-BTN', 'V6V7-IMPORT-CASH', 'V6V7-IMPORT-ONB', 'V6V7-STATE', 'V7-CONSENT-SCREEN', 'V6V7-AUTH-RESET', 'V7-SHIFT-BACKSTOP', 'V7-CONSENT-GATE', 'V6-MONEY-PINGATE', 'V6-PIN-DENIAL'],
  kinds: ['insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'replace', 'replace', 'replace', 'replace', 'replace', 'replace', 'replace', 'insert', 'replace', 'replace', 'insert', 'replace', 'replace', 'replace', 'replace', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'replace', 'replace', 'replace', 'insert', 'replace', 'insert', 'replace', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'replace', 'replace', 'replace', 'replace', 'replace', 'insert', 'replace', 'replace', 'replace', 'replace', 'insert', 'insert', 'insert', 'insert', 'insert', 'insert', 'replace'],
  restoreSha: {
    'MONEY-RATE-SUB': 'bfcbeacaa4e570679a4e0adfb7657042c6eeb08cb514359942411c9ab00a17b7',
    'MONEY-FINALIZE-RET': '33ab550ff1959a13738616ffca3ba50824b94b949a1179b1978e8e89124ed333',
    'MONEY-TERMINAR': 'c975577a9b0eeb3129eaaa6724570f9dd8500f86def9b9769880b26460ed5502',
    'MONEY-VUELTO': '11452ea4099ddd8e07ebd85c0603ce25e036f067860dbe756755acac33c94acd',
    'INICIO-DESACTIVADA': '9d4c041325a3511f3d7e88e158cacabe9d14b0c88582f198e7101d3eaacb9353',
    'HELP-HANDLER': 'e823efd01be83461f6b7b900e8e60a9065d9c44bfedb1b32c2624f1d6c00206f',
    'CUADRE-CSS': '41327b6fa5e535b774d323c235e755019b6020516a10ac20340b004667f8a4ec',
    'CUADRE-DOM': 'ec70f01fe5711aacff4fc4e88ff0fd873bf715abf8ba178d30092c7ec34c2dab',
    'CUADRE-RENDER': 'a285b81838c946e23f46a401786b07a62976ca93f25c3d8152640404021eeaaa',
    'CUADRE-SUBMIT': '06a225a4158eae7c797d0775fec2def67fb01283467b3c6352cff7dc55e8466b',
    'CHIME-FRESH': 'e86e31b5350d14f892d99d38e7bf84fcf2358c262d03d9354bf663864e0de4c9',
    'OFFER-TAKEOVER': '88bdef966a96defc21a3b6bc407f595201c0808456016662832f6ae14c60a855',
    'INICIO-LOGIN': 'c88bdf37eb700d815067bda2ed13a24478b983b0ead7321713095d18c402fc32',
    'INICIO-ESPERANDO': '582717c999424ab08ce8bb1bdeb34fb2378b3563f6c66ca5957c91b695bfa06f',
    'INICIO-POSTACT-ROUTE': '6b94288ed1e68f936c327b57c45ec3d738fc79d791b23bd6707ccfb90ab6d26e',
    'INICIO-PERFIL': 'e3cc6d98b928d95cb49c8b9016ca142730759778e6d6862eb75d68665ff8ca80',
    'INICIO-CHECKLIST': 'f270a45d4f0bc010c18de365e97fd1427138962b2b8d2abbdc07270db8cc4d74',
    'INICIO-PRACTICA': 'dc6e3b5213046e049f1ba47cd428392caca2cfcb84c7ffea4744c83f312e1e13',
    'ENDSHIFT-REENTRY-GUARD': '3190cd7069f375499b541a08144266b4aa4f2a02eca1fde85dfd66d92043f0bf',
    'ACCEPT-INC-LABEL': 'acb7b52cc61296c0ffb107274a8ad67dbf443cce058fabffbf1a37516b756e36',
    'TAP-NUDGE': 'fe667aeedb0196d1e6a289c66a42861f163c1f4d478a02a6eb28469e2f7d690e',
    'SLIDE-COMMIT-CALL': '100672ea2e119f6217a6137028c3fc64563f80e9b8a7c4fe1ee206604ccb2f62',
    'SLIDE-A11Y': '10c8cc65d399c5f104303393ea4c3d7718146dc2bf2ccf97cae88bceb144dc76',
    'NOTIF-TITLE': 'd97bc59d42d169fcbead3466f4da568a8cf3ef715230ceb11702065b3d60b9f7',
    'NOTIF-BTN': 'b073b6f9efa43c3f78955eacb9abe50d662c8c1034f14a27e4246265b21a7983',
    'V6V7-IMPORT-CASH': 'd5e770637a3ddc0ebe409ab680c6541052a13e8ba45775b2a03c68fe79abce05',
    'V6V7-IMPORT-ONB': 'dfc4cfdef1633453c654295f3faff4585e332e6081cf907e6fb04a61f24e2f34',
    'V6-PIN-DENIAL': 'ed94d4c2794a0d0e8640e812a2b5593cb08d132b25ee24af1bb3fe33d579c528',
  },
  fileSha: '0b021278c8b16fc381f67b6e32c59adf137e211cb075a5b8290f06287fcb08a0',
};
// SLICE3DEPS carve-outs (advisor 2026-10-26): a REGISTERED exception to the non-nesting rule — a tiny span that MAY
// live inside its declared SLICE2 parent, so slice 3 can edit slice-2-added host code (the fresh-offer deps object)
// without un-freezing the whole SLICE2 region. Each carve is pinned HERE (name / kind / exact parent / baseline sha),
// recovery splices it back to its 07e5ab38 bytes before the SLICE3 strip, and a probe proves an edit just OUTSIDE the
// carve (still inside the parent) still goes RED. An UNREGISTERED carve, or one in the wrong parent / partially
// overlapping / double-nested, FAILS (negative self-tests below).
const SLICE3_DEPS_PINS = {
  names: ['OFFER-RENDER', 'LLEGUE-MAP', 'LLEGUE-HEADER', 'LLEGUE-CARD', 'SOLO-PICKUP-HEADER', 'STACKED-DELIV-HEADER', 'COMBINED-PICKUP-HEADER', 'STACKED-DELIV-CARD', 'INTERLUDE-EARN', 'RESUMEN-EARN', 'ARRIVAL-PROBLEM-FLAGS', 'PICKUP-HINT'],
  kinds: ['slice3deps', 'slice3deps', 'slice3deps', 'slice3deps', 'slice3deps', 'slice3deps', 'slice3deps', 'slice3deps', 'slice3deps', 'slice3deps', 'slice3deps', 'slice3deps'],
  parents: ['SINGLE-ORDER-MOUNT', 'SINGLE-ORDER-MOUNT', 'SINGLE-ORDER-MOUNT', 'SINGLE-ORDER-MOUNT', 'SINGLE-ORDER-MOUNT', 'STACKED-BRANCH', 'STACKED-BRANCH', 'STACKED-BRANCH', 'IMPORT', 'IMPORT', 'IMPORT', 'STACKED-BRANCH'],
  restoreSha: {
    'OFFER-RENDER': 'f7bd685aa3efa75a6bd3df1757c120d16538876645961bfe5f68cf63170a9c3e',
    'LLEGUE-MAP': '4ce5b4226d369d69d82193fc06d09ab840cce26605c33cc2594c67693654c94f',
    'LLEGUE-HEADER': 'e7db20aa5da75a093f1d8ab99b74d8c0787cfee524c633fd6b170eec9cd5f07f',
    'LLEGUE-CARD': '872db1af8ca1fa97f5a945827fddb108abf19c094bd8c16b8d6a3dfcfa98802c',
    'SOLO-PICKUP-HEADER': 'dcdcac2ad39d573b2c94c2a61495a349b471b6a7d88137c3ea315ecf313a78f2',
    'STACKED-DELIV-HEADER': '6a21594a2304a33c5c80bb9ab59465827a02a535dab69ca14d8e8b31418ddc1a',
    'COMBINED-PICKUP-HEADER': '1deee0271711fa8d3f2c6cb2922479e99589b20a6c7fac57850169dd635476c5',
    'STACKED-DELIV-CARD': '3acff4eaa89e08e803c1623e9860a774ed2adf8e1c735b9c8118d65446863071',
    'INTERLUDE-EARN': 'e1e878a774a2e6704b5d79cbeceadeef34c9f422cc9eb041f58996e554cbd7fa',
    'RESUMEN-EARN': '90063cec79d75c03c96c8af28ab6f5fc19be406ee4e0ca0d90450d7f6f91c130',
    'ARRIVAL-PROBLEM-FLAGS': 'bf37e46c9dbc6e9b37a4aae788c276574c6e12a534e07f46353882e1357e2041',
    'PICKUP-HINT': '28e11bdea91649cd0a42ac534e29d7553eae918c1e18039cc06f58a1d39c4037',
  },
};
function loadContract() {   // bytes → sha pin FIRST → JSON.parse; no import/require of editable code (Codex r2 P1)
  const bytes = readFileSync(join(__dir, 'slice3-regions.json'));
  assert.equal(sha256(bytes), SLICE3_PINS.fileSha, 'slice3-regions.json byte-changed — the SLICE3 contract is frozen; re-gate at HIGH effort');
  const data = JSON.parse(bytes);
  assert.ok(data && Array.isArray(data.regions), 'slice3-regions.json has no regions array');
  assert.ok(Array.isArray(data.deps), 'slice3-regions.json has no deps array (SLICE3DEPS carve-outs)');
  return data;
}
const CONTRACT = loadContract();
const SLICE3_REGIONS = CONTRACT.regions;
const SLICE3_DEPS = CONTRACT.deps;
// The approved coexistence revision of slice2-freeze (Codex r1 P3): its WHOLE file is pinned, so unrelated slice2
// protections (e.g. the stacked-view.js purity check) cannot be silently removed under the coexistence exemption.
const SLICE2_GUARD = 'slice2-freeze.guard.test.js';
const SLICE2_GUARD_SHA = '7ab8f8fe3f6832dbdb709203dde4a3b48c979f1f2d84e763e9dd86901aaf9608';
const SLICE2_GUARD_CHECKS = 18;   // a removed check drops this count (Codex P3: removing the purity check ⇒ 16). Re-pinned 16→18: the #962+stacked-seq re-gate ADDED 2 exact-pin sensitivity cells, never removed one.

function assertContract(regions) {   // the names/kinds/restore-bytes half — reusable by the NEG cells on tampered inputs
  assert.deepEqual(regions.map((r) => r.name), SLICE3_PINS.names, 'SLICE3 region names/order tampered (added/removed/shrunk region?)');
  assert.deepEqual(regions.map((r) => r.kind), SLICE3_PINS.kinds, 'SLICE3 region kinds tampered');
  for (const r of regions) if (r.kind === 'replace') {
    assert.equal(sha256(r.restore.join('\n')), SLICE3_PINS.restoreSha[r.name],
      `SLICE3 ${r.name} restore bytes tampered (widened to swallow adjacent code, or shrunk?)`);
  }
}
function assertDepsContract(deps) {   // the SLICE3DEPS registry: names/kinds/parents/restore-bytes, independently pinned
  assert.deepEqual(deps.map((d) => d.name), SLICE3_DEPS_PINS.names, 'SLICE3DEPS carve names/order tampered (added/removed carve?)');
  assert.deepEqual(deps.map((d) => d.kind), SLICE3_DEPS_PINS.kinds, 'SLICE3DEPS carve kinds tampered');
  assert.deepEqual(deps.map((d) => d.parent), SLICE3_DEPS_PINS.parents, 'SLICE3DEPS carve parents tampered (re-pointed to another SLICE2 region?)');
  for (const d of deps) assert.equal(sha256(d.restore.join('\n')), SLICE3_DEPS_PINS.restoreSha[d.name],
    `SLICE3DEPS ${d.name} restore bytes tampered (widened/shrunk, or not the 07e5ab38 branch?)`);
}
function verifySlice3Contract() {
  assert.equal(sha256(readFileSync(join(__dir, 'slice3-regions.json'))), SLICE3_PINS.fileSha,
    'slice3-regions.json byte-changed — the SLICE3 contract is frozen; re-gate any change at HIGH effort');
  assertContract(SLICE3_REGIONS);
  assertDepsContract(SLICE3_DEPS);
}

// The slice-3 freeze point: the slice-2 LANDED tip where slice2-freeze is green (batch 2 + the whatsapp fixes).
const BASELINE = '07e5ab38';
// The slice-2 freeze point — used only to PROVE each SLICE3 replace span is identical in both baselines (check 5).
const SLICE2_BASELINE = 'e2266b24';

const ALLOWED_MODIFY = 'xpizza-driver/index.html';
// The builder/test files slice 3 extends in place (exactly these three — advisor-confirmed 2026-10-25).
const SLICE3_EDITABLE = new Set([
  'xpizza-driver/stacked-view.js',
  'xpizza-driver/stacked-view.test.js',
  'xpizza-driver/slice2-branch.test.js',
  // single-order-view.js is editable ONLY within the SLICE3:OFERTA-OFFER region (the awaiting_acceptance offer
  // branch, rebuilt to S.oferta). Everything else — svChip/svItems/svPay (money display) and the nav/cash helpers —
  // is pinned by the OFERTA-OFFER rest-hash check below; an edit anywhere else turns this guard RED.
  'xpizza-driver/single-order-view.js',
  'xpizza-driver/single-order-card.test.js',   // its OFFER cases updated for the S.oferta rebuild (other cases unchanged)
]);
// single-order-view.js: SLICE3 may change ONLY the OFERTA-OFFER region. This is the sha256 of the baseline file with
// the offer branch stripped (byte-identical in both baselines); the check strips the current region and must match.
const SOV = 'xpizza-driver/single-order-view.js';
const SOV_REST_SHA = 'bb7dedaf72355416049accae5d65e854e7089c53b844afb9b1052ca09aafbfa6';
function sovRest() {   // the current single-order-view.js with the SLICE3:OFERTA-OFFER region removed (markers + body)
  const lines = readFileSync(join(__dir, 'single-order-view.js'), 'utf8').split('\n');
  const marks = strictMarks(lines, 'SLICE3', ['OFERTA-OFFER']);   // validates the markers (shape + whitelist)
  assert.equal(marks.length, 2, 'single-order-view.js must have exactly the OFERTA-OFFER START + END markers');
  assert.deepEqual([marks[0].kind, marks[1].kind], ['START', 'END'], 'OFERTA-OFFER markers out of order');
  const [s, e] = [marks[0].i, marks[1].i];
  return [...lines.slice(0, s), ...lines.slice(e + 1)].join('\n');
}
// The ONE guard this slice-3 guard commit also edits: slice2-freeze's coexistence splice (see slice3-regions.js).
const SLICE3_COEXIST_MODIFY = new Set(['xpizza-driver/slice2-freeze.guard.test.js']);
// SLICE3 TEST exemption (advisor-approved 2026-10-26, on the slice2 SLICE2_TEST_MODIFY precedent for this same file):
// onboarding-host.test.js is the ONE frozen test slice 3 may rewrite — the Inicio-(b) flow reorder changes the
// onboarding behaviour it asserts (perfil «Pedir aprobación»→companionSubmit; the post-activation checklist's
// #co-ck-nav / #co-ck-perms / #co-ck-cash). It is byte-EXEMPT from the 07e5ab38 frozen-files check, but PINNED here
// to the reviewed revision so the exemption stays BOUNDED (any later edit re-opens this guard at HIGH effort). One
// file only; nothing else is exempted.
const SLICE3_TEST_MODIFY = new Set(['xpizza-driver/onboarding-host.test.js', 'xpizza-driver/slice1-font-resolution.test.js', 'xpizza-driver/onboarding-helpers.test.js']);
const SLICE3_TEST_MODIFY_SHA = { 'xpizza-driver/onboarding-host.test.js': 'a1a8122b4edeb3886d5c00b40cc6e1d90894d981886ddf29db8c103baa2e73d1', 'xpizza-driver/slice1-font-resolution.test.js': '9e7cc99cb9f115ef7c2c65bc543c46f27eaabfc20b413723eda856cc4e2fce0e', 'xpizza-driver/onboarding-helpers.test.js': '2c95dd027af9c98d164f000fad5f5037cf7038e4f453305a28115b62819eb9f9' };
// Everything slice 3 is allowed to ADD under xpizza-driver/.
const ALLOWED_ADDS = new Set([
  'xpizza-driver/slice3-regions.json',          // the shared SLICE3 region contract (non-executable data)
  'xpizza-driver/slice3-freeze.guard.test.js',  // this guard
  'xpizza-driver/slice3-contrast.test.js',      // batch-3 fg/bg WCAG checks (added when the first batch-3 CSS lands)
  'xpizza-driver/cuadre-submit.test.js',        // cuadre slide-to-confirm money-submit handler test (lift-real idiom)
  'xpizza-driver/ganado-hoy-earnings.test.js',  // «Ganado hoy» cuadre row + cerrado card one-source test (SLICE3 Pagos)
  'xpizza-driver/chime-fresh.test.js',          // new-assignment chime (same-hub 'accepted' stacks) handler test
  'xpizza-driver/offer-takeover.test.js',       // cross-hub 2nd-order S.oferta takeover: acceptSecondOrder-not-acceptTask exclusivity
  'xpizza-driver/oferta-offer.test.js',         // S.oferta offer-branch rebuild output test
  'xpizza-driver/idle-help-gate.test.js',       // SLICE3:IDLE-3 help-link gate (shows only when available)
  'xpizza-driver/statusbar-disp-header.test.js', // SLICE3:DISP-HEADER idle «En turno» header + non-idle byte-identity
  'xpizza-driver/time-format.js',               // ONE source for «7:16» (cuadre date line + disponible header) — shared formatter
  'xpizza-driver/time-format.test.js',          // the shared formatter's spec test
  'xpizza-driver/disponible.test.js',           // renderDisponible body (prototype S.disponible) test
  'xpizza-driver/return-target.test.js',        // returning-state nav target (capture/get/clear + renderDisponible) — real-code suite
  'xpizza-driver/driver-complete.test.js',         // #962 hotfix: buildCompleteTaskUpdates regression + equivalence suite
  'xpizza-driver/stackseq-consume.test.js',        // stacked-order consumption slice: stop_seq sort/promotion/pointer + «+N min»
  'xpizza-driver/stack-validity.js',               // stacked-seq: byte-pinned client copy of the server's stack-coherence rule (validCopy/validPair)
  'xpizza-driver/stack-validity.guard.test.js',    // stacked-seq: guards stack-validity.js == xpizza-functions/sequencing/validity.js
  'xpizza-driver/stackseq-tracker-parity.test.js', // stacked-seq joint acceptance: driver SDK ⊗ tracker deriveOrderTracker (6-case split)
  'xpizza-driver/solo-cancel.test.js',           // no-survivor cancel idle takeover (S.cancelado) real-code suite
  'xpizza-driver/pausa.test.js',                 // slice 3-P manual-pause (S.pausa) real-code suite
  'xpizza-driver/endshift.test.js',             // slice: «Terminar turno» idle slide real-code suite
  'xpizza-driver/llegue.test.js',                // S.llegue arrived-at-customer pure-builder flag-on/off suite
  'xpizza-driver/offline-banner.test.js',       // SLICE3 offline banner (RTDB-signal, in-hand-only) handler test
  'xpizza-driver/gpsoff.test.js',               // SLICE3 gpsoff builder + apply/detection logic test
  'xpizza-driver/fa4400-neverships.test.js',    // SLICE3 never-ship (static): brand-orange #FA4400 confined to .rchip.xp .rdot
  'xpizza-driver/fa4400-render.browser.test.js', // SLICE3 never-ship (browser): computed --accent + slide backgrounds are steel, never orange
  'xpizza-driver/fa4400-neverships.proof.sh',   // SLICE3 never-ship mutant proof (both halves)
  'xpizza-driver/postact-route.js',             // Inicio b: pure post-activation checklist routing decision
  'xpizza-driver/postact-route.test.js',        // Inicio b: the 4 post-activation routing paths + suspended
  'xpizza-driver/practica-fixture.js',          // Inicio c: the synthetic practice ORDER (brand 'synthetic_3' as DATA, no controller literal)
  'xpizza-driver/practica-demo.test.js',        // Inicio c: the practica demo is client-only + ZERO RTDB writes + ISOLATED (jsdom gesture harness)
  'xpizza-driver/tab-bar-view.js',              // O6: the bottom nav bar builder + data-gating (pure)
  'xpizza-driver/tab-bar-view.test.js',         // O6: the bottom nav bar builder + gating test
  'xpizza-driver/tab-bar-mount.test.js',        // O6: the bottom nav bar host glue (mount/gate/route) jsdom test
  'xpizza-driver/offshift.test.js',             // offshift rebuild: renderOffshift structure + shift-start slide (jsdom)
  'xpizza-driver/pay-rate.js',                  // the ONE pay-rate reader (window.PayRate), carried byte-identical from platform/client/pay-rate.js (2e 52ef3331)
  'xpizza-driver/ganancias.test.js',            // the earnings screen (#31/#32) renderGanancias test — Hoy/Semana over window.PayRate (lift idiom)
  'xpizza-driver/capture-earnings.mjs',         // earnings capture harness (CAPTURE-PLAN-earnings.md); Chrome ONLY under --shoot
  'xpizza-driver/CAPTURE-PLAN-earnings.md',     // one-pass capture plan (scene list + fixtures + computed-style diff list) for #31/#32 + the 7 re-verify scenes
  'xpizza-driver/rate-subscription.test.js',    // subscribeDriverRate/unsubscribeDriverRate lifecycle: error→blank+re-render, double-boot→one listener, sign-out→none (lift-real idiom)
  // shared Figtree pin, owner 11-13 one typeface — the generated css + self-hosted woff2 the driver links (SLICE 5)
  'xpizza-driver/figtree-fonts.css',
  'xpizza-driver/fonts-figtree/OFL.txt',
  'xpizza-driver/fonts-figtree/figtree-latin.8330490a01.woff2',
  'xpizza-driver/fonts-figtree/figtree-latin-ext.f153aa07c1.woff2',
  // V-6/V-7 (OWNER 11-27): the one new pure V-6 module + the V-6/V-7 pure-logic unit tests.
  'xpizza-driver/delivery-pin.js',                 // V-6: pure delivery-PIN decisions (URL/validity/response classify)
  'xpizza-driver/delivery-pin.test.js',            // V-6: delivery-pin.js spec
  'xpizza-driver/driver-complete-lostack.test.js', // V-6: lost-ack idempotency (isDeliveredByMe/orderIdFromTaskId/deliveryStillActionable)
  'xpizza-driver/delivery-pin-gate.host.test.js',  // V-6 #491: handler-level OFF-state money-gate regression (lifts the real gate slice)
]);

const REPO = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: __dir }).toString('utf8').trim();
const git = (...a) => execFileSync('git', a, { cwd: REPO, maxBuffer: 128 * 1024 * 1024 });
const gitStr = (...a) => git(...a).toString('utf8');

let passed = 0;
// Checks MUST be synchronous and return NOTHING (Codex r3/r4): a callback whose body is deferred — a promise, a
// generator/async-generator iterator, or any non-undefined value — would be counted before its assertions ran.
// Require EXACTLY `undefined` BEFORE incrementing: one rule that rejects that whole class. All shipped checks
// return undefined. (Active-handle hangs still need an external timeout.)
const t = (name, fn) => {
  const r = fn();
  assert.strictEqual(r, undefined, `check "${name}" must be synchronous and return nothing (got a ${typeof r})`);
  passed += 1;
};
// Belt-and-braces (Codex r2 P1): force RED on ANY early exit — if fewer than the expected checks completed (an
// injected process.exit, a thrown/short-circuited load, a skipped check), the process exit code is forced to 1.
const EXPECTED_CHECKS = 23;
process.on('exit', () => {
  if (passed !== EXPECTED_CHECKS) {
    console.error(`slice3-freeze.guard INCOMPLETE: ${passed}/${EXPECTED_CHECKS} checks ran — early exit / skipped check`);
    process.exitCode = 1;
  }
});

// ---------- shared mechanics (also exercised by the negative-proof cells on mutated inputs) ----------
// Strict marker scan (Codex r1 P2): a CANDIDATE is marker-SHAPED — `${prefix}:` … ending in :START/:END (so a
// descriptive `${prefix}:LABEL` comment, e.g. the batch-2 `SLICE3:RESUMEN` section labels, is NOT a marker).
// EVERY candidate must then be EXACTLY `${prefix}:<name>:<START|END>` — a malformed one (SLICE3:START, SLICE3::START,
// SLICE3:BAD_NAME:START) is REJECTED before any name/pairing/nesting validation and before stripping. Whitelist optional.
function strictMarks(lines, prefix, whitelist) {
  // Candidate detection is MAXIMALLY BROAD (Codex r2 P2): ANY `${prefix}:` up to a `:START`/`:END` on the same line
  // is a candidate (names with a dot, space, slash or Unicode can't slip past). Each candidate must then validate
  // EXACTLY as `${prefix}:<name>:<START|END>`, name in [A-Za-z0-9-]+ and (if given) whitelisted — else RED, before
  // stripping. The ONLY non-marker is a bare `${prefix}:<word>` label with NO :START/:END suffix. CRLF-safe.
  const cand = new RegExp(prefix + ':(?:.*?:)?(?:START|END)\\b', 'g');
  const strict = new RegExp('^' + prefix + ':([A-Za-z0-9-]+):(START|END)$');
  const marks = [];
  lines.forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');   // CRLF-safe
    const hits = line.match(cand) || [];
    assert.ok(hits.length <= 1, `line ${i + 1}: more than one ${prefix} marker`);
    for (const tok of hits) {
      const m = strict.exec(tok);
      assert.ok(m, `malformed ${prefix} marker: "${tok}" (line ${i + 1})`);
      if (whitelist) assert.ok(whitelist.includes(m[1]), `unknown ${prefix} region: ${m[1]}`);
      marks.push({ i, name: m[1], kind: m[2] });
    }
  });
  return marks;
}
function scanSlice2Ranges(lines) {
  // Every SLICE2 region's inclusive [start,end] line range — a SLICE3 marker may not land inside any of them. SLICE2
  // syntax is validated here too (a malformed SLICE2 marker that could skew the ranges is rejected); the SLICE2 NAME
  // whitelist stays slice2-freeze's job, so no whitelist is passed.
  const open = {}; const ranges = [];
  for (const { i, name, kind } of strictMarks(lines, 'SLICE2')) {
    if (kind === 'START') open[name] = i;
    else if (open[name] != null) { ranges.push([open[name], i, name]); delete open[name]; }
  }
  return ranges;
}
// Validate the PRESENT SLICE3 markers: whitelist, pairing, ordering, non-nesting, non-overlap-with-SLICE2.
// Returns the present regions as { name -> [startLine, endLine] }. Throws (RED) on any violation.
function slice3Ranges(lines) {
  const marks = strictMarks(lines, 'SLICE3', SLICE3_PINS.names);   // rejects malformed/unapproved SLICE3 markers (Codex r1 P2)
  const s2 = scanSlice2Ranges(lines);
  const inSlice2 = (i) => s2.some(([a, b]) => i >= a && i <= b);
  let open = null; const started = new Set(), ended = new Set(); const out = {};
  for (const { i, name, kind } of marks) {
    assert.ok(!inSlice2(i), `SLICE3:${name}:${kind} (line ${i + 1}) is nested inside / overlaps a SLICE2 region`);
    if (kind === 'START') {
      assert.equal(open, null, `region ${name} START while ${open} still open (nested)`);
      assert.ok(!started.has(name), `region ${name} START appears twice`);
      started.add(name); open = name; out[name] = [i, null];
    } else {
      assert.equal(open, name, `region ${name} END without a matching open START`);
      assert.ok(!ended.has(name), `region ${name} END appears twice`);
      ended.add(name); out[name][1] = i; open = null;
    }
  }
  assert.equal(open, null, `region ${open} never closed`);
  return out;
}
// Validate the PRESENT SLICE3DEPS carve markers: whitelist, pairing, ordering, non-nesting among themselves, AND each
// carve FULLY inside its DECLARED SLICE2 parent (strictly between that parent's START and END). A carve with an
// unknown name, in the wrong parent, partially overlapping a parent, or outside every parent is RED. Returns
// { name -> [startLine, endLine] }. (SLICE3DEPS markers are invisible to the `SLICE3:`/`SLICE2:` scans — distinct
// token — so this is the ONLY place they are seen; an unregistered one cannot slip through unchecked.)
function slice3DepsRanges(lines) {
  const marks = strictMarks(lines, 'SLICE3DEPS', SLICE3_DEPS_PINS.names);
  const s2 = scanSlice2Ranges(lines);
  const parentOf = Object.fromEntries(SLICE3_DEPS.map((d) => [d.name, d.parent]));
  let open = null; const started = new Set(), ended = new Set(); const out = {};
  for (const { i, name, kind } of marks) {
    if (kind === 'START') {
      assert.equal(open, null, `SLICE3DEPS ${name} START while ${open} still open (nested)`);
      assert.ok(!started.has(name), `SLICE3DEPS ${name} START appears twice`);
      started.add(name); open = name; out[name] = [i, null];
    } else {
      assert.equal(open, name, `SLICE3DEPS ${name} END without a matching open START`);
      assert.ok(!ended.has(name), `SLICE3DEPS ${name} END appears twice`);
      ended.add(name); out[name][1] = i; open = null;
    }
  }
  assert.equal(open, null, `SLICE3DEPS ${open} never closed`);
  for (const [name, [s, e]] of Object.entries(out)) {
    const parent = parentOf[name];
    const pr = s2.find(([, , n]) => n === parent);
    assert.ok(pr, `SLICE3DEPS ${name}: its declared parent SLICE2:${parent} is not present`);
    assert.ok(s > pr[0] && e < pr[1], `SLICE3DEPS ${name} is not FULLY inside its declared parent SLICE2:${parent} (wrong parent / partial overlap?)`);
  }
  return out;
}

// Strip the present SLICE3 regions (inserts → nothing; replaces → their pinned restore span) → recovered text. The
// registered SLICE3DEPS carves are spliced back to their pinned baseline FIRST (they live inside SLICE2 regions, so a
// change there would otherwise leak past the SLICE3 strip); then the SLICE3 regions recover as before.
function recoverSlice3(current) {
  let lines = current.split('\n');
  const depRanges = slice3DepsRanges(lines);   // validates markers + parent containment (RED on any violation)
  const depByName = Object.fromEntries(SLICE3_DEPS.map((d) => [d.name, d]));
  const depsPresent = Object.entries(depRanges).map(([name, [s, e]]) => ({ d: depByName[name], s, e }))
    .sort((a, b) => b.s - a.s);   // descending so splice indices stay valid
  for (const { d, s, e } of depsPresent) lines.splice(s, e - s + 1, ...d.restore);
  const ranges = slice3Ranges(lines);
  const byName = Object.fromEntries(SLICE3_REGIONS.map((r) => [r.name, r]));
  const present = Object.entries(ranges).map(([name, [s, e]]) => ({ r: byName[name], s, e }))
    .sort((a, b) => b.s - a.s);   // descending so splice indices stay valid
  for (const { r, s, e } of present) {
    lines.splice(s, e - s + 1, ...(r.kind === 'replace' ? r.restore : []));
  }
  return lines.join('\n');
}

// ---------- 0. baselines reachable ----------
let baseSha;
t('baselines reachable (07e5ab38 slice-3, e2266b24 slice-2)', () => {
  baseSha = gitStr('rev-parse', '--verify', `${BASELINE}^{commit}`).trim();
  assert.match(baseSha, /^[0-9a-f]{40}$/, `baseline ${BASELINE} did not resolve`);
  assert.match(gitStr('rev-parse', '--verify', `${SLICE2_BASELINE}^{commit}`).trim(), /^[0-9a-f]{40}$/, `baseline ${SLICE2_BASELINE} did not resolve`);
});

// ---------- P1. independently pin the shared contract (slice3-regions.js is editable) ----------
t('SLICE3 contract is byte-frozen + matches the independently-pinned names/kinds/restore bytes', () => {
  verifySlice3Contract();
});

// ---------- P3. the coexistence exemption is bounded to the reviewed slice2-freeze revision ----------
// RE-GATED 2026-11-08 (advisor sign-off): slice2-freeze.guard.test.js was revised by the #962 hotfix + stacked-seq
// freeze cascade (48508be3, 9598926b, 3feb317d, 2ecaa075) and the «Ganado hoy»/SYSTEM_VERSION edits, so this pin was
// re-baselined f6c3bb66…→2cc4d9aa… and the check count 16→18. The baseline(89151e47)→current blob diff was verified to
// be ONLY additive allow/region/version edits: new ALLOWED_ADDS entries, the GANANCIAS-STAY SLICE3 region pin, the
// SYSTEM_VERSION out-of-region allow (2.5.2→2.6.0), and the two #962/stacked-seq EXACT sha-pin freeze allows plus their
// 2 sensitivity cells (the +2 to the check count). NO protection was removed or weakened — EXPECTED_CHECKS went UP, not
// down. Any FURTHER drift re-reds this cell (re-gate at HIGH effort).
// RE-PINNED 2026-11-28 (V-6/V-7, advisor Slot B): slice2-freeze.guard.test.js was revised to carry the V-6/V-7
// freeze allows (driver-complete.js/xpizza-delivery.js re-pinned + onboarding-helpers.js added to the exact-sha allow;
// onboarding-helpers.test.js added to SLICE2_TEST_MODIFY; the 4 V-6/V-7 ADDs; the mirrored SLICE3 contract pins) so
// its sha moved b211f3e6…→d3301bcb… and the check count is UNCHANGED at 18 (no check removed — ADDITIVE allows only).
t('coexistence pin: slice2-freeze.guard.test.js is the approved revision + still reports its exact check count', () => {
  assert.equal(sha256(readFileSync(join(__dir, SLICE2_GUARD))), SLICE2_GUARD_SHA,
    'slice2-freeze.guard.test.js changed from the approved coexistence revision — its content is NOT free under the exemption; re-gate at HIGH effort');
  const out = execFileSync('node', [join(__dir, SLICE2_GUARD)], { cwd: REPO }).toString('utf8');   // the guard runs as a plain script
  assert.match(out, new RegExp(`slice2-freeze\\.guard: ${SLICE2_GUARD_CHECKS} checks passed`),
    `slice2-freeze must still report exactly ${SLICE2_GUARD_CHECKS} checks — removing a check (e.g. the stacked-view.js purity check) drops the count`);
});

// ---------- SLICE3 TEST exemption: the one rewritable frozen test is pinned (bounded exemption) ----------
t('SLICE3_TEST_MODIFY: onboarding-host.test.js matches its pinned reviewed revision', () => {
  for (const p of SLICE3_TEST_MODIFY) {
    assert.equal(sha256(readFileSync(join(__dir, p.slice(PFX.length)))), SLICE3_TEST_MODIFY_SHA[p],
      `${p} changed from the reviewed revision — the SLICE3 test exemption is bounded; re-gate at HIGH effort`);
  }
});

// ---------- 5. replace-span safety (proven first — the other checks rely on it) ----------
t('each SLICE3 replace span is byte-identical in BOTH e2266b24 and 07e5ab38 (so a shared restore recovers either)', () => {
  const s3 = gitStr('show', `${BASELINE}:${ALLOWED_MODIFY}`);
  const s2 = gitStr('show', `${SLICE2_BASELINE}:${ALLOWED_MODIFY}`);
  for (const r of SLICE3_REGIONS) {
    if (r.kind !== 'replace') continue;
    const span = r.restore.join('\n');
    assert.equal(s3.split(span).length - 1, 1, `replace span for ${r.name} must occur exactly once in 07e5ab38`);
    assert.equal(s2.split(span).length - 1, 1, `replace span for ${r.name} must occur exactly once in e2266b24 (so restoring it recovers the slice-2 baseline too)`);
  }
});

// ---------- 1. frozen files ----------
// #962 pickup-pointer hotfix + stacked-seq consumption changed driver-complete.js and xpizza-delivery.js to their
// advisor-approved content — the IDENTICAL exact-sha allow slice2-freeze already carries (DRIVER_COMPLETE_HOTFIX_SHA /
// XPIZZA_DELIVERY_SHA). Permitted ONLY at that exact sha; any further byte drift still reds (the Buffer.compare below).
// V-6/V-7 (OWNER 11-27) re-pins these three to their advisor-approved V-6/V-7 content (ADDITIVE only — driver-complete.js
// +isDeliveredByMe/orderIdFromTaskId/deliveryStillActionable; xpizza-delivery.js +setContactConsent/deliveryPinState/
// verifyDeliveryPin/_pinFetch + completeTask lost-ack; onboarding-helpers.js +classifyConsent/needsContactConsent) and
// ADDS onboarding-helpers.js to the same exact-sha allow. Re-gated at HIGH effort; any FURTHER byte drift still reds.
const FREEZE_APPROVED = {
  'xpizza-driver/driver-complete.js': 'ea06234f930ff151cf2c7f3b11ea8a5228b33ad9f2847c956ff11a749774477f',
  'xpizza-driver/xpizza-delivery.js': '416de235d98cd8dd4589db52df50e2da1c0f1c2613d877c42a001ca305e4f1bb',
  'xpizza-driver/onboarding-helpers.js': '298c35f589a2f6f92835ca832d2f9420daf62450bc21b4c68843a1c0d0050a8d',
};
t('frozen: every file tracked at 07e5ab38 is byte-identical, except index.html, the editable set, and the coexistence guard', () => {
  const baseFiles = gitStr('ls-tree', '-r', '--name-only', BASELINE, '--', 'xpizza-driver')
    .split('\n').map((s) => s.trim()).filter(Boolean);
  assert.ok(baseFiles.length > 10, 'baseline file list looks empty — wrong ref?');
  const exempt = new Set([ALLOWED_MODIFY, ...SLICE3_EDITABLE, ...SLICE3_COEXIST_MODIFY, ...SLICE3_TEST_MODIFY]);
  const drift = [];
  for (const repoPath of baseFiles) {
    if (exempt.has(repoPath)) continue;
    const rel = repoPath.slice(PFX.length);
    const baseBytes = git('show', `${BASELINE}:${repoPath}`);
    let diskBytes;
    try { diskBytes = readFileSync(join(__dir, rel)); }
    catch { drift.push(`${repoPath} (missing on disk — deleted?)`); continue; }
    // #962 + stacked-seq: these two frozen files carry advisor-approved content, allowed ONLY at the exact approved sha.
    if (FREEZE_APPROVED[repoPath] && sha256(diskBytes.toString('utf8')) === FREEZE_APPROVED[repoPath]) continue;
    if (Buffer.compare(baseBytes, diskBytes) !== 0) drift.push(`${repoPath} (byte-changed)`);
  }
  assert.deepEqual(drift, [], `frozen files changed:\n  ${drift.join('\n  ')}`);
});

// ---------- 2 & 3. markers + restoration ----------
t('markers: only whitelisted SLICE3 names, paired/ordered/non-nested, none nested in a SLICE2 region', () => {
  const lines = readFileSync(join(__dir, 'index.html'), 'utf8').split('\n');
  slice3Ranges(lines);   // throws on any violation
});

t('SLICE3DEPS markers: only registered carves, paired/ordered, each FULLY inside its declared SLICE2 parent', () => {
  const lines = readFileSync(join(__dir, 'index.html'), 'utf8').split('\n');
  slice3DepsRanges(lines);   // throws on unknown name / wrong parent / partial overlap / double-nest
});

t('restore spans are present in the 07e5ab38 baseline (pin integrity)', () => {
  const baseHtml = gitStr('show', `${BASELINE}:${ALLOWED_MODIFY}`);
  for (const r of SLICE3_REGIONS) {
    if (r.kind !== 'replace') continue;
    assert.ok(baseHtml.includes(r.restore.join('\n')), `pinned span for ${r.name} not found in 07e5ab38 — stale pin`);
  }
  for (const d of SLICE3_DEPS) {
    assert.equal(baseHtml.split(d.restore.join('\n')).length - 1, 1, `SLICE3DEPS ${d.name} baseline span must occur exactly once in 07e5ab38 (stale/ambiguous pin)`);
  }
});

// OUT-OF-REGION ALLOW (2026-11-08 web version bump): index.html's SYSTEM_VERSION line sits OUTSIDE every SLICE3
// region, so strip+restore carries it through verbatim. The 2.5.4 web bump (parity with the native www, already
// 2.5.4) makes that one line differ from the 07e5ab38 baseline's 2.5.3. Transform the baseline by this single
// exact, line-count-preserving line before each recovery byte-compare — the same pattern slice2-freeze uses
// (there 2.5.2→2.5.4 off e2266b24; here 2.5.3→2.5.4 off 07e5ab38). Any OTHER out-of-region drift still fails
// recovery (the NEG cell below applies the same allow, so the probe line is the ONLY difference it can trip on).
const OUT_OF_REGION_ALLOW = [
  { from: "const SYSTEM_VERSION = '2.5.3';", to: "const SYSTEM_VERSION = '2.6.1';" },
];
const applyAllow = (html) => {
  for (const { from, to } of OUT_OF_REGION_ALLOW) {
    assert.equal(html.split(from).length - 1, 1, `OUT_OF_REGION_ALLOW: '${from}' must occur exactly once in the 07e5ab38 baseline`);
    html = html.replace(from, to);
  }
  return html;
};

t('index.html: strip SLICE3 regions + restore the replace spans recovers 07e5ab38 byte-for-byte', () => {
  const current = readFileSync(join(__dir, 'index.html'), 'utf8');
  const baseHtml = applyAllow(gitStr('show', `${BASELINE}:${ALLOWED_MODIFY}`));
  assert.equal(recoverSlice3(current), baseHtml,
    'strip+restore did NOT recover 07e5ab38 — a change leaked OUTSIDE the SLICE3 regions, or a pinned span is wrong');
});

// single-order-view.js is editable ONLY inside the OFERTA-OFFER region: the rest (svChip/svItems/svPay money
// display + the helpers) must still hash to the baseline. A probe edit to svPay proves the pin bites (advisor).
t('single-order-view.js: everything OUTSIDE the OFERTA-OFFER region is byte-pinned to the baseline', () => {
  assert.equal(sha256(sovRest()), SOV_REST_SHA,
    'single-order-view.js changed OUTSIDE the OFERTA-OFFER region (svChip/svItems/svPay or a helper?) — re-gate at HIGH effort');
});
t('NEG: an edit to single-order-view.js OUTSIDE the region (svPay) → RED', () => {
  const lines = readFileSync(join(__dir, 'single-order-view.js'), 'utf8').split('\n');
  const probe = lines.map((l) => l.includes('function svPay(order, esc, computeVuelto) {') ? l + ' /* probe */' : l);
  const marks = strictMarks(probe, 'SLICE3', ['OFERTA-OFFER']);
  const rest = [...probe.slice(0, marks[0].i), ...probe.slice(marks[1].i + 1)].join('\n');
  assert.notEqual(sha256(rest), SOV_REST_SHA, 'a probe edit to svPay (outside the region) must change the rest-hash → RED');
});

// The SLICE3DEPS carve must NOT give cover to edits ELSEWHERE in its SLICE2 parent. Probe: mutate a line that is
// inside SINGLE-ORDER-MOUNT but OUTSIDE the OFFER-RENDER carve (the spCardDeps line) → recovery must NOT recover 07e5ab38.
t('NEG: an edit inside the SLICE2 parent but OUTSIDE the OFFER-RENDER carve → recovery RED', () => {
  const current = readFileSync(join(__dir, 'index.html'), 'utf8');
  const baseHtml = applyAllow(gitStr('show', `${BASELINE}:${ALLOWED_MODIFY}`));
  const probeLine = '    const spCardDeps = { ICONS, esc: escapeHtml, scheduledBadge, computeVuelto, RESTAURANT: XPD.RESTAURANT, navPref: drv2ReadNavPref(), collapsedBanners };';
  assert.ok(current.includes(probeLine), 'the spCardDeps anchor line must exist inside SINGLE-ORDER-MOUNT (outside the carve)');
  const mutated = current.replace(probeLine, probeLine + '  /* probe */');
  assert.notEqual(recoverSlice3(mutated), baseHtml, 'an edit inside the parent but outside the carve must NOT recover the baseline (RED)');
});

// A registered carve is the ONLY permitted SLICE3DEPS marker. Each of these shapes must be RED via slice3DepsRanges.
t('NEG: SLICE3DEPS carve that is unregistered / wrong parent / partially overlapping / double-nested → RED', () => {
  const base = gitStr('show', `${BASELINE}:${ALLOWED_MODIFY}`).split('\n');
  const s2 = scanSlice2Ranges(base);
  const parentRange = s2.find(([, , n]) => n === 'SINGLE-ORDER-MOUNT');
  assert.ok(parentRange, 'baseline has the SINGLE-ORDER-MOUNT region to carve inside');
  const [ps, pe] = parentRange;
  const otherRange = s2.find(([, , n]) => n !== 'SINGLE-ORDER-MOUNT');
  // (i) unregistered carve name
  const unreg = base.slice();
  unreg.splice(ps + 1, 0, '/* SLICE3DEPS:NOT-REGISTERED:START */', 'x();', '/* SLICE3DEPS:NOT-REGISTERED:END */');
  assert.throws(() => slice3DepsRanges(unreg), /unknown SLICE3DEPS region: NOT-REGISTERED/, 'an unregistered carve must be RED');
  // (ii) right name, WRONG parent (inside a different SLICE2 region, or outside all)
  if (otherRange) {
    const wrong = base.slice();
    wrong.splice(otherRange[0] + 1, 0, '/* SLICE3DEPS:OFFER-RENDER:START */', 'x();', '/* SLICE3DEPS:OFFER-RENDER:END */');
    assert.throws(() => slice3DepsRanges(wrong), /not FULLY inside its declared parent/, 'OFFER-RENDER in the wrong SLICE2 parent must be RED');
  }
  // (iii) partial overlap: START inside the parent, END after the parent's END
  const partial = base.slice();
  partial.splice(pe + 2, 0, '/* SLICE3DEPS:OFFER-RENDER:END */');   // END below the parent
  partial.splice(pe - 1, 0, '/* SLICE3DEPS:OFFER-RENDER:START */');  // START inside the parent
  assert.throws(() => slice3DepsRanges(partial), /not FULLY inside its declared parent|never closed|without a matching/, 'a carve straddling the parent boundary must be RED');
  // (iv) double-nested (two STARTs for the same carve)
  const dbl = base.slice();
  dbl.splice(ps + 1, 0, '/* SLICE3DEPS:OFFER-RENDER:START */', '/* SLICE3DEPS:OFFER-RENDER:START */', 'x();', '/* SLICE3DEPS:OFFER-RENDER:END */');
  assert.throws(() => slice3DepsRanges(dbl), /START appears twice|START while/, 'a double-opened carve must be RED');
});

// ---------- 4. file-level ----------
t('file-level: only the allowed MODIFY set changed; only the slice-3 allowlist added; nothing deleted/renamed', () => {
  const ns = gitStr('diff', '--name-status', BASELINE, '--', 'xpizza-driver')
    .split('\n').map((s) => s.trim()).filter(Boolean);
  const modified = [], added = [], otherOps = [];
  for (const row of ns) {
    const [status, ...paths] = row.split('\t');
    const code = status[0];
    if (code === 'M') modified.push(paths[0]);
    else if (code === 'A') added.push(paths[0]);
    else otherOps.push(row);   // D/R/C/T are all forbidden in slice 3
  }
  for (const p of gitStr('ls-files', '--others', '--exclude-standard', '--', 'xpizza-driver').split('\n').map((s) => s.trim()).filter(Boolean)) added.push(p);

  assert.deepEqual(otherOps, [], `forbidden op(s) (delete/rename/copy/type):\n  ${otherOps.join('\n  ')}`);
  const allowedModify = new Set([ALLOWED_MODIFY, ...SLICE3_EDITABLE, ...SLICE3_COEXIST_MODIFY, ...SLICE3_TEST_MODIFY, ...Object.keys(FREEZE_APPROVED)]);   // + the #962/stacked-seq frozen files (driver-complete.js, xpizza-delivery.js), each pinned to its EXACT approved sha by the frozen-files check above
  const strayMods = modified.filter((p) => !allowedModify.has(p));
  assert.deepEqual(strayMods, [], `modified outside the allowed set:\n  ${strayMods.join('\n  ')}`);
  const strayAdds = added.filter((p) => !ALLOWED_ADDS.has(p));
  assert.deepEqual(strayAdds, [], `added outside the slice-3 allowlist:\n  ${strayAdds.join('\n  ')}`);
});

// ---------- 6. negative proofs (in-test injection; no real violation exists yet) ----------
t('NEG: an unnamed/extra SLICE3 region anywhere → RED', () => {
  const base = gitStr('show', `${BASELINE}:${ALLOWED_MODIFY}`).split('\n');
  const inject = base.slice();
  inject.splice(5, 0, '/* ===== SLICE3:FOO:START ===== */', 'const x = 1;', '/* ===== SLICE3:FOO:END ===== */');
  assert.throws(() => slice3Ranges(inject), /unknown SLICE3 region: FOO/, 'an out-of-whitelist region must be RED');
});

t('NEG: a SLICE3 region nested inside a SLICE2 region → RED', () => {
  const base = gitStr('show', `${BASELINE}:${ALLOWED_MODIFY}`).split('\n');
  const s2 = scanSlice2Ranges(base);
  assert.ok(s2.length > 0, 'baseline has SLICE2 regions to nest inside');
  const [s] = s2[0];                       // just inside the first SLICE2 region's START
  const inject = base.slice();
  inject.splice(s + 1, 0, '/* ===== SLICE3:LOGIC-3:START ===== */', 'noop();', '/* ===== SLICE3:LOGIC-3:END ===== */');
  assert.throws(() => slice3Ranges(inject), /nested inside \/ overlaps a SLICE2 region/, 'a SLICE3 region inside a SLICE2 region must be RED');
});

t('NEG: an out-of-region mutation → recovery RED', () => {
  const current = gitStr('show', `${BASELINE}:${ALLOWED_MODIFY}`);
  const baseHtml = current;
  // flip a byte on a line that is in NO region (the <title>), with no SLICE3 markers present anywhere
  const mutated = current.replace('<title>Sherpa Driver</title>', '<title>Sherpa Driver X</title>');
  assert.notEqual(mutated, current, 'the probe line must exist to mutate');
  assert.notEqual(recoverSlice3(mutated), baseHtml, 'an out-of-region edit must NOT recover the baseline (RED)');
});

// ---- Codex r1 bypass reproductions: each must now be RED ----
t('NEG P1: widening a replace restore to swallow adjacent code → RED (restore-sha mismatch)', () => {
  const sub = SLICE3_REGIONS.find((r) => r.name === 'CUADRE-SUBMIT');
  // the bypass Codex found: fold an adjacent statement (here cleanupShift's opener) into the restore to move frozen code
  const widened = { ...sub, restore: [...sub.restore, 'async function cleanupShift() {'] };
  assert.throws(() => assertContract(SLICE3_REGIONS.map((r) => (r.name === 'CUADRE-SUBMIT' ? widened : r))),
    /restore bytes tampered/, 'a widened CUADRE-SUBMIT restore must be RED');
});
t('NEG P1: an added EXTRA region, or a set shrunk to only LOGIC-3 → RED (names mismatch)', () => {
  assert.throws(() => assertContract([...SLICE3_REGIONS, { name: 'EXTRA', kind: 'insert' }]), /names\/order tampered/, 'an added region must be RED');
  assert.throws(() => assertContract(SLICE3_REGIONS.filter((r) => r.name === 'LOGIC-3')), /names\/order tampered/, 'shrinking to only LOGIC-3 must be RED');
});
t('NEG P2: malformed / unapproved SLICE3 markers are REJECTED (not silently ignored); labels are not markers', () => {
  for (const bad of ['/* SLICE3:START */', '/* SLICE3::START */', '/* SLICE3:UNAPPROVED_EXTRA:START */']) {
    assert.throws(() => strictMarks([bad], 'SLICE3', SLICE3_PINS.names), /malformed SLICE3 marker|unknown SLICE3 region/, `must reject: ${bad}`);
  }
  // a nested malformed marker inside a valid region is caught too (the outer strip can't erase it — scan happens first)
  assert.throws(() => strictMarks(['/* SLICE3:LOGIC-3:START */', '/* SLICE3:UNAPPROVED_EXTRA:START */', '/* SLICE3:LOGIC-3:END */'], 'SLICE3', SLICE3_PINS.names),
    /malformed SLICE3 marker/, 'a malformed marker nested in a valid region must be RED');
  // a descriptive `SLICE3:LABEL` comment (no :START/:END) is NOT a marker → ignored, no false positive
  assert.deepEqual(strictMarks(['/* SLICE3:RESUMEN — end-of-run summary */'], 'SLICE3', SLICE3_PINS.names), []);
});

// Codex r2 P2: names with a DOT, SPACE, SLASH or UNICODE, nested inside a valid LOGIC-3 region, across JS-block,
// JS-line and HTML comment syntaxes and with CRLF — all must be RED via the full slice3Ranges path (not just strictMarks).
t('NEG P2 (r2): dotted/spaced/slashed/Unicode marker names are REJECTED across comment syntaxes + CRLF', () => {
  const badNames = ['BAD.NAME', 'BAD NAME', 'BAD/NAME', 'BÄDÑAME'];
  const wraps = [(s) => `/* ===== ${s} ===== */`, (s) => `// ${s}`, (s) => `<!-- ${s} -->`];
  for (const name of badNames) {
    for (const w of wraps) {
      const lines = [w('SLICE3:LOGIC-3:START'), w(`SLICE3:${name}:START`), '  injected payload', w(`SLICE3:${name}:END`), w('SLICE3:LOGIC-3:END')];
      assert.throws(() => slice3Ranges(lines), /malformed SLICE3 marker/, `must reject name "${name}" via ${w('X')}`);
      assert.throws(() => slice3Ranges(lines.map((l) => l + '\r')), /malformed SLICE3 marker/, `must reject name "${name}" (CRLF) via ${w('X')}`);
    }
  }
  // the narrow label exception survives: a bare `SLICE3:<word>` with no :START/:END is still not a marker
  assert.deepEqual(slice3Ranges(['// SLICE3:RESUMEN — see the batch-2 overlay']), {});
});

// Codex r3/r4: a non-undefined-returning check (promise, generator, async-generator, or any value) must FAIL
// immediately, not be silently counted as complete.
t('NEG: a deferred/value-returning check is rejected before it counts (must return undefined)', () => {
  assert.throws(() => t('promise', async () => {}), /return nothing/, 'an async (thenable) check must be rejected');
  assert.throws(() => t('generator', function* () {}), /return nothing/, 'a generator check must be rejected');
  assert.throws(() => t('async-generator', async function* () {}), /return nothing/, 'an async-generator check must be rejected');
  assert.throws(() => t('value', () => 42), /return nothing/, 'a value-returning check must be rejected');
});

console.log(`✓ slice3-freeze.guard: ${passed} checks passed (baseline ${baseSha.slice(0, 10)})`);
