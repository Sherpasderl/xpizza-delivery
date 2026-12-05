// «Configuración de plataforma» (G6-c + G6-e E5) — the pure decisions (restaurantes-config-logic.js).
// [PROVISIONAL] cells pin 5f's FIRM shapes (12-02: the S1 read + platform-config/schema.js fields; S2 writer bodies + refusals);
// each is re-pinned to the REAL schema/writers when S2 lands. Rewards is inert (B6 undecided): no cell builds it.
// Run: node --test xpizza-portal/restaurantes-config-logic.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from './restaurantes-config-logic.js';

const WA = { items_emoji: 'P', ready_line: '¡Tu pizza está lista!', ack_emoji: 'P' };
const RT = { cold_start_min: 18, has_items_schema: true };
const cfg = (o) => ({ whatsapp_copy: WA, ready_time: RT, source_rev: 4, drift: 'in_sync', ...o });

test('[PROVISIONAL] the overview state comes from the read\'s drift; the portal never computes it', () => {
  assert.equal(C.configStateOf(cfg()).kind, 'published');
  for (const d of ['behind', 'drift', 'not_projected']) assert.equal(C.configStateOf(cfg({ drift: d })).kind, 'unpublished', d);
  assert.equal(C.configStateOf({ whatsapp_copy: null, ready_time: null, source_rev: null, drift: 'unconfigured' }).kind, 'first', 'no source ⇒ the first-time form');
  assert.equal(C.configStateOf({ whatsapp_copy: null, ready_time: null, source_rev: null, drift: 'source_invalid' }).kind, 'invalid', 'an invalid source is never re-initialized');
  assert.equal(C.configStateOf(cfg({ drift: 'mystery' })).kind, 'unknown', 'an unknown state offers no action');
  assert.equal(C.configStateOf(null).kind, 'unknown');
  assert.equal(C.configStateOf(cfg({ source_rev: null })).kind, 'unknown', 'a sourced state without a rev is not trusted');
});

test('[PROVISIONAL] row values read as data, in plain words (frame 1 notes 4–5)', () => {
  assert.equal(C.rtRowText(RT), '18 min de base · predicción por producto activada');
  assert.equal(C.rtRowText({ cold_start_min: 20, has_items_schema: false }), '20 min de base · predicción por producto desactivada');
  assert.deepEqual(C.waRowParts(WA), { items: 'P', ready: '¡Tu pizza está lista!', ack: 'P' });
  assert.deepEqual(C.waRowParts({ ...WA, ack_emoji: '' }), { items: 'P', ready: '¡Tu pizza está lista!', ack: null }, 'an empty ack draws no suffix');
});

test('[PROVISIONAL] field checks mirror schema.js: lengths, the refused characters, the integer minutes, the required boolean', () => {
  assert.deepEqual(C.waErrors(WA), {});
  assert.equal(C.waErrors({ ...WA, ready_line: '' }).ready_line, 'required');
  assert.equal(C.waErrors({ ...WA, ready_line: 'x'.repeat(121) }).ready_line, 'long');
  assert.equal(C.waErrors({ ...WA, ready_line: 'a <b>' }).ready_line, 'chars');
  assert.equal(C.waErrors({ ...WA, ready_line: 'a\u0007b' }).ready_line, 'chars', 'control characters refuse');
  assert.equal(C.waErrors({ ...WA, items_emoji: '' }).items_emoji, 'required');
  assert.equal(C.waErrors({ ...WA, items_emoji: 'x'.repeat(9) }).items_emoji, 'long');
  assert.equal(C.waErrors({ ...WA, items_emoji: '🍕🍕🍕🍕' }).items_emoji, undefined, '4 emoji = 8 UTF-16 units: fits');
  assert.equal(C.waErrors({ ...WA, items_emoji: '🍕🍕🍕🍕🍕' }).items_emoji, 'long', 'the server counts JS .length (5f 12-02), never graphemes');
  assert.equal(C.waErrors({ ...WA, ack_emoji: '' }).ack_emoji, undefined, 'a section save allows an empty ack (0–8)');
  assert.equal(C.waErrors({ ...WA, ack_emoji: '' }, { init: true }).ack_emoji, 'required', 'the first time it is required (E5 note 4)');
  assert.deepEqual(C.rtErrors(RT), {});
  for (const v of [0, 181, 18.5, null, '18']) assert.equal(C.rtErrors({ ...RT, cold_start_min: v }).cold_start_min, v === null ? 'required' : 'range', String(v));
  assert.equal(C.rtErrors({ ...RT, has_items_schema: null }).has_items_schema, 'required', 'never defaulted: the admin picks');
});

test('[PROVISIONAL] the exact write bodies: init carries both whole sections and never rewards; a section save is one whole section', () => {
  assert.deepEqual(C.initBody('r1', WA, RT), { rid: 'r1', expected_rev: null, value: { whatsapp_copy: WA, ready_time: RT } });
  assert.equal('rewards' in C.initBody('r1', WA, RT).value, false);
  assert.deepEqual(C.sectionBody('r1', 'ready_time', RT, 4), { rid: 'r1', section: 'ready_time', value: RT, expected_rev: 4 });
  assert.throws(() => C.sectionBody('r1', 'rewards', {}, 4), /section/);
  assert.deepEqual(C.initBody('r1', { ...WA, ready_line: '  ¡Lista!  ' }, RT).value.whatsapp_copy.ready_line, '¡Lista!', 'trimmed');
});

test('[PROVISIONAL] a refused field lands on its step and field, whichever wire form the code takes', () => {
  assert.deepEqual(C.invalidField({ error: 'platform_config_invalid:whatsapp_copy.ready_line' }), { step: 1, section: 'whatsapp_copy', field: 'ready_line' });
  assert.deepEqual(C.invalidField({ error: 'platform_config_invalid', field: 'ready_time.has_items_schema' }), { step: 2, section: 'ready_time', field: 'has_items_schema' });
  assert.deepEqual(C.invalidField({ error: 'platform_config_invalid:ready_time' }), { step: 2, section: 'ready_time', field: null }, 'a whole-section refusal points at the step');
  assert.equal(C.invalidField({ error: 'platform_config_invalid:rewards.goal' }), null, 'never a rewards field here');
  assert.equal(C.invalidField({ error: 'stale' }), null);
});

test('[PROVISIONAL] first-time steps: «Continuar» needs all three phrases; «Revisar» needs the minutes AND a chosen option', () => {
  const d = C.newInitDraft();
  assert.deepEqual(d.ready_time, { cold_start_min: null, has_items_schema: null }, 'nothing preset');
  assert.equal(C.initStepOk(d, 1), false);
  const d1 = { ...d, whatsapp_copy: WA };
  assert.equal(C.initStepOk(d1, 1), true);
  assert.equal(C.initStepOk({ ...d1, ready_time: { cold_start_min: 20, has_items_schema: null } }, 2), false);
  assert.equal(C.initStepOk({ ...d1, ready_time: { cold_start_min: 20, has_items_schema: false } }, 2), true, 'false is a choice, not a missing value');
});
