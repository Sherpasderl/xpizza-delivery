// «Configuración de plataforma» (G6-c frames 1, 3, 4 + G6-e E5) — the pure decisions. Wire = 5f S2 (13a55a2ed):
// read = adminGetBrand branches[i].config = { whatsapp_copy, ready_time, source_rev, saved_at, saved_by, drift, published_at, published_rev };
// writes = adminInitConfig / adminSetConfigSection / adminPublishConfig → { ok, source_rev, outcome }; the page always re-reads after a write.
// Field rules mirror xpizza-functions/platform-config/schema.js exactly: JS .length (UTF-16 units), refused < > U+0000–U+001F U+007F.
// Rewards is NOT here: B6 is undecided, so the portal builds nothing for it.

import { dateText } from './restaurantes-logic.js';
import { clock12 } from './portal-time.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const NB = '\u00a0';
const HN_OFFSET_MS = 6 * 3600 * 1000;
const hnDay = (ms) => Math.floor((ms - HN_OFFSET_MS) / 86400000);
const isMs = (v) => Number.isSafeInteger(v) && v > 0;

// ── the overview state (frame 1 note 2; E5 note 1) — from the server's drift, never computed ───────────────────────────
const PUBLISHED = new Set(['in_sync']);
const UNPUBLISHED = new Set(['behind', 'drift', 'not_projected']);
const INVALID = new Set(['source_invalid', 'orphan_projection']);   // orphan: a projection with no source (5f) — the safe box
export function configStateOf(config) {
  if (!isObj(config)) return { kind: 'unknown' };
  const d = config.drift;
  if (d === 'unconfigured') return { kind: 'first' };
  if (INVALID.has(d)) return { kind: 'invalid' };
  const sourced = Number.isSafeInteger(config.source_rev) && config.source_rev >= 1 && isObj(config.whatsapp_copy) && isObj(config.ready_time);
  if (!sourced) return { kind: 'unknown' };
  // Codex #682-1: in_sync alone never claims success — the app must run THIS revision (published_rev === source_rev); a null, missing,
  // older or non-integer published_rev with in_sync is an inconsistent read, drawn as the honest pending state
  if (PUBLISHED.has(d)) return config.published_rev === config.source_rev ? { kind: 'published', rev: config.source_rev } : { kind: 'unpublished', rev: config.source_rev };
  if (UNPUBLISHED.has(d)) return { kind: 'unpublished', rev: config.source_rev };
  return { kind: 'unknown' };
}

// ── the status line (G6-c frame 1 + crop, drawn literally — advisor 12-05) ─────────────────────────────────────────────
// Publicado:            «Versión N» «· guardada por X <when> · la app usa esta versión»      (saved_by null ⇒ «Sherpa»)
// Cambios sin publicar: «Versión N» «· guardada <when> · la app sigue usando la versión M»   (M = published_rev; never projected ⇒ no clause)
// <when> = «hoy a las 10:31 a. m.» on the same Honduras day as `now`, else «el jue 27 nov, 4:12 p. m.»; no saved_at ⇒ no «guardada» phrase.
export function statusLine(config, now) {
  const st = configStateOf(config);
  if (st.kind !== 'published' && st.kind !== 'unpublished') return null;
  const at = isMs(config.saved_at) ? config.saved_at : null;
  const when = at === null ? null : isMs(now) && hnDay(at) === hnDay(now) ? `hoy a las ${clock12(at)}` : `el ${dateText(at)}`;
  const parts = [];
  if (st.kind === 'published') {
    if (when) parts.push(`guardada por ${typeof config.saved_by === 'string' && config.saved_by ? config.saved_by : 'Sherpa'} ${when}`);
    parts.push('la app usa esta versión');
  } else {
    if (when) parts.push(`guardada ${when}`);
    if (Number.isSafeInteger(config.published_rev) && config.published_rev >= 1) parts.push(`la app sigue usando la versión${NB}${config.published_rev}`);
  }
  return { kind: st.kind, chip: st.kind === 'published' ? ['mint', 'Publicado'] : ['lav', 'Cambios sin publicar'], version: `Versión${NB}${st.rev}`, sub: parts.length ? `· ${parts.join(' · ')}` : '' };
}

// ── the row values, as data ─────────────────────────────────────────────────────────────────────────────────────────────
export const rtRowText = (rt) => `${rt.cold_start_min} min de base · predicción por producto ${rt.has_items_schema ? 'activada' : 'desactivada'}`;
export const waRowParts = (wa) => ({ items: wa.items_emoji, ready: wa.ready_line, ack: wa.ack_emoji ? wa.ack_emoji : null });

