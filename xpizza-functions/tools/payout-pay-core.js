'use strict';
// PAYOUTS S7 (PLAN-payouts-s7-FINAL §2.5–§2.7, §2.10) — the core of the owner's two payout CLIs (tools/payout-batch.js, tools/payout-confirm.js
// are only their project guard + real dependencies). Deps-injected, value-free output.
//   payout-batch   --payee <p_…> [--apply --plan <hash>]                      reserve the oldest-first issued run of committed weeks
//   payout-batch   --payee <p_…> --cancel [--apply --plan <hash>]             reopen a RESERVED batch (no claim) — after checking the bank
//   payout-batch   --payee <p_…> --resolve-held --not-sent [--apply --plan …] the ONE not-sent exit of a confirming / held batch (tombstone first)
//   payout-batch   --payee <p_…> --status                                     read-only
//   payout-confirm --payee <p_…> --amount <L 0.00> [--original-account] [--apply --plan <hash>]   the deposit ref from stdin / no-echo prompt
// Order, always: the arguments (pure) → the VERIFIED owner (payoutOwner: a human account listed in tools/payout-owners.json) → a client.
// A DRY RUN (the default) reads only: no lease, no alert, no write; it prints the plan hash. `--apply --plan <hash>` takes the payee lease,
// completes the last transition's derived records, recomputes the plan and refuses `plan_changed` on any difference.
const crypto = require('crypto');
const PC = require('../payouts/pay-core');
const OPS = require('../ledger/ops');
const MAP = require('../ledger/payee-map');
const REC = require('../ledger/payee-record');
const { idOf } = require('../ledger/projector');
const { payoutOwner } = require('./payout-owner-gate');
const { serverClock } = require('./payout-payee-core');

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const rnd = () => crypto.randomBytes(16).toString('hex');
const AMOUNT_RE = /^\d{1,12}(\.\d{2})?$/;
const lempiras = (cents) => `L ${(cents / 100).toFixed(2)}`;
const refused = (code) => Object.assign(new Error(`refused: ${code}`), { refusal: code });

// argv ⇒ { cmd, payee, apply, plan, amount?, originalAccount? } | { error }
function parseArgs(argv, kind) {
  const flags = kind === 'batch' ? ['--apply', '--cancel', '--resolve-held', '--not-sent', '--status'] : ['--apply', '--original-account'];
  const valued = kind === 'batch' ? ['--project', '--payee', '--plan'] : ['--project', '--payee', '--plan', '--amount'];
  const v = {}; const f = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (flags.includes(a)) { f.add(a); continue; }
    if (!valued.includes(a)) return { error: 'unknown_argument' };
    if (argv[i + 1] === undefined) return { error: 'missing_value' };
    v[a] = argv[++i];
  }
  if (typeof v['--payee'] !== 'string' || !MAP.PAYEE_RE.test(v['--payee'])) return { error: 'bad_payee' };
  const apply = f.has('--apply');
  if (apply && !/^[0-9a-f]{64}$/.test(v['--plan'] || '')) return { error: 'apply_needs_plan' };
  if (!apply && v['--plan'] !== undefined) return { error: 'plan_needs_apply' };
  const base = { payee: v['--payee'], apply, plan: v['--plan'] || null };
  if (kind === 'confirm') {
    if (!AMOUNT_RE.test(v['--amount'] || '')) return { error: 'bad_amount' };
    const [l, c = '00'] = v['--amount'].split('.');
    return { ...base, cmd: 'confirm', amount: Number(l) * 100 + Number(c), originalAccount: f.has('--original-account') };
  }
  const modes = ['--cancel', '--resolve-held', '--status'].filter((m) => f.has(m));
  if (modes.length > 1) return { error: 'one_mode' };
  if (f.has('--resolve-held') !== f.has('--not-sent')) return { error: 'resolve_needs_not_sent' };
  if (f.has('--status') && apply) return { error: 'status_is_read_only' };
  return { ...base, cmd: f.has('--cancel') ? 'cancel' : f.has('--resolve-held') ? 'resolve-held' : f.has('--status') ? 'status' : 'batch' };
}

