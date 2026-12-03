#!/usr/bin/env node
'use strict';
// MANUAL FACTURA — the OWNER issues a factura for an off-app sale (PLAN-manual-factura r3; owner deadline 11-21). OWNER-RUN; every
// write is the owner's (rule 21). PREVIEW unless --apply. Pinned: --project must be stated and match .firebaserc (exit 2 otherwise);
// ADC credentials (gcloud auth application-default login); no dotenv.
//
//   node tools/manual-factura.js --project xpizza-delivery issue --rid x_pizza --total 115.00 [--concept "…"] [--name "…" --rtn 14digits] --by "<who>"   (preview)
//   … the same … --op <opId from the preview> --apply
//   node tools/manual-factura.js --project xpizza-delivery status --rid x_pizza --op <opId | M-ref>
//   node tools/manual-factura.js --project xpizza-delivery void --rid x_pizza --op <opId | M-ref> --reason "…" --by "<who>" [--apply]
//
// issue: --total is the amount the customer paid, in lempiras (ISV-inclusive); base and ISV come from the canonical 15% split. Without
// --apply it prints the renderer-faithful preview, the número it WILL take (if nothing else issues first), a NEW opId and the exact
// command to issue it, and writes nothing. --apply REQUIRES that --op: the operation's identity is known before anything is written,
// so a crash at any point is retried with the same command and never consumes a second número (Codex #252-2). An --op that already
// exists goes straight to the core's idempotent return + copy repair, before any new-issuance check (Codex #252-4).
// status / void take the opId or the short ref printed on the PEDIDO line; status also repairs the print copy.
const crypto = require('crypto');
const MF = require('../factura/manual-core');
const { priceBreakdown } = require('../factura/money');
const { hnDateISO } = require('../factura/build-record');

