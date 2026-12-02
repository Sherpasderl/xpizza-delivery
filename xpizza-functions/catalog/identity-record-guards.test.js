'use strict';
// Portal 1D · D4-c1 — the SHIP CONTRACT, structurally (PLAN-D4c1 rev 7 §6). Goldens are computed from
// `git show 2745be5:<file>` (the base this slice was cut from), NEVER from this tree.
//
//   • index.js       = base + EXACTLY two additive blocks (the identity lazy-inits; the three new exports). Every existing
//                      handler — every order-path handler, writeCatalogContextOnMirror, reconcileCatalogContexts — is
//                      byte-identical because the whole file minus those two blocks is byte-identical.
//   • catalog-context.js = base + EXACTLY the §5 zero-kind hunk.
//   • NEW zero-diff pins: pricing-tables.js, identity-bootstrap.js, every order-path module in codex c1 r7's reader census,
//     the D4-a context modules, the publish/migration/backfill tools. (The D4-a pins in context-guards.test.js — incl. the
//     publisher pin on catalog-publish.js — stay UNCHANGED and run in the same chain.)
//   • The new modules write ONLY catalog_ctx/{rid}/{versionId} (one transaction) and their own cursors (CAS); brand-free;
//     bounded; nothing on the order / price path imports them.
const assert = require('assert');
const crypto = require('crypto');
const fsys = require('fs');
const path = require('path');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const ROOT = path.join(__dirname, '..');
const read = (f) => fsys.readFileSync(path.join(ROOT, f), 'utf8');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

