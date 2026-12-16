'use strict';
// 1D D4-c2b — STATIC GUARDS for the identity integrity monitor (PLAN-D4c2b rev 14 §0 owner rules, §5, §8 ship contract):
//   · every existing module c2b imports is BYTE-IDENTICAL to the build base (zero diff; imports only)
//   · every Firestore transaction in the monitor and the boundary tool is READ-ONLY ({readOnly: true} at every call site); no
//     Firestore write anywhere in the monitor; its ONLY write is one RTDB transaction on catalog_integrity/{rid}
//   · brand-free; never serverNow (which writes a probe); not on the request path (only index.js's d4c2b block imports it)
//   · the scheduled function's options: every 15 min, 300 s, 512 MiB, maxInstances 1, concurrency 1, no platform retry
// Each assertion carries a planted SENSITIVITY check so it cannot pass vacuously. Run: node catalog/identity-integrity-guards.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const read = (f) => require('../tools/bdisc-module-inverse').unapplyBdiscModule(f, require('../tools/psweep-module-inverse').unapplyPsweepModule(f, require('../tools/alertkind-module-inverse').unapplyAlertKindModule(f, require('../tools/mrr-module-inverse').unapplyMrrModule(f, require('../tools/cpark-module-inverse').unapplyCparkModule(f, require('../tools/ratt-module-inverse').unapplyRattModule(f, require('../tools/rbrefs-module-inverse').unapplyRbrefsModule(f, require('../tools/keymode-module-inverse').unapplyKeyModeModule(f, require('../tools/frozenkeys-module-inverse').unapplyFrozenKeysModule(f, require('../tools/resolvelines-module-inverse').unapplyResolveLinesModule(f, require('../tools/reservedkeys-module-inverse').unapplyReservedKeysModule(f, require('../tools/s1d-module-inverse').unapplyS1dModule(f, require('../tools/s2-module-inverse').unapplyS2Module(f, require('../tools/s1srv-module-inverse').unapplyS1srvModule(f, require('../tools/memberreads-module-inverse').unapplyMemberReadsModule(f, require('../tools/s2core-module-inverse').unapplyS2coreModule(f, require('../tools/grpid-module-inverse').unapplyGrpidModule(f, require('../tools/s3choice-module-inverse').unapplyS3choiceModule(f, require('../tools/extrasflip-module-inverse').unapplyExtrasflipModule(f, require('../tools/rewardgroups-module-inverse').unapplyRewardGroupsModule(f, require('../tools/d3live-module-inverse').unapplyD3liveModule(f, require('../tools/rdr-module-inverse').unapplyRdrModule(f, require('../tools/s2bext-module-inverse').unapplyS2bextModule(f, require('../tools/s4sect-module-inverse').unapplyS4sectModule(f, require('../tools/statscmp-module-inverse').unapplyStatsCmpModule(f, require('../tools/p2aiso-module-inverse').unapplyP2aIsoModule(f, require('../tools/dirwire-module-inverse').unapplyDirwireModule(f, require('../tools/salesmulti-module-inverse').unapplySalesMultiModule(f, require('../tools/d4-intake-inverse').unapplyD4Module(f, require('../tools/mktprice-module-inverse').unapplyMktPriceModule(f, require('../tools/audience-module-inverse').unapplyAudienceModule(f, require('../tools/ledgers1-module-inverse').unapplyLedgerS1Module(f, require('../tools/privacy-module-inverse').unapplyPrivacyModule(f, fs.readFileSync(path.join(ROOT, f), 'utf8'))))))))))))))))))))))))))))))))));   // S0 key mode (newest) reversed first
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

