// B12 (PLAN-5f-B12-deformed-builder r3 §1–§3) — the drawer's «Recomendada» rules are the SAME for a restaurant with no shipped
// order form as for the two that ship one. The client logic takes no restaurant: each cell runs over three real sources — a
// form-less catalog (created by 5f's createBrandCatalog, catalog/_formless-world.js), X. Pizza and La Musa — and must give one
// outcome. The server half is catalog/formless-choice.test.js. It lives here (not in xpizza-portal/) because it changes no portal file: it only
// reads the portal's logic modules. Run: node --test catalog/formless-choice-drawer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import { readFileSync } from 'node:fs';

for (const f of ['extras-eligibility.js', 'exposure-transitions.js', 'choice-transitions.js', 'section-transitions.js']) runInThisContext(readFileSync(new URL(`../../xpizza-portal/${f}`, import.meta.url), 'utf8'));
const { createDraft, draftSource, addProduct, setRequiredChoice, removeChoice } = await import('../../xpizza-portal/editor.js');
const IE = await import('../../xpizza-portal/item-edit-logic.js');
const freq = createRequire(new URL('../package.json', import.meta.url));
process.env.EDIT_TOKEN_SECRET = process.env.EDIT_TOKEN_SECRET || 'k'.repeat(32);
// the server's choice-editing switch, ON for the setup saves below (it ships OFF; stubbed as catalog/s3-flow.test.js does)
{ const p = freq.resolve('./catalog/platform-structure'); const real = freq(p); freq.cache[p].exports = { ...real, structureCapabilities: () => ({ ...real.structureCapabilities(), choiceEdit: true }) }; }
const W = freq('./catalog/_formless-world');
const CT = freq('./catalog/choice-transitions');

const clone = (v) => JSON.parse(JSON.stringify(v));
const KINDS = ['form-less', 'x_pizza', 'la_musa'];
const ON = { extrasAuthoring: true, choiceEdit: true };
const ref = (c) => `tmp:${c.repeat(8)}`;
const plainOf = (src) => { const red = new Set(src.structure.redeem_eligible_cats || []); const vi = src.structure.variant_items || {}; return src.items.find((i) => i.display.variantOf == null && !vi[String(i.display.id)] && !red.has(i.display.cat)); };
const membersOf = (src, key) => { const l = src.items.find((i) => i.key === key); return src.structure.variant_items[String(l.display.id)].variantIds.map((id) => src.items.find((i) => String(i.display.id) === String(id) || i.ref === id)); };
const marks = (src, key) => membersOf(src, key).map((o) => Array.isArray(o.display.tags) && o.display.tags.includes('recommended'));
const same = (out, what) => { for (const k of KINDS) assert.deepEqual(out[k], out.x_pizza, `🔴 ${what}: ${k} gives the same outcome as x_pizza`); };

// each restaurant's stored source, as the server serves it; and one where a plain dish holds a SAVED three-option group (the
// server's real writer + save + publish, choice editing on), its first option marked
const WORLDS = {};
for (const kind of KINDS) {
  const plain = await (kind === 'form-less' ? W.formlessWorld() : W.founderWorld(kind));
  const w = await (kind === 'form-less' ? W.formlessWorld() : W.founderWorld(kind));
  const g = await w.get();
  const dish = plainOf(g.body.source);
  const s = await w.save(CT.apply(g.body.source, { op: 'choice.add', key: dish.key, label: 'Tamaño', options: [{ ref: ref('a'), choice: 'Personal' }, { ref: ref('b'), choice: 'Mediana', price: 800 }, { ref: ref('c'), choice: 'Grande', price: 999 }] }).source, g.body.sourceUpdateTime);
  assert.equal(s.status, 200, `setup — ${kind}: the group saves: ${JSON.stringify(s.body).slice(0, 200)}`);
  assert.equal((await w.publish(s)).status, 200, `setup — ${kind}: and publishes`);
  WORLDS[kind] = { plain: (await plain.get()).body.source, grouped: (await w.get()).body.source, dish: dish.key };
}