// ── field checks (schema.js, firm) ──────────────────────────────────────────────────────────────────────────────────────
export const LIMITS = Object.freeze({ items_emoji: [1, 8], ready_line: [1, 120], ack_emoji: [0, 8], cold_start_min: [1, 180] });
// eslint-disable-next-line no-control-regex
const REFUSED = /[<>\u0000-\u001F\u007F]/;
const clean = (v) => (typeof v === 'string' ? v.trim() : '');
function strError(v, [min, max], required) {
  const s = clean(v);
  if (!s) return required || min > 0 ? 'required' : null;
  if (REFUSED.test(s)) return 'chars';
  if (s.length > max) return 'long';
  return null;
}
// init: every field is admin-authored, the ack emoji included (E5 note 4 — stricter than the schema's 0–8, advisor 12-02)
export function waErrors(wa, { init = false } = {}) {
  const out = {};
  for (const k of ['items_emoji', 'ready_line', 'ack_emoji']) {
    const e = strError(wa && wa[k], LIMITS[k], init);
    if (e) out[k] = e;
  }
  return out;
}
export function rtErrors(rt) {
  const out = {}; const m = rt ? rt.cold_start_min : null;
  if (m === null || m === undefined || m === '') out.cold_start_min = 'required';
  else if (!Number.isSafeInteger(m) || m < LIMITS.cold_start_min[0] || m > LIMITS.cold_start_min[1]) out.cold_start_min = 'range';
  if (!rt || typeof rt.has_items_schema !== 'boolean') out.has_items_schema = 'required';
  return out;
}

// ── the write bodies (S2, firm keys) ────────────────────────────────────────────────────────────────────────────────────
const waValue = (wa) => ({ items_emoji: clean(wa.items_emoji), ready_line: clean(wa.ready_line), ack_emoji: clean(wa.ack_emoji) });
const rtValue = (rt) => ({ cold_start_min: rt.cold_start_min, has_items_schema: rt.has_items_schema });
export const SECTIONS = Object.freeze(['whatsapp_copy', 'ready_time']);
export function initBody(rid, wa, rt) {
  return { rid, expected_rev: null, value: { whatsapp_copy: waValue(wa), ready_time: rtValue(rt) } };
}
export function sectionBody(rid, section, value, expectedRev) {
  if (!SECTIONS.includes(section)) throw new Error(`unknown section ${section}`);
  return { rid, section, value: section === 'whatsapp_copy' ? waValue(value) : rtValue(value), expected_rev: expectedRev };
}

// ── a refused field → its step and field: S2's 400 { error: 'platform_config_invalid', field } ───────────────────────────
export function invalidField(body) {
  if (!isObj(body) || body.error !== 'platform_config_invalid' || typeof body.field !== 'string') return null;
  const path = body.field;
  const [section, field = null] = path.split('.');
  if (!SECTIONS.includes(section)) return null;
  return { step: section === 'whatsapp_copy' ? 1 : 2, section, field };
}

// ── the first-time builder (E5): nothing preset ─────────────────────────────────────────────────────────────────────────
export const newInitDraft = () => ({ whatsapp_copy: { items_emoji: '', ready_line: '', ack_emoji: '' }, ready_time: { cold_start_min: null, has_items_schema: null } });
export function initStepOk(d, step) {
  if (step === 1) return Object.keys(waErrors(d.whatsapp_copy, { init: true })).length === 0;
  if (step === 2) return Object.keys(rtErrors(d.ready_time)).length === 0;
  return initStepOk(d, 1) && initStepOk(d, 2);
}

// ── copy (G6-c frames 3–4, G6-e E5 crop B) ───────────────────────────────────────────────────────────────────────────────
const CHARS = 'Sin «<», «>» ni caracteres de control.';
export const FIELD_COPY = Object.freeze({
  items_emoji: { required: 'Escribí un emoji.', long: 'Hasta 8 caracteres.', chars: CHARS },
  ready_line: { required: 'Falta la frase de «listo». Escribila: entre 1 y 120 caracteres, sin «<» ni «>».', long: 'Hasta 120 caracteres.', chars: CHARS },
  ack_emoji: { required: 'Escribí un emoji.', long: 'Hasta 8 caracteres.', chars: CHARS },
  cold_start_min: { required: 'Elegí el tiempo base.', range: 'Entre 1 y 180 min, en minutos enteros.' },
  has_items_schema: { required: 'Elegí una opción.' },
});
// a server refusal of a field: «No se guardó.» + the field's own reason (never a generic «Error»)
export function fieldMsg(field, code, { server = false } = {}) {
  const set = FIELD_COPY[field]; const m = set && (set[code] || set.required);
  if (!m) return server ? 'No se guardó. Revisá este campo.' : null;
  return server ? `No se guardó. ${m}` : m;
}
// after a lost answer the read decides: did OUR value land?
const same = (a, b) => isObj(a) && isObj(b) && Object.keys(b).every((k) => a[k] === b[k]) && Object.keys(a).length === Object.keys(b).length;
export const sectionLanded = (config, section, value) => isObj(config) && same(config[section], value);
export const initLanded = (config, value) => isObj(config) && same(config.whatsapp_copy, value.whatsapp_copy) && same(config.ready_time, value.ready_time);
export const stepMin = (v, delta) => (v === null || v === undefined ? (delta > 0 ? 1 : null) : Math.min(180, Math.max(1, v + delta)));