try {
  // ── 1. ZERO DIFF on every module c2b imports (the integration base 2cb5a1c's bytes). Moved since 37dcf43, never by c2b: source-store.js
  //    (add-product A rendererContract; PB-1 additions; PB-2 46623c3 rendererContract badges — the one export c2b uses, sourceRefOf, is unchanged) and catalog-publish.js
  //    (PB-1: one delimited pb1-key-overlap block — a dish↔extra key-overlap refusal; nothing c2b reads). The other eight are identical ──────────────────────────────────────────────────────
  const PINS = {
    'catalog/identity-evidence.js': '8ce3fc7090059e742ddb6dd183c2231d299cb8c279b9142b4501a204c37d9b59',
    'catalog/evidence-encoding.js': '65cd313deaf3b2cbad07f1ad62a6301c1d10d826ecb91fa26d9fc929ebf1ea91',
    'catalog/catalog-verifier.js': '3977040f575c13a7db9f199c65c36b3b7f3adb2771d51217ab88019e5f986f0b',
    'catalog/identity-record-writer.js': '7b684fd258b277ccfe2dc9c6ea0f5673fc9416c4d1eed9f55c5a3f180baa6cf7',
    'catalog/restaurant-registry.js': '7e4a44cefb510e5224d30cced3312b5d771bc61f46eed5f62b5a555d3f667131',
    'catalog/catalog-firestore.js': '7cefff4a0b1d18bf801b91ab310c59ddcb2ada539d4a5b0fed6c98f029f044c0',
    'catalog/source-store.js': '5e06dfb906e4a905949e9ce267adbb34f2945ed218d19667bfe5ba98e7ad5619',
    'catalog/identity-registry.js': '20f85f4f407b972996097b7251385fe624372d5bc58da0fd3d2fc8391c8da594',
    'catalog/catalog-publish.js': '483446e372001e4955efc128ad0ba1a1f86045b7512710b988245d8857e1be24',
    'catalog/identity-bootstrap.js': 'acc732fe02ed81e8b2131ac936f581f2df96645ca7f98aa94574f3ee25f05e79',
  };
  // per-product extras (stage 2) landed later: its exact module inverse (tools/extras-module-inverse.js, proven by
  // extras-wiring.guard) is reversed FIRST for the files it touches (catalog-publish.js, source-store.js)
  const { unapplyExtrasModule, FILES: EXTRAS_FILES } = require('../tools/extras-module-inverse');
  // PLAN-public-menu-display landed after extras: its exact module inverse (tools/pmdisplay-module-inverse.js, proven by
  // pmdisplay-wiring.guard) is reversed FIRST (newest first) — source-store.js gains only the all-or-nothing category-name rule
  const { unapplyPmdisplayModule, FILES: PMD_FILES } = require('../tools/pmdisplay-module-inverse');
  // S7a directory core (merged newest in this assembly): its exact module inverse (tools/directory-module-inverse.js, proven by
  // directory-wiring.guard) is applied FIRST (innermost), returning restaurant-registry.js / public-menu.js to the pre-S7a bytes
  const { unapplyDirectoryModule, FILES: DIR_FILES } = require('../tools/directory-module-inverse');
  const phRead = (f) => require('../tools/photos-module-inverse').unapplyPhotosModule(f, read(f));   // DRYRUN R-WIRE (2e): DISH PHOTOS A2 (newest) innermost
  const dirRead = (f) => (DIR_FILES.includes(f) ? unapplyDirectoryModule(f, phRead(f)) : phRead(f));
  // PLAN 4 (bake from published) landed after public-menu-display: its exact module inverse (tools/formbake-module-inverse.js,
  // proven by formbake-module-wiring.guard) is reversed next — source-store.js gains badge_priority / reward_icon
  const { unapplyFormbakeModule, FILES: FB_FILES } = require('../tools/formbake-module-inverse');
  const fbRead = (f) => (FB_FILES.includes(f) ? unapplyFormbakeModule(f, dirRead(f)) : dirRead(f));
  const pmdRead = (f) => (PMD_FILES.includes(f) ? unapplyPmdisplayModule(f, fbRead(f)) : fbRead(f));
  const pinned = (f) => (EXTRAS_FILES.includes(f) ? unapplyExtrasModule(f, pmdRead(f)) : pmdRead(f));
  for (const [f, want] of Object.entries(PINS)) assert.strictEqual(sha(pinned(f)), want, `🔴 ${f} changed — c2b imports it and must never edit it`);
  assert.notStrictEqual(sha(`${read('catalog/catalog-verifier.js')} `), PINS['catalog/catalog-verifier.js'], 'sensitivity');
  ok(`zero diff: the ${Object.keys(PINS).length} existing modules c2b imports (evidence, encoding, verifier, c1 gates, registry, pointer reader, source store, identity registry, publisher, bootstrap) are byte-identical to the integration base 2cb5a1c`);

  // ── 2. read-only on catalog data; the only write is its own RTDB node ──────────────────────────────────────────────
  {
    const mon = strip(read('catalog/identity-integrity-monitor.js'));
    const txCalls = mon.match(/runTransaction\(/g) || [];
    const readOnly = mon.match(/, READ_ONLY\);/g) || [];   // `}, READ_ONLY);` and the one-line `…, READ_ONLY);`
    assert.ok(txCalls.length >= 4, 'premise: the monitor\'s transactions are present');
    assert.strictEqual(readOnly.length, txCalls.length, '🔴 every Firestore transaction in the monitor must end with READ_ONLY');
    assert.ok(/const READ_ONLY = Object\.freeze\(\{ readOnly: true \}\);/.test(mon), 'READ_ONLY is { readOnly: true }');
    assert.ok(!/\btx\.(set|update|create|delete)\(/.test(mon), '🔴 no transactional Firestore write');
    assert.ok(!/\.(batch|bulkWriter)\(|\.add\(|\.set\(|\.update\(|\.create\(|\.delete\(/.test(mon.replace(/window\.(shift|push)|log\.push|\.push\(/g, '')), '🔴 no Firestore write call in the monitor');
    assert.strictEqual((mon.match(/\.transaction\(/g) || []).length, 2, 'two RTDB transactions: the per-restaurant commit and the enumeration record');
    assert.ok(/nodeRef\(g, rid\)\.transaction\(/.test(mon) && /ref\(`\$\{INTEGRITY_PATH\}\/\$\{v\.rid\}`\)\.transaction\(/.test(mon), 'both on catalog_integrity/{rid}');
    assert.ok(!/serverNow/.test(mon), '🔴 never serverNow (it writes a probe); server time = the snapshot readTime');
    const bnd = strip(read('tools/record-evidence-boundary.js'));
    assert.ok(/\}, \{ readOnly: true \}\);/.test(bnd) && (bnd.match(/runTransaction\(/g) || []).length === 1, 'the boundary tool\'s one Firestore transaction is read-only');
    // sensitivity: a transaction without READ_ONLY is caught
    const planted = mon.replace('}, READ_ONLY);', '});');
    assert.notStrictEqual((planted.match(/, READ_ONLY\);/g) || []).length, txCalls.length, 'sensitivity: a non-read-only transaction is detected');
  }
  ok('read-only: every Firestore transaction in the monitor (and the boundary tool) ends with {readOnly: true}; no transactional or direct Firestore write; the only writes are RTDB transactions on catalog_integrity/{rid}; never serverNow');

  // ── 3. brand-free + not on the request path + the scheduled options ──────────────────────────────────────────────
  {
    const files = ['catalog/identity-integrity.js', 'catalog/identity-integrity-state.js', 'catalog/identity-integrity-monitor.js', 'tools/record-evidence-boundary.js',
      'tools/identity-boundary-core.js', 'tools/ack-identity-finding.js', 'tools/setup-identity-alerts.js', 'tools/identity-alerts-core.js'];
    for (const f of files) {
      const src = strip(read(f));
      assert.ok(!/x_pizza|la_musa|xpizza|lamusa/i.test(src.replace(/xpizza-delivery|xpizza-reference/g, '')), `🔴 ${f} names a restaurant`);
      assert.ok(!/(restaurantId|rid)\s*[!=]==?\s*['"`]/.test(src), `🔴 ${f} branches on a restaurant id literal`);
    }
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name.startsWith('.') ? []
      : e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(c?js|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const importers = walk(ROOT).map((f) => path.relative(ROOT, f)).filter((f) => !/\.test\.|^test\/|^tools\//.test(f))
      .filter((f) => /require\(['"][./]*(catalog\/)?identity-integrity(-state|-monitor)?['"]\)/.test(read(f))).sort();
    // G6 S5a: ONE reader besides them — the Sherpa-admin brand activation reads the monitor's stored observation and needs the state
    // module's two pure time helpers to judge its age. It may take exactly those two names, from the state module only, and nothing else.
    assert.deepStrictEqual(importers, ['branches/activation-readers.js', 'catalog/identity-integrity-monitor.js', 'index.js'], '🔴 only index.js (its d4c2b block), the monitor itself and the activation reader load the integrity modules — never another request path');
    const uses = [...strip(read('branches/activation-readers.js')).matchAll(/(?:const\s+(\{[^}]*\}|\w+)\s*=\s*)?require\(['"][./]*(?:catalog\/)?identity-integrity(-state|-monitor)?['"]\)/g)].map((m) => [String(m[1]).replace(/\s+/g, ' '), m[2] || '']);
    assert.deepStrictEqual(uses, [['{ obsMs, isObs }', '-state']], '🔴 the activation reader takes only the two pure time helpers of the state module');
    const idx = read('index.js');
    const block = idx.slice(idx.indexOf('/* d4c2b:begin */'), idx.indexOf('/* d4c2b:end */'));
    assert.ok(/maxInstances: 1, concurrency: 1, retryCount: 0/.test(block), 'one instance, one concurrent invocation, NO platform retry');
    assert.ok(/exports\.verifyIdentityIntegrity = onSchedule\(/.test(block) && /IIM\.makeBoundedRegistryReader\(getFirestore\(\)\)/.test(block) && !/makeFirestoreRegistryReader/.test(block),
      'scheduled; restaurants only from the monitor\'s BOUNDED registry reader (a limited query, never an unrestricted listDocuments — codex build r3 P1-C)');
    assert.ok(!/x_pizza|la_musa/.test(block));
    const M = require('./identity-integrity-monitor');
    assert.deepStrictEqual([M.INTEGRITY_SCHEDULE, M.INTEGRITY_TIMEOUT_S, M.INTEGRITY_MEMORY, M.READS_PER_SECOND, M.RUN_READ_CAP, M.RESTAURANT_ALLOWANCE_MS, M.SUMMARY_RESERVE_MS],
      ['every 15 minutes', 300, '512MiB', 100, 15000, 25000, 30000]);
    assert.ok(M.RUN_BUDGET_MS + M.SUMMARY_RESERVE_MS < M.INTEGRITY_TIMEOUT_S * 1000, 'restaurant work + the summary reserve fit inside the function timeout');
    assert.deepStrictEqual([M.OBJECT_PAGE, M.REGISTRY_BATCH, M.AUDIT_PAGE, M.CERT_READ_LIMIT, M.COUNT_LIMIT, M.GROWTH_LIMIT, M.QUIET_MS], [25, 10, 20, 9, 401, 20001, 600000]);
  }
  ok('brand-free (no restaurant literal, no rid branch) across the monitor modules and tools; loaded only by index.js\'s d4c2b block (never a request path); scheduled every 15 min / 300 s / 512 MiB / maxInstances 1 / concurrency 1 / no retry; the plan\'s budgets (25 s / 30 s reserve / 15,000 reads / 100 reads/s / pages 25 / batches 10 / audit 20 / certs 9 / counts 401 + 20001 / quiet 10 min)');

  // ── 4. THE OWNS_IDENTITY ENTRIES STAY TRUE (advisor ruling 2026-10-10): identity-integrity.js and identity-integrity-monitor.js are
  //    allowlisted in catalog/identity-public-contract.test.js as identity-owning VERIFIERS that are alert-only and reached from
  //    the serving code ONLY through the scheduled verifyIdentityIntegrity export. Pinned here: (a) the EXACT requirer set of each
  //    module across xpizza-functions (tests excluded) — index.js's d4c2b block, the monitor itself, and three operator CLIs in
  //    tools/ that nothing outside tools/ requires; (b) index.js requires the monitor ONCE, inside the d4c2b block, and uses it
  //    nowhere else; (c) the write surface: the classifier is PURE (no database handle, no I/O call), and every RTDB ref in the
  //    monitor is under catalog_integrity (Firestore read-only is cell 2). Each part carries a planted RED.
  {
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name.startsWith('.') ? []
      : e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(c?js|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const FILES = Object.fromEntries(walk(ROOT).map((f) => path.relative(ROOT, f)).filter((f) => !/\.test\.|^test\//.test(f)).map((f) => [f, read(f)]));
    const MODS = ['identity-integrity', 'identity-integrity-monitor'];
    const census = (files) => Object.fromEntries(MODS.map((m) => [m, Object.keys(files)
      .filter((f) => new RegExp(`require\\(\\s*['"\`](\\.{1,2}/)+(catalog/)?${m}(\\.js)?['"\`]\\s*\\)`).test(strip(files[f]))).sort()]));
    const WANT = {
      'identity-integrity': ['catalog/identity-integrity-monitor.js', 'tools/identity-boundary-core.js'],
      'identity-integrity-monitor': ['index.js', 'tools/ack-identity-finding.js', 'tools/record-evidence-boundary.js'],
    };
    assert.deepStrictEqual(census(FILES), WANT, '🔴 a new requirer of the identity integrity modules — the OWNS_IDENTITY entries assume they are reached only via the scheduled export (advisor ruling 2026-10-10)');
    const OPS = ['tools/identity-boundary-core.js', 'tools/ack-identity-finding.js', 'tools/record-evidence-boundary.js'];
    for (const t of OPS) {
      const base = path.basename(t, '.js');
      const users = Object.keys(FILES).filter((f) => !f.startsWith('tools/') && new RegExp(`require\\([^)]*${base}`).test(strip(FILES[f])));
      assert.deepStrictEqual(users, [], `🔴 ${t} (an operator CLI that loads the integrity modules) is required from outside tools/: ${users}`);
    }
    // non-vacuity: a money module requiring either one goes RED
    for (const m of MODS) {
      const planted = { ...FILES, 'menu-pricing.js': `${FILES['menu-pricing.js']}\nconst X = require('./catalog/${m}');\n` };
      assert.notDeepStrictEqual(census(planted), WANT, `sensitivity: menu-pricing.js requiring ${m} is detected`);
    }
    assert.ok(FILES['menu-pricing.js'], 'premise: the planted money module exists');

    // (b) index.js: once, inside the block, used nowhere else
    const idx = FILES['index.js'];
    const inBlock = (src) => { const a = src.indexOf('/* d4c2b:begin */'); const b = src.indexOf('/* d4c2b:end */'); return [src.slice(0, a) + src.slice(b), src.slice(a, b)]; };
    const idxOk = (src) => { const [out, blk] = inBlock(src);
      return (strip(blk).match(/require\('\.\/catalog\/identity-integrity-monitor'\)/g) || []).length === 1 && !/identity-integrity/.test(strip(out)) && !/\bIIM\b/.test(strip(out)); };
    assert.ok(idxOk(idx), '🔴 index.js must require the monitor exactly once, INSIDE the d4c2b block, and use it nowhere else');
    assert.ok(!idxOk(`${idx}\nconst Y = require('./catalog/identity-integrity');\n`), 'sensitivity: a require outside the block is detected');
    assert.ok(!idxOk(`${idx}\nexports.leak = () => IIM.RUN_READ_CAP;\n`), 'sensitivity: a use of IIM outside the block is detected');

    // (c) write surface
    const cls = strip(FILES['catalog/identity-integrity.js']);
    const classifierPure = (src) => !/require\(['"]firebase/.test(src) && !/\b(getFirestore|getDatabase|runTransaction|bulkWriter)\b|\.transaction\(|\.(ref|doc|collection|batch)\(/.test(src);
    assert.deepStrictEqual((cls.match(/require\('[^']+'\)/g) || []).sort(), ["require('./catalog-verifier')", "require('./evidence-encoding')", "require('./identity-evidence')", "require('./identity-registry')"],
      'premise: the classifier imports only identity-evidence, evidence-encoding, catalog-verifier and identity-registry (validIdShape) — all pinned, none a database handle');
    assert.ok(classifierPure(cls), '🔴 the classifier must stay PURE: no database handle, no ref/doc/collection/batch, no transaction');
    for (const w of ["db.doc('x').set({})", "rtdb.ref('menus').set(1)", "require('firebase-admin')", 'db.runTransaction(async () => {})', "db.collection('orders')"])
      assert.ok(!classifierPure(`${cls}\n${w}`), `sensitivity: a planted ${w} in the classifier is detected`);
    const mon = strip(FILES['catalog/identity-integrity-monitor.js']);
    const refsOk = (src) => { const refs = src.match(/\.ref\(([^)]*)\)/g) || []; return refs.length >= 3 && refs.every((r) => /^\.ref\(`\$\{INTEGRITY_PATH\}\//.test(r)); };
    assert.strictEqual(require('./identity-integrity-monitor').INTEGRITY_PATH, 'catalog_integrity');
    assert.ok(refsOk(mon), '🔴 every RTDB ref in the monitor must be under catalog_integrity/');
    assert.ok(!refsOk(`${mon} rtdb.ref('menus/x').set(1)`), 'sensitivity: an RTDB ref outside catalog_integrity is detected');
  }
  ok('OWNS_IDENTITY stays true (advisor ruling 2026-10-10): the identity integrity modules are required ONLY by index.js\'s d4c2b block (once, used nowhere else), the monitor, and three operator CLIs nothing outside tools/ loads; the classifier is pure; every monitor RTDB ref is under catalog_integrity/ — a planted money-module requirer, an out-of-block require or use, a classifier write and a foreign RTDB ref each go RED');

  // ── 5. THE TWO PRODUCTION OPERATOR CLIs PIN THE PROJECT — spawned for real (endpoint census: prod-cli) ───────────────────────────
  //    requireProject({ requireFlag: true }): an INHERITED GOOGLE_CLOUD_PROJECT alone is refused (exit 2) before any client; with
  //    --project the guard lets it through. Safe by construction: no credential resolves, both data hosts are a dead port, no --apply.
  {
    const { spawnSync } = require('child_process');
    const SCRUB = ['FUNCTIONS_EMULATOR', 'FIREBASE_FIRESTORE_EMULATOR_ADDRESS', 'FIREBASE_EMULATOR_HUB', 'XPIZZA_EMU_OFFSET', 'XPIZZA_EMU_SERVICES',
      'XPIZZA_EMU_DEAD', 'XPIZZA_EMU_RUN', 'FUNCTION_TARGET', 'FIREBASE_CONFIG', 'FB_DATABASE_URL'];
    const run = (tool, args) => {
      const env = { ...process.env };
      for (const k of SCRUB) delete env[k];
      Object.assign(env, { GOOGLE_CLOUD_PROJECT: 'xpizza-delivery', GCLOUD_PROJECT: '', GOOGLE_APPLICATION_CREDENTIALS: '/nonexistent/never',
        FIRESTORE_EMULATOR_HOST: '127.0.0.1:1', FIREBASE_DATABASE_EMULATOR_HOST: '127.0.0.1:1' });
      const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', tool), ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30000, env });
      return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
    };
    for (const tool of ['ack-identity-finding.js', 'record-evidence-boundary.js']) {
      assert.match(strip(read(`tools/${tool}`)), /requireProject\(\{ requireFlag: true \}\)/, `🔴 ${tool} must call requireProject({ requireFlag: true })`);
      const inherited = run(tool, []);
      assert.strictEqual(inherited.code, 2, `🔴 ${tool} with only an inherited GOOGLE_CLOUD_PROJECT exited ${inherited.code} — must refuse (exit 2)\n${inherited.out.slice(0, 400)}`);
      assert.match(inherited.out, /project_guard_refused/, `🔴 ${tool}: the project guard must be what stopped it\n${inherited.out.slice(0, 400)}`);
      const stated = run(tool, ['--project', 'xpizza-delivery']);
      assert.ok(!/project_guard_refused/.test(stated.out), `non-vacuity: ${tool} with --project gets past the guard\n${stated.out.slice(0, 400)}`);
    }
  }
  ok('the two production operator CLIs (ack-identity-finding, record-evidence-boundary) refuse an inherited GOOGLE_CLOUD_PROJECT alone (exit 2, project_guard_refused, spawned with a dead-port endpoint and no credential); with --project they get past the guard');

  console.log(`identity-integrity-guards: OK (${n})`);
} catch (e) {
  console.error('identity-integrity-guards FAILED:', e);
  process.exit(1);
}
