'use strict';
// B12b server (PLAN-5f-B12b-server r3 §2.3) — THE SECTIONS SWITCH, ON vs OFF, ON THE TWO LIVE RESTAURANTS' REAL SOURCES (rule 27).
// One scenario, run in TWO child processes that differ in nothing but the switch (stated per process), driven through the REAL cores
// (getEditableCatalog → editCatalog → publishEdited) with drafts written by the portal's REAL writer (xpizza-portal/editor.js). The two
// transcripts are compared byte for byte; the released behaviour is the OFF side.
//   EQ-1 READ      the editable read is identical except `sections`; renderedCategories identical
//   EQ-2 EDITS     every edit that touches no section field — price, extra price, add product, remove product, name, description, the
//                  extras list, a required choice (on a new product; and the writer's op on a published dish), a photo — ⇒ the same status,
//                  the same body, the same stored document. Each is written by the portal's own code: editor.js, the item drawer
//                  (item-edit-logic.js) and the transition writers the portal loads (exposure-transitions.js, choice-transitions.js).
//   EQ-3 PUBLISH   the publication of the same draft ⇒ the same answer, pointer, version record, version documents, snapshot, mirror, KDS node
//   EQ-4 BUDGET    the section budget and the section rules never fire on an unchanged structure (every step succeeds on both sides)
//   EQ-5 REVIEW    no reviewed diff carries a `sections` key
//   EQ-SWITCH      the switch itself: ON in platform-structure.js
// Run: node catalog/s4-switch-equivalence.test.js
const assert = require('node:assert');
const path = require('path');
const { execFileSync } = require('child_process');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
const RIDS = ['x_pizza', 'la_musa'];
const SIDE = process.env.S4_EQ_SIDE;