// the payload every plan hash binds (§2.3)
function payloadOf(req, s, extra) {
  const a = PC.activeOf(s);
  return { project: 'xpizza-delivery', payee: req.payee, command: req.cmd, state_ver: isObj(s) && Number.isSafeInteger(s.ver) ? s.ver : 0,
    active: a ? { batch_id: a.batch_id, state: a.state, claim_id: isObj(a.claim) ? a.claim.claim_id : null } : null,
    paid_through: isObj(s) && s.paid_through ? s.paid_through : null, ...extra };
}

// ── the PLAN of each command (read-only) ⇒ { payload, show: [lines], act? } | throws refused(code) ──────────────────────────────
async function planOf(db, req, s, now, ctx) {
  const a = PC.activeOf(s);
  const pendingResolve = a && isObj(a.claim) && PC.isOwnTombstone(await val(db, `${OPS.NODE}/${a.claim.op_id}`), a, req.payee);
  if (pendingResolve && req.cmd !== 'resolve-held') throw refused('resolve_pending');
  if (req.cmd === 'batch') {
    if (a) throw refused(`batch_active (${a.state})`);
    const p = await PC.planBatch(db, req.payee, s);
    const payload = payloadOf(req, s, { options: {}, outcome: p.outcome, code: p.code || null, cutoff_week: p.cutoff_week || null,
      weeks: p.weeks || null, bank_rev: p.bank ? p.bank.rev : null, blocking: p.blocking ? p.blocking.week : (p.week || null) });
    const show = p.outcome === 'batch'
      ? [`weeks ${Object.keys(p.weeks).join(' ')} · ${lempiras(p.amount)} · ${p.bank.bank_name} ****${p.bank.last4}`, ...(p.blocking ? [`waiting: ${p.blocking.week} ${p.blocking.code}`] : [])]
      : [`${p.outcome} ${p.code}${p.week ? ` ${p.week}` : ''}${p.blocking ? ` ${p.blocking.week}` : ''}`];
    return { payload, show, act: async (L) => {
      const blockWeek = p.blocking ? p.blocking.week : p.week;
      if (p.code === 'backlog') await PC.alert(db, `payout_backlog_${req.payee}`, req.payee, 'backlog');
      if (blockWeek) await PC.alert(db, `payout_batch_blocked_${req.payee}_${blockWeek}`, req.payee, p.blocking ? p.blocking.code : p.code);
      if (p.outcome !== 'batch') return p.outcome === 'blocked' ? 1 : 0;
      const batchId = rnd();
      const active = { batch_id: batchId, state: 'reserved', cutoff_week: p.cutoff_week, weeks: p.weeks, amount_cents: p.amount, bank: p.bank };
      await db.ref(`${PC.P(req.payee)}/batches/${batchId}`).transaction((cur) => (cur === null
        ? { weeks: p.weeks, amount_cents: p.amount, cutoff_week: p.cutoff_week, bank: p.bank, created_at: now, actor: ctx.actor } : undefined));
      await L.refresh();
      const r = await L.run(PC.reserveTx, { expectPaidThrough: payload.paid_through, active });
      if (r.outcome !== 'ok') throw refused(r.outcome);
      await PC.event(db, req.payee, r.ver, { kind: 'reserved', batch_id: batchId, actor: ctx.actor });
      ctx.out(`payout-batch: reserved batch ${batchId}`);
      return 0;
    } };
  }
  if (req.cmd === 'cancel') {
    if (!a || a.state !== 'reserved' || a.claim) throw refused('not_reserved');
    return { payload: payloadOf(req, s, { options: {}, weeks: a.weeks, bank_rev: a.bank.rev }), show: [`cancel batch ${a.batch_id} · ${lempiras(a.amount_cents)}`],
      act: async (L) => {
        const ev = { kind: 'cancelled', actor: ctx.actor };
        const r = await L.run(PC.cancelTx, { batchId: a.batch_id, ev });
        if (r.outcome !== 'ok') throw refused(r.outcome);
        await PC.event(db, req.payee, r.ver, { ...ev, batch_id: a.batch_id });
        ctx.out(`payout-batch: cancelled batch ${a.batch_id}`);
        return 0;
      } };
  }
  if (req.cmd === 'resolve-held') {
    if (!a || (a.state !== 'confirming' && a.state !== 'held') || !isObj(a.claim)) throw refused('not_confirming_or_held');
    const op = await val(db, `${OPS.NODE}/${a.claim.op_id}`);
    if (op !== null && !pendingResolve) throw refused('op_exists — confirm with the claimed ref');
    return { payload: payloadOf(req, s, { options: { not_sent: true }, weeks: a.weeks, bank_rev: a.bank.rev }),
      show: [`resolve NOT SENT batch ${a.batch_id} · ${lempiras(a.amount_cents)} · ${a.bank.bank_name} ****${a.bank.last4}`],
      act: async (L) => {
        const said = await ctx.readLine(`Type NO TRANSFER ${a.bank.last4} to state the bank shows no transfer for this batch: `);
        if (said !== `NO TRANSFER ${a.bank.last4}`) throw refused('affirmation_required');
        // TOMBSTONE FIRST, at the claim's fixed op id (create-once; an own tombstone ⇒ a resumed resolve; anything else ⇒ refused)
        let t = null;
        const tomb = PC.tombstoneOf({ batchId: a.batch_id, refHash: a.claim.ref_hash, payee: req.payee, at: ctx.clock(), actor: ctx.actor });   // sampled after the affirmation
        await db.ref(`${OPS.NODE}/${a.claim.op_id}`).transaction((cur) => {
          if (cur === null) { t = 'created'; return tomb; }
          t = PC.isOwnTombstone(cur, a, req.payee) ? 'own' : 'op_exists'; return undefined;
        });
        if (t === 'op_exists') throw refused('op_exists — confirm with the claimed ref');
        await L.refresh();
        // the event body is persisted IN the transaction (Codex #679 P2): a lost event write is recovered exactly, affirmation + actor included
        const ev = { kind: 'resolved_not_sent', actor: ctx.actor, affirmation: true };
        const r = await L.run(PC.resolveTx, { batchId: a.batch_id, opId: a.claim.op_id, ev });
        if (r.outcome !== 'ok') throw refused(r.outcome);
        await PC.event(db, req.payee, r.ver, { ...ev, batch_id: a.batch_id });
        ctx.out(`payout-batch: batch ${a.batch_id} resolved NOT SENT; its weeks are open again`);
        return 0;
      } };
  }
  // ── confirm ──
  const refNorm = PC.normRef(ctx.ref);
  if (!refNorm) throw refused('bad_ref');
  const refHash = PC.refHashOf(refNorm);
  if (!a) {   // a ref for the batch already paid: the same ref ⇒ success with no write; a different one ⇒ rejected (+ alert on apply)
    const lp = isObj(s) && isObj(s.last_paid) ? s.last_paid : null;
    const c = lp ? await val(db, `${PC.P(req.payee)}/claims/${lp.batch_id}/${lp.claim_id}`) : null;
    if (c && c.ref_hash === refHash) { ctx.out(`payout-confirm: batch ${lp.batch_id} is already paid with this reference — nothing to do`); return { done: 0 }; }
    if (c && ctx.apply) await PC.alert(ctx.db, `payout_ref_rejected_${req.payee}_${lp.batch_id}`, req.payee, 'different_ref_after_paid');
    throw refused(c ? 'different_ref_after_paid' : 'no_active_batch');
  }
  if (req.amount !== a.amount_cents) throw refused('amount_mismatch');
  if (a.state === 'reserved') {
    const bank = PC.bankBinding(await val(db, `${REC.NODE}/${req.payee}/revs`));
    const changed = !bank || bank.digest !== a.bank.digest;
    if (changed && !req.originalAccount) throw refused('bank_changed');
    if (!changed && req.originalAccount) throw refused('original_account_not_needed');
    const rid = PC.ridOf(await val(db, MAP.NODE), req.payee, now);
    if (!rid) throw refused('no_rid');
    const payload = payloadOf(req, s, { options: { original_account: req.originalAccount, ref_hash: refHash }, weeks: a.weeks, bank_rev: a.bank.rev, rid });
    return { payload, show: [`confirm batch ${a.batch_id} · ${lempiras(a.amount_cents)} · ${a.bank.bank_name} ****${a.bank.last4}`], act: async (L) => {
      if (req.originalAccount) {
        const said = await ctx.readLine(`Type SENT TO ${a.bank.last4} to confirm the transfer went to the ORIGINAL account: `);
        if (said !== `SENT TO ${a.bank.last4}`) throw refused('affirmation_required');
      }
      // Codex #679 P2: the claim's time and rid are sampled HERE, after the affirmation (the owner may take hours to answer), from the
      // server clock; a bound rid that changed since the plan ⇒ plan_changed, nothing claimed
      const t = ctx.clock();
      if (PC.ridOf(await val(db, MAP.NODE), req.payee, t) !== rid) throw refused('plan_changed');
      const instr = PC.instructionOf({ payee: req.payee, rid, amount: a.amount_cents, recognizedAt: t, batchId: a.batch_id });
      const why = OPS.invalidReason({ ...instr, family: 'disbursement' });
      if (why) throw refused(`invalid_instruction:${why}`);
      const claimId = rnd(); const opId = idOf('disbursement', refHash);
      await db.ref(`${PC.P(req.payee)}/claims/${a.batch_id}/${claimId}`).transaction((cur) => (cur === null
        ? { ref_hash: refHash, op_id: opId, op: instr, at: t, actor: ctx.actor, ...(req.originalAccount ? { original_account: true } : {}) } : undefined));
      await L.refresh();
      const r = await L.run(PC.claimTx, { batchId: a.batch_id, claim: { claim_id: claimId, ref_hash: refHash, op_id: opId } });
      if (r.outcome !== 'ok') throw refused(r.outcome);
      await PC.event(db, req.payee, r.ver, { kind: 'claimed', batch_id: a.batch_id, actor: ctx.actor, ...(req.originalAccount ? { original_account: true } : {}) });
      return finish(db, req, ctx, L, { ...a, state: 'confirming', claim: { claim_id: claimId, ref_hash: refHash, op_id: opId } });
    } };
  }
  // confirming / held: the SAME claimed ref resumes; a different one holds it (ref_mismatch)
  if (a.claim.ref_hash !== refHash) {
    return { payload: payloadOf(req, s, { options: { ref_hash: refHash }, weeks: a.weeks, bank_rev: a.bank.rev, mismatch: true }),
      show: [`batch ${a.batch_id} is ${a.state} under ANOTHER reference ⇒ it will be held ref_mismatch`], act: async (L) => {
        const r = await L.run(PC.holdTx, { batchId: a.batch_id, code: 'ref_mismatch', at: now });
        await PC.alert(db, `payout_batch_held_${req.payee}_${a.batch_id}`, req.payee, 'ref_mismatch');
        if (r.outcome !== 'ok') throw refused(r.outcome);
        return 1;
      } };
  }
  return { payload: payloadOf(req, s, { options: { original_account: req.originalAccount, ref_hash: refHash }, weeks: a.weeks, bank_rev: a.bank.rev }),
    show: [`resume batch ${a.batch_id} (${a.state}) · ${lempiras(a.amount_cents)}`], act: (L) => finish(db, req, ctx, L, a) };
}