test('OFF: «Agregar elección» is refused by the drawer (choice_edit_off) — no group is created, for every restaurant', () => {
  const out = {};
  for (const kind of KINDS) {
    const d = createDraft(clone(WORLDS[kind].plain));
    const key = plainOf(WORLDS[kind].plain).key;
    const s = IE.open(d, key, null, { extrasAuthoring: true });
    const r = IE.choiceAdd(s, { label: 'Tamaño', options: [{ ref: ref('a'), choice: 'Personal' }, { ref: ref('b'), choice: 'Grande' }] });
    assert.deepEqual(r, { ok: false, code: 'choice_edit_off' }, `🔴 ${kind}`);
    assert.deepEqual([s.choiceOps, draftSource(d).structure.variant_items && draftSource(d).structure.variant_items[String(draftSource(d).items.find((i) => i.key === key).display.id)]], [[], undefined], `${kind}: nothing queued, no group`);
    out[kind] = r;
  }
  same(out, 'OFF, add');
});

test('ON, a PERSISTED group: removing its marked option leaves NO mark and the drawer HOLDS the save (recommended_removed); the merchant marks a replacement, then it saves with exactly one mark — never an automatic reassignment', () => {
  const out = {};
  for (const kind of KINDS) {
    const { grouped, dish } = WORLDS[kind];
    assert.deepEqual(marks(grouped, dish), [true, false, false], `premise — ${kind}: the saved group, its first option marked`);
    const d = createDraft(clone(grouped));
    const s = IE.open(d, dish, null, ON);
    const [a, b] = membersOf(grouped, dish).map((o) => o.key);
    assert.equal(IE.choiceOp(s, { op: 'option.remove', key: a }).ok, true, `${kind}: the marked option is removed in the copy`);
    const m = IE.choiceModel(d, s);
    assert.deepEqual([m.hold, m.options.map((o) => o.marked)], [{ reason: 'recommended_removed' }, [false, false]], `🔴 ${kind}: no mark, held — nothing reassigned`);
    const held = IE.save(d, s);
    assert.deepEqual(held, { ok: false, error: 'choice_hold', reason: 'recommended_removed' }, `🔴 ${kind}: the save is held`);
    assert.deepEqual(marks(draftSource(d), dish), [true, false, false], `${kind}: the draft is untouched while held`);
    assert.equal(IE.choiceOp(s, { op: 'choice.recommended', launcher: dish, option: b }).ok, true, `${kind}: the merchant marks a replacement`);
    assert.equal(IE.choiceModel(d, s).hold, null);
    const saved = IE.save(d, s);
    assert.deepEqual([saved, marks(draftSource(d), dish)], [{ ok: true }, [true, false]], `🔴 ${kind}: saved with exactly one mark, on the option the merchant chose`);
    out[kind] = [held, saved, marks(draftSource(d), dish)];
  }
  same(out, 'ON, persisted removal');
});

test('ON, UNSAVED new-product options: removing the marked option moves the mark to the next one automatically — only here', () => {
  const out = {};
  for (const kind of KINDS) {
    const src = WORLDS[kind].plain;
    const d = createDraft(clone(src));
    const id = ref('z'); addProduct(d, { ref: id, cat: src.structure.categories.find((c) => src.items.some((i) => i.display.cat === c.id)).id });
    const [o1, o2, o3] = [ref('x'), ref('y'), ref('w')];
    setRequiredChoice(d, id, true, [o1, o2, o3], new Set(), { choiceEdit: true });
    const tags = (r) => (draftSource(d).items.find((i) => i.ref === r).display.tags || []);
    assert.deepEqual([tags(o1), tags(o2), tags(o3)], [['recommended'], [], []], `🔴 ${kind}: the first option is pre-marked`);
    removeChoice(d, id, o1, { choiceEdit: true });
    assert.deepEqual([tags(o2), tags(o3)], [['recommended'], []], `🔴 ${kind}: the mark moved to the next option`);
    out[kind] = [tags(o2), tags(o3)];
  }
  same(out, 'ON, unsaved removal');
});
