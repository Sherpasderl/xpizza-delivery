'use strict';
// The OWNER CLI for manual facturas (tools/manual-factura.js; PLAN-manual-factura r3, owner deadline 11-21). Through the REAL core on the
// honest RTDB model; the CLI's own process for the project pin.
//   MFC-AMOUNT    --total in lempiras → integer cents exactly (no float drift); base/ISV derived by the canonical 15% split
//   MFC-PREVIEW   the default (no --apply) reads the config, prints the renderer-faithful preview with the restaurant's own name and
//                 the número it WILL take, and writes NOTHING
//   MFC-APPLY     (Codex #252-2) the preview GENERATES the opId and prints the exact apply command; --apply REQUIRES --op; a re-run
//                 with the same --op ⇒ the SAME número (idempotent)
//   MFC-RECOVER   (Codex #252-4) --apply resolves an EXISTING op before any new-issuance preflight: after the last número was taken
//                 (or the CAI expired) a crashed issue still recovers its copy through the core's idempotent branch
//   MFC-REFUSE    a config the core would refuse (temp / expired / range) ⇒ the preview says so; --apply writes nothing
//   MFC-VOID      (Codex #252-3) void resolves the key (opId or short ref) ONCE and acts on that op; without --apply shows the state and writes nothing; --apply voids (monotonic) and the copy follows
//   MFC-PIN       the CLI refuses a missing / wrong --project before touching anything (exit 2); --rid is required (exit 1)
// Run: node tools/manual-factura.test.js
const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');
const CLI = require('./manual-factura');
const MF = require('../factura/manual-core');
const { makeHonestDb: makeDb } = require('../_honest-rtdb-model');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const RID = 'x_pizza', NOW = Date.UTC(2026, 10, 23, 15, 0, 0);
const CFG = (o = {}) => ({ restaurant_name: 'X PIZZA', legal_name: 'SHERPA S. DE R.L.', rtn: '05019024114145', address_1: 'BLVD', address_2: 'SPS', email: 'a@b.hn', phone: '9999',
  cai_code: 'REAL-CAI-123', prefix: '000-001-01', range_start: 1, range_end: 8000, fecha_limite: '2027-06-30', is_temp: false, seq: { last_reserved: 41, pending: {} }, ...o });
const world = (cfg = CFG()) => makeDb({ restaurants: { [RID]: { factura_config: cfg } } });
const snap = (db) => JSON.parse(JSON.stringify(db.root));
const ISSUE = { rid: RID, concept: '', total: '115', name: '', rtn: '', by: 'owner', now: NOW };