if (SIDE === 'on' || SIDE === 'off') {
  { const p = require.resolve('./platform-structure'); const real = require(p); require.cache[p] = { id: p, filename: p, loaded: true, exports: { ...real, structureCapabilities: () => ({ ...real.structureCapabilities(), sections: SIDE === 'on' }) } }; }
  // a version id ends in random bytes (catalog-publish.js) and the edit token signs it: both sides draw the SAME counted bytes, so every id and token
  // is compared whole. A side that drew a different number of them would show as a difference.
  { const crypto = require('crypto'); let drawn = 0; crypto.randomBytes = (len) => { drawn += 1; let b = Buffer.alloc(0); for (let i = 0; b.length < len; i++) b = Buffer.concat([b, crypto.createHash('sha256').update(`s4-eq ${drawn} ${i}`).digest()]); return b.subarray(0, len); }; }   // distinct per draw (ids are minted from them)
  // …and one wall clock: the publication stamps the time it is written (a real-clock `at`), the same instant on both sides
  Date.now = () => 1797280000000;
  const CF = require('./catalog-firestore');
  const { founderWorld, clone } = require('../test/_formless-world');
  const sortDocs = (docs) => (docs || []).map((d) => ({ id: d.id, data: typeof d.data === 'function' ? d.data() : d })).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  (async () => {
    const PORTAL = path.join(__dirname, '..', '..', 'xpizza-portal');
    // the portal's classic scripts first (they publish globalThis.ExtrasEligibility / ExposureTransitions / ChoiceTransitions / SectionTransitions), as its page loads them
    for (const f of ['extras-eligibility.js', 'exposure-transitions.js', 'choice-transitions.js', 'section-transitions.js']) require('vm').runInThisContext(require('fs').readFileSync(path.join(PORTAL, f), 'utf8'), { filename: f });
    const E = await import(require('url').pathToFileURL(path.join(PORTAL, 'editor.js')).href);
    const IE = await import(require('url').pathToFileURL(path.join(PORTAL, 'item-edit-logic.js')).href);
    const { makePhotoEditIo } = require('../photos/edit-io'); const { photosUploadsEnabled } = require('../photos/flag');
    const caps = (b) => ({ extrasAuthoring: b.extrasAuthoring === true, extrasCatalog: b.extrasCatalog === true, choiceEdit: b.choiceEdit === true });
    // a published dish the drawer opens: not an option row, not a launcher
    const plainOf = (src) => { const vi = src.structure.variant_items || {}; return src.items.find((i) => i.display.variantOf == null && !vi[String(i.display.id)] && typeof i.key === 'string'); };
    const drawer = (d, b, key, field, value) => { const s = IE.open(d, key, null, caps(b)); if (!s) return { opened: false }; IE.set(s, field, value); const r = IE.save(d, s); return { opened: true, ok: r.ok, error: r.error || null }; };
    const out = {};
    for (const rid of RIDS) {
      // the catalog is CERTIFIED by the real onboarding step (catalog identity certification, identity-bootstrap.js): a removal needs the stamps
      const w = await founderWorld(rid); await require('./identity-bootstrap').bootstrapIdentityStamps(w.fs, rid, { attempt: 's4-eq' }); const steps = []; let last = null;
      const read = async () => { const g = await w.get(); if (g.status !== 200) throw new Error(`${rid} read ${g.status} ${JSON.stringify(g.body).slice(0, 200)}`); return g; };
      const g0 = await read(); steps.push({ step: 'read', status: g0.status, body: g0.body });
      await w.rtdb.ref('config/photos_uploads_enabled').set(true);   // photo changes are accepted (the flag is data; the same on both sides)
      const PHOTOS = { photos: makePhotoEditIo({ fs: w.fs, enabled: () => photosUploadsEnabled(w.rtdb) }) };   // production's own photo dependency, over this world's stores
      const edit = async (step, write, deps = {}) => {
        const g = await read(); let draft = E.createDraft(clone(g.body.source)); const wrote = write(draft, g.body, (src) => { draft = E.createDraft(src); });
        // the portal's rule (app.js baseFor, api.js): a draft carrying a removal claim sends the base it was loaded against
        const src = clone(E.draftSource(draft)); const db0 = g.body.deletionBase; const loaded = E.mergeDeletionClaim(src, null) && db0 ? { deleted_ids_loaded_base: { version: db0.version, generation: db0.generation } } : {};
        const s = await w.save(src, g.body.sourceUpdateTime, deps, loaded);
        steps.push({ step, wrote: wrote === undefined ? null : wrote, status: s.status, body: s.body, stored: await w.stored() });
        if (s.status === 200) last = s;
      };
      await edit('price', (d, b) => { const it = b.source.items[0]; E.setItemPrice(d, E.rowId(it), String(it.price + 1)); });
      await edit('extra price', (d, b) => { const ex = (b.source.extras || [])[0]; if (!ex) return 'no extras'; E.setExtraPrice(d, E.rowId(ex), String(ex.price + 1)); return 'set'; });
      await edit('add product', (d, b) => { const cat = b.source.items[0].display.cat; const ref = 'tmp:eq000000-0001'; E.addProduct(d, { ref, cat }); E.setAddition(d, ref, 'name', 'Plato de equivalencia'); E.setAddition(d, ref, 'price', '123'); E.setAddition(d, ref, 'desc', 'nuevo'); });
      await edit('remove product', (d, b) => { const key = plainOf(b.source).key; const lo = b.liveOrder;
        const r = E.removeProduct(d, key, { on: b.productRemoval === true, baseReadable: true, liveOrder: lo, savedAdditions: new Set() }, lo, new Set()); return { ok: r.ok, code: r.code || null, gone: !E.draftSource(d).items.some((i) => i.key === key) }; });
      await edit('name', (d, b) => { const it = plainOf(b.source); return drawer(d, b, it.key, 'name', `${it.display.name} Especial`); });
      await edit('description', (d, b) => { const it = plainOf(b.source); return drawer(d, b, it.key, 'desc', 'Receta de la casa'); });
      await edit('extras list', (d, b, swap) => { const fed = new Set(b.source.structure.redeem_eligible_extras || []);   // a group that feeds no reward picker (the save refuses a new option there)
        const group = (b.source.structure.extra_categories || []).find((g) => !(b.source.extras || []).some((e) => e.display.cat === g && fed.has(e.key))); if (!group) return 'no extras group';
        const r = globalThis.ExposureTransitions.apply(clone(E.draftSource(d)), { op: 'extra.add', group, ref: 'tmp:eq000000-0009', name: 'Extra de equivalencia', price: 33 }); if (r.source) swap(r.source); return { applied: !!r.source, error: r.error || r.code || null }; });
      await edit('new product with a required choice', (d, b) => { const cat = b.source.items[0].display.cat; const R = 'tmp:eq000000-0002'; const O = ['tmp:eq000000-0003', 'tmp:eq000000-0004'];
        E.addProduct(d, { ref: R, cat }); E.setAddition(d, R, 'name', 'Plato con tamaños'); E.setAddition(d, R, 'desc', 'nuevo');
        E.setRequiredChoice(d, R, true, O, new Set(), caps(b)); E.setGroupLabel(d, R, 'Tamaño'); E.setChoiceName(d, O[0], 'Chico'); E.setChoiceName(d, O[1], 'Grande'); E.setGroupPrice(d, R, '150');
        const g = E.choiceGroup(d, R); return { group: !!g, options: g ? g.options.length : 0 }; });
      await edit('a choice on a published dish', (d, b, swap) => { const it = plainOf(b.source);
        const r = globalThis.ChoiceTransitions.apply(clone(E.draftSource(d)), { op: 'choice.add', key: it.key, label: 'Tamaño', options: [{ ref: 'tmp:eq000000-0005', choice: 'Personal' }, { ref: 'tmp:eq000000-0006', choice: 'Grande', price: it.price + 50 }] });
        if (r.source) swap(r.source); return { applied: !!r.source, error: r.error || r.code || null }; });
      if (!last) throw new Error(`${rid}: no save succeeded`);
      const p = await w.publish(last);
      const ptr = await CF.getActivePointer(w.fs, rid);
      const base = w.fs.collection('restaurants').doc(rid);
      const [rec, snap, vdocs, mirror, menus] = [await base.collection('versions').doc(String(ptr.version)).get(), await base.collection('meta').doc('active_snapshot').get(),
        await CF.readVersionDocs(w.fs, rid, ptr.version), (await w.rtdb.ref(`catalog_snapshot/${rid}`).once('value')).val(), (await w.rtdb.ref(`menus/${rid}`).once('value')).val()];
      steps.push({ step: 'publish', status: p.status, body: p.body, pointer: ptr, record: rec.exists ? rec.data() : null, snapshot: snap.exists ? snap.data() : null,
        items: sortDocs(vdocs.itemDocs), extras: sortDocs(vdocs.extraDocs), mirror, kds: menus, served: (await w.served()).body });
      // after the publication: a photo edit, through the drawer, saved with the endpoint's photo dependency
      await edit('photo', (d, b) => { const it = plainOf(b.source); return drawer(d, b, it.key, 'photo', { state: 'removed' }); }, PHOTOS);
      out[rid] = steps;
    }
    process.stdout.write(`\n@@S4EQ@@${JSON.stringify(out)}@@END@@\n`);
  })().catch((e) => { console.error(e && (e.stack || e)); process.exit(1); });
} else {
  let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
  const run = (side) => { const o = execFileSync(process.execPath, [__filename], { env: { ...process.env, S4_EQ_SIDE: side }, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }); const m = /@@S4EQ@@(.*)@@END@@/s.exec(o); assert.ok(m, `the ${side} side printed no transcript`); return JSON.parse(m[1]); };
  const ON = run('on'); const OFF = run('off');
  const sectionsOf = (b) => (Object.prototype.hasOwnProperty.call(b, 'sections') ? b.sections : (b.capabilities || {}).sections);
  const without = (b) => { const c = JSON.parse(JSON.stringify(b)); delete c.sections; if (c.capabilities) delete c.capabilities.sections; return c; };
  for (const rid of RIDS) {
    const [a, b] = [ON[rid], OFF[rid]];
    const STEPS = ['read', 'price', 'extra price', 'add product', 'remove product', 'name', 'description', 'extras list', 'new product with a required choice', 'a choice on a published dish', 'publish', 'photo'];
    assert.deepStrictEqual([a.map((s) => s.step), b.map((s) => s.step)], [STEPS, STEPS], 'premise: the scenario ran whole on both sides');
    const PUB = STEPS.indexOf('publish'); const EDITS = STEPS.map((s, i) => i).filter((i) => i !== 0 && i !== PUB);
    assert.deepStrictEqual([sectionsOf(a[0].body), sectionsOf(b[0].body)], [true, false], `premise ${rid}: the two sides differ in the switch, as the read states it`);
    assert.deepStrictEqual(a[0].body.renderedCategories, b[0].body.renderedCategories, `🔴 EQ-1 ${rid}: renderedCategories is the same ON and OFF`);
    assert.ok(Array.isArray(a[0].body.renderedCategories) && a[0].body.renderedCategories.length > 0, `premise ${rid}: the read states its rendered sections`);
    assert.deepStrictEqual(without(a[0].body), without(b[0].body), `🔴 EQ-1 ${rid}: the editable read is identical except \`sections\``);
    for (const i of EDITS) {
      assert.deepStrictEqual(a[i], b[i], `🔴 EQ-2 ${rid} «${a[i].step}»: the same status, body and stored document ON and OFF`);
      assert.ok(!(a[i].body.diff && Object.prototype.hasOwnProperty.call(a[i].body.diff, 'sections')), `🔴 EQ-5 ${rid} «${a[i].step}»: no \`sections\` key in a diff without a section change`);
    }
    for (const s of ['price', 'add product']) assert.strictEqual(a.find((x) => x.step === s).status, 200, `🔴 EQ-4 ${rid} «${s}»: an edit on an unchanged structure is accepted (no section budget, no section rule) — ${JSON.stringify(a.find((x) => x.step === s).body).slice(0, 200)}`);
    assert.deepStrictEqual(a[PUB], b[PUB], `🔴 EQ-3 ${rid}: the publication is identical — answer, pointer, version record and documents, snapshot, mirror, KDS node, served menu`);
    assert.strictEqual(a[PUB].status, 200, `🔴 EQ-3 ${rid}: the publication succeeded — ${JSON.stringify(a[PUB].body).slice(0, 200)}`);
    assert.ok(a[PUB].record && a[PUB].snapshot && a[PUB].mirror && a[PUB].items.length > 0, `premise ${rid}: the publication's carriers were all read`);
    // non-vacuity: what each writer did and what the server answered is PRINTED, and the drawer really opened and the writers really applied
    for (const s of ['name', 'description', 'photo']) assert.strictEqual(a.find((x) => x.step === s).wrote.opened, true, `premise ${rid} «${s}»: the drawer opened the dish`);
    assert.deepStrictEqual([a.find((x) => x.step === 'remove product').wrote, a.find((x) => x.step === 'extras list').wrote.applied], [{ ok: true, code: null, gone: true }, true], `premise ${rid}: the removal and the extras-list writers really wrote`);
    for (const s of ['remove product', 'name', 'description', 'extras list', 'new product with a required choice', 'photo']) assert.strictEqual(a.find((x) => x.step === s).status, 200, `premise ${rid} «${s}»: the edit is ACCEPTED (so the comparison is of a real change) — ${JSON.stringify(a.find((x) => x.step === s).body).slice(0, 200)}`);
    for (const i of EDITS) console.log(`    ${rid} «${a[i].step}» wrote ${JSON.stringify(a[i].wrote)} ⇒ ${a[i].status}${a[i].status === 200 ? '' : ` ${JSON.stringify(a[i].body).slice(0, 140)}`}`);
    ok(`${rid}: read, ${EDITS.map((i) => `${a[i].step} ${a[i].status}`).join(', ')}, publish ${a[PUB].status} — identical ON and OFF (except the read's \`sections\`)`);
  }
  assert.strictEqual(require('./platform-structure').structureCapabilities().sections, true, '🔴 EQ-SWITCH: the sections switch is ON (platform-structure.js)');
  ok('the sections switch is ON');
  console.log(`\ns4-switch-equivalence: OK (${n})`);
}