// confirm steps 4–5: the op from the REFERENCED claim's frozen instruction — first bound to the frozen batch (Codex #679 P1) — then the paid
// transaction (or held on a mismatch / conflict). Times are sampled when used, from the server clock.
async function finish(db, req, ctx, L, a) {
  const c = await val(db, `${PC.P(req.payee)}/claims/${a.batch_id}/${a.claim.claim_id}`);
  if (!isObj(c) || !isObj(c.op)) throw refused('claim_missing');
  const bad = PC.instructionProblem(c, a, req.payee, await val(db, MAP.NODE));
  if (bad) {   // never posted, never paid: held for the owner (rule 17); its two exits stay confirm / resolve-held
    await L.run(PC.holdTx, { batchId: a.batch_id, code: bad, at: ctx.clock() });
    await PC.alert(db, `payout_batch_held_${req.payee}_${a.batch_id}`, req.payee, bad);
    ctx.err(`payout-confirm: REFUSED — ${bad} (held)`);
    return 1;
  }
  let res;
  try { res = await OPS.createOp(db, 'disbursement', c.ref_hash, c.op); } catch (e) {
    // §2.7: the batch is now UNCERTAIN — the durable owner alert of the day (the daily reminder shares its id), then the stderr hint
    await PC.alert(db, PC.unresolvedAlertId(req.payee, a.batch_id, ctx.clock()), req.payee, 'confirming');
    ctx.err('payout-confirm: the op write FAILED — the batch stays confirming; re-run the same confirm'); return 1;
  }
  if (res.outcome === 'conflict') {
    await L.run(PC.holdTx, { batchId: a.batch_id, code: 'deposit_ref_conflict', at: ctx.clock() });
    await PC.alert(db, `payout_batch_held_${req.payee}_${a.batch_id}`, req.payee, 'deposit_ref_conflict');
    ctx.err('payout-confirm: REFUSED — deposit_ref_conflict (held)');
    return 1;
  }
  await L.refresh();
  const weeks = Object.keys(a.weeks).sort();
  const r = await L.run(PC.paidTx, { batchId: a.batch_id, claimId: a.claim.claim_id, lastWeek: weeks[weeks.length - 1], amount: a.amount_cents, ev: { kind: 'paid', actor: ctx.actor },
    lastPaid: { batch_id: a.batch_id, claim_id: a.claim.claim_id, first_week: weeks[0], last_week: weeks[weeks.length - 1], paid_at: ctx.clock(), op_id: res.id } });
  if (r.outcome !== 'ok') throw refused(r.outcome);
  await PC.completeDerived(db, req.payee, await val(db, `${PC.P(req.payee)}/state`), ctx.actor);
  ctx.out(`payout-confirm: batch ${a.batch_id} PAID · ${lempiras(a.amount_cents)} · weeks ${weeks.join(' ')}`);
  return 0;
}

