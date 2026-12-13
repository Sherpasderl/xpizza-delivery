'use strict';
// B12 (PLAN-5f-B12-deformed-builder r2 §1, r3 §1 / §3) — «RECOMENDADA» IS ONE RULE FOR EVERY RESTAURANT.
// Each cell runs three times through the real ops (catalog/choice-transitions.js) and the real cores (getEditableCatalog,
// editCatalog, publishEdited): for a restaurant with no shipped order form, for X. Pizza and for La Musa. The form-less
// restaurant must give the SAME outcome as the two that ship a form, with choice editing ON and OFF. (The founders' own bytes
// are pinned by tools/b12-baseline.guard.test.js; the drawer's client-side rules are catalog/formless-choice-drawer.test.mjs.)
// The choice-editing switch is stubbed per cell, as catalog/s3-flow.test.js does (it ships OFF).
// Run: node catalog/formless-choice.test.js
const assert = require('node:assert');
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
const STRUCT = { choiceEdit: false };
{ const p = require.resolve('./platform-structure'); const real = require(p); require.cache[p].exports = { ...real, structureCapabilities: () => ({ ...real.structureCapabilities(), choiceEdit: STRUCT.choiceEdit }) }; }
const W = require('../test/_formless-world');
const CT = require('./choice-transitions');
const PR = require('./publish-request');
const { clone, quiet } = W;

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('formless-choice: FAILED — exited without completing'); process.exitCode = 1; } });
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 260)}`;
const KINDS = ['form-less', 'x_pizza', 'la_musa'];
const worldOf = (kind) => (kind === 'form-less' ? W.formlessWorld() : W.founderWorld(kind));
const TAG = 'recommended';
const isMarked = (it) => Array.isArray(it.display.tags) && it.display.tags.includes(TAG);
// a plain dish that is not redeemable as a reward (an existing reward dish never gains a group — its own rule, s3-flow)
const plainOf = (src) => { const red = new Set(src.structure.redeem_eligible_cats || []); const vi = src.structure.variant_items || {}; return src.items.find((i) => i.display.variantOf == null && !vi[String(i.display.id)] && !red.has(i.display.cat)); };
const optionsOf = (src, dish) => src.structure.variant_items[String(dish.display.id)].variantIds.map((id) => src.items.find((i) => String(i.display.id) === String(id)));
const ADD = (key) => ({ op: 'choice.add', key, label: 'Tamaño', options: [{ ref: 'tmp:b12c-a-xxxxxx', choice: 'Personal' }, { ref: 'tmp:b12c-b-xxxxxx', choice: 'Grande', price: 999 }] });
const marksIn = (items, keys) => items.filter((i) => keys.includes(i.key)).map((i) => [i.key, isMarked(i)]);
const sameForAll = (out, what) => { for (const k of KINDS) assert.deepStrictEqual(out[k], out[KINDS[1]], `🔴 ${what}: ${k} gives the same outcome as ${KINDS[1]} (${JSON.stringify(out[k])} vs ${JSON.stringify(out[KINDS[1]])})`); };

// a world whose plain dish gained a group while choice editing was ON, saved and published
async function withGroup(kind) {
  STRUCT.choiceEdit = true;
  const w = await worldOf(kind);
  const g = await w.get();
  assert.strictEqual(g.status, 200, show(g));
  const dish = plainOf(g.body.source);
  assert.ok(dish, `premise — ${kind} has a plain non-reward dish`);
  const s = await w.save(CT.apply(g.body.source, ADD(dish.key)).source, g.body.sourceUpdateTime);
  return { w, g, dish, s };
}

(async () => {
  // ═══ choice editing ON ═══
  {   // create a group with no recommendation in the request ⇒ its FIRST option arrives marked; saved, published, read back
    const out = {};
    for (const kind of KINDS) {
      const { w, g, dish, s } = await withGroup(kind);
      assert.deepStrictEqual([g.body.choiceEdit, g.body.choiceBadges], [true, [TAG]], `${kind}: the editor is told choice editing is on and which marker a choice carries`);
      assert.strictEqual(s.status, 200, `🔴 ${kind}: the new group saves: ${show(s)}`);
      const p = await w.publish(s);
      assert.strictEqual(p.status, 200, `🔴 ${kind}: and publishes: ${show(p)}`);
      const back = (await w.get()).body.source;
      const opts = optionsOf(back, back.items.find((i) => i.key === dish.key));
      const live = (await quiet(() => PR.readActiveBuiltFrom(w.fs, w.rid))).built.items;
      assert.deepStrictEqual([opts.map((o) => [o.display.choice, isMarked(o)]), marksIn(live, opts.map((o) => o.key)).map(([, m]) => m)], [[['Personal', true], ['Grande', false]], [true, false]],
        `🔴 ${kind}: exactly one mark — on the first option — in the read back AND in the published version`);
      assert.ok(opts.every((o) => typeof o.key === 'string' && o.key && !o.ref), `${kind}: the options got their keys`);
      out[kind] = [s.status, p.status, opts.map((o) => isMarked(o))];
    }
    sameForAll(out, 'ON, create');
    ok(`ON: a new required choice arrives with its first option «Recomendada»; saved, published and read back with exactly one mark (${KINDS.join(', ')})`);
  }
  {   // move the mark
    const out = {};
    for (const kind of KINDS) {
      const { w, dish, s } = await withGroup(kind);
      assert.strictEqual((await w.publish(s)).status, 200);
      const g2 = await w.get();
      const [a, b] = optionsOf(g2.body.source, g2.body.source.items.find((i) => i.key === dish.key));
      const s2 = await w.save(CT.apply(g2.body.source, { op: 'choice.recommended', launcher: dish.key, option: b.key }).source, g2.body.sourceUpdateTime);
      assert.strictEqual(s2.status, 200, `🔴 ${kind}: the moved mark saves: ${show(s2)}`);
      const p2 = await w.publish(s2);
      assert.strictEqual(p2.status, 200, `🔴 ${kind}: and publishes: ${show(p2)}`);
      const live = (await quiet(() => PR.readActiveBuiltFrom(w.fs, w.rid))).built.items;
      assert.deepStrictEqual(marksIn(live, [a.key, b.key]).sort(), [[a.key, false], [b.key, true]].sort(), `🔴 ${kind}: exactly one mark, on the other option`);
      out[kind] = [s2.status, p2.status];
    }
    sameForAll(out, 'ON, move');
    ok('ON: the mark moves to another option — saved and published with exactly one mark');
  }
  {   // a touched group left with no mark, or with two
    const out = {};
    for (const kind of KINDS) {
      const { w, dish, s } = await withGroup(kind);
      assert.strictEqual((await w.publish(s)).status, 200);
      const g2 = await w.get(); const before = await w.stored();
      const none = clone(g2.body.source); for (const o of optionsOf(none, none.items.find((i) => i.key === dish.key))) delete o.display.tags;
      const r0 = await w.save(none, g2.body.sourceUpdateTime);
      const two = clone(g2.body.source); for (const o of optionsOf(two, two.items.find((i) => i.key === dish.key))) o.display.tags = [TAG];
      const r2 = await w.save(two, g2.body.sourceUpdateTime);
      assert.deepStrictEqual([r0.body.error, r2.body.error], ['choice_recommended_required', 'choice_recommended_many'], `🔴 ${kind}: none ⇒ required, two ⇒ many: ${show(r0)} / ${show(r2)}`);
      assert.deepStrictEqual(await w.stored(), before, `${kind}: nothing stored`);
      out[kind] = [[r0.status, r0.body.error], [r2.status, r2.body.error]];
    }
    sameForAll(out, 'ON, exactly one');
    ok(`ON: a touched group with no «Recomendada» is choice_recommended_required, with two choice_recommended_many (${JSON.stringify(out[KINDS[0]])})`);
  }

  // ═══ choice editing OFF ═══
  {   // no group is created
    const out = {};
    for (const kind of KINDS) {
      STRUCT.choiceEdit = false;
      const w = await worldOf(kind);
      const g = await w.get(); const before = await w.stored();
      assert.strictEqual(g.body.choiceEdit, false, `${kind}: the editor is told choice editing is off`);
      const r = await w.save(CT.apply(g.body.source, ADD(plainOf(g.body.source).key)).source, g.body.sourceUpdateTime);
      assert.deepStrictEqual([r.status, r.body.error], [400, 'choices_not_supported_yet'], `🔴 ${kind}: today's refusal: ${show(r)}`);
      assert.deepStrictEqual(await w.stored(), before, `${kind}: nothing stored`);
      out[kind] = [r.status, r.body.error];
    }
    sameForAll(out, 'OFF, create');
    ok('OFF: a dish gaining a group is today\'s refusal (choices_not_supported_yet); nothing is stored');
  }
  {   // the exactly-one rule is not in force: an existing group left with no mark, or with two, is judged by the validator alone
    const out = {};
    for (const kind of KINDS) {
      const { w, dish, s } = await withGroup(kind);
      assert.strictEqual((await w.publish(s)).status, 200);
      STRUCT.choiceEdit = false;
      const g2 = await w.get();
      const none = clone(g2.body.source); for (const o of optionsOf(none, none.items.find((i) => i.key === dish.key))) delete o.display.tags;
      const r0 = await w.save(none, g2.body.sourceUpdateTime);
      const g3 = await w.get();
      const two = clone(g3.body.source); for (const o of optionsOf(two, two.items.find((i) => i.key === dish.key))) o.display.tags = [TAG];
      const r2 = await w.save(two, g3.body.sourceUpdateTime);
      for (const r of [r0, r2]) assert.ok(!/^choice_recommended_/.test(String(r.body.error || '')), `🔴 ${kind}: with the switch off the exactly-one rule refuses nothing: ${show(r)}`);
      out[kind] = [[r0.status, r0.body.error || null], [r2.status, r2.body.error || null]];
    }
    sameForAll(out, 'OFF, exactly one bypassed');
    ok(`OFF: the exactly-one rule is bypassed — a group left with no mark / with two is judged by the validator alone (${JSON.stringify(out[KINDS[0]])})`);
  }
  STRUCT.choiceEdit = false;
  FINISHED = true;
  console.log(`\nformless-choice: OK (${n})`);
})().catch((e) => { console.error('formless-choice FAILED:', (e && e.stack) || e); process.exitCode = 1; });
