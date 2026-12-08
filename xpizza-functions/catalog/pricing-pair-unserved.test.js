'use strict';
// B5 commit B (PLAN-5f-B5-pricing-keying r7 addendum A5) — cell PM-NO-PAIR: a version that states no valid pricing pair is
// NOT SERVED — neither priced nor displayed. The public menu answers `public_menu_unavailable` and the pricing resolver
// (every order endpoint's source of tables) `pricing_unavailable`: never a menu nobody can order from, never a profile or
// code fallback. The worlds are REAL publications (the real publisher, the code seed's full-shape source); each damaged case
// is that publication's version record with exactly the pair fields changed — the shape a version published before the
// pricing migration has.   Run: node catalog/pricing-pair-unserved.test.js
const assert = require('assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'u'.repeat(32);
const { makeDb } = require('./firestore-fake');
const { publishVersion } = require('./catalog-publish');
const { buildSourceCandidate } = require('./candidate-validate');
const { buildSourceFromCode } = require('../tools/seed-source-store');
const { canonicalize } = require('./source-store');
const { buildPublicMenu, publicMenuErrorResponse } = require('./public-menu');
const { createCatalogReader } = require('./catalog');
const { createPricingResolver } = require('./pricing-tables');
const CF = require('./catalog-firestore');
const MP = require('../menu-pricing');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('pricing-pair-unserved: FAILED — exited without completing'); process.exitCode = 1; } });
const quiet = async (f) => { const l = console.log, w = console.warn, e = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; try { return await f(); } finally { console.log = l; console.warn = w; console.error = e; } };