// ── the run ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function runCli(kind, { argv, resolvePrincipalInfo, getDb, clock = null, holder = null, owners = undefined, readSecret, readLine,
  out = console.log, err = console.error }) {
  const name = kind === 'batch' ? 'payout-batch' : 'payout-confirm';
  const req = parseArgs(argv, kind);
  if (req.error) { err(`${name}: REFUSED — ${req.error}`); return 2; }
  const gate = payoutOwner(await resolvePrincipalInfo(), owners);
  if (gate.refusal) { err(`${name}: REFUSED — ${gate.refusal}`); return 2; }
  const db = getDb();
  const now = clock || await serverClock(db);
  const ctx = { db, actor: gate.actor, out, err, apply: req.apply, readLine: readLine || (async () => null), ref: null, clock: now };
  if (kind === 'confirm') ctx.ref = await readSecret('Deposit reference (not shown): ');
  const S = `${PC.P(req.payee)}/state`;
  try {
    let s = await val(db, S);
    if (req.cmd === 'status') {
      const a = PC.activeOf(s);
      out(`${name} STATUS — paid through ${(s && s.paid_through) || '—'} · ${a ? `batch ${a.batch_id} ${a.state} · ${lempiras(a.amount_cents)} · weeks ${Object.keys(a.weeks).join(' ')}${a.hold ? ` · held ${a.hold.code}` : ''}` : 'no active batch'}`);
      return 0;
    }
    const chk = await PC.checkOf(db, req.payee, s);
    if (!chk.ok) { if (req.apply) await PC.alert(db, `payout_check_${req.payee}`, req.payee, chk.code); throw refused(`payout_check:${chk.code}`); }
    if (!req.apply) {
      const p = await planOf(db, req, s, now(), ctx);
      if (p.done !== undefined) return p.done;
      out(`${name} DRY RUN — ${req.payee}`); p.show.forEach((l) => out(`  ${l}`));
      out(`plan ${PC.planHashOf(p.payload)}`); out('(dry run — nothing written; add --apply --plan <hash>)');
      return 0;
    }
    const L = await PC.acquire(db, req.payee, now, holder || rnd());
    try {
      s = await val(db, S);
      await PC.completeDerived(db, req.payee, s, gate.actor);
      const chk2 = await PC.checkOf(db, req.payee, s);
      if (!chk2.ok) { await PC.alert(db, `payout_check_${req.payee}`, req.payee, chk2.code); throw refused(`payout_check:${chk2.code}`); }
      const p = await planOf(db, req, s, now(), ctx);
      if (p.done !== undefined) return p.done;
      if (PC.planHashOf(p.payload) !== req.plan) throw refused('plan_changed');
      out(`${name} APPLY — ${req.payee}`); p.show.forEach((l) => out(`  ${l}`));
      return await p.act(L);
    } finally { await L.release(); }
  } catch (e) {
    err(`${name}: ${e && e.refusal ? `REFUSED — ${e.refusal}` : 'FAILED'}`);
    return 1;
  }
}

module.exports = { parseArgs, runBatchCli: (o) => runCli('batch', o), runConfirmCli: (o) => runCli('confirm', o) };