try {
  // ── index.js = base + exactly two additive blocks ─────────────────────────────────────────────────────────────
  {
    const BASE_INDEX = '86bd2aab1370089551d9fe488c5ceb7e47866812f8453d949bd8c65005173604';   // 2745be5:xpizza-functions/index.js
    // PORTAL SPEED P1 (PLAN-portal-speed rev 3 §6, comparison 1): the portal split's INVERSE (tools/portal-split.js —
    // every moved region put back from the moved files, the early branch removed) must reproduce the integration
    // parent's index.js EXACTLY. Comparison 2 is the unchanged D4-c1 normalization below, applied to that parent.
    const PARENT_INDEX = '711db74576a3fe720c765e7c88af4738eff03fbde1b8d9fd987a2dfcb8858e09';   // bb37684:xpizza-functions/index.js
    // D4-c5 P1: the order_exists slice's eight index.js hunks reversed on top of the fold (tools/d4c5-inverse.js);
    // D4-c4: the order-control slice's hunks (tools/d4c4-inverse.js) reversed first — it landed on top of D4-c5
    // 1D add-product A: its hunks (tools/addproduct-inverse.js, index.js + the moved blocks) reversed before D4-c4 — it landed on top of D4-c4
    // 1D add-product B: its index.js hunks (tools/addproduct-b-inverse.js) reversed before A's — it landed on top of A
    // Stacked-tracker landed on top of PB-2 → its inverse (tools/stacked-tracker-inverse.js) is reversed on the folded tree before B's;
    // D4-c2b: the monitor's ONE delimited, byte-pinned block (tools/d4c2b-inverse.js) reversed FIRST — it landed on top of the stacked-tracker slice
    const idx = require('../tools/d4c5-inverse').unapplyD4c5(require('../tools/d4c4-inverse').unapplyD4c4(require('../tools/addproduct-inverse').unapplyAddProductFold(require('../tools/addproduct-b-inverse').unapplyAddProductB(require('../tools/stacked-tracker-inverse').unapplyStackedTracker(require('../tools/d4c2b-inverse').unapplyD4c2b(require('../tools/d12b-inverse').unapplyD12bIndex(require('../tools/wacancel-inverse').unapplyWaCancelIndex(require('../tools/extras-inverse').unapplyExtrasIndex(require('../tools/serial3-inverse').unapplySerial3Index(require('../tools/h0-inverse').unapplyH0Index(require('../tools/s1a-inverse').unapplyS1aIndex(require('../tools/a1-inverse').unapplyA1Index(require('../tools/s1b-inverse').unapplyS1bIndex(require('../tools/s5-inverse').unapplyS5Index(require('../tools/h1-inverse').unapplyH1Index(require('../tools/h1c-inverse').unapplyH1cIndex(require('../tools/signup-inverse').unapplySignupIndex(require('../tools/unassign-inverse').unapplyUnassignIndex(require('../tools/tracker-fixes-inverse').unapplyTrackerFixesIndex(require('../tools/release-race-inverse').unapplyReleaseRaceIndex(require('../tools/brand-server-inverse').unapplyBrandServerIndex(require('../tools/dlite-push-inverse').unapplyDlitePushIndex(require('../tools/membership-inverse').unapplyMembershipIndex(require('../tools/portalui-inverse').unapplyPortalUiFold(require('../tools/menu-warm-inverse').unapplyMenuWarmIndex(require('../tools/o1b-inverse').unapplyO1bFold(require('../tools/stackseq-inverse').unapplyStackseqIndex(require('../tools/drvf-inverse').unapplyDrvfIndex(require('../tools/drvc-inverse').unapplyDrvcIndex(require('../tools/wahealth-inverse').unapplyWaHealthFold(require('../tools/formsignal-inverse').unapplyFormSignalIndex(require('../tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('../tools/s3a-inverse').unapplyS3aIndex(require('../tools/s3b-inverse').unapplyS3bIndex(require('../tools/s3c-inverse').unapplyS3cIndex(require('../tools/s5r-inverse').unapplyS5rIndex(require('../tools/s2tip-inverse').unapplyS2tipIndex(require('../tools/s2app-inverse').unapplyS2appIndex(require('../tools/area-inverse').unapplyAreaIndex(require('../tools/formbake-inverse').unapplyFormbakeIndex(require('../tools/s4hours-inverse').unapplyS4HoursIndex(require('../tools/pausa-inverse').unapplyPausaIndex(require('../tools/mem512-inverse').unapplyMem512Index(require('../tools/intl-inverse').unapplyIntlIndex(require('../tools/photos-inverse').unapplyPhotosFold(require('../tools/p5a-inverse').unapplyP5aIndex(require('../tools/pp-inverse').unapplyPpFold(require('../tools/portal-split').foldPortalSplit(undefined, require('../tools/checkout-inverse').unapplyCheckoutIndex(require('../tools/lifecycle-inverse').unapplyLifecycleIndex(require('../tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('../tools/sd-inverse').unapplySdIndex(require('../tools/sb-inverse').unapplySbIndex(require('../tools/tippref-inverse').unapplyTipprefIndex(require('../tools/bdisc-module-inverse').unapplyBdiscModule('index.js', require('../tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('../tools/mrr-module-inverse').unapplyMrrModule('index.js', require('../tools/cpark-module-inverse').unapplyCparkModule('index.js', require('../tools/ratt-module-inverse').unapplyRattModule('index.js', require('../tools/sdkpay-module-inverse').unapplySdkPayModule('index.js', require('../tools/keymode-module-inverse').unapplyKeyModeModule('index.js', require('../tools/frozenkeys-module-inverse').unapplyFrozenKeysModule('index.js', require('../tools/resolvelines-module-inverse').unapplyResolveLinesModule('index.js', require('../tools/reservedkeys-module-inverse').unapplyReservedKeysModule('index.js', require('../tools/s1d-module-inverse').unapplyS1dModule('index.js', require('../tools/s2-module-inverse').unapplyS2Module('index.js', require('../tools/dpao-module-inverse').unapplyDpaoModule('index.js', require('../tools/confirmretire-module-inverse').unapplyConfirmRetireModule('index.js', require('../tools/zones-module-inverse').unapplyZonesModule('index.js', require('../tools/envlim-module-inverse').unapplyEnvlimModule('index.js', require('../tools/statscmp-module-inverse').unapplyStatsCmpModule('index.js', require('../tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('../tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('../tools/salesmulti-module-inverse').unapplySalesMultiModule('index.js', require('../tools/d4-intake-inverse').unapplyD4Module('index.js', require('../tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('../tools/audience-module-inverse').unapplyAudienceModule('index.js', require('../tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('../tools/s1srv-module-inverse').unapplyS1srvModule('index.js', require('../tools/memberreads-module-inverse').unapplyMemberReadsModule('index.js', require('../tools/d3live-module-inverse').unapplyD3liveModule('index.js', require('../tools/s2bext-module-inverse').unapplyS2bextModule('index.js', require('../tools/privacy-module-inverse').unapplyPrivacyModule('index.js', read('index.js')))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))));
    assert.strictEqual(sha(idx), PARENT_INDEX, '🔴 index.js + the portal split do not fold back to the integration parent bb37684 — something beyond the mechanical move changed');
    {   // D4-c2b inverse: non-vacuity (the block is present and removed) + sensitivity (an edit inside it, a second or a missing
        // block, and a byte OUTSIDE it are each caught)
      const { unapplyD4c2b } = require('../tools/d4c2b-inverse');
      // D12b landed on top of D4-c2b: its one delimited block (tools/d12b-inverse.js) is reversed first, so c2b's proofs below
      // see exactly the tree c2b landed on
      const real = require('../tools/d12b-inverse').unapplyD12bIndex(require('../tools/wacancel-inverse').unapplyWaCancelIndex(require('../tools/extras-inverse').unapplyExtrasIndex(require('../tools/serial3-inverse').unapplySerial3Index(require('../tools/h0-inverse').unapplyH0Index(require('../tools/s1a-inverse').unapplyS1aIndex(require('../tools/a1-inverse').unapplyA1Index(require('../tools/s1b-inverse').unapplyS1bIndex(require('../tools/s5-inverse').unapplyS5Index(require('../tools/h1-inverse').unapplyH1Index(require('../tools/h1c-inverse').unapplyH1cIndex(require('../tools/signup-inverse').unapplySignupIndex(require('../tools/unassign-inverse').unapplyUnassignIndex(require('../tools/tracker-fixes-inverse').unapplyTrackerFixesIndex(require('../tools/release-race-inverse').unapplyReleaseRaceIndex(require('../tools/brand-server-inverse').unapplyBrandServerIndex(require('../tools/dlite-push-inverse').unapplyDlitePushIndex(require('../tools/membership-inverse').unapplyMembershipIndex(require('../tools/portalui-inverse').unapplyPortalUiIndex(require('../tools/menu-warm-inverse').unapplyMenuWarmIndex(require('../tools/o1b-inverse').unapplyO1bIndex(require('../tools/stackseq-inverse').unapplyStackseqIndex(require('../tools/drvf-inverse').unapplyDrvfIndex(require('../tools/drvc-inverse').unapplyDrvcIndex(require('../tools/wahealth-inverse').unapplyWaHealthIndex(require('../tools/formsignal-inverse').unapplyFormSignalIndex(require('../tools/driver-ledger-inverse').unapplyDriverLedgerIndex(require('../tools/s3a-inverse').unapplyS3aIndex(require('../tools/s3b-inverse').unapplyS3bIndex(require('../tools/s3c-inverse').unapplyS3cIndex(require('../tools/s5r-inverse').unapplyS5rIndex(require('../tools/s2tip-inverse').unapplyS2tipIndex(require('../tools/s2app-inverse').unapplyS2appIndex(require('../tools/area-inverse').unapplyAreaIndex(require('../tools/formbake-inverse').unapplyFormbakeIndex(require('../tools/s4hours-inverse').unapplyS4HoursIndex(require('../tools/pausa-inverse').unapplyPausaIndex(require('../tools/mem512-inverse').unapplyMem512Index(require('../tools/checkout-inverse').unapplyCheckoutIndex(require('../tools/lifecycle-inverse').unapplyLifecycleIndex(require('../tools/intl-inverse').unapplyIntlIndex(require('../tools/photos-inverse').unapplyPhotosIndex(require('../tools/hostedrace-module-inverse').unapplyHostedRaceModule('index.js', require('../tools/p5a-inverse').unapplyP5aIndex(require('../tools/sd-inverse').unapplySdIndex(require('../tools/sb-inverse').unapplySbIndex(require('../tools/tippref-inverse').unapplyTipprefIndex(require('../tools/bdisc-module-inverse').unapplyBdiscModule('index.js', require('../tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('../tools/mrr-module-inverse').unapplyMrrModule('index.js', require('../tools/cpark-module-inverse').unapplyCparkModule('index.js', require('../tools/ratt-module-inverse').unapplyRattModule('index.js', require('../tools/sdkpay-module-inverse').unapplySdkPayModule('index.js', require('../tools/keymode-module-inverse').unapplyKeyModeModule('index.js', require('../tools/frozenkeys-module-inverse').unapplyFrozenKeysModule('index.js', require('../tools/resolvelines-module-inverse').unapplyResolveLinesModule('index.js', require('../tools/reservedkeys-module-inverse').unapplyReservedKeysModule('index.js', require('../tools/s1d-module-inverse').unapplyS1dModule('index.js', require('../tools/s2-module-inverse').unapplyS2Module('index.js', require('../tools/dpao-module-inverse').unapplyDpaoModule('index.js', require('../tools/confirmretire-module-inverse').unapplyConfirmRetireModule('index.js', require('../tools/zones-module-inverse').unapplyZonesModule('index.js', require('../tools/envlim-module-inverse').unapplyEnvlimModule('index.js', require('../tools/statscmp-module-inverse').unapplyStatsCmpModule('index.js', require('../tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('../tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('../tools/salesmulti-module-inverse').unapplySalesMultiModule('index.js', require('../tools/d4-intake-inverse').unapplyD4Module('index.js', require('../tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('../tools/audience-module-inverse').unapplyAudienceModule('index.js', require('../tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('../tools/s1srv-module-inverse').unapplyS1srvModule('index.js', require('../tools/memberreads-module-inverse').unapplyMemberReadsModule('index.js', require('../tools/d3live-module-inverse').unapplyD3liveModule('index.js', require('../tools/s2bext-module-inverse').unapplyS2bextModule('index.js', require('../tools/privacy-module-inverse').unapplyPrivacyModule('index.js', read('index.js')))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))))));
      assert.notStrictEqual(unapplyD4c2b(real), real, 'non-vacuity: the d4c2b block is present and removed');
      // PROOF (i): the block is the ONLY change c2b makes to index.js — its inverse is the integration base's index.js byte-for-byte
      const C2B_BASE = '2cb5a1c';   // the re-merge integration base (origin/main after R1/R1b/PB-2/stacked-tracker/R1c/PB-3)
      assert.strictEqual(unapplyD4c2b(real), require('child_process').execFileSync('git', ['show', `${C2B_BASE}:xpizza-functions/index.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 }), `🔴 index.js minus the d4c2b block is not ${C2B_BASE}:index.js`);
      assert.throws(() => unapplyD4c2b(real.replace('retryCount: 0 }', 'retryCount: 1 }')), /pinned bytes/, 'an edit INSIDE the block is caught');
      assert.throws(() => unapplyD4c2b(real.replace('exports.sweepStalePending', '/* d4c2b:begin */\n/* d4c2b:end */\nexports.sweepStalePending')), /exactly one/, 'a second block is caught');
      assert.throws(() => unapplyD4c2b(real.replace('/* d4c2b:begin */', '')), /exactly one/, 'a missing delimiter is caught');
      const outside = real.replace('exports.sweepStalePending', 'exports.sweepStalePendinG');
      const fold = (src) => require('../tools/d4c5-inverse').unapplyD4c5(require('../tools/d4c4-inverse').unapplyD4c4(require('../tools/addproduct-inverse').unapplyAddProduct(require('../tools/addproduct-b-inverse').unapplyAddProductB(require('../tools/stacked-tracker-inverse').unapplyStackedTracker(unapplyD4c2b(src))))));
      assert.notStrictEqual(sha(fold(outside)), sha(fold(real)), 'a byte OUTSIDE the block survives the inverse (the parent pin catches it)');
    }
    const cut = (s, startMarker, endMarker) => {
      const a = s.indexOf(startMarker); const b = s.indexOf(endMarker, a);
      assert.ok(a > 0 && b > a, `markers present: ${startMarker.slice(0, 40)}`);
      assert.strictEqual(s.indexOf(startMarker, a + 1), -1, 'each block occurs once');
      return s.slice(0, a) + s.slice(b);
    };
    let base = cut(idx, '// 1D D4-c1 — content-addressed identity records', '\n// Never throws AND never returns null');
    base = base.replace('}\n\n// Never throws AND never returns null', '}\n\n// Never throws AND never returns null');
    base = cut(base, '// 1D D4-c1 — a NEW, separate identity-only trigger', 'exports.sweepStalePending = onSchedule(');
    assert.strictEqual(sha(base), BASE_INDEX, '🔴 index.js changed OUTSIDE the two additive D4-c1 blocks');
    // sensitivity: a one-character change anywhere else is detected
    assert.notStrictEqual(sha(base.replace('exports.createOrder', 'exports.createOrdeR')), BASE_INDEX);
    for (const fn of ['writeIdentityRecordOnMirror', 'reconcileIdentityRecords', 'verifyIdentityRecords']) assert.ok(idx.includes(`exports.${fn} =`), fn);
  }
  ok('index.js = base 2745be5 + EXACTLY two additive blocks (identity lazy-inits; the 3 new exports): every existing handler — createOrder, charge, quotes, writeCatalogContextOnMirror, reconcileCatalogContexts, … — is byte-identical; a one-character change elsewhere is detected');

  // ── catalog-context.js = base + exactly the §5 hunk ───────────────────────────────────────────────────────────
  {
    const BASE_CTX = 'f2b83369fc75dad56bffa0bf3dc0a6489faf30437bd050a1562ae756fda25260';
    const now = read('catalog/catalog-context.js');
    const newHunk = now.slice(now.indexOf('    // (c) — the completeness half of usable-as-identity.'), now.indexOf("      && ids.wellFormed && ids.unique && labels.state === 'complete';"));
    const oldHunk = "    // (c) — the completeness half of usable-as-identity.\n    const complete = certified && coverage.dish.state === 'full' && coverage.extra.state === 'full'\n";
    assert.strictEqual(sha(now.replace(newHunk, oldHunk)), BASE_CTX, '🔴 catalog-context.js changed beyond the zero-kind predicate');
    assert.ok(/const kindComplete = \(c\) => c\.total === 0 \|\| c\.state === 'full';/.test(now));
  }
  ok('catalog-context.js = base + EXACTLY the §5 hunk (`kindComplete = total === 0 || state === "full"` per kind); coverage reporting, certification, ids, labels and integrity are byte-unchanged');

  // ── NEW zero-diff pins ───────────────────────────────────────────────────────────────────────────────────────
  {
    const PINS = {
      'catalog/pricing-tables.js': '6dcb412766a3fb1c401edbf9ef773489304c8912ef6b19a116c97d65c73cecb3',
      'catalog/identity-bootstrap.js': '7768d507029284abe810361e09b09029d2d05bb5308863b86a71263bf8ffe860',
      'menu-pricing.js': 'da097212d15c95553d5c71d12e0e04f6c7756b32ab58ccbe74840eecf76d7b55',
      'rewards-redeem.js': '45452f8b2587345fabaf48f6ef312d414ae4bd743e662f8e6e025820e10b6e43',
      'rewards-redeem-config.js': 'fc8b513041899a3a067f5912e59ddd583d19151afe344224e03cd079abdc5961',
      'rewards-redeem-pricing.js': 'f870fc0d86420cad7d17afce50184dd3a7963676be0269732422fc91d8fb9e9c',
      'reorder-normalize.js': '069f43efaaf2e3cf3218fb4b7d3b92b3e92d725cf6d83f6d16f841cb986dae36',
      'create-order-build.js': 'b767f06f0cebd56fb0c88b8bf9fa03e13f5fad06d10050e79affd5b67758d5a7',
      'rewards-redeem-intake.js': '5afd5198f502178c59e55de1c1264849503299e0870af630b425db05ed8e6a48',
      'createorder-classify.js': '9f9e0d7e4261f8e0cb1320b3568a6ab67a2e49334218651c9161524df2cd6f5e',
      'quote-issue.js': '864fe3648e939c94574285c98ac4c28152c028ba886e069e95908db4aae43b3b',
      'compute-server-net.js': '34da15123209f4ee3cb785f50cfd2a69b6b5b5c95dec07955eddf941f8f3a846',
      'token-gate.js': 'c5f06c2fd7eb38cb17ab36e4157f826c96bc01bb3238a66cc47310b94fd852d3',
      'catalog/context-writer.js': '9ab5bda964e12d8765d6a671aff91cf5936240e4720f8125d1119e8e8d260fe5',
      'catalog/context-source.js': '04276ab1c11172cd8b9d8f0ffe85b2b3d4660838844e58a00a864b2f846a2efc',
      'catalog/context-fk.js': '54d8dcaf9f414f495fb549973fed22b5b921847dd71ead0f26922529c5eb9c11',
    };
    /* 1D D4-c2a (PLAN-D4c2a rev 9 §6 guards): identity-bootstrap.js = this pin + EXACTLY the c2a blocks between the unique
       delimiters; removing them reproduces the pinned sha byte for byte. Every other pin stays whole. */
    const C2A = /[ \t]*\/\* c2a-evidence:begin \*\/[\s\S]*?\/\* c2a-evidence:end \*\/\n?/g;
    const C2A_BLOCKS = { 'catalog/identity-bootstrap.js': 3 };
    // R3-FIX D12 landed later: its exact inverse (tools/d12-inverse.js, proven by d12-wiring.guard) is reversed first
    const { unapplyD12, FILES: D12_FILES } = require('../tools/d12-inverse');
    // D12b landed on top of D12: its exact inverse is reversed FIRST (newest first)
    const { unapplyD12b, FILES: D12B_FILES } = require('../tools/d12b-inverse');
    // per-product extras landed after D12b: its exact module inverse (tools/extras-module-inverse.js, proven by extras-wiring.guard)
    // is reversed FIRST — menu-pricing.js gains only the shared extraPricingKey resolver the eligibility check reads through
    const { unapplyExtrasModule, FILES: EXTRAS_FILES } = require('../tools/extras-module-inverse');
    // PLAN-A A-1 landed last: its exact module inverse (tools/a1-inverse.js, proven by a1-wiring.guard) is reversed FIRST
    const { unapplyA1Module, FILES: A1_FILES } = require('../tools/a1-inverse');
    // DRYRUN R-WIRE (2e): capp (merged newest) innermost, then main's price sync, then A-1
    // S3a envío landed after A-1: its exact module inverse (tools/s3a-module-inverse.js, proven by s3a-wiring.guard) is reversed FIRST
    const { unapplyS3aModule, FILES: S3A_FILES } = require('../tools/s3a-module-inverse');
    // S2-srv-tip landed after S3a: its exact module inverse (tools/s2tip-module-inverse.js, proven by s2tip-wiring.guard) is reversed FIRST
    const { unapplyS2tipModule, FILES: S2T_FILES } = require('../tools/s2tip-module-inverse');
    // order colonia landed after S2-srv-tip (create-order-build.js; tools/area-inverse.js, proven by area-wiring.guard): reversed FIRST
    // DRYRUN R-WIRE (2e): PLAN-avail-identity landed newest — its exact inverse (tools/avail-identity-inverse.js, 6 hunks) is reversed FIRST (innermost)
    const phRead = (f) => require('../tools/photos-module-inverse').unapplyPhotosModule(f, require('../tools/sd-inverse').unapplySdModuleIfAny(f, require('../tools/alertkind-module-inverse').unapplyAlertKindModule(f, require('../tools/bdisc-module-inverse').unapplyBdiscModule(f, require('../tools/psweep-module-inverse').unapplyPsweepModule(f, require('../tools/mrr-module-inverse').unapplyMrrModule(f, require('../tools/cpark-module-inverse').unapplyCparkModule(f, require('../tools/ratt-module-inverse').unapplyRattModule(f, require('../tools/rbrefs-module-inverse').unapplyRbrefsModule(f, require('../tools/sdkpay-module-inverse').unapplySdkPayModule(f, require('../tools/keymode-module-inverse').unapplyKeyModeModule(f, require('../tools/frozenkeys-module-inverse').unapplyFrozenKeysModule(f, require('../tools/resolvelines-module-inverse').unapplyResolveLinesModule(f, require('../tools/reservedkeys-module-inverse').unapplyReservedKeysModule(f, require('../tools/s1d-module-inverse').unapplyS1dModule(f, require('../tools/s2-module-inverse').unapplyS2Module(f, require('../tools/dpao-module-inverse').unapplyDpaoModule(f, require('../tools/kdsnames-module-inverse').unapplyKdsNamesModule(f, require('../tools/secfp-module-inverse').unapplySecFpModule(f, require('../tools/confirmretire-module-inverse').unapplyConfirmRetireModule(f, require('../tools/zones-module-inverse').unapplyZonesModule(f, require('../tools/envlim-module-inverse').unapplyEnvlimModule(f, require('../tools/statscmp-module-inverse').unapplyStatsCmpModule(f, require('../tools/p2aiso-module-inverse').unapplyP2aIsoModule(f, require('../tools/dirwire-module-inverse').unapplyDirwireModule(f, require('../tools/salesmulti-module-inverse').unapplySalesMultiModule(f, require('../tools/d4-intake-inverse').unapplyD4Module(f, require('../tools/mktprice-module-inverse').unapplyMktPriceModule(f, require('../tools/audience-module-inverse').unapplyAudienceModule(f, require('../tools/ledgers1-module-inverse').unapplyLedgerS1Module(f, require('../tools/s1srv-module-inverse').unapplyS1srvModule(f, require('../tools/memberreads-module-inverse').unapplyMemberReadsModule(f, require('../tools/grpid-module-inverse').unapplyGrpidModule(f, require('../tools/s3choice-module-inverse').unapplyS3choiceModule(f, require('../tools/extrasflip-module-inverse').unapplyExtrasflipModule(f, require('../tools/rewardgroups-module-inverse').unapplyRewardGroupsModule(f, require('../tools/s2bext-module-inverse').unapplyS2bextModule(f, require('../tools/s4sect-module-inverse').unapplyS4sectModule(f, require('../tools/d3live-module-inverse').unapplyD3liveModule(f, require('../tools/privacy-module-inverse').unapplyPrivacyModule(f, read(f)))))))))))))))))))))))))))))))))))))))));   // DRYRUN R-WIRE (2e): DISH PHOTOS A2 (newest) innermost, under avail-identity (disjoint hunks, assembly note 4)
    const aiRead = (f) => require('../tools/avail-identity-inverse').unapplyAvailIdentity(f, phRead(f));
    const areaRead = (f) => require('../tools/area-inverse').unapplyAreaModule(f, aiRead(f));
    const s2tRead = (f) => (S2T_FILES.includes(f) ? unapplyS2tipModule(f, areaRead(f)) : areaRead(f));
    const s3aRead = (f) => (S3A_FILES.includes(f) ? unapplyS3aModule(f, s2tRead(f)) : s2tRead(f));
    // the menu price sync landed after A-1: its exact inverse (tools/price-sync-inverse.js, proven by extras-wiring.guard) is reversed after the capp layers
    const { unapplyPriceSync, FILES: PS_FILES } = require('../tools/price-sync-inverse');
    const psRead = (f) => (PS_FILES.includes(f) ? unapplyPriceSync(f, s3aRead(f)) : s3aRead(f));
    const a1Read = (f) => (A1_FILES.includes(f) ? unapplyA1Module(f, psRead(f)) : psRead(f));
    const xRead = (f) => (EXTRAS_FILES.includes(f) ? unapplyExtrasModule(f, a1Read(f)) : a1Read(f));
    const pinRead = (f) => (D12B_FILES.includes(f) ? unapplyD12b(f, xRead(f)) : xRead(f));
    const baseOf = (f) => {
      const src = D12_FILES.includes(f) ? unapplyD12(f, pinRead(f)) : pinRead(f);
      if (!C2A_BLOCKS[f]) return src;
      const begins = (src.match(/\/\* c2a-evidence:begin \*\//g) || []).length;
      assert.strictEqual(begins, C2A_BLOCKS[f], `🔴 ${f}: expected exactly ${C2A_BLOCKS[f]} c2a blocks, found ${begins}`);
      assert.strictEqual((src.match(/\/\* c2a-evidence:end \*\//g) || []).length, begins, `🔴 ${f}: unbalanced c2a delimiters`);
      return src.replace(C2A, '');
    };
    for (const [f, want] of Object.entries(PINS)) assert.strictEqual(sha(baseOf(f)), want, `🔴 ${f} changed — D4-c1 must not modify it (c2a may only ADD delimited blocks to identity-bootstrap.js)`);
    assert.notStrictEqual(sha(`${read('catalog/pricing-tables.js')} `), PINS['catalog/pricing-tables.js'], 'sensitivity');
    {
      const boot = read('catalog/identity-bootstrap.js');
      const planted = boot.replace('async function reconcileLegacyOrphans(', 'async function reconcileLegacyOrphanS(');
      assert.notStrictEqual(planted, boot, 'sensitivity premise');
      assert.notStrictEqual(sha(planted.replace(C2A, '')), PINS['catalog/identity-bootstrap.js'], 'sensitivity: a one-byte change OUTSIDE the c2a blocks is detected');
      assert.notStrictEqual(boot.replace(C2A, ''), boot, 'non-vacuity: the c2a blocks are present and removed');
    }
  }
  ok('NEW zero-diff pins (vs 2745be5): pricing-tables.js, identity-bootstrap.js (= pin + exactly the 3 delimited c2a blocks), the order-path modules of codex r7\'s census (menu-pricing, rewards-redeem[-config|-pricing|-intake], reorder-normalize, create-order-build, createorder-classify, quote-issue, compute-server-net, token-gate) and the D4-a context modules (context-writer/-source/-fk) are byte-identical');

  // ── The new modules: what they write, and nothing else ───────────────────────────────────────────────────────
  const NEW = ['catalog/identity-record.js', 'catalog/identity-record-writer.js', 'catalog/identity-record-verifier.js'];
  const code = Object.fromEntries(NEW.map((f) => [f, strip(read(f))]));
  {
    const writes = /\b(tx|batch|b|vref|ref|docRef|snapRef|db|rtdb|fs|cref|rref)\.(set|update|delete|create|push|remove)\(|\.(ref|child|doc)\([^)]*\)\.(set|update|delete|create|push|remove)\(|\.batch\(\)/;
    for (const [f, src] of Object.entries(code)) assert.ok(!writes.test(src), `🔴 ${f} performs a datastore write other than its transactions`);
    for (const w of ["rtdb.ref('x').set({})", 'cref.remove()', 'tx.update(vref, {})', 'db.batch()']) assert.ok(writes.test(w), `sensitivity: ${w}`);
    assert.strictEqual((code['catalog/identity-record.js'].match(/\.transaction\(/g) || []).length, 0, 'the pure core does no I/O');
    const wr = code['catalog/identity-record-writer.js'];
    assert.strictEqual((wr.match(/\.transaction\(/g) || []).length, 2, 'the writer: ONE node transaction + ONE cursor CAS transaction');
    // the node transaction runs on the write's GATED rtdb handle (codex c1 build r4: no I/O starts past the deadline)
    assert.ok(/const grtdb = gateIo\(rtdb, g, 'write'\);/.test(wr), 'the write\'s rtdb handle is the gated one');
    assert.ok(/nodeRefOf\(grtdb, rid, versionId\)\.transaction\(/.test(wr) && /const nodeRefOf = \(rtdb, rid, versionId\) => rtdb\.ref\(`\$\{IDENTITY_PATH\}\/\$\{rid\}\/\$\{versionId\}`\)/.test(wr));
    assert.ok(/IDENTITY_PATH = 'catalog_ctx'/.test(code['catalog/identity-record.js']));
    // codex c1 build r5 (d) — a REGRESSION TRIPWIRE for raw handles by closure (a textual heuristic, NOT binding-aware
    // closure analysis; codex r6): in the writer and verifier, every bare `db` / `rtdb` must match one of the audited
    // contexts below — a parameter definition, the first argument of gateIo(), an argument to a function that REQUIRES a
    // gate and wraps at once (readVersionSnapshot / loadVersionNode / d4aProjection), a builder taking an already-gated
    // handle, or versionPage's own body (scoped to that function, after its requireGated). A new raw use such as
    // `rtdb.ref(…).get()` trips it; the runtime guarantee is the gate plus the below-gate instrument, not this scan.
    const ALLOWED = [
      /\bgateIo\((db|rtdb),/g, /\b(db|rtdb): gateIo\(/g, /\b(readVersionSnapshot|loadVersionNode|d4aProjection)\((db|rtdb),/g,
      /= \((db|rtdb), rid, versionId\) => (db|rtdb)\./g,
      /\basync function versionPage\(db, rid, position, limit\) \{\s*requireGated\(db, 'versionPage'\);\s*let q = db\.collection\(/g,   // scoped to versionPage
      /\{ db, rtdb, now/g, /^\s*db, rtdb, now = Date\.now,/gm, /GATED io handles \{ db, rtdb \}/g,
    ];
    const bareLeft = (src) => { let t = src; for (const re of ALLOWED) t = t.replace(re, ''); return (t.match(/(^|[^.\w$])(db|rtdb)\b(?!\s*:)/gm) || []).length; };
    for (const f of ['catalog/identity-record-writer.js', 'catalog/identity-record-verifier.js']) assert.strictEqual(bareLeft(code[f]), 0, `🔴 ${f}: a raw db / rtdb handle is used outside the gate`);
    for (const planted of ["const s = await rtdb.ref('x').get();", 'return readVersionDocs(db, rid, v);', 'const q = db.collection("x");', 'let q = db.collection("x");']) assert.ok(bareLeft(planted) > 0, `sensitivity: ${planted}`);
    assert.strictEqual((code['catalog/identity-record-verifier.js'].match(/\.transaction\(/g) || []).length, 0, 'the verifier writes only through casCursor');
    for (const [f, src] of Object.entries(code)) {
      assert.ok(!/catalog_snapshot_ctx|CONTEXT_PATH|active_snapshot|makeRtdbMirror\(|publishVersion|rollbackVersion|bootstrapIdentityStamps|flipPointer/.test(src), `🔴 ${f} references a D4-a / publish artifact`);
      // catalog_snapshot is READ (the mirror rung), never written
      for (const m of src.matchAll(/catalog_snapshot\/\$\{rid\}[^`]*`\)\.(\w+)\(/g)) assert.strictEqual(m[1], 'get', `${f}: catalog_snapshot is only read`);
    }
    // Firestore: read-only transactions only
    for (const [f, src] of Object.entries(code)) for (const m of src.matchAll(/runTransaction\([\s\S]*?\}, \{ readOnly: true \}\)/g)) assert.ok(m[0]);
    assert.strictEqual((code['catalog/identity-record-writer.js'].match(/runTransaction\(/g) || []).length, 1);
    assert.ok(/\}, \{ readOnly: true \}\);/.test(code['catalog/identity-record-writer.js']), 'the one Firestore transaction is read-only');
  }
  ok('the new modules write ONLY catalog_ctx/{rid}/{versionId} (one transaction) and their own cursors (one CAS); the pure core does no I/O; catalog_snapshot is only READ; no reference to catalog_snapshot_ctx, active_snapshot, makeRtdbMirror, publish/rollback/bootstrap/flip; the one Firestore transaction is read-only');

  // ── brand-free + bounded + not on the request path ──────────────────────────────────────────────────────────
  {
    for (const [f, src] of Object.entries(code)) {
      assert.ok(!/x_pizza|la_musa|xpizza|lamusa/i.test(src), `🔴 ${f} names a restaurant`);
      assert.ok(!/(restaurantId|rid)\s*[!=]==?\s*['"`]/.test(src), `🔴 ${f} branches on a restaurant id literal`);
    }
    const idx = require('../tools/bdisc-module-inverse').unapplyBdiscModule('index.js', require('../tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('../tools/mrr-module-inverse').unapplyMrrModule('index.js', require('../tools/cpark-module-inverse').unapplyCparkModule('index.js', require('../tools/ratt-module-inverse').unapplyRattModule('index.js', require('../tools/sdkpay-module-inverse').unapplySdkPayModule('index.js', require('../tools/keymode-module-inverse').unapplyKeyModeModule('index.js', require('../tools/frozenkeys-module-inverse').unapplyFrozenKeysModule('index.js', require('../tools/resolvelines-module-inverse').unapplyResolveLinesModule('index.js', require('../tools/reservedkeys-module-inverse').unapplyReservedKeysModule('index.js', require('../tools/s1d-module-inverse').unapplyS1dModule('index.js', require('../tools/s2-module-inverse').unapplyS2Module('index.js', require('../tools/dpao-module-inverse').unapplyDpaoModule('index.js', require('../tools/confirmretire-module-inverse').unapplyConfirmRetireModule('index.js', require('../tools/zones-module-inverse').unapplyZonesModule('index.js', require('../tools/envlim-module-inverse').unapplyEnvlimModule('index.js', require('../tools/statscmp-module-inverse').unapplyStatsCmpModule('index.js', require('../tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('../tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('../tools/salesmulti-module-inverse').unapplySalesMultiModule('index.js', require('../tools/d4-intake-inverse').unapplyD4Module('index.js', require('../tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('../tools/audience-module-inverse').unapplyAudienceModule('index.js', require('../tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('../tools/s1srv-module-inverse').unapplyS1srvModule('index.js', require('../tools/memberreads-module-inverse').unapplyMemberReadsModule('index.js', require('../tools/s2bext-module-inverse').unapplyS2bextModule('index.js', require('../tools/d3live-module-inverse').unapplyD3liveModule('index.js', require('../tools/privacy-module-inverse').unapplyPrivacyModule('index.js', read('index.js'))))))))))))))))))))))))))))));
    const block = idx.slice(idx.indexOf('exports.writeIdentityRecordOnMirror'), idx.indexOf('exports.sweepStalePending'));
    assert.ok(!/x_pizza|la_musa/.test(block) && (block.match(/makeFirestoreRegistryReader\(getFirestore\(\)\)/g) || []).length === 2, 'both schedules enumerate the Firestore registry');
    assert.ok(!/retry:\s*true/.test(block), 'no platform retry');
    assert.ok(/writeIdentityRecordOnMirror = onValueWritten\(\s*\{ ref: '\/catalog_snapshot\/\{rid\}'[^}]*maxInstances: \d+/.test(block), 'a separate trigger on the mirror path, instance-capped');
    assert.ok(/reconcileIdentityRecords = onSchedule\(\s*\{[^}]*maxInstances: 1/.test(block) && /verifyIdentityRecords = onSchedule\(\s*\{[^}]*maxInstances: 1/.test(block));
    const Wm = require('./identity-record-writer');
    const Vm = require('./identity-record-verifier');
    const Rm = require('./identity-record');
    assert.ok(Wm.IDENTITY_TRIGGER_DEADLINE_MS === 45000 && Wm.IDENTITY_TRIGGER_DEADLINE_MS < Wm.IDENTITY_TRIGGER_TIMEOUT_S * 1000, 'trigger: 45 s deadline < 60 s timeout');
    assert.ok(Wm.IDENTITY_RECONCILE_INTERVAL === 'every 30 minutes' && Wm.IDENTITY_RECONCILE_TIMEOUT_S === 300 && Wm.IDENTITY_RECONCILE_TIMEOUT_S * 1000 < Wm.IDENTITY_RECONCILE_INTERVAL_MS);
    assert.ok(Wm.IDENTITY_RUN_BUDGET_MS === 240000 && Wm.IDENTITY_RUN_BUDGET_MS < Wm.IDENTITY_RECONCILE_TIMEOUT_S * 1000, 'run budget 240 s < the function timeout');
    assert.deepStrictEqual([Wm.IDENTITY_RESTAURANT_BUDGET_MS, Wm.IDENTITY_RUNG_DEADLINE_MS, Wm.IDENTITY_PAGE_SIZE, Wm.IDENTITY_PAGE_CONCURRENCY], [60000, 30000, 25, 2], 'the plan\'s per-restaurant / rung / page / concurrency bounds');
    assert.ok(Vm.IDENTITY_VERIFY_INTERVAL === 'every 30 minutes' && Vm.IDENTITY_LOAD_TIMEOUT_MS === 1500 && Vm.IDENTITY_VERIFY_TIMEOUT_S * 1000 < 30 * 60 * 1000);
    assert.deepStrictEqual([Rm.MAX_RECORDS, Rm.NODE_CAP_BYTES], [8, 8 * Rm.RECORD_BOUND_BYTES + 4096]);
    // TOTAL schedule bound (codex build r1 B2): listing + restaurant-cursor read + run budget + last-restaurant slack + final CAS
    const total = Wm.IDENTITY_LIST_DEADLINE_MS + Wm.CURSOR_OP_DEADLINE_MS + Wm.IDENTITY_RUN_BUDGET_MS + 50 + Wm.CURSOR_OP_DEADLINE_MS;
    assert.ok(total < Wm.IDENTITY_RECONCILE_TIMEOUT_S * 1000 && total < Vm.IDENTITY_VERIFY_TIMEOUT_S * 1000, `both schedules' total bound ${total} ms < their 300 s function timeout`);
    // checkpoint reserve (codex build r2 B1): inside the restaurant budget (never adds to the total), work gets the rest.
    // LOGICAL time: every deadline here reads an injected clock that stands still, and the real Date.now THROWS for the
    // whole block — so the exact values below cannot depend on machine load (a real-clock 100 ms budget read 1 ms late
    // gave reserve 49), and a deadline that silently fell back to the wall clock fails loudly instead.
    const realNow = Date.now;
    Date.now = () => { throw new Error('🔴 identity-record-guards: a deadline read the REAL clock — inject the logical one'); };
    try {
      const clock = () => 1_000_000;
      const wd = Wm.workDeadline(Wm.makeDeadline(Wm.IDENTITY_RESTAURANT_BUDGET_MS, clock), Wm.CURSOR_OP_DEADLINE_MS);
      assert.ok(wd.reserve === Wm.CURSOR_OP_DEADLINE_MS && wd.remaining() === Wm.IDENTITY_RESTAURANT_BUDGET_MS - wd.reserve && !wd.stopped(), 'reserve = one cursor-op deadline (5 s) inside the 60 s restaurant budget; work gets exactly the rest');
      const small = Wm.workDeadline(Wm.makeDeadline(100, clock), 5000);
      assert.deepStrictEqual([small.reserve, small.remaining()], [50, 50], 'a small budget: the reserve is at most half, so work still happens');
      // the work deadline stops AT the reserve, before the hard deadline (logical time advanced to each edge, never slept)
      let t = 0; const tick = () => t;
      const edge = Wm.workDeadline(Wm.makeDeadline(100, tick), 5000);
      const at = (ms) => { t = ms; return [edge.stopped(), edge.remaining()]; };
      assert.deepStrictEqual([at(49), at(50), at(100)], [[false, 1], [true, 0], [true, 0]], 'work stops when only the reserve is left (t = 50 of 100), not at the hard deadline');
      // the reserve is never negative (a negative request → 0) and rounds DOWN on an odd budget (codex 2e-idguard r1)
      t = 0;
      assert.deepStrictEqual([Wm.workDeadline(Wm.makeDeadline(100, tick), -10).reserve, Wm.workDeadline(Wm.makeDeadline(100, tick), -10).remaining()], [0, 100], 'a negative reserve request is capped at 0 — work gets the whole budget');
      const odd = Wm.workDeadline(Wm.makeDeadline(101, tick), 5000);
      assert.deepStrictEqual([odd.reserve, odd.remaining()], [50, 51], 'an odd budget: the reserve is floor(101 / 2) = 50, work gets 51');
      // the HARD deadline itself (unmasked by any reserve): expired AT `until`, not one tick later
      const hard = Wm.makeDeadline(100, tick);
      t = 99; assert.deepStrictEqual([hard.stopped(), hard.remaining()], [false, 1], 'one tick before the hard deadline: running');
      assert.doesNotThrow(() => hard(), 'stop() passes before the deadline');
      t = 100; assert.deepStrictEqual([hard.stopped(), hard.remaining()], [true, 0], 'AT the hard deadline: stopped');
      assert.throws(() => hard(), (e) => e && e.abandoned === true, 'stop() throws Abandoned AT the hard deadline');
    } finally {
      Date.now = realNow;
    }
    // own resources: the D4-a invokers' options are unchanged (index.js pin above) and the new ones are separate exports
    assert.ok(!/contextWriter\(\)/.test(block), 'the new functions never call the D4-a writer');
    // NOT on the request path: only index.js's lazy inits and the three modules import them
    const walk = (dir) => fsys.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name.startsWith('.') ? []
      : e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(c?js|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const importers = walk(ROOT).filter((f) => !/\.test\.|test\//.test(path.relative(ROOT, f)))
      .filter((f) => /require\(['"][./]*(catalog\/)?identity-record(-writer|-verifier)?['"]\)/.test(fsys.readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f)).sort();
    // 1D D4-c2b (PLAN-D4c2b rev 14 §0, §5): the identity INTEGRITY monitor imports c1's gate primitives (gateIo / boundedWork /
    // workDeadline / makeDeadline / race) from identity-record-writer.js — import only, never edit. It is itself a BACKGROUND
    // module (one scheduled export, index.js's d4c2b block), so "not on the request path" still holds.
    assert.deepStrictEqual(importers, ['catalog/identity-integrity-monitor.js', 'catalog/identity-record-verifier.js', 'catalog/identity-record-writer.js', 'index.js'], '🔴 only the background invokers import the identity modules');
    const idxCode = strip(idx);
    for (const [call, want] of [['identityWriter().', 2], ['identityVerifier().', 1]]) {
      const all = idxCode.split(call).length - 1;
      const inBlock = strip(block).split(call).length - 1;
      assert.deepStrictEqual([all, inBlock], [want, want], `${call} is called ONLY from the new exports`);
    }
  }
  ok('brand-free (no restaurant literal / rid branch in the new modules or invokers); both schedules enumerate the Firestore registry; no platform retry; instance-capped; bounds = the plan\'s (trigger 45 s < 60 s, 30-min schedules with 300 s timeouts, 240 s run, 60 s/restaurant, 30 s rungs, page 25, concurrency 2, 1,500 ms load, ≤ 8 records, node cap 8 × bound + 4 KB); only index.js\'s new exports reach the identity modules — nothing on the order / price path');

  console.log(`identity-record-guards: OK (${n})`);
} catch (e) {
  console.error('identity-record-guards FAILED:', e);
  process.exit(1);
}