(async () => {
  const RIDS = Object.keys(MP.MENU_BY_RESTAURANT);
  for (const rid of RIDS) {
    const db = makeDb();
    const { inputs, built } = buildSourceCandidate(rid, canonicalize(buildSourceFromCode(rid)));
    const { versionId } = await quiet(() => publishVersion(db, rid, { items: built.items, structure: built.structure, extras: inputs.extras, extraRecords: built.extras, source_sha: 'pm', key_mode: built.key_mode, extras_model: built.extras_model }, { expected: { activeVersionId: null } }));
    const vref = db.collection('restaurants').doc(rid).collection('versions').doc(versionId);
    const published = (await vref.get()).data();
    const menu = () => quiet(() => buildPublicMenu(db, rid, { known: new Set(RIDS), isActive: async () => true }));
    // a FRESH resolver per read (a cold instance: no last-good, no ladder) with its alerts collected
    const tables = async () => { const alarms = []; const reader = createCatalogReader({ getRestaurantDocs: (r) => CF.getRestaurantDocs(db, r) });
      try { return { tables: await quiet(() => createPricingResolver({ reader, alarm: (kind, d) => alarms.push([kind, d]) }).getPricingTables(rid)), alarms }; } catch (e) { return { error: e, alarms }; } };

    // ── the publication as published: served and priced, by the pair its version states ──
    const m0 = await menu(); const t0 = await tables();
    assert.ok(m0 && m0.body && Array.isArray(m0.body.dishes) && m0.body.dishes.length > 0, `premise ${rid}: the published menu is served`);
    assert.ok(t0.tables, `premise ${rid}: and priced (${t0.error && t0.error.message})`);
    assert.deepStrictEqual(MP.pairOfTables(t0.tables), { key_mode: published.key_mode, extras_model: published.extras_model }, `premise ${rid}: by the version's own pair`);

    // ── PM-NO-PAIR: without a valid pair the same version is neither served nor priced ──
    const CASES = {
      'no extras model (published before the migration)': ({ extras_model: _m, ...r }) => r,
      'no key mode': ({ key_mode: _k, ...r }) => r,
      'neither': ({ key_mode: _k, extras_model: _m, ...r }) => r,
      'an invalid pair (name + qty)': (r) => ({ ...r, key_mode: 'name', extras_model: 'qty' }),
      'an unknown model': (r) => ({ ...r, extras_model: 'per_item' }),
      'an unknown mode': (r) => ({ ...r, key_mode: 'slug' }),
      'the pair only under profile-style names': ({ key_mode: k, extras_model: m, ...r }) => ({ ...r, pricing_key_mode: k, pricing_extras_model: m }),
    };
    let byPairCheck = 0;
    for (const [what, damage] of Object.entries(CASES)) {
      await vref.set(damage(published));
      let err = null; try { await menu(); } catch (e) { err = e; }
      assert.ok(err, `🔴 PM-NO-PAIR ${rid}: a version with ${what} was SERVED — a menu nobody can order from`);
      assert.strictEqual(err.code, 'public_menu_unavailable', `🔴 PM-NO-PAIR ${rid}: ${what} ⇒ public_menu_unavailable (got ${err.code}: ${err.message})`);
      const resp = publicMenuErrorResponse(err);
      assert.deepStrictEqual([resp.status, resp.payload], [503, { error: 'public_menu_unavailable', retryable: true }], `🔴 PM-NO-PAIR ${rid}: ${what} ⇒ the endpoint's retryable 503 with no partial body (${JSON.stringify(resp).slice(0, 160)})`);
      const t = await tables();
      assert.ok(t.error, `🔴 PM-NO-PAIR-PRICING ${rid}: a version with ${what} was PRICED`);
      assert.match(String(t.error.message), /^pricing_unavailable: /, `🔴 PM-NO-PAIR-PRICING ${rid}: ${what} ⇒ pricing_unavailable (the order endpoints' retryable 503) — got ${t.error.message}`);
      // refused by the pair check itself (one code-only alert) — or, for a value the catalog reader already rejects as malformed, one step earlier
      if (/pricing_mode_missing/.test(t.error.message)) { byPairCheck += 1;
        assert.deepStrictEqual(t.alarms.map(([kind]) => kind), ['pricing_mode_missing'], `🔴 PM-NO-PAIR-PRICING ${rid}: ${what} ⇒ one code-only alert`);
        assert.deepStrictEqual(Object.keys(t.alarms[0][1]).sort(), ['restaurantId', 'source', 'why'], 'the alert carries a restaurant id, a reason code and the rung — nothing else'); }
    }
    assert.ok(byPairCheck >= 5, `premise ${rid}: the pair check itself refused most shapes (${byPairCheck}/${Object.keys(CASES).length})`);
    // the profile is never a source: a profile that states the pair does not make an unstated version servable
    await vref.set(CASES.neither(published));
    await db.collection('restaurants').doc(rid).set({ ...((await db.collection('restaurants').doc(rid).get()).data() || {}), pricing_key_mode: published.key_mode, pricing_extras_model: published.extras_model, key_mode: published.key_mode, extras_model: published.extras_model });
    { let err = null; try { await menu(); } catch (e) { err = e; }
      assert.strictEqual(err && err.code, 'public_menu_unavailable', `🔴 PM-NO-PROFILE ${rid}: a pair on the PROFILE served a version that states none`);
      const t = await tables(); assert.match(String(t.error && t.error.message), /^pricing_unavailable: /, `🔴 PM-NO-PROFILE ${rid}: …or priced it`); }
    // the version restored ⇒ served and priced again, identically
    await vref.set(published);
    const m1 = await menu(); const t1 = await tables();
    assert.deepStrictEqual([m1.etag, JSON.stringify(m1.body)], [m0.etag, JSON.stringify(m0.body)], `${rid}: restored, the menu is the same bytes`);
    assert.deepStrictEqual([t1.tables.menu, t1.tables.extras, MP.pairOfTables(t1.tables)], [t0.tables.menu, t0.tables.extras, MP.pairOfTables(t0.tables)]);
    ok(`${rid}: a version without a valid pair (${Object.keys(CASES).length} shapes) is neither served (public_menu_unavailable) nor priced (pricing_unavailable); a pair on the profile changes nothing; restored ⇒ identical`);
  }
  FINISHED = true;
  console.log(`pricing-pair-unserved: OK (${n})`);
})().catch((e) => { console.error('pricing-pair-unserved FAILED:', e); process.exit(1); });
