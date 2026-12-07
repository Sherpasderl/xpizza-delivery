// «Configuración de plataforma» (G6-c + G6-e E5) — the pure decisions (restaurantes-config-logic.js).
// [PROVISIONAL] cells pin 5f's FIRM shapes (12-02: the S1 read + platform-config/schema.js fields; S2 writer bodies + refusals);
// each is re-pinned to the REAL schema/writers when S2 lands. Rewards is inert (B6 undecided): no cell builds it.
// Run: node --test xpizza-portal/restaurantes-config-logic.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from './restaurantes-config-logic.js';

const WA = { items_emoji: 'P', ready_line: '¡Tu pizza está lista!', ack_emoji: 'P' };
const RT = { cold_start_min: 18, has_items_schema: true };
const cfg = (o) => ({ whatsapp_copy: WA, ready_time: RT, source_rev: 4, drift: 'in_sync', published_rev: 4, ...o });   // a consistent in_sync read (Codex #682-1)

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

test('[S2 PIN] a refused field is S2\'s { error: platform_config_invalid, field } and lands on its step and field; the provisional «code:field» form is gone', () => {
  assert.deepEqual(C.invalidField({ error: 'platform_config_invalid', field: 'whatsapp_copy.ready_line' }), { step: 1, section: 'whatsapp_copy', field: 'ready_line' });
  assert.deepEqual(C.invalidField({ error: 'platform_config_invalid', field: 'ready_time.has_items_schema' }), { step: 2, section: 'ready_time', field: 'has_items_schema' });
  assert.deepEqual(C.invalidField({ error: 'platform_config_invalid', field: 'ready_time' }), { step: 2, section: 'ready_time', field: null }, 'a whole-section refusal points at the step');
  assert.equal(C.invalidField({ error: 'platform_config_invalid', field: 'rewards.goal' }), null, 'never a rewards field here');
  assert.equal(C.invalidField({ error: 'platform_config_invalid:whatsapp_copy.ready_line' }), null, 'the provisional wire form is no longer read (5f S2 13a55a2ed)');
  assert.equal(C.invalidField({ error: 'stale' }), null);
});

// G6-c frame 1 + crop: the status line, drawn literally (advisor 12-05): Publicado ⇒ «· guardada por X <when> · la app usa esta versión»;
// Cambios sin publicar ⇒ «· guardada <when> · la app sigue usando la versión M» (no «por»; M = published_rev; no clause if never projected)
const SAVED = Date.UTC(2026, 10, 27, 22, 12);   // vie 27 nov 2026, 4:12 p. m. (Honduras)
const TODAY = Date.UTC(2026, 11, 5, 16, 31);    // vie 5 dic, 10:31 a. m.
test('[#682-1] «Publicado» only when drift is in_sync AND published_rev is the SAME valid revision; anything else is the honest pending line', () => {
  const NBS = '\u00a0';
  const k = (o) => { const l = C.statusLine(cfg({ source_rev: 4, saved_at: SAVED, saved_by: 'Daniel R.', ...o }), TODAY); return [l.kind, l.chip[1], l.sub.endsWith('la app usa esta versión')]; };
  assert.deepEqual(k({ published_rev: 4 }), ['published', 'Publicado', true], 'premise: matching revisions');
  assert.deepEqual(k({ published_rev: null }), ['unpublished', 'Cambios sin publicar', false], 'in_sync with a null published_rev is not a success');
  assert.deepEqual(k({ published_rev: 3 }), ['unpublished', 'Cambios sin publicar', false], 'an older published_rev is not a success');
  assert.equal(C.statusLine(cfg({ source_rev: 4, saved_at: SAVED, published_rev: 3 }), TODAY).sub, `· guardada el vie${NBS}27${NBS}nov, 4:12${NBS}p.${NBS}m. · la app sigue usando la versión${NBS}3`);
  const missing = cfg({ source_rev: 4, saved_at: SAVED }); delete missing.published_rev;
  assert.equal(C.statusLine(missing, TODAY).kind, 'unpublished', 'a missing published_rev is not a success');
  assert.deepEqual(k({ published_rev: '4' }), ['unpublished', 'Cambios sin publicar', false], 'not a number ⇒ not a success');
  assert.equal(C.configStateOf(missing).kind, 'unpublished', 'the one state function decides it (every reader agrees)');
});

test('[S2 REAL] the status line: chip, «Versión N» and the drawn sub-line from saved_at / saved_by / published_rev', () => {
  const NBS = '\u00a0';
  assert.deepEqual(C.statusLine(cfg({ source_rev: 4, saved_at: SAVED, saved_by: 'Daniel R.', published_rev: 4 }), TODAY),
    { kind: 'published', chip: ['mint', 'Publicado'], version: `Versión${NBS}4`, sub: `· guardada por Daniel R. el vie${NBS}27${NBS}nov, 4:12${NBS}p.${NBS}m. · la app usa esta versión` });
  assert.equal(C.statusLine(cfg({ source_rev: 5, saved_at: TODAY, saved_by: 'Daniel R.', published_rev: 5 }), TODAY + 3600e3).sub, `· guardada por Daniel R. hoy a las 10:31${NBS}a.${NBS}m. · la app usa esta versión`, 'the same Honduras day ⇒ «hoy a las»');
  assert.equal(C.statusLine(cfg({ saved_at: SAVED, saved_by: null, published_rev: 4 }), TODAY).sub, `· guardada por Sherpa el vie${NBS}27${NBS}nov, 4:12${NBS}p.${NBS}m. · la app usa esta versión`, 'no name ⇒ «Sherpa»');
  assert.deepEqual(C.statusLine(cfg({ source_rev: 5, drift: 'behind', saved_at: TODAY, saved_by: 'Ana M.', published_rev: 4 }), TODAY + 60e3),
    { kind: 'unpublished', chip: ['lav', 'Cambios sin publicar'], version: `Versión${NBS}5`, sub: `· guardada hoy a las 10:31${NBS}a.${NBS}m. · la app sigue usando la versión${NBS}4` });
  assert.equal(C.statusLine(cfg({ source_rev: 1, drift: 'not_projected', saved_at: TODAY, saved_by: 'Ana M.', published_rev: null }), TODAY).sub, `· guardada hoy a las 10:31${NBS}a.${NBS}m.`, 'never projected ⇒ no «la app sigue usando» clause (advisor 12-05)');
  assert.equal(C.statusLine(cfg({ saved_at: null, saved_by: null }), TODAY).sub, '· la app usa esta versión', 'no stamp ⇒ no «guardada» phrase, nothing guessed');
  assert.equal(C.statusLine(cfg({ drift: 'source_invalid' }), TODAY), null, 'only the two drawn states have a line');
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
