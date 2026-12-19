'use strict';
/* R1 SEMANTIC ENDPOINT CENSUS (codex R1-build P1-1) — every executable under xpizza-functions and the repo-root
 * harnesses that CONSTRUCTS an Admin app, READS an emulator / prod-URL variable, or makes an HTTP call to a functions
 * URL is found by WHAT IT DOES (not by a file-name suffix), must carry a disposition below, and — where it can reach a
 * database — is DRIVEN with mixed / foreign / missing signals and must refuse as ONE process with zero connection
 * attempts and zero launches (tools/no-connect.js records). An unclassified match FAILS: a new file is a decision.
 *
 * Out of scope by directory, stated: every other top-level app dir (xpizza-orders, -dashboard, -dispatch, -kitchen,
 * -portal, -track, -driver, -catering, -factura, la-musa-orders, legal, platform, xpizza-reference) is a separately
 * deployed BROWSER bundle or the separate factura print-agent package — not run under the functions emulator launcher.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const EE = require('../lib/emulator-endpoint');

const FN = path.join(__dirname, '..');
const REPO = path.join(FN, '..');
const NO_CONNECT = path.join(FN, 'tools', 'no-connect.js');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

// ── discovery: semantic signals ────────────────────────────────────────────────────────────────────────────────────
const SIG = {
  admin: /initializeApp\s*\(|initializeTestEnvironment\s*\(/,
  // constructs the Admin app TRANSITIVELY: loads index.js / lib/admin.js (the default app is created at require time)
  index: /require\(\s*['"`](?:\.\.?\/)+(?:index(?:\.js)?|lib\/admin(?:\.js)?)['"`]\s*\)/,
  env: /_EMULATOR_HOST|_EMULATOR_ADDRESS|FIREBASE_EMULATOR_HUB|FUNCTIONS_EMULATOR\b|FB_DATABASE_URL/,
  // a fetch call by ANY name: an injected client (`fetchFn(`, P2a probe) is still an HTTP executable
  http: (s) => /CREATEORDER_URL|INGEST_URL|cloudfunctions\.net|us-central1\//.test(s) && /fetch[A-Za-z0-9_]*\(|request\(|\.post\(/.test(s),
};
function discover() {
  const out = new Map();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git', '.impeccable'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      const rel = path.relative(REPO, p).split(path.sep).join('/');
      if (e.isDirectory()) { if (!rel.includes('/') && !['xpizza-functions', 'scripts'].includes(rel)) continue; walk(p); continue; }
      if (!/\.(c|m)?js$/.test(e.name)) continue;
      const s = fs.readFileSync(p, 'utf8');
      const sig = [SIG.admin.test(s) && 'admin', SIG.index.test(s) && 'index', SIG.env.test(s) && 'env', SIG.http(s) && 'http'].filter(Boolean);
      if (sig.length) out.set(rel, sig);
    }
  };
  walk(REPO);
  return out;
}

// ── dispositions ───────────────────────────────────────────────────────────────────────────────────────────────────
const F = (r) => `xpizza-functions/${r}`;
const SUITE = /^xpizza-functions\/(test|contract)\/[^/]+\.emulator\.test\.m?js$/;   // driven by emulator-ports.guard cell "all N emulator suites REFUSE" (contract/ = R3)
const D = {
  // emulator-only harnesses — strict validator before any client (driven below: no signal / foreign / half-configured)
  [F('test/d4p1-capture-order-control.js')]: 'harness', [F('deploy/emulator-e2e.js')]: 'harness', [F('deploy/config-read-probe.js')]: 'harness',
  [F('deploy/check-seed-readiness.js')]: 'harness', [F('deploy/emu-seed.js')]: 'harness', [F('tools/menus-identity-publish.js')]: 'harness',
  [F('test/portal-emulator-workers.probe.js')]: 'harness', [F('test/_kds-writer-worker.js')]: 'harness', [F('test/emu-isolation.proof.js')]: 'harness',
  [F('test/measure-identity-fence.js')]: 'harness', [F('test/keymode-noop.capture.js')]: 'harness',
  // B5: the pricing-pair differential capture, built on the S0 capture — `_emulator-required` harness(['firestore', 'database']) is its
  // first statement, before anything loads index.js (driven below like every harness); slot-run, not in the gate chain
  [F('test/b5-pricing-pair.capture.js')]: 'harness',
  // TRACKER FIXES T9: the cost harness — `_emulator-required('database')` before index.js is loaded (driven below like every harness)
  [F('test/tracker-measure.mjs')]: 'harness',
  // H1a gate G-1: the handheld isolation ACCEPTANCE check A1 runs before enabling pairing (expected red until F2(c)) —
  // `_emulator-required('database')` is its first statement, so it is driven like every harness; it is not in the gate chain
  [F('test/merchant-isolation.g1.js')]: 'harness',
  // D4-c2b: the monitor's fresh-process child and the §8 latency measure — `_emulator-required('database', 'firestore')` is the
  // first statement of each, before index.js is loaded (driven below like every harness)
  [F('test/_c2b-monitor-child.js')]: 'harness', [F('test/c2b-latency.measure.js')]: 'harness',
  // signup phase 1: the verifyOtp differential worker — `_emulator-required('database', 'firestore')` first, before index.js loads
  [F('test/_signup-otp-worker.js')]: 'harness',
  // KDS parent: self-launches the runner when NO signal is present (by design) — driven with foreign + half-configured
  [F('kds-manifest-writer.test.mjs')]: 'harness-selflaunch',
  // the latency child: `node -e` children that load index.js — guarded by lib/admin.js (driven: its child shape)
  [F('tools/portal-speed-proof.js')]: 'latency-parent',
  // operator CLIs — tools/require-project.js runs the mixed-signal guard (driven: mixed ⇒ refuse)
  ...Object.fromEntries(['backfill-identities', 'backfill-snapshot', 'bootstrap-identity', 'client-floor', 'client-version-report',
    'draft-drift-report', 'identity-display-name', 'verify-first-group', 'menus-divergence-report', 'migrate-catalog-display', 'order-control', 'preflight-pointers', 'publish-version',
    'rollback-version', 'seed-catalog', 'seed-source-store', 'stats-rollup', 'verify-catalog',
    // PLAN-portal-membership r3 §7 — the owner's one-time membership cutover CLI (replaces seed-owner): requireProject({ requireFlag: true }) first
    'membership-admin',
    // PLATFORM F1 — the brands owner CLI: requireProject({ requireFlag: true }) before any client
    'brands-admin',
    // ORCHESTRATION O1a — the Sherpa-admin branches CLI: requireProject({ requireFlag: true }) before any client
    'branches-admin',
    // PLAN-3a-marketing-server §2.6 — the owner's marketing-config CLI (switches / Anuncio price): requireProject({ requireFlag: true }) first
    'marketing-config-admin',
    // S1c — the reservation audit owner CLI: requireProject({ requireFlag: true }) before any client
    'reserved-keys-audit',
    // PLATFORM F2 Q1 — the access census + kitchen roster owner CLIs: requireProject({ requireFlag: true }) before any client
    'access-census', 'kitchen-roster',
    // BRAND-AGNOSTIC SERVER — the B1 factura-flag projection owner CLI: requireProject({ requireFlag: true }) before any client
    'identity-factura-flag', 'driver-return-backfill', 'audience-backfill',
    // PAY RATE — the owner's append-only driver pay-rate CLI: parseArgs, then requireProject({ requireFlag: true }) before any client
    'set-driver-rate',
    // LEDGER S4 — the owner's append-only commission-rate CLI (never retro): parseArgs, then requireProject({ requireFlag: true }) before any client
    'set-commission-rate',
    // LEDGER S6 — the owner's READ-ONLY shadow-ledger report: requireProject({ requireFlag: true }), then parseArgs, then the clients
    'ledger-shadow-report',
    // Calificaciones v2 r6.1 §1 — the owner's ratings-disclosure CLI (dry run unless --apply): requireProject({ requireFlag: true }) before any client
    'ratings-config',
    // PLAN-3a-capp-member-reads (5) — the owner's rider first-name backfill (file input, counts-only output): requireProject({ requireFlag: true }) before any client
    'driver-first-name',
    // B7 r1 §6 — the owner's READ-ONLY identity release preflight (names / counts only): requireProject({ requireFlag: true }) before any client
    'identity-preflight',
    // B5 — the owner's pricing-pair CLIs: the populate tool (dry run unless --apply) and the READ-ONLY preflight (names / counts only):
    // requireProject({ requireFlag: true }) before any client
    'populate-pricing-pair', 'pricing-pair-preflight',
    // B5 commit B — the owner's activation-admit flag CLI (status / release gate read-only; set / revoke dry run unless --apply):
    // requireProject({ requireFlag: true }) before any client
    'pricing-meta-live',
    // PAYOUTS S2 — the owner's payee CLI (map log + record revisions; dry run unless --apply): requireProject({ requireFlag: true }), then
    // parseArgs, then the verified-owner gate (tools/payout-owner-gate.js), all before any client
    'payout-payee',
    // PAYOUTS S8 — the owner's CAI activation CLI (dry run unless --apply): requireProject({ requireFlag: true }), then parseArgs, then the
    // verified-owner gate (tools/payout-owner-gate.js), all before any client
    'sherpa-cai',
    // PAYOUTS S7 — the owner's payout CLIs (dry run unless --apply --plan): the stated-project check, requireProject({ requireFlag: true }),
    // then parseArgs, then the verified-owner gate (tools/payout-owner-gate.js), all before any client (tools/payout-pay-core.js runCli)
    'payout-batch', 'payout-confirm',
    // PAYOUTS S10 — the owner's disputes CLIs: the admin count (read-only) and the held-init resume (dry run unless --apply; finishOpen only):
    // requireProject({ requireFlag: true }), then parseArgs, then the verified-owner gate (tools/payout-owner-gate.js), all before any client
    'dispute-admin-count', 'dispute-resume-held',
    // PLAN-anuncio-ledger r5 §5 — the owner's Anuncio CLI (waive on an existing hold; dry run unless --apply): the stated-project check,
    // requireProject({ requireFlag: true }), then parseArgs, then the verified-owner gate (tools/payout-owner-gate.js), all before any client
    'payout-anuncio',
    // D4-c2b operator CLIs — requireProject({ requireFlag: true }): --project mandatory, an inherited project variable alone refuses
    'ack-identity-finding', 'record-evidence-boundary',
    // per-product extras gate 0: the READ-ONLY live export (active version + public menu) for the advisor's parity run
    'extras-export-live',
    // INTL PHONE S-core step 3 — the READ-ONLY phone census (counts only) the owner runs before flipping config/phone_wire_strict
    'phone-census',
    // PIN ROLLOUT (PLAN-5f-pin-config-validator-rollout) — the owner's rollout-stage CLI (dry run unless --apply; its one write is the
    // core's transaction) and the READ-ONLY pre-deploy preflight (one read, classifications and counts only): each runs
    // requireProject({ requireFlag: true }) first, before any client
    'set-delivery-pin-rollout', 'delivery-pin-preflight',
    // V-7 driver phone census — READ-ONLY, counts only (drivers the customer app can be given a dialable number for)
    'driver-phone-census',
    // G7a A0 — the owner's one-time id-claim seed (dry run unless --apply; create-once claims, then the marker):
    // requireProject({ requireFlag: true }) first, before any client
    'id-claims-seed',
    // DISH PHOTOS A2 step 12b — the owner's one-time legacy backfill (dry run + contact sheet; --apply owner-only): requireProject({ requireFlag: true }) first
    'photos-legacy-backfill',
    // DISH PHOTOS E4 (3) — the owner's real-GCS create-only acceptance check (--yes writes ONE throwaway object, deletes only its own
    // generations): requireProject({ requireFlag: true }) before any client
    'photo-create-only-check',
    // H1c step 0 — the owner-run hardware-gate sender (ONE data-only FCM message; no database read or write):
    // requireProject({ requireFlag: true }) before any client
    'handheld-push-probe',
    // MANUAL FACTURA (PLAN-manual-factura r3) — the owner's issue / status / void CLI (preview unless --apply): requireProject({ requireFlag: true }) before any client
    'manual-factura',
    // TRACKER FIXES — the owner-run flag-transition tool: requireProject({ requireFlag: true }) before any client
    'tracker-reconcile',
    // PLAN 4 r3 §8.2 — the additive menu-structure migration (dry run by default; --write is the owner's):
    // requireProject({ requireFlag: true }) before any client
    'migrate-menu-structure',
    // S7a directory — the presentation writer: requireProject({ requireFlag: true }) before any client, then the RTDB target
    // is bound to the stated project (an inherited FB_DATABASE_URL naming another database REFUSES; directory.test cell 9)
    'seed-presentation',
    // PLAN-guest-checkout-server S3c — the owner/ops platform legal CLI (platform_config/legal; DRY RUN unless --apply):
    // requireProject({ requireFlag: true }) before any client
    'platform-legal',
    // security backlog r2 — the one-time owner migration (revived accounts' stale tombstones; DRY RUN unless --apply):
    // requireProject({ requireFlag: true }) before any client
    'repair-revived-tombstones', 'ratings-v1-guard',
    // fix/privacy-gaps-5f (Codex #133 HIGH 1) — the one-time owner card fence for accounts deleted before the fence (DRY RUN unless --apply):
    // requireProject({ requireFlag: true }) before any client
    'fence-deleted-cards',
    // owner GO 11-18 (card token off the payment record) — the one-time owner migration payment_sdk.token → payment_sdk_tokens (DRY RUN
    // unless --apply): requireProject({ requireFlag: true }) before any argument or client
    // P5a follow-up — the READ-ONLY identity-usable check (booleans/counts per restaurant; Firestore writes patched to throw):
    // requireProject({ requireFlag: true }) before any client
    'identity-usable-check',
    // convergence §1 — the owner platform-config CLI (portal source ↔ RTDB projection; DRY RUN unless --apply):
    // requireProject({ requireFlag: true }) before argument parsing and before any client
    'platform-config-admin',
    // F-1 (BRIEF-portal-stale-draft-clobber) — the owner's platform-pending stamp CLI (status / clear; DRY RUN unless --apply):
    // strict parseArgs, then requireProject({ requireFlag: true }) before any client
    'platform-pending',
    // PLAN-photos-public-bucket-config r5 §4 step 2 — the owner's READ-ONLY photos-config census (counts + distinct bucket names; no write):
    // requireProject({ requireFlag: true }) before any client; refuses an emulator variable
    'photos-config-census'].map((t) => [F(`tools/${t}.js`), 'prod-cli'])),
  // functions-root production scripts — tools/emu-mixed-guard.js before initializeApp (driven: mixed ⇒ refuse)
  [F('publish-menus.mjs')]: 'prod-script', [F('seed-kitchen-staff.mjs')]: 'prod-script', [F('seed_identity.js')]: 'prod-script',
  [F('scripts/backfill-driver-push.js')]: 'prod-script', [F('scripts/backfill-driver-accounts.js')]: 'prod-script', [F('scripts/set-driver-enforcement-mode.js')]: 'prod-script', [F('scripts/test-ingest.js')]: 'prod-script', [F('ready-time-quality-run.js')]: 'prod-script',
  // GCP-COST SIMPLIFY §S3 — the owner's one-time P1a bounded-read parity PROOF (read-only); driven below (--dry-run, no signal ⇒ refuse before any client)
  [F('tools/p1a-equivalence.js')]: 'prod-read-only: owner one-time P1a parity PROOF — --live opens a NAMED Admin app via applicationDefault at the PINNED project (resolvedProject() other than xpizza-delivery ⇒ refuse wrong_project before the SDK) + the pinned RTDB_ORIGIN, and reads /orders + /tasks READ-ONLY BY CONSTRUCTION through the roDb facade (every mutator throws at property access; --self-test proves it); --dry-run refuses unless FIREBASE_DATABASE_EMULATOR_HOST is set, and --live REFUSES when that var IS set (an emulator override would redirect the pinned prod URL — Codex #827 P2-4) — both driven below; no deploy, no write; firebase-admin is lazy, the pure core + facade-refusal driven by tools/p1a-equivalence.test.js',
  [F('tools/p1a-equivalence.test.js')]: 'lib: GCP-COST §S3 P1a parity-proof unit test — its CLI cells SPAWN tools/p1a-equivalence.js with GOOGLE_CLOUD_PROJECT / FIREBASE_DATABASE_EMULATOR_HOST set to prove the CLI refuses a wrong project, a no-signal --dry-run, and an emulator-override --live (Codex #827 P2-4) BEFORE any client; the test itself opens no client (the replay facade + an in-memory fixture only; firebase-admin is never loaded in-process)',
  // deployed / library code (not executables on their own)
  [F('lib/admin.js')]: 'lib: the deployed Admin app — validator in its emulator branch (emulator-endpoint.test cells 1-8)',
  [F('driver-accounts-backfill.lib.js')]: 'lib: PURE backfill data + record builder + authRtdbCoherent(emuMode, authEmuHostSet) predicate — no client; FIREBASE_AUTH_EMULATOR_HOST appears only in a comment (codex r1 P1-6)',
  [F('lib/svc-assigner.js')]: 'lib: the narrowly-privileged svc-assigner Admin app (S1a §3) — lazy, named, singleton; created on first handler use, never at module load, so the one-default-app invariant (portal-split) holds; getDatabase() auto-redirects under the emulator host',
  [F('lib/emulator-endpoint.js')]: 'lib: the validator itself', [F('deploy/emu-ns.js')]: 'lib: emuDatabaseURL → validateRtdbUrl (strict)',
  [F('test/_emulator-required.js')]: 'lib: the suite/harness guard',
  [F('test/_graph-parity.js')]: 'lib: THE base-vs-candidate trace harness (PAYOUTS S8b-L Codex #638 P2-2), required only by *.emulator.test.js suites behind _emulator-required + emulator-run; it opens NO client of its own (the caller passes its emulator handles) and wipe() REFUSES unless the RTDB url and FIRESTORE_EMULATOR_HOST are loopback; never executed directly',
  [F('test/_rtdb-race-harness.js')]: 'lib: the RTDB race harness (PLAN-rtdb-get-once-race r9) — IN-MEMORY: the Admin bundle\'s socket is replaced by a captured wire (establishConnection_), lib/admin.js is pre-cached on a harness default app, and fetch / http / https FAIL CLOSED before index.js loads; FIREBASE_DATABASE_EMULATOR_HOST=127.0.0.1:9 only selects owner auth and is never dialled',
  [F('test/_kds-sdk-loader.mjs')]: 'lib: F2 Q2 test-only kitchen-SDK loader, imported only by *.emulator.test.mjs suites (behind _emulator-required + emulator-run); it connects the npm SDK ONLY to FIREBASE_DATABASE_EMULATOR_HOST and is never executed directly', [F('tools/emu-mixed-guard.js')]: 'lib: the CLI mixed-signal guard',
  [F('tools/require-project.js')]: 'lib: project guard + mixed-signal guard', [F('tools/emulator-run.js')]: 'lib: the launcher',
  [F('tools/payout-payee.test.js')]: 'lib: PAYOUTS S2 unit test — its CLI-EXEC cell SPAWNS tools/payout-payee.js with FIREBASE_DATABASE_EMULATOR_HOST set to an unreachable 127.0.0.1:1 to prove the owner gate refuses the emulator principal BEFORE any client; the test itself opens no client (an in-memory model only)',
  [F('fiscal/sherpa-issuer.test.js')]: 'lib: PAYOUTS S8 unit test — its CLI-EXEC cell SPAWNS tools/sherpa-cai.js with FIREBASE_DATABASE_EMULATOR_HOST set to an unreachable 127.0.0.1:1 to prove the project guard + owner gate refuse before any client (no data I/O); every other cell runs over the honest in-memory RTDB model',
  [F('tools/principal.js')]: 'lib: the owner CLIs\' credential identity (moved from order-control; PAYOUTS S2) — reads FIREBASE_DATABASE_EMULATOR_HOST only to report the emulator source, which the payout owner gate refuses; never a client',
  [F('tools/rtdb-shallow.js')]: 'lib: G7a A0 shallow key lister (READ-ONLY REST `shallow=true`, keys only) — never executed directly; it takes the caller\'s already-initialised app (the id-claims seed CLI, after requireProject) and reads FIREBASE_DATABASE_EMULATOR_HOST only to address the emulator exactly as the SDK does; driven against the real emulator by the suites that seed through test/_seed-id-claims.js',
  [F('tools/firestore-ids.js')]: 'lib: G7a A0 paged Firestore id lister (READ-ONLY REST documents.list: pageSize, showMissing, an id-only mask) — never executed directly; it takes the caller\'s already-initialised app (the id-claims seed CLI, after requireProject) and reads FIRESTORE_EMULATOR_HOST only to address the emulator exactly as the SDK does; driven against the real emulator by the suites that seed through test/_seed-id-claims.js',
  [F('test/_seed-id-claims.js')]: 'lib: G7a A0 test-world seeding helper, required only by test suites — it reads FIRESTORE_EMULATOR_HOST only to choose the real REST pager for an emulator handle over the in-memory one; it opens no client of its own and is never executed directly',
  [F('tools/emu-cmd-wrapper.js')]: 'lib: the marked suite wrapper — spawned only by the launcher; reads the run\'s own Firestore host to load its rules (emu-alloc.test cell 10 + the real proof)',
  [F('index.js')]: 'lib: the deployed entry — its Admin app is lib/admin.js (guarded)', [F('portal/functions.js')]: 'lib: the deployed portal entry — lib/admin.js',
  [F('portal/reset-draft.js')]: 'lib: deployed portal module — lib/admin.js',
  [F('portal/ops-functions.js')]: 'lib: the deployed portal branch-ops entry (PORTAL-UI 1a) — lib/admin.js',
  [F('payouts/pagos-functions.js')]: 'lib: the deployed portal «Pagos» read entry (PAYOUTS S11) — lib/admin.js',
  [F('payouts/dispute-functions.js')]: 'lib: the deployed disputes handlers + worker (PAYOUTS S10), wrapped by index.js — lib/admin.js',
  [F('photos/functions.js')]: 'lib: the deployed dish-photos entry (DISH PHOTOS A1, isolated group) — lib/admin.js',
  [F('delivery/pricing-admin-functions.js')]: 'lib: the deployed owner-only «Envío» pricing entry (delivery pricing app-only) — lib/admin.js',
  [F('admin/functions.js')]: 'lib: the deployed Sherpa-admin «Restaurantes» reads + the merchant getSherpaSettings entry (G6 S1) — lib/admin.js',
  [F('marketing/functions.js')]: 'lib: the deployed portal «Marketing» offer entry (PLAN-3a-marketing-server steps 1–2) — lib/admin.js', [F('access/team-http.js')]: 'lib: the deployed portal «Equipo» team entry (PLAN-portal-membership; its own isolated group since P2a §2) — lib/admin.js',
  [F('merit/functions.js')]: 'lib: the deployed merit entry (getMerchantLevel / get+setMeritConfig / meritNightly, PLAN-merit-server-r0) — lib/admin.js',
  [F('cors-preflight.test.js')]: 'unit: proven loopback-only, off-band (emulator-endpoint.test cell 8)',
  [F('memory-floor.guard.test.js')]: 'unit: loads index.js only to read each export\'s __endpoint options; no handler runs, and the import itself is proven network-free (emulator-endpoint.test cell 8: index.js full load)',
  [F('photos/photos-config-wiring.test.js')]: 'unit: every scenario in a fresh child under tools/egress-guard.js (loopback-only; any refusal fails the test), offline — index.js / publish-io / the CLIs are only LOADED or run to their pre-client refusal or dry run; the only fake I/O is in-process (no client call reaches anything)',
  [F('deploy-params.guard.test.js')]: 'unit: loads index.js in an env-scrubbed child under tools/egress-guard.js (loopback-only; any refusal fails the test) and reads params.declaredParams only — no handler is invoked, no client call made',
  [F('tools/portal-split.js')]: 'lib: source-TEXT fold (the initializeApp is a string it rewrites, no runtime Admin)',
  [F('tools/deploy-env-guard.js')]: 'lib: reads deploy env KEY NAMES only, no client',
  [F('tools/secret-env.js')]: 'lib: R3 credential scrub — names env KEYS (and reads .env KEY NAMES only) to DELETE them from a test process env; no client, no value read or printed',
  [F('tools/portal-latency-probe.js')]: 'prod-measurement: HTTP to the DEPLOYED functions by design (token-authenticated); no Admin client, emulator vars do not reach it',
  [F('tools/portal-latency-probe.test.js')]: 'unit: the probe over an INJECTED fetch that forwards to its own 127.0.0.1 server (the pinned destination is only an asserted string); its probe-run CLI children run under tools/egress-guard.js (loopback-only) and only into pre-request refusals; summarize / warm-guard children have no request path (local files + the fake gcloud) — no request leaves loopback, no credential',
  // tests that never contact a database (fakes / stubs / text), each verified
  [F('rtdb-init.test.js')]: 'unit: proven loopback-only, off-band (emulator-endpoint.test cell 8)',
  [F('merit/rewards-roundtrip.test.js')]: 'unit: a demo-project Admin app (demo-merit-rt) put OFFLINE (goOffline) before any write — its own local write is read back through once(\'value\') to use the SDK\'s node serialization; no connection opens (Codex #811 #6: run with every net.Socket connect / dns.lookup counted under tools/egress-guard.js: 0 attempts)',
  [F('merchant/_fake-db.test.js')]: 'unit: the fake-db parity cell builds query REFS on a demo-project Admin app (demo-fdb) to compare construction refusals with the real SDK — construction only, no read / write / listener, so no connection opens (run under tools/egress-guard.js: 0 attempts; merit group 12-12)',
  // INTL codex r1 #2 — the real requestOtp in-process over a STUBBED getDatabase (every read hangs; the first reservation throws), no send reached
  [F('test/_prior-staff-push-run.js')]: 'unit helper (B3 mixed-version cell): runs ONE prior-release staff-push trigger over getDatabase stubbed to the honest RTDB model seeded from a JSON world; web-push sendNotification stubbed — no network, no credential',
  [F('staff-push-delivery.test.js')]: 'unit: drives the real staff-push triggers over getDatabase stubbed to the honest RTDB model; web-push sendNotification stubbed (captures endpoints, no send) — no network, no credential',
  [F('account-delete.test.js')]: 'unit: drives the real deleteAccount / pruneInactiveAccounts over a stubbed getDatabase (the honest RTDB model) and a stubbed getAuth (verify + revoke) — no network, no credential',
  [F('intl-otp-endpoint.test.js')]: 'unit: drives the real requestOtp over a stubbed getDatabase (reads hang, the first reservation throws; no send) — no network, no credential',
  [F('stats/stats-volume.test.js')]: 'unit: a named app over catalog/firestore-fake — no network',
  [F('stats/stats-job.test.js')]: 'unit: initializeApp appears in a source string under test', [F('catalog/project-guard.test.js')]: 'unit: drives require-project refusals (no data I/O)',
  [F('tools/brands-admin.test.js')]: 'unit: drives the brands CLI into require-project refusals — dead-port hosts, no credential (no data I/O)',
  [F('directory/directory.test.js')]: 'unit: drives tools/seed-presentation.js into its database-target refusal under tools/no-connect.js (asserts zero connects; it scrubs emulator vars, sets a foreign FB_DATABASE_URL); every other cell uses in-memory fakes',
  [F('tools/branches-admin.test.js')]: 'unit: drives the branches CLI into require-project refusals — dead-port hosts, no credential (no data I/O)',
  [F('tools/access-census.test.js')]: 'unit: drives the access-census CLI into require-project refusals — dead-port hosts, no credential (no data I/O)',
  [F('tools/kitchen-roster.test.js')]: 'unit: drives the kitchen-roster CLI into require-project refusals — dead-port hosts, no credential (no data I/O)',
  [F('tools/audience-backfill.test.js')]: 'unit: offer-audience — drives the marker-backfill CLI into require-project refusals — dead-port RTDB host, void credentials (no data I/O); the core runs over an in-memory fake',
  [F('tools/driver-return-backfill.test.js')]: 'unit: drives the return-backfill CLI into require-project refusals — dead-port RTDB host, void credentials (no data I/O); the core runs over an in-memory fake',
  [F('tools/ledger-shadow-report.test.js')]: 'unit: drives the ledger-shadow-report CLI into argument / require-project refusals — dead-port RTDB host, void credentials (no data I/O); the core runs over the honest model',
  [F('_honest-rtdb-model.test.js')]: 'unit: the Admin SDK only VALIDATES query bounds (synchronous, before any network) for the HRM-BOUNDS differential — an app on a dead-port database URL, never connected, deleted after',
  [F('tools/set-commission-rate.test.js')]: 'unit: drives the set-commission-rate CLI into require-project / argument refusals — dead-port RTDB host, void credentials (no data I/O); the core runs over an in-memory fake',
  [F('tools/set-driver-rate.test.js')]: 'unit: drives the set-driver-rate CLI into require-project / argument refusals — dead-port RTDB host, void credentials (no data I/O); the core runs over an in-memory fake',
  [F('tools/identity-factura-flag.test.js')]: 'unit: drives the factura-flag CLI into require-project refusals — dead-port RTDB host, void credentials (no data I/O); the core runs over an in-memory fake',
  [F('tools/identity-display-name.test.js')]: 'unit: drives the CLI\'s require-project refusals (no data I/O); its spawned CLI is pointed at a dead loopback RTDB port with void credentials',
  [F('catalog/identity-integrity-guards.test.js')]: 'unit: drives the two c2b prod CLIs into require-project refusals — dead-port hosts, no credential (no data I/O)',
  [F('tools/cert-rid-form.test.js')]: 'unit: spawns the three --rid= cert/recovery CLIs into their wrong-form refusal before any client, and the right form into the nonexistent-credential stop — dead-port hosts, never --apply (no data I/O)',
  [F('tools/registered-roster.test.js')]: 'unit: the roster over a fake registry; spawns the three cert/recovery CLIs with a locally generated never-registered key and BOTH data hosts on the dead loopback 127.0.0.1:1, never --apply — they refuse on the unreadable registry before any catalog read (no data I/O)',
  [F('tools/record-evidence-boundary-args.test.js')]: 'unit: drives the boundary CLI into its argument refusals before any client, and one accepted run into the void-credential refusal — dead-port hosts, no credential, never --apply (no data I/O)',
  [F('test/identity-coverage.test.js')]: 'unit: the coverage core over an injected builder and the real builder on the in-memory Firestore fake; spawns the usable-check CLI only into its pre-client argument/file refusals with a nonexistent credential and no emulator hosts (no data I/O)',
  [F('test/identity-usable-check.test.js')]: 'unit: a NAMED never-connected Admin app whose writes are refused synchronously by the class guards (no op reaches the network), the real manifest builder over catalog/firestore-fake, and CLI refusals before any client (no data I/O)',
  [F('tools/verify-first-group.test.js')]: 'unit: drives the CLI\'s require-project + argument refusals before any client (no data I/O); its spawned CLI points at a dead loopback RTDB port with void credentials',
  [F('test/kds-writer-capture.mjs')]: 'unit: a STUB initializeApp (returns {})', [F('portal/portal-split.test.js')]: 'unit: fold-guard text',
  [F('portal/ops-split.test.js')]: 'unit: static require closure + module-load checks only — no handler is invoked; its emulator hosts are DELETED or set to the dead loopback 127.0.0.1:1 (no data I/O)',
  [F('portal/p2a-split.test.js')]: 'unit: fresh-child index.js loads (routing, static closure, full-load identity) + preflight and plain UNAUTHENTICATED requests through the real exported handlers on a loopback server — no credential; the database + Firestore hosts are the NULL endpoint 127.0.0.1:1 (lib/emulator-endpoint refuses any use), auth unset, every child under tools/egress-guard.js (loopback only: no data I/O, no egress)',
  [F('tools/photo-create-only-check-core.js')]: 'lib: PURE core of the owner create-only check — names the storage-emulator variables only to REFUSE them (codex r1); no client, no I/O of its own (the CLI injects the bucket)',
  [F('tools/photo-create-only-check-core.test.js')]: 'unit: fake buckets + ONE real-SDK cell against its OWN loopback server (127.0.0.1, ephemeral port; STORAGE_EMULATOR_HOST deleted for the cell and restored) — no data I/O, no egress (green under tools/egress-guard.js)',
  [F('photos/gcs-store.test.js')]: 'unit: fake buckets + ONE real-SDK cell against its OWN loopback server (127.0.0.1, ephemeral port; STORAGE_EMULATOR_HOST deleted for the cell and restored) — no data I/O, no egress (green under tools/egress-guard.js)',
  [F('photos/photos-split.test.js')]: 'unit: child index.js loads + a static require closure only — no handler is invoked; every emulator host var is DELETED in the children (no data I/O)',
  [F('pselfupdate-client.test.js')]: 'unit: injected fetch, no network', [F('pselfupdate-wrapper-lint.test.js')]: 'unit: lints source text',
  'order-control-client.test.mjs': 'unit: injected fetch, no network',
  [F('tools/emulator-endpoint.test.js')]: 'test of this guard family', [F('tools/emulator-ports.guard.test.js')]: 'test of this guard family',
  [F('tools/deploy-env-guard.test.js')]: 'test of this guard family', [F('tools/endpoint-census.guard.test.js')]: 'this file',
  // R3 contract HARNESS modules — loaded only by contract/*.emulator.test.* suites, which refuse before any client (driven above)
  [F('contract/scheduler.js')]: 'lib: R3 harness (scheduler) — loaded only by contract suites, after their emulator guard',
  [F('contract/rtdb-adapter.js')]: 'lib: R3 harness (staff-page Firebase adapter on Admin) — loaded only by contract suites, after their emulator guard',
  [F('contract/form-router.js')]: 'lib: R3 harness (in-process HTTP to the real handlers on 127.0.0.1) — loaded only by contract suites, after their emulator guard',
  [F('test/_web-sdk-loader.mjs')]: 'lib: test-only client-SDK loader — imported only by *.emulator.test.* suites after their emulator guard; makeWebSdkLoader throws without FIREBASE_DATABASE_EMULATOR_HOST and only ever connects to that loopback emulator',
  'scripts/backfill-pickup-completion.mjs': 'prod-only root script, RTDB ONLY: no second service to mix; an inherited RTDB host var can only redirect AWAY from production',
};

// ── the observer ───────────────────────────────────────────────────────────────────────────────────────────────────
const SCRUB = ['FUNCTIONS_EMULATOR', 'FIRESTORE_EMULATOR_HOST', 'FIREBASE_FIRESTORE_EMULATOR_ADDRESS', 'FIREBASE_DATABASE_EMULATOR_HOST', 'FIREBASE_EMULATOR_HUB',
  'XPIZZA_EMU_OFFSET', 'XPIZZA_EMU_SERVICES', 'XPIZZA_EMU_DEAD', 'XPIZZA_EMU_RUN', 'FUNCTION_TARGET', 'FIREBASE_CONFIG', 'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'CREATEORDER_URL', 'FB_DATABASE_URL', 'PROBE_TARGET', 'READINESS_TARGET'];
function observe(args, extra, { cwd = FN } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-census-'));
  try {
    const env = { ...process.env };
    for (const k of SCRUB) delete env[k];
    Object.assign(env, extra, { NO_CONNECT_DIR: dir, HOME: os.tmpdir() });   // HOME: no ADC file can be picked up
    env.NODE_OPTIONS = `${(env.NODE_OPTIONS || '').replace(/--require[= ]\S*count-marks\.js/g, '')} --require ${NO_CONNECT}`.trim();
    const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 60000, env });
    const recs = fs.readdirSync(dir).filter((f) => f.endsWith('.rec')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean));
    return { r, recs, connects: recs.flatMap((l) => l.filter((x) => x.startsWith('CONNECT '))), spawns: recs.flatMap((l) => l.filter((x) => x.startsWith('SPAWN '))) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const refusedClean = (x, label) => {
  assert.ok(typeof x.r.status === 'number' && x.r.status !== 0 && x.r.signal === null, `🔴 ${label}: did not refuse (exit ${x.r.status}, signal ${x.r.signal})\n${(x.r.stdout + x.r.stderr).slice(-700)}`);
  assert.match(x.r.stderr || '', /^[ \t]*(?:🔴 REFUSED —|🛑 REFUSING TO RUN —)/m, `🔴 ${label}: no anchored refusal banner\n${(x.r.stderr || '').slice(-700)}`);
  assert.deepStrictEqual(x.connects, [], `🔴 ${label}: contacted ${x.connects.join(', ')} before refusing`);
  assert.deepStrictEqual(x.spawns, [], `🔴 ${label}: launched ${x.spawns.join(', ')} before refusing`);
};

const P = EE.planPorts(70);
const lo = (p) => `127.0.0.1:${p}`;
const MIXED = { FIRESTORE_EMULATOR_HOST: lo(P.firestore) };                                    // RTDB absent ⇒ that half = PROD
const MIXED_DB = { FIREBASE_DATABASE_EMULATOR_HOST: lo(P.database), FB_DATABASE_URL: 'https://xpizza-delivery-default-rtdb.firebaseio.com' };
const FOREIGN = { FIRESTORE_EMULATOR_HOST: 'evil.example:8080', FIREBASE_DATABASE_EMULATOR_HOST: 'evil.example:9000' };

(async () => {
  // 1. COMPLETE: every semantic match is classified; no stale entries
  const found = discover();
  const unclassified = [...found.keys()].filter((f) => !SUITE.test(f) && !D[f]);
  assert.deepStrictEqual(unclassified, [], `🔴 ${unclassified.length} endpoint-touching executable(s) have NO disposition — classify each (and drive it if it can reach a database):\n  ${unclassified.map((f) => `${f} [${found.get(f)}]`).join('\n  ')}`);
  const stale = Object.keys(D).filter((f) => !found.has(f));
  assert.deepStrictEqual(stale, [], `🔴 dispositions for files that no longer match: ${stale.join(', ')}`);
  const suites = [...found.keys()].filter((f) => SUITE.test(f)).length;
  ok(`semantic census: ${found.size} executables touch an Admin app / emulator or prod-URL variable / functions URL — ${suites} emulator suites (driven by the ports guard) + ${Object.keys(D).length} classified here, 0 unclassified, 0 stale`);

  const rel = (f) => path.relative(FN, path.join(REPO, f));
  // 2. HARNESSES: no signal / foreign / half-configured ⇒ refuse before any client
  const HARNESS_EXTRA = {
    [F('deploy/emulator-e2e.js')]: { CREATEORDER_URL: `http://127.0.0.1:${P.functions}/demo-xpizza/us-central1/createOrder`, GCLOUD_PROJECT: 'demo-xpizza' },
    [F('deploy/config-read-probe.js')]: { CREATEORDER_URL: `http://127.0.0.1:${P.functions}/demo-xpizza/us-central1/createOrder`, INTAKE_SECRET: 's', PROBE_STAMP: 'r1-stamp-0123456789abcdef', GCLOUD_PROJECT: 'demo-xpizza' },
    [F('test/_kds-writer-worker.js')]: { __args: ['/nonexistent-args.json'] },
    [F('test/emu-isolation.proof.js')]: { __args: ['inside', os.tmpdir(), 'X'] },
    [F('tools/menus-identity-publish.js')]: { __args: ['--project', 'xpizza-delivery'] },
    [F('test/tracker-measure.mjs')]: { __args: ['--flag', 'off', '--out', path.join(os.tmpdir(), 'tracker-measure-census.json')] },
  };
  let driven = 0;
  for (const [f, kind] of Object.entries(D).filter(([, k]) => k === 'harness' || k === 'harness-selflaunch')) {
    const { __args = [], ...extra } = HARNESS_EXTRA[f] || {};
    const shapes = [['FOREIGN', FOREIGN], ['HALF (Firestore only)', MIXED], ['HALF (RTDB only)', { FIREBASE_DATABASE_EMULATOR_HOST: lo(P.database) }]];
    if (kind === 'harness') shapes.unshift(['NO signal', {}]);
    for (const [shape, env] of shapes) { refusedClean(observe([rel(f), ...__args], { ...extra, ...env }), `${f} under ${shape}`); driven += 1; }
  }
  ok(`${driven} harness runs refuse before any client: every emulator-only harness under no-signal / foreign / both half-configured shapes (the KDS parent's no-signal case self-launches the runner by design, so it is driven with the other three)`);

  // 3. PROD CLIs (require-project) + functions-root PROD SCRIPTS: mixed signals ⇒ refuse; no signal ⇒ unchanged
  const ARGS = {
    [F('scripts/test-ingest.js')]: ['https://us-central1-xpizza-delivery.cloudfunctions.net/ingestDriverLocation', 'UID'],
    [F('tools/platform-pending.js')]: ['status', '--rid', 'x_pizza'],
    [F('tools/ledger-shadow-report.js')]: ['--start', '2026-11-10T12:00', '--from', '2026-11-12', '--to', '2026-11-13'],   // valid arguments, so the run reaches requireProject (not the argument refusal)
  };
  const EXTRA = { [F('seed_identity.js')]: { ULTRAMSG_INSTANCE_ID: 'instanceX' } };
  let cli = 0;
  for (const [f] of Object.entries(D).filter(([, k]) => k === 'prod-cli' || k === 'prod-script')) {
    for (const [shape, env] of [['MIXED (Firestore emulator, RTDB prod)', MIXED], ['MIXED (RTDB emulator, Firestore prod)', MIXED_DB], ['FOREIGN', FOREIGN]]) {
      const x = observe([rel(f), ...(ARGS[f] || []), '--project', 'xpizza-delivery'], { ...(EXTRA[f] || {}), ...env, GOOGLE_CLOUD_PROJECT: 'xpizza-delivery' });
      refusedClean(x, `${f} under ${shape}`);
      cli += 1;
    }
  }
  ok(`${cli} production CLI/script runs: every require-project CLI and every functions-root production script REFUSES mixed (either half emulated, the other prod) and foreign signals before any client`);

  // 3b. (a) S1a r7 P2 — test-ingest is EMULATOR-ONLY (retired from prod; it opens/replaces driver shifts via
  //     unrestricted Admin). A NO-SIGNAL production run is refused before any client. (Mixed/foreign signals are
  //     refused as incoherent in section 3 above; a coherent local emulator is its only allowed shape.)
  //     (b) DOTENV INJECTION: every require-project CLI that loads dotenv AFTER its early check is run from a directory
  //     whose .env introduces a FOREIGN Firestore host — the client-construction re-check must refuse before any client.
  {
    const coherent = { FIRESTORE_EMULATOR_HOST: lo(P.firestore), FIREBASE_DATABASE_EMULATOR_HOST: lo(P.database), XPIZZA_EMU_OFFSET: '70' };
    // S1a r7 P2 — test-ingest is now EMULATOR-ONLY (retired from prod): a NO-SIGNAL production run is refused before any client.
    refusedClean(observe([rel(F('scripts/test-ingest.js')), 'https://us-central1-xpizza-delivery.cloudfunctions.net/ingestDriverLocation', 'UID'], {}), 'test-ingest under NO signal (emulator-only, refuses a production run)');
    // GCP-COST §S3 — the P1a parity proof is READ-ONLY and prod-pinned; its --dry-run refuses before any client when the emulator
    // host is unset (the SCRUB above removes it). Bespoke drive (not refusedClean): the tool uses its own JSON refuse(), not the
    // shared banner guard, so this asserts the same guarantee — exit 2, the fixed reason, zero connects, zero spawns before refusing.
    {
      const x = observe([rel(F('tools/p1a-equivalence.js')), '--dry-run'], {});
      assert.ok(x.r.status === 2 && x.r.signal === null, `🔴 p1a-equivalence --dry-run (no emulator signal) did not exit 2\n${(x.r.stdout + x.r.stderr).slice(-500)}`);
      assert.match(x.r.stderr || '', /emulator_host_unset/, '🔴 p1a-equivalence --dry-run did not name the fixed refusal reason');
      assert.deepStrictEqual([x.connects, x.spawns], [[], []], `🔴 p1a-equivalence --dry-run contacted or launched something before refusing: ${x.connects.join(',')} / ${x.spawns.join(',')}`);
      // GCP-COST §S3 / Codex #827 P2-4 — --live must REFUSE an emulator override (the SDK would redirect the pinned prod
      // RTDB URL to FIREBASE_DATABASE_EMULATOR_HOST, certifying emulator data as production). Even with the project pin
      // satisfied (GOOGLE_CLOUD_PROJECT=xpizza-delivery), the refusal fires BEFORE any client: exit 2, fixed reason, zero connects/spawns.
      const y = observe([rel(F('tools/p1a-equivalence.js')), '--live'], { FIREBASE_DATABASE_EMULATOR_HOST: lo(P.database), GOOGLE_CLOUD_PROJECT: 'xpizza-delivery' });
      assert.ok(y.r.status === 2 && y.r.signal === null, `🔴 p1a-equivalence --live under an emulator override did not exit 2\n${(y.r.stdout + y.r.stderr).slice(-500)}`);
      assert.match(y.r.stderr || '', /emulator_override/, '🔴 p1a-equivalence --live did not name the emulator_override refusal reason');
      assert.ok(!/"mode"\s*:\s*"live"/.test(y.r.stdout || ''), '🔴 p1a-equivalence --live emitted a live report under an emulator override (certified emulator as prod)');
      assert.deepStrictEqual([y.connects, y.spawns], [[], []], `🔴 p1a-equivalence --live contacted or launched something before refusing the emulator override: ${y.connects.join(',')} / ${y.spawns.join(',')}`);
    }
    // per-product extras gate 0 (codex r1 P1-1): the live export pairs a source with the PRODUCTION public menu — a coherent
    // emulator env would pair emulator data with production, so it is production-only too
    refusedClean(observe([rel(F('tools/extras-export-live.js')), '--project', 'xpizza-delivery', '--out', '/tmp/extras-census-never', 'x_pizza'], { ...coherent, GOOGLE_CLOUD_PROJECT: 'xpizza-delivery' }), 'extras-export-live under a COHERENT emulator env (production-only)');
    const DOTENV_CLIS = fs.readdirSync(path.join(FN, 'tools')).filter((f) => f.endsWith('.js'))
      .filter((f) => { const t = fs.readFileSync(path.join(FN, 'tools', f), 'utf8'); return /requireProject\(/.test(t) && /require\('dotenv'\)\.config\(\)/.test(t) && f !== 'require-project.js'; });
    assert.ok(DOTENV_CLIS.length >= 10, `premise — the dotenv-loading require-project CLIs were found (${DOTENV_CLIS.length})`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-dotenv-'));
    fs.writeFileSync(path.join(dir, '.env'), 'FIRESTORE_EMULATOR_HOST=evil.example:8080\n');
    // the arguments / env each needs to REACH client construction (a usage exit would prove nothing about the re-check)
    const ARGS2 = { 'stats-rollup.js': ['backfill', '--from', '2026-01-01', '--to', '2026-01-02'], 'reserved-keys-audit.js': ['--rid=tb_census'] };
    const ENV2 = { 'stats-rollup.js': { STATS_HMAC_SECRET: 'r1-census-dummy-secret-0123456789abcdef' } };
    const passed = [];
    try {
      for (const f of DOTENV_CLIS) {
        const x = observe([path.join(FN, 'tools', f), ...(ARGS2[f] || []), '--project', 'xpizza-delivery'], { GOOGLE_CLOUD_PROJECT: 'xpizza-delivery', ...(ENV2[f] || {}) }, { cwd: dir });
        refusedClean(x, `${f} with a .env that injects a foreign Firestore host AFTER its early check`);
        passed.push(f);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    ok(`test-ingest is emulator-only (a no-signal production run is refused); extras-export-live refuses even a coherent emulator env (production-only); ${passed.length} dotenv-loading require-project CLIs each refuse a .env-injected foreign emulator host at client construction, before any contact (${passed.join(', ')})`);
  }

  // 4. the LATENCY CHILD: portal-speed-proof's `node -e` children load index.js → lib/admin.js refuses mixed/foreign
  {
    for (const [shape, env] of [['HALF', MIXED], ['FOREIGN', FOREIGN]]) {
      const x = observe(['-e', "require('./index.js')"], { ...env, GCLOUD_PROJECT: 'demo-xpizza' });
      assert.ok(x.r.status !== 0 && /EmulatorEndpointError/.test(x.r.stderr) && !x.connects.length && !x.spawns.length, `🔴 the latency child shape under ${shape} did not refuse cleanly\n${x.r.stderr.slice(-500)}`);
    }
    ok('the latency child (index.js loaded under inherited env, as portal-speed-proof spawns it) refuses half-configured and foreign signals in lib/admin.js before any client');
  }
  // 6. codex r3 P2-2 — the client-construction hook FAILS CLOSED if firebase-admin's internals change
  {
    const run = (code) => observe(['-e', code], {});
    const realArm = run("console.log('ARMED', require('./tools/emu-mixed-guard').armClientRecheck('t'))");
    assert.match(realArm.r.stdout, /ARMED true/, `the hook arms on the installed firebase-admin\n${realArm.r.stderr}`);
    assert.deepStrictEqual([realArm.connects, realArm.spawns], [[], []], '🔴 arming (its self-test app) contacted or launched something');
    const renamed = run("require('./tools/emu-mixed-guard').armClientRecheck('t', { adminApp: { initializeApp: () => Object.create({ getOrInitServiceRenamed() {} }), deleteApp: async () => {} } }); console.log('NOT REFUSED')");
    assert.ok(renamed.r.status === 2 && /internals changed; the emulator-safety hook can't arm \(FirebaseApp\.getOrInitService is not a function\)/.test(renamed.r.stderr) && !/NOT REFUSED/.test(renamed.r.stdout), `🔴 a RENAMED initializer did not refuse the CLI\n${renamed.r.stderr}`);
    const unrouted = run("require('./tools/emu-mixed-guard').armClientRecheck('t', { accessors: { firestore: () => {}, database: () => {} } }); console.log('NOT REFUSED')");
    assert.ok(unrouted.r.status === 2 && /did not route through getOrInitService/.test(unrouted.r.stderr), `🔴 accessors that bypass getOrInitService did not refuse the CLI\n${unrouted.r.stderr}`);
    ok('the client-construction hook arms on the installed firebase-admin with zero contact and zero launches; a renamed initializer or accessors that bypass getOrInitService each REFUSE the CLI (exit 2, "firebase-admin internals changed")');
  }
  console.log(`\nendpoint-census: OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('ENDPOINT CENSUS FAILED:', e && e.stack || e); process.exit(1); });