(async () => {
  {
    for (const [s, c] of [['115', 11500], ['115.5', 11550], ['115.50', 11550], ['0.05', 5], ['1150.99', 115099]]) assert.strictEqual(CLI.parseTotalCents(s), c, `🔴 MFC-AMOUNT: ${s} ⇒ ${c} cents`);
    for (const s of ['', '0', '0.00', '-1', '1,150', 'abc', '115.555', '1e3', ' 115', '115.']) assert.strictEqual(CLI.parseTotalCents(s), null, `🔴 MFC-AMOUNT: ${JSON.stringify(s)} ⇒ refused`);
    const p = CLI.derivePayload({ concept: '', total: '115', name: '', rtn: '' });
    assert.deepStrictEqual([p.total_cents, p.isv_cents, p.base_cents], [11500, 1500, 10000], '🔴 MFC-AMOUNT: the canonical 15% split');
    ok('MFC-AMOUNT: lempiras → exact cents; base/ISV from the canonical split; malformed totals refused');
  }
  {
    const db = world(); const before = snap(db);
    const r = await CLI.preview(db, ISSUE);
    assert.deepStrictEqual([r.ok, r.numero, r.factura_number], [true, 42, '000-001-01-00000042'], `🔴 MFC-PREVIEW: the número it WILL take (${JSON.stringify(r).slice(0, 120)})`);
    assert.ok(r.text.includes('X PIZZA') && r.text.includes('000-001-01-00000042') && r.text.includes('115.00'), '🔴 MFC-PREVIEW: the renderer-faithful preview shows the restaurant\'s own name, the número and the total');
    assert.deepStrictEqual(snap(db), before, '🔴 MFC-PREVIEW: writes NOTHING');
    assert.ok(/^mf_[0-9a-f]{16}$/.test(r.op_id), `🔴 MFC-APPLY: the preview generates the opId BEFORE anything is written (${r.op_id})`);
    for (const part of [`--op ${r.op_id}`, '--apply', '--project xpizza-delivery', `--rid ${RID}`, '--total 115']) assert.ok(r.apply_command.includes(part), `🔴 MFC-APPLY: the printed apply command carries ${part} (${r.apply_command})`);
    assert.ok(r.text.includes(MF.shortRefOf(r.op_id, 8)), '🔴 MFC-APPLY: the preview shows the short ref this op will print');
    const again = await CLI.preview(db, { ...ISSUE, op: r.op_id });
    assert.strictEqual(again.op_id, r.op_id, 'MFC-APPLY: a preview with --op keeps it');
    ok('MFC-PREVIEW: the default is a preview (restaurant name from its config, the número it will take); nothing written');
  }
  {
    const db = world();
    const a = await CLI.apply(db, { ...ISSUE, op: 'mf_0123456789abcdef' });
    assert.deepStrictEqual([a.ok, a.numero, a.op_id], [true, 42, 'mf_0123456789abcdef'], `🔴 MFC-APPLY: issued (${JSON.stringify(a)})`);
    assert.ok(/^M-[0-9A-F]{8,}$/.test(a.short_ref), `🔴 MFC-APPLY: the short ref comes back with the número (${a.short_ref})`);
    assert.strictEqual((await CLI.status(db, { rid: RID, op: a.short_ref })).numero, 42, '🔴 MFC-APPLY: status by the short ref');
    const b = await CLI.apply(db, { ...ISSUE, op: 'mf_0123456789abcdef' });
    assert.deepStrictEqual([b.ok, b.numero, b.idempotent, db.getAt(`restaurants/${RID}/factura_config/seq/last_reserved`)], [true, 42, true, 42], '🔴 MFC-APPLY: --op re-run ⇒ the same número');
    const before = snap(db);
    const noOp = await CLI.apply(db, ISSUE);
    assert.deepStrictEqual([noOp.ok, noOp.code, snap(db)], [false, 'op_required', before], '🔴 MFC-APPLY: --apply without --op ⇒ refused, nothing written');
    ok('MFC-APPLY: the preview generates the opId + the exact apply command; --apply requires --op; a re-run is idempotent');
  }
  {
    // MFC-RECOVER: the last número is taken, the copy write crashed; the range is now exhausted ⇒ the same --op still recovers
    const db = world(CFG({ seq: { last_reserved: 7999, pending: {} } })); const OP = 'mf_00000000000000ee';
    const a = await CLI.apply(db, { ...ISSUE, op: OP });
    assert.deepStrictEqual([a.ok, a.numero], [true, 8000], 'MFC-RECOVER premise: issued the last número');
    await db.ref(`facturas/${RID}/${MF.COPY_PREFIX}${OP}`).remove();   // the crash: the copy never landed
    const r = await CLI.apply(db, { ...ISSUE, op: OP });
    assert.deepStrictEqual([r.ok, r.idempotent, r.numero, db.getAt(`facturas/${RID}/${MF.COPY_PREFIX}${OP}/factura_number`)], [true, true, 8000, '000-001-01-00008000'], `🔴 MFC-RECOVER: range exhausted ⇒ the existing op still recovers its copy (${JSON.stringify(r)})`);
    await db.ref(`restaurants/${RID}/factura_config/fecha_limite`).set('2026-01-01'); await db.ref(`facturas/${RID}/${MF.COPY_PREFIX}${OP}`).remove();
    const e = await CLI.apply(db, { ...ISSUE, op: OP });
    assert.deepStrictEqual([e.ok, e.idempotent, db.getAt(`facturas/${RID}/${MF.COPY_PREFIX}${OP}`) !== null], [true, true, true], `🔴 MFC-RECOVER: expired CAI ⇒ the existing op still recovers (${JSON.stringify(e)})`);
    ok('MFC-RECOVER: an existing op skips the new-issuance preflight (exhausted range / expired CAI) and recovers through the core');
  }
  {
    for (const [cfg, code] of [[CFG({ is_temp: true }), 'config_temp'], [CFG({ fecha_limite: '2026-11-01' }), 'config_expired'], [CFG({ seq: { last_reserved: 8000 } }), 'range_exhausted']]) {
      const db = world(cfg); const before = snap(db);
      const p = await CLI.preview(db, ISSUE);
      assert.deepStrictEqual([p.ok, p.code], [false, code], `🔴 MFC-REFUSE: the preview refuses ${code}`);
      const a = await CLI.apply(db, { ...ISSUE, op: 'mf_000000000000000a' });
      assert.deepStrictEqual([a.ok, a.code, snap(db)], [false, code, before], `🔴 MFC-REFUSE: --apply refuses ${code}, nothing written`);
    }
    const bad = await CLI.preview(world(), { ...ISSUE, rtn: '123' });
    const noName = await CLI.preview(world(), { ...ISSUE, rtn: '08011999123456', name: '' });
    assert.deepStrictEqual([noName.ok, noName.code, CLI.messageOf('name_required_with_rtn')], [false, 'name_required_with_rtn', 'Con RTN, poné el nombre o razón social.'], '🔴 MFC-REFUSE: RTN without a name ⇒ refused with the owner\'s wording');
    assert.deepStrictEqual([bad.ok, bad.code], [false, 'bad_rtn'], 'MFC-REFUSE: a bad RTN is refused at preview');
    ok('MFC-REFUSE: temp / expired / range-exhausted / bad input refused at preview and at --apply (nothing written)');
  }
  {
    const db = world(); const a = await CLI.apply(db, { ...ISSUE, op: 'mf_0123456789abcdef' });
    const before = snap(db);
    const dry = await CLI.voidCmd(db, { rid: RID, op: a.op_id, reason: 'monto equivocado', by: 'owner', apply: false, now: NOW + 5 });
    assert.deepStrictEqual([dry.ok, dry.dryRun, dry.status.state, snap(db)], [true, true, 'issued', before], '🔴 MFC-VOID: without --apply it shows the state and writes nothing');
    const v = await CLI.voidCmd(db, { rid: RID, op: a.op_id, reason: 'monto equivocado', by: 'owner', apply: true, now: NOW + 5 });
    assert.deepStrictEqual([v.ok, v.status.state, v.status.copy_void], [true, 'voided', true], '🔴 MFC-VOID: --apply voids; the print copy follows');
    const st = await CLI.status(db, { rid: RID, op: a.op_id });
    assert.deepStrictEqual([st.found, st.state, st.numero], [true, 'voided', 42], 'MFC-VOID: status reports it');
    // by the printed short ref: resolved ONCE, the right op voided
    const b = await CLI.apply(db, { ...ISSUE, op: 'mf_00000000000000bb' });
    const vr = await CLI.voidCmd(db, { rid: RID, op: b.short_ref, reason: 'duplicada', by: 'owner', apply: true, now: NOW + 6 });
    assert.deepStrictEqual([vr.ok, vr.status && vr.status.op_id, db.getAt(`restaurants/${RID}/factura_config/manual/mf_00000000000000bb/state`)], [true, 'mf_00000000000000bb', 'voided'], `🔴 MFC-VOID: void by the short ref voids THAT op (${JSON.stringify(vr).slice(0, 160)})`);
    const ghost = await CLI.voidCmd(db, { rid: RID, op: 'M-00000000', reason: 'x', by: 'owner', apply: true, now: NOW + 7 });
    assert.deepStrictEqual([ghost.ok, ghost.code], [false, 'not_found'], 'MFC-VOID: an unknown ref ⇒ not_found');
    ok('MFC-VOID: dry run writes nothing; --apply voids monotonically and the copy follows; status reports it');
  }
  {
    const run = (args, env = {}) => spawnSync(process.execPath, [path.join(__dirname, 'manual-factura.js'), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env }, timeout: 20000 });
    const none = run(['issue', '--rid', RID, '--total', '115']);
    assert.strictEqual(none.status, 2, `🔴 MFC-PIN: no --project ⇒ exit 2 before anything (${none.status} ${none.stderr.slice(0, 80)})`);
    const wrong = run(['--project', 'demo-other', 'issue', '--rid', RID, '--total', '115']);
    assert.strictEqual(wrong.status, 2, `🔴 MFC-PIN: a wrong project ⇒ exit 2 (${wrong.status})`);
    const noRid = run(['--project', 'xpizza-delivery', 'issue', '--total', '115']);
    assert.strictEqual(noRid.status, 1, `🔴 MFC-PIN: --rid is required (usage ⇒ exit 1) (${noRid.status} ${noRid.stderr.slice(0, 80)})`);
    ok('MFC-PIN: a missing / wrong --project refuses before touching anything (exit 2); --rid required (exit 1)');
  }
  {
    // ===== MFC-LINES: the CLI side of multi-line (owner brief 12-03) =====
    // the single-line preview, FROZEN: proves the multi-line change left today's single-line document byte-identical.
    // Captured from the base (e6ba1065e) single-line path; CAPTURE_GOLDEN=1 reprints it if the frozen renderer ever changes.
    const GOLDEN_SINGLE = "                    X PIZZA\n               SHERPA S. DE R.L.\n               RTN:05019024114145\n                      BLVD\n                      SPS\n                 CORREO:a@b.hn\n                 TELEFONO 9999\n                CAI:REAL-CAI-123\n================================================\nPEDIDO:M-4EC6C9B2\nFACTURA:000-001-01-00000042\n            23/11/2026  09:00:00 AM\nRTN :\nCLIENTE:Consumidor Final\n================================================\nCANT.DESCRIPCION               DESC.      PRECIO\n1 Elaboración de Pizzas           0%     L100.00\n\n                           DESC GENERAL % :0.00%\n                       DESC. Y REB. OTORG :L0.00\n                        IMPORTE EXONERADO :L0.00\n                           IMPORTE EXENTO :L0.00\n                 IMPORTE GRAVADO 15.00% :L100.00\n                   IMPORTE GRAVADO 18.00% :L0.00\n                              ISV 15.00% :L15.00\n                               ISV 18.00% :L0.00\n\nSUB TOTAL:                               L100.00\nISV                                       L15.00\nTOTAL:                                   L115.00\n\nSON:CIENTO QUINCE LEMPIRAS 00/100 M.N.\nFORMAS DE PAGO:EFECTIVO:                 L115.00\nCAMBIO:                                    L0.00\n\nFECHA LIMITE:30/06/2027\nRANGO AUTORIZADO :\nDESDE : 000-001-01-00000001\nHASTA : 000-001-01-00008000\nNO. CORRE O/C EXOGERADA:\nNO. CORRE CONST EXONERADA:\nNO. REGISTRO SAG:\n\n           GRACIAS POR SU PREFERENCIA\nORIGINAL CLIENTE-COPIA OBLIGADO TRIBUTARIO\nPROPINA NO INCLUIDA";
    const golden = await CLI.preview(world(), { ...ISSUE, op: 'mf_0123456789abcdef' });   // fixed op ⇒ a deterministic short ref on the PEDIDO line
    if (process.env.CAPTURE_GOLDEN) { console.error('CAPTURE_GOLDEN single-line preview:\n' + JSON.stringify(golden.text)); }
    assert.strictEqual(golden.text, GOLDEN_SINGLE, '🔴 MFC-LINES: the single-line preview is byte-identical to today (golden)');
    ok('MFC-LINES: the single-line preview is byte-identical to the frozen golden');

    // parseLineArg: a well-formed line → exact cents; malformed → null (⇒ bad_line in the core)
    assert.deepStrictEqual(CLI.parseLineArg('20|Pizza Pepperoni Congelada|209.24'), { qty: 20, description: 'Pizza Pepperoni Congelada', unit_cents: 20924 }, '🔴 MFC-LINES: a well-formed --line parses to exact cents');
    for (const s of ['20|Pizza', '20|Pizza|209.24|x', 'x|Pizza|1', '1.5|Pizza|1', '20|Pizza|0', '20|Pizza|1.555', '20|Pizza|-1', '']) assert.strictEqual(CLI.parseLineArg(s), null, `🔴 MFC-LINES: malformed --line ${JSON.stringify(s)} ⇒ null`);
    const dp = CLI.derivePayload({ concept: '', total: '7338.73', name: '', rtn: '', lineArgs: ['20|Pizza Pepperoni Congelada|209.24', '10|Pizza Margarita Congelada|219.67'] });
    assert.deepStrictEqual([dp.total_cents, dp.lines.length, dp.lines[0], dp.base_cents], [733873, 2, { qty: 20, description: 'Pizza Pepperoni Congelada', unit_cents: 20924 }, undefined], '🔴 MFC-LINES: derivePayload carries the parsed lines + total; base/ISV are the core\'s to compute');
    ok('MFC-LINES: parseLineArg (exact cents / null on malformed); derivePayload carries the lines + total');

    // a renderer-faithful multi-line preview: every line, the money, and an apply command with every --line shell-quoted
    const LA = ['20|Pizza Pepperoni Congelada|209.24', '10|Pizza Margarita Congelada|219.67'];
    const args = { rid: RID, concept: '', total: '7338.73', name: 'Grupo Acre S.A. de C.V.', rtn: '08019013585850', by: 'owner', lineArgs: LA, now: NOW };
    const db = world(); const before = snap(db);
    const pr = await CLI.preview(db, args);
    assert.deepStrictEqual([pr.ok, pr.numero, pr.factura_number], [true, 42, '000-001-01-00000042'], `🔴 MFC-LINES: the multi-line preview reads the config + the número (${JSON.stringify(pr).slice(0, 90)})`);
    assert.ok(pr.text.includes('Pizza Pepperoni Congelada') && pr.text.includes('Pizza Margarita Congelada'), '🔴 MFC-LINES: the renderer-faithful preview shows EVERY line');
    assert.ok(pr.text.includes('6,381.50') && pr.text.includes('957.23') && pr.text.includes('7,338.73'), '🔴 MFC-LINES: base, ISV and total appear on the preview');
    assert.ok(pr.text.includes(MF.shortRefOf(pr.op_id, 8)), '🔴 MFC-LINES: the preview shows the short ref this op will print');
    for (const part of [`--line '20|Pizza Pepperoni Congelada|209.24'`, `--line '10|Pizza Margarita Congelada|219.67'`, `--op ${pr.op_id}`, '--apply', '--total 7338.73']) assert.ok(pr.apply_command.includes(part), `🔴 MFC-LINES: the apply command carries ${part} (${pr.apply_command})`);
    assert.ok(!pr.apply_command.includes('--concept'), '🔴 MFC-LINES: a multi-line apply command has no --concept');
    assert.deepStrictEqual(snap(db), before, '🔴 MFC-LINES: the preview writes NOTHING');
    ok('MFC-LINES: the multi-line preview is renderer-faithful (every line + money + short ref) and prints the exact --line apply command; nothing written');

    // refusals at preview SHOW the computed numbers; --concept + --line refused
    const mm = await CLI.preview(world(), { ...args, total: '7400.00' });
    assert.strictEqual(mm.code, 'lines_total_mismatch', '🔴 MFC-LINES: a sum mismatch is refused at preview');
    const msg = CLI.describeRefusal(mm);
    assert.ok(msg.includes('6381.50') && msg.includes('7400.00') && msg.includes('6434.78'), `🔴 MFC-LINES: the refusal message SHOWS the compared numbers — lines sum, total, and the total's canonical base (${msg})`);
    const cw = await CLI.preview(world(), { ...args, concept: 'algo' });
    assert.strictEqual(cw.code, 'concept_with_lines', '🔴 MFC-LINES: --concept together with --line is refused');
    const tl = await CLI.preview(world(), { ...args, lineArgs: ['20|Pizza de Pepperoni Congelada|209.24', '10|Pizza Margarita Congelada|219.67'] });
    assert.strictEqual(tl.code, 'line_desc_too_long', '🔴 MFC-LINES: «20 Pizza de Pepperoni Congelada» (31 cols) is refused — it would cut a word mid-way');
    assert.ok(CLI.describeRefusal(tl).includes('máximo 27'), `🔴 MFC-LINES: the too-long refusal reports the exact limit for that qty (${CLI.describeRefusal(tl)})`);
    ok('MFC-LINES: preview refusals show the numbers; --concept+--line, sum mismatch and over-limit descriptions refused with the exact limit');

    // MFC-CHAR / MFC-CEIL: unprintable text and an over-ceiling total are refused at preview, with a Spanish message (Codex #623 P2/P3)
    const bc = await CLI.preview(world(), { ...args, lineArgs: ['20|Pizza “Especial”|209.24', '10|Pizza Margarita Congelada|219.67'] });
    assert.strictEqual(bc.code, 'bad_line_char', '🔴 MFC-CHAR: a curly quote in a --line description is refused at preview');
    const bcMsg = CLI.describeRefusal(bc);
    assert.ok(bcMsg.includes('U+201C') && bcMsg.includes('“'), `🔴 MFC-CHAR: the message names the offending character and its code point (${bcMsg})`);
    const oc = await CLI.preview(world(), { ...args, total: '10000000.01' });
    assert.strictEqual(oc.code, 'total_too_large', '🔴 MFC-CEIL: a total over L 10,000,000.00 is refused at preview');
    assert.ok(CLI.describeRefusal(oc).includes('10000000.00'), `🔴 MFC-CEIL: the message states the maximum (${CLI.describeRefusal(oc)})`);
    ok('MFC-CHAR/CEIL: unprintable characters (named) and an over-ceiling total are refused at preview with a Spanish message');

    // apply issues a multi-line record; a re-run is idempotent; status reports it
    const adb = world();
    const a = await CLI.apply(adb, { ...args, op: 'mf_0123456789abcdef' });
    assert.deepStrictEqual([a.ok, a.numero], [true, 42], `🔴 MFC-LINES: --apply issues the multi-line record (${JSON.stringify(a)})`);
    assert.deepStrictEqual(adb.getAt(`restaurants/${RID}/factura_config/manual/mf_0123456789abcdef/record`).items.map((it) => it.base_cents), [418480, 219670], '🔴 MFC-LINES: the issued record has the exact per-line bases');
    const a2 = await CLI.apply(adb, { ...args, op: 'mf_0123456789abcdef' });
    assert.deepStrictEqual([a2.ok, a2.idempotent, a2.numero], [true, true, 42], '🔴 MFC-LINES: a re-run with the same --op is idempotent');
    ok('MFC-LINES: --apply issues the multi-line record (exact bases); a re-run is idempotent');
  }
  console.log(`manual-factura (CLI): OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