// "115", "115.5", "115.50" → integer cents exactly (string arithmetic: no float drift). Anything else → null.
function parseTotalCents(s) {
  if (typeof s !== 'string' || !/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [l, c = ''] = s.split('.');
  const cents = Number(l) * 100 + Number((c + '00').slice(0, 2));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

// One repeatable --line "QTY|DESCRIPCIÓN|PRECIO_UNITARIO_SIN_ISV" → { qty, description, unit_cents }, or null if it is not
// that shape. '|' is the delimiter, so a description may hold spaces but not '|'. QTY is digits (→ exact int); the unit price
// parses to exact cents with the same string parser as --total (no floats). The CORE re-validates (qty > 0, description
// length/charset, the sums) and owns every refusal code — a null here surfaces as bad_line there.
function parseLineArg(s) {
  if (typeof s !== 'string') return null;
  const parts = s.split('|');
  if (parts.length !== 3) return null;
  const [q, description, u] = parts;
  if (!/^\d+$/.test(q)) return null;
  const qty = Number(q);
  if (!Number.isSafeInteger(qty)) return null;
  const unit_cents = parseTotalCents(u);
  if (unit_cents === null) return null;
  return { qty, description, unit_cents };
}

// SINGLE-LINE (no --line): byte-identical to before — base/ISV from the canonical split. MULTI-LINE (--line given): the
// payload carries the parsed lines and the total; the core derives base = Σ (qty × unit) and the true-15% ISV and validates.
function derivePayload({ concept, total, name, rtn, lineArgs }) {
  const total_cents = parseTotalCents(total);
  if (total_cents === null) return null;
  if (lineArgs && lineArgs.length) {
    const lines = lineArgs.map(parseLineArg);   // a malformed element (null) ⇒ the core refuses bad_line
    return { concept: concept || '', customer_name: name || '', rtn: rtn || '', total_cents, lines };
  }
  const b = priceBreakdown(total_cents);
  return { concept: concept || '', customer_name: name || '', rtn: rtn || '', base_cents: b.subtotal_cents, isv_cents: b.isv_cents, total_cents };
}

// The owner reads Spanish: one line per refusal code (vos).
const MESSAGES = {
  name_required_with_rtn: 'Con RTN, poné el nombre o razón social.', bad_rtn: 'El RTN debe tener 14 dígitos.', bad_amount: 'El monto no es válido (lempiras, p. ej. 115.00).',
  bad_concept: 'El concepto puede tener hasta 28 caracteres.', bad_name: 'El nombre puede tener hasta 80 caracteres.',
  config_temp: 'La configuración fiscal es de PRUEBA: no se puede emitir.', config_expired: 'La fecha límite de emisión (CAI) ya pasó.',
  config_no_expiry: 'Falta la fecha límite de emisión en la configuración fiscal.', range_exhausted: 'Se agotó el rango autorizado de facturas.',
  range_invalid: 'El número siguiente está fuera del rango autorizado.', config_invalid: 'La configuración fiscal está incompleta.',
  config_missing: 'No hay configuración fiscal para este restaurante.', op_reused: 'Ese código de operación ya se usó con otros datos.',
  not_platform_factura: 'Este restaurante no emite facturas desde la plataforma.', bad_op_id: 'El código de operación no es válido.',
  not_found: 'No se encontró esa factura.', op_required: 'Falta --op: copiá el comando que mostró la vista previa.', copy_not_voided: 'La factura quedó anulada pero la copia de impresión aún no: volvé a correr el mismo comando.', short_ref_exhausted: 'No se pudo asignar una referencia corta.', bad_request: 'Faltan datos o no son válidos.',
  // multi-line (--line) — the owner reads Spanish (vos); the ones with numbers get them from describeRefusal below
  concept_with_lines: 'Con --line no pongas --concept: el detalle de líneas ya define el documento.',
  bad_line: 'Cada --line es «CANTIDAD|DESCRIPCIÓN|PRECIO_UNITARIO_SIN_ISV», p. ej. 20|Pizza Congelada|209.24.',
  bad_line_qty: 'La cantidad de cada línea debe ser un número entero mayor que cero.',
  bad_line_price: 'El precio unitario sin ISV va en lempiras con hasta 2 decimales, p. ej. 209.24.',
  bad_line_desc: 'Cada línea necesita una descripción (sin caracteres de control).',
  line_desc_too_long: 'Una descripción no cabe en el papel y se cortaría a mitad de palabra.',
  too_many_lines: `Demasiadas líneas: el máximo es ${MF.MAX_LINES}.`,
  lines_total_mismatch: 'Las líneas no suman exactamente el total.',
  lines_canonical_mismatch: 'El 15% de las líneas no coincide con el 15% del total.',
  bad_line_char: 'Una descripción tiene un carácter que la impresora no puede imprimir.',
  bad_name_char: 'El nombre tiene un carácter que la impresora no puede imprimir.',
  bad_concept_char: 'El concepto tiene un carácter que la impresora no puede imprimir.',
  total_too_large: 'El total supera el máximo permitido para una factura manual.',
};
const messageOf = (code) => MESSAGES[code] || code;

// The owner's one-line refusal (vos), with the computed numbers for the money/description codes — PLAN requires the preview
// to SHOW the numbers it compared. Reusable by the CLI and tests (no DB needed).
function describeRefusal(r) {
  const base = messageOf(r.code);
  const d = r && r.detail;
  if (!d) return base;
  const Lm = (c) => `L ${(c / 100).toFixed(2)}`;
  if (r.code === 'line_desc_too_long') return `${base} «${d.description}» (cantidad ${d.qty}): máximo ${d.max} caracteres.`;
  if (r.code === 'too_many_lines') return `${base} (recibí ${d.count}).`;
  if (r.code === 'lines_total_mismatch') return `${base} las líneas suman ${Lm(d.line_sum)}, pero el total ${Lm(d.total)} corresponde a una base de ${Lm(d.canon_base)} (ISV ${Lm(d.canon_isv)}).`;
  if (r.code === 'lines_canonical_mismatch') return `${base} el 15% de la base ${Lm(d.base)} da ${Lm(d.isv_true)}, pero el total ${Lm(d.total)} implica un ISV de ${Lm(d.canon_isv)}.`;
  if (r.code === 'bad_line_char' || r.code === 'bad_name_char' || r.code === 'bad_concept_char') {
    const u = `U+${d.cp.toString(16).toUpperCase().padStart(4, '0')}`;
    return `${base} Quitá «${d.char}» (${u}); usá solo letras, números, acentos y signos corrientes.`;
  }
  if (r.code === 'total_too_large') return `${base} El total ${Lm(d.total)} supera el máximo de ${Lm(d.max)}.`;
  return base;
}

function renderText(record) {
  const { layoutFactura } = require('../../xpizza-factura/src/renderer');   // the print agent's own layout (renderer-faithful)
  return layoutFactura(record).join('\n');
}

const newOpId = () => `mf_${crypto.randomBytes(8).toString('hex')}`;
const shq = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;   // POSIX single-quote: the printed command is pasted into a shell
function applyCommand({ rid, concept, total, name, rtn, by, op, lineArgs }) {
  const opt = (k, v) => (v ? ` --${k} ${shq(v)}` : '');
  const lineOpts = (lineArgs || []).map((s) => ` --line ${shq(s)}`).join('');   // each --line verbatim + shell-quoted ⇒ re-runs exactly
  return `node tools/manual-factura.js --project xpizza-delivery issue --rid ${rid} --total ${total}${opt('concept', concept)}${lineOpts}${opt('name', name)}${opt('rtn', rtn)}${opt('by', by)} --op ${op} --apply`;
}

// The número it WILL take + the exact rendered document + the opId to issue it with. Reads only.
async function preview(rtdb, { rid, concept, total, name, rtn, by, op, lineArgs, now }) {
  const opId = op || newOpId();
  if (!MF.OP_ID_RE.test(opId)) return { ok: false, code: 'bad_op_id' };
  const payload = derivePayload({ concept, total, name, rtn, lineArgs });
  if (!payload) return { ok: false, code: 'bad_amount' };
  const norm = MF.normalizePayload(payload);
  if (norm.code) return { ok: false, code: norm.code, detail: norm.detail };
  const cfg = (await rtdb.ref(`restaurants/${rid}/factura_config`).once('value')).val();
  if (!cfg) return { ok: false, code: 'config_missing' };
  const next = (cfg.seq && cfg.seq.last_reserved) + 1;
  const why = MF.configRefusal(cfg, next, hnDateISO(now));
  if (why) return { ok: false, code: why };
  const record = MF.buildManualRecord(cfg, norm.payload, next, { now, opId });   // the short ref shown = this op's 8-char ref (extended only on a rare collision)
  return { ok: true, numero: next, factura_number: record.factura_number, payload: norm.payload, text: renderText(record), restaurant: cfg.restaurant_name, fecha_hn: hnDateISO(now),
    op_id: opId, apply_command: applyCommand({ rid, concept, total, name, rtn, by, op: opId, lineArgs }) };
}

// Issue (or recover) the op the preview named. An EXISTING op goes straight to the core (idempotent return + copy repair; a changed
// payload ⇒ op_reused) — never through the new-issuance preflight, which would refuse it once the range is used up or the CAI expired.
async function apply(rtdb, { rid, concept, total, name, rtn, by, op, lineArgs, now }) {
  if (!op) return { ok: false, code: 'op_required' };
  if (!MF.OP_ID_RE.test(op)) return { ok: false, code: 'bad_op_id' };
  const payload = derivePayload({ concept, total, name, rtn, lineArgs });
  if (!payload) return { ok: false, code: 'bad_amount' };
  return MF.issueManual(rtdb, { rid, opId: op, payload, issuedBy: by, now });
}

async function status(rtdb, { rid, op }) { return MF.statusManual(rtdb, { rid, key: op }); }

async function voidCmd(rtdb, { rid, op, reason, by, apply: doApply, now }) {
  const opId = await MF.resolveOp(rtdb, { rid, key: op });   // resolved ONCE; every step below acts on this op
  if (!opId) return { ok: false, code: 'not_found' };
  if (!doApply) return { ok: true, dryRun: true, status: await MF.statusManual(rtdb, { rid, key: opId }) };
  const r = await MF.voidManual(rtdb, { rid, opId, reason, voidedBy: by, now });
  if (!r.ok) return r;
  return { ok: true, idempotent: r.idempotent, status: await MF.statusManual(rtdb, { rid, key: opId }) };
}

module.exports = { parseTotalCents, parseLineArg, derivePayload, preview, apply, status, voidCmd, messageOf, describeRefusal };

if (require.main === module) {
  const { requireProject } = require('./require-project');
  const PROJECT_ID = requireProject({ requireFlag: true });   // FIRST: a wrong / unstated project exits 2 before anything is touched
  const argv = process.argv.slice(2);
  const val = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const vals = (k) => argv.reduce((a, c, i) => (c === k ? a.concat(argv[i + 1]) : a), []);   // every --line, in order (repeatable)
  const has = (k) => argv.includes(k);
  const cmd = ['issue', 'status', 'void'].find((c) => argv.includes(c));
  const usage = (msg) => { console.error(`manual-factura: ${msg}\n  see the header of tools/manual-factura.js for usage`); process.exit(1); };
  const rid = val('--rid');
  if (!cmd) usage('a command is required: issue | status | void');
  if (!rid) usage('--rid is required (no default)');
  const admin = require('firebase-admin');
  const { RTDB_URL } = require('../catalog/mirror-rtdb');
  admin.initializeApp({ projectId: PROJECT_ID, databaseURL: RTDB_URL });
  const rtdb = admin.database();
  const now = Date.now();
  const L = (c) => `L ${(c / 100).toFixed(2)}`;
  const done = (code) => { admin.app().delete().finally(() => process.exit(code)); };
  (async () => {
    if (cmd === 'issue') {
      const args = { rid, concept: val('--concept'), total: val('--total'), name: val('--name'), rtn: val('--rtn'), by: val('--by'), op: val('--op'), lineArgs: vals('--line'), now };
      if (!args.total) usage('--total is required (lempiras, e.g. 115.00)');
      if (!args.by) usage('--by is required (who is issuing)');
      if (has('--apply')) {
        if (!args.op) usage('--apply needs the --op the preview printed (run without --apply first)');
        const existing = MF.OP_ID_RE.test(args.op) && await MF.resolveOp(rtdb, { rid, key: args.op });
        if (!existing) {   // a NEW issuance: show what will be issued first
          const p = await preview(rtdb, args);
          if (!p.ok) { console.error(`NO SE EMITIÓ: ${describeRefusal(p)} (${p.code})`); return done(1); }
          console.log(`${p.restaurant} — manual factura (${p.fecha_hn})\n${'-'.repeat(48)}\n${p.text}\n${'-'.repeat(48)}`);
        }
        const r = await apply(rtdb, args);
        if (!r.ok) { console.error(`NO SE EMITIÓ: ${describeRefusal(r)} (${r.code})`); return done(1); }
        console.log(`${r.idempotent ? 'ALREADY ISSUED (copy checked)' : 'ISSUED'}: ${r.factura_number}  ref ${r.short_ref}  (opId ${r.op_id})`);
        return done(0);
      }
      const p = await preview(rtdb, args);
      if (!p.ok) { console.error(`NO SE EMITIÓ: ${describeRefusal(p)} (${p.code})`); return done(1); }
      console.log(`${p.restaurant} — manual factura PREVIEW (${p.fecha_hn})\n${'-'.repeat(48)}\n${p.text}\n${'-'.repeat(48)}`);
      console.log(`total ${L(p.payload.total_cents)} = base ${L(p.payload.base_cents)} + ISV 15% ${L(p.payload.isv_cents)}`);
      console.log(`DRY RUN — it WILL take ${p.factura_number} (if nothing else issues first). opId ${p.op_id}\nTo issue it, run EXACTLY (re-run the same line if anything fails):\n  ${p.apply_command}`);
      return done(0);
    }
    const op = val('--op');
    if (!op) usage('--op <opId or M- short ref> is required');
    if (cmd === 'status') {
      const s = await status(rtdb, { rid, op });
      console.log(s.found ? `${s.factura_number}  ${s.short_ref}  ${s.state}  ${L(s.total_cents)}  copy:${s.copy ? 'yes' : 'NO'}  print:${s.print}  copy_void:${s.copy_void ? 'yes' : 'no'}  (opId ${s.op_id})` : 'not found');
      return done(s.found ? 0 : 1);
    }
    const reason = val('--reason'); const by = val('--by');
    if (!reason || !by) usage('void needs --reason and --by');
    const v = await voidCmd(rtdb, { rid, op, reason, by, apply: has('--apply'), now });
    if (!v.ok) { console.error(`NO SE ANULÓ: ${messageOf(v.code)} (${v.code})`); return done(1); }
    console.log(v.dryRun ? `DRY RUN — ${v.status.factura_number} is ${v.status.state}. Re-run with --apply to void it.` : `${v.idempotent ? 'ALREADY VOIDED' : 'VOIDED'}: ${v.status.factura_number}  copy_void:yes  print:${v.status.print}${v.status.print === 'not_printed' ? '' : ' (a printed paper stays printed)'}`);
    return done(0);
  })().catch((e) => { console.error('manual-factura: ERROR', e && e.code ? e.code : 'unexpected'); done(1); });
}
