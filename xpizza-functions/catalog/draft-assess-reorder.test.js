'use strict';
// B12b (Codex #889 P2) — A REORDER IS NOT A RENAME. With the sections switch ON a save may reorder the live sections; the saved draft's
// pending names must then be read BY SECTION ID, never by position (a swap read back as two renames, and the portal held prices, photos
// and new products behind «a rename publishes alone»). Through the REAL cores (getEditableCatalog → editCatalog → getEditableCatalog)
// on the form-seeded restaurants' shipped sources, the shipped switch as it is.
//   DA-REORDER         two live sections swapped ⇒ saved 200; read back: NO pendingRenames, pendingOther true (a plain pending change)
//   DA-REORDER-REVIEW  the save's own review shows the reorder and no rename (the same judgment)
//   DA-RENAME          a rename alone still reads back as that one rename, by id, with nothing else pending (unchanged)
//   DA-RENAME-MOVED    a rename is still named after a reorder was published under it (the pairing is the id, wherever the section sits)
//   DA-CLEAN           an untouched draft has nothing pending
// Run: node catalog/draft-assess-reorder.test.js
const assert = require('node:assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
const { founderWorld, clone } = require('../test/_formless-world');
const { structureCapabilities } = require('./platform-structure');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('draft-assess-reorder: FAILED — exited without completing'); process.exitCode = 1; } });
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 360)}`;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

async function saveEdit(w, mutate) {
  const g = await w.get(); assert.strictEqual(g.status, 200, `the read: ${show(g)}`);
  const src = clone(g.body.source); mutate(src);
  return w.save(src, g.body.sourceUpdateTime);
}
const nm = (c) => (c.name === undefined ? null : c.name);
// a rename of the section at `at` — where the sections carry no names yet (names are all-or-nothing) every section gets its first name.
// Returns the renames the read must report: by section id, in the draft's order.
const renameAt = (cats, at) => { const unnamed = cats.some((c) => c.name === undefined); const want = [];
  const mutate = (src) => src.structure.categories.forEach((c, k) => { if (k === at || unnamed) { const to = `${c.name === undefined ? c.id : c.name} ·`; want.push({ id: c.id, from: nm(c), to }); c.name = to; } });
  return { mutate, want }; };
const pending = (g) => ({ renames: has(g.body, 'pendingRenames') ? g.body.pendingRenames : null, other: g.body.pendingOther === true, blocked: g.body.draftUnpublishable || null });
// the first two live sections whose names differ — by position they would read as two renames; a restaurant whose sections carry no
// names yet (X. Pizza's shipped source) swaps its first two: by position that reorder read as NOTHING pending
const pairOf = (cats) => { for (let i = 0; i < cats.length; i += 1) for (let j = i + 1; j < cats.length; j += 1) if (nm(cats[i]) !== nm(cats[j])) return [i, j]; return cats.length >= 2 ? [0, 1] : null; };

(async () => {
  assert.strictEqual(structureCapabilities().sections, true, 'premise: the shipped sections switch is ON (a reorder is a live operation)');
  for (const rid of require("../tools/seed-source-store").seededRestaurantIds().slice().sort()) {
    {
      const w = await founderWorld(rid);
      const g0 = await w.get();
      assert.deepStrictEqual(pending(g0), { renames: null, other: false, blocked: null }, `🔴 DA-CLEAN ${rid}: an untouched draft has nothing pending — ${show(g0)}`);
      const cats = g0.body.source.structure.categories;
      const pr = pairOf(cats);
      assert.ok(pr, `premise ${rid}: two live sections`);
      const [i, j] = pr;
      const s = await saveEdit(w, (src) => { const c = src.structure.categories; [c[i], c[j]] = [c[j], c[i]]; });
      assert.strictEqual(s.status, 200, `🔴 DA-REORDER ${rid}: two live sections swapped is a save — ${show(s)}`);
      const g = await w.get();
      assert.deepStrictEqual([g.body.source.structure.categories[i].id, g.body.source.structure.categories[j].id], [cats[j].id, cats[i].id], `premise ${rid}: the saved draft holds the swap`);
      assert.deepStrictEqual(pending(g), { renames: null, other: true, blocked: null },
        `🔴 DA-REORDER ${rid}: a reorder reads back as a plain pending change — no pendingRenames (they hold prices, photos and new products), pendingOther true — ${JSON.stringify(pending(g))}`);
      const d = s.body.diff || {};
      assert.ok(!(Array.isArray(d.renames) && d.renames.length) && !(Array.isArray(d.categoryRenames) && d.categoryRenames.length), `🔴 DA-REORDER-REVIEW ${rid}: the save's review names no rename — ${JSON.stringify(d).slice(0, 300)}`);
      const p = await w.publish(s);
      assert.strictEqual(p.status, 200, `setup ${rid}: the reorder published — ${show(p)}`);
      const g1 = await w.get();
      assert.deepStrictEqual(pending(g1), { renames: null, other: false, blocked: null }, `🔴 DA-CLEAN ${rid}: nothing pending once the reorder is published — ${show(g1)}`);
      // a rename of the section that MOVED: still that one rename, paired by its id
      const moved = g1.body.source.structure.categories[i];
      const rn = renameAt(g1.body.source.structure.categories, i);
      const r = await saveEdit(w, rn.mutate);
      assert.strictEqual(r.status, 200, `setup ${rid}: a rename alone saved — ${show(r)}`);
      const g2 = await w.get();
      assert.ok(rn.want.some((x) => x.id === moved.id), `premise ${rid}: the moved section is renamed`);
      assert.deepStrictEqual(pending(g2), { renames: rn.want, other: false, blocked: null },
        `🔴 DA-RENAME-MOVED ${rid}: the rename of a moved section is named by its id — ${JSON.stringify(pending(g2))}`);
    }
    {
      const w = await founderWorld(rid);
      const g0 = await w.get(); const last = g0.body.source.structure.categories.length - 1; const c = g0.body.source.structure.categories[last];
      const rn = renameAt(g0.body.source.structure.categories, last);
      const r = await saveEdit(w, rn.mutate);
      assert.strictEqual(r.status, 200, `setup ${rid}: a rename alone saved — ${show(r)}`);
      assert.deepStrictEqual(pending(await w.get()), { renames: rn.want, other: false, blocked: null }, `🔴 DA-RENAME ${rid}: a rename alone reads back as exactly that rename (${c.id}) and nothing else`);
    }
    ok(`${rid}: a reorder is a plain pending change, never a rename; a rename is still named by its section id, moved or not`);
  }
  FINISHED = true;
  console.log(`\ndraft-assess-reorder: OK (${n})`);
})().catch((e) => { console.error(e && (e.stack || e)); process.exit(1); });
