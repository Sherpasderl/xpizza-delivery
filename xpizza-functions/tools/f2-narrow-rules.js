#!/usr/bin/env node
'use strict';
// PLATFORM F2 Q1 (PLAN-F2-query-rules §1.5–1.7) — the NARROW-RULES TRANSFORM. narrow(baseRules, variant) is a pure, deterministic
// function: it changes ONLY the allowlisted leaves below, each after checking that the leaf's SOURCE expression equals the pinned
// expected string (a drifted base is REFUSED — a main-side rule change forces a review), and leaves every other leaf byte-equal.
//   N-human (Q4): dispatcher · kitchen_staff · drivers · svc-assigner · brand owners          R-post = N-human (alias)
//   N-full  (Q6): N-human + managers + the device COLLECTION-query clause                     R-pre  = the input (base+Q0+indexes)
// Expressions are ternary-free (device-exclusion.guard rejects `?:`), and every value that could be null is checked with
// isString() BEFORE it is used as a path segment (a rules error denies the whole leaf, sibling alternatives included).
// CLI: node tools/f2-narrow-rules.js --write   (re)writes xpizza-reference/f2-narrow/{N-human,N-full}.rules.json
//      node tools/f2-narrow-rules.js --check   exit 1 if a committed artifact differs from the transform of the current base
const fs = require('fs');
const path = require('path');

const ABSENT = Symbol('absent');
const Q0 = "auth != null && auth.token.handheld !== true";
const G = `${Q0} && auth.token.customer !== true && root.child('driver_accounts').child(auth.uid).child('deactivated').val() !== true`;
const DISP = "root.child('dispatchers').child(auth.uid).exists()";
const REST = (r) => `root.child('restaurants').child(${r})`;
const kitchen = (r) => `${REST(r)}.child('kitchen_staff').child(auth.uid).exists()`;
// brand owner (PLAN §1.5, codex Q1 r1 P1-1; PLAN-portal-membership r3 §6.2): the owners of the RESOLVED brand —
// identity.brand_id when the location names a brand, else the location itself (a legacy brand IS its location, F1) — read
// from brand_members/{brand}/owners, AND the brand's roster must list the location as a MEMBER (closes the gap where
// identity.brand_id was trusted without brands/{b}/locations/{rid}). Two mutually exclusive disjuncts (no ternaries).
const ID_BRAND = (r) => `${REST(r)}.child('identity').child('brand_id')`;
const ROSTER_MEMBER = (b, r) => `root.child('brands').child(${b}).child('locations').child(${r}).val() === 'member'`;
const BM = (b) => `root.child('brand_members').child(${b})`;
const ofBrand = (r, tail) => `((${ID_BRAND(r)}.isString() && ${ROSTER_MEMBER(`${ID_BRAND(r)}.val()`, r)} && ${tail(`${ID_BRAND(r)}.val()`)}) || (!${ID_BRAND(r)}.exists() && ${ROSTER_MEMBER(r, r)} && ${tail(r)}))`;
const owner = (r) => ofBrand(r, (b) => `${BM(b)}.child('owners').child(auth.uid).exists()`);
const manager = (r) => ofBrand(r, (b) => `${BM(b)}.child('managers').child(${r}).child(auth.uid).exists()`);
const scope = (r, full) => `(${kitchen(r)} || ${owner(r)}${full ? ` || ${manager(r)}` : ''})`;
const ORDER_RID = "root.child('orders').child($order_id).child('restaurant_id')";
const driverOrder = (node) => `(auth.uid !== 'svc-assigner' && (root.child('tasks').child($order_id + '_pickup').child('assigned_driver_id').val() === auth.uid || root.child('tasks').child($order_id + '_delivery').child('assigned_driver_id').val() === auth.uid || ${node}.child('delivered_by_driver_uid').val() === auth.uid || ${node}.child('delivered_by_uid').val() === auth.uid))`;
const LOC_QUERY = (full) => `(query.orderByChild === 'restaurant_id' && query.equalTo.length > 0 && ${scope('query.equalTo', full)})`;
const HIST_QUERY = "((query.orderByChild === 'delivered_by_driver_uid' || query.orderByChild === 'delivered_by_uid') && query.equalTo === auth.uid && auth.uid !== 'svc-assigner')";
// the device clause (N-full only): a COLLECTION query on its own registered, non-revoked rid — never a point read
const DEVICE = "auth.token.handheld === true && auth.token.customer !== true && query.orderByChild === 'restaurant_id' && query.equalTo === auth.token.rid && auth.token.rid.length > 0 && root.child('restaurants').child(auth.token.rid).child('handhelds').child(auth.uid).child('kind').val() === 'handheld' && root.child('restaurants').child(auth.token.rid).child('handhelds').child(auth.uid).child('revoked').val() === false";
// G2 (PLAN-2e-S1-G2-rules-r1; convergence r9 §3-R): the handheld's order_control/{rid} listener (feeds.js:26) — a POINT read of its
// own registered, non-revoked rid, with the SAME registration / revocation tail as DEVICE. N-full only; the dispatcher grant stays on
// the parent order_control/.read.
const CONTROL_DEVICE = "auth.token.handheld === true && auth.token.customer !== true && auth.token.rid === $rid && auth.token.rid.length > 0 && root.child('restaurants').child(auth.token.rid).child('handhelds').child(auth.uid).child('kind').val() === 'handheld' && root.child('restaurants').child(auth.token.rid).child('handhelds').child(auth.uid).child('revoked').val() === false";
const DEVICE_ALTERNATIVES = Object.freeze([Object.freeze({ leaf: '/orders/.read', alternative: DEVICE }), Object.freeze({ leaf: '/order_control/$rid/.read', alternative: CONTROL_DEVICE })]);
// svc-assigner reads: DERIVED leaf grants (PLAN §1.5) — the leaves its transactions read, recorded from the parity/eligibility
// suites run in CLOSED mode against narrow(base). Never the task parent.
const SVC_TASK_READ_LEAVES = Object.freeze(['assigned_driver_id']);
const SVC_READ = `${Q0} && auth.uid === 'svc-assigner'`;

// H1a (PLAN-H1a BC1): the KDS is dark at a handheld location — a kitchen status write there is refused. Its kitchen test is the
// same expression as the grant's, so the narrowing below rewrites BOTH (replaceAll): the denial follows the narrowed grant.
// RULES HARDENING (PLAN-rules-driver-terminal-hardening r1.1 §2.1/§2.2/§2.3): the status grant gains a DELETE conjunct (only a dispatcher or
// kitchen may write status:null — .validate never runs on deletes) and a status VALIDATOR (a non-dispatcher, non-kitchen writer may only
// set out_for_delivery / delivered on a live order it owns through a non-cancelled task; same value always passes). Both carry the
// global kitchen test, so the narrowing below rewrites it in BOTH leaves (replaceAll): the exemption follows the narrowed grant.
const STATUS_DELETE_CONJ = " && (newData.exists() || root.child('dispatchers').child(auth.uid).exists() || root.child('kitchen').child(auth.uid).exists())";
const STATUS_VALIDATE = "(root.child('dispatchers').child(auth.uid).exists() || root.child('kitchen').child(auth.uid).exists() || newData.val() === data.val() || (data.val() !== 'cancelled' && data.val() !== 'delivered' && data.val() !== 'completed' && ((newData.val() === 'out_for_delivery' && root.child('tasks').child($order_id + '_pickup').child('assigned_driver_id').val() === auth.uid && root.child('tasks').child($order_id + '_pickup').child('status').val() !== 'cancelled') || (newData.val() === 'delivered' && root.child('tasks').child($order_id + '_delivery').child('assigned_driver_id').val() === auth.uid && root.child('tasks').child($order_id + '_delivery').child('status').val() !== 'cancelled')))) && (data.val() !== 'cancelled' || newData.val() === 'cancelled') && (!(newData.val() === 'delivered' || newData.val() === 'completed') || newData.val() === data.val() || !root.child('delivery_pins').child($order_id).exists() || !(root.child('platform_config').child('delivery_pin').child('enforce_all').val() === true || (data.parent().child('restaurant_id').isString() && root.child('platform_config').child('delivery_pin').child('enforce_rids').child(data.parent().child('restaurant_id').val()).val() === true)) || (newData.val() === 'delivered' && data.val() !== 'cancelled' && data.val() !== 'delivered' && data.val() !== 'completed' && root.child('tasks').child($order_id + '_delivery').child('assigned_driver_id').val() === auth.uid && (root.child('tasks').child($order_id + '_delivery').child('status').val() === 'accepted' || root.child('tasks').child($order_id + '_delivery').child('status').val() === 'in_progress') && root.child('delivery_pins').child($order_id).child('cleared').child('for_driver').val() === auth.uid && root.child('delivery_pins').child($order_id).child('cleared').child('at').isNumber() && newData.parent().child('delivered_at').isNumber() && newData.parent().child('delivered_at').val() >= now - 120000 && newData.parent().child('delivered_at').val() <= now + 120000 && newData.parent().child('delivered_by_driver_uid').val() === auth.uid)) && (!data.parent().child('payment_flow').exists() || (data.val() !== 'delivered' && data.val() !== 'completed') || newData.val() === data.val())";   // + the SDK no-reversal clause (BRIEF-sdk-payment-coordinator r5 §4a; owner-approved 11-07) + V-6 the delivery-PIN clause (PLAN-capp-v6-gaps-r4)
const H1A_DARK_KDS = " && !(root.child('kitchen').child(auth.uid).exists() && root.child('orders').child($order_id).child('restaurant_id').isString() && root.child('restaurants').child(root.child('orders').child($order_id).child('restaurant_id').val()).child('order_surface').val() === 'handheld')";
// the pinned SOURCE of every changed leaf (on base = main + Q0 + Q1 indexes)
const SRC = {
  '/orders/.read': `${G}`,
  '/orders/$order_id/.read': ABSENT,
  '/orders/$order_id/status/.write': `${Q0} && (root.child('dispatchers').child(auth.uid).exists() || root.child('kitchen').child(auth.uid).exists() || root.child('tasks').child($order_id + '_delivery').child('assigned_driver_id').val() === auth.uid || root.child('tasks').child($order_id + '_pickup').child('assigned_driver_id').val() === auth.uid) && !(newData.val() === 'cancelled' && root.child('orders').child($order_id).child('payment_method').val() === 'online' && (root.child('orders').child($order_id).child('payment_status').val() === 'confirmed' || root.child('orders').child($order_id).child('payment_status').val() === 'pending')) && root.child('driver_accounts').child(auth.uid).child('deactivated').val() !== true && auth.uid !== 'svc-assigner'${H1A_DARK_KDS}${STATUS_DELETE_CONJ}`,
  '/orders/$order_id/status/.validate': STATUS_VALIDATE,
  '/tasks/.read': `${G}`,
  '/tasks/$task_id/.read': ABSENT,
  ...Object.fromEntries(SVC_TASK_READ_LEAVES.map((l) => [`/tasks/$task_id/${l}/.read`, ABSENT])),
  '/order_timelines/.read': `${G}`,
  // S1 (convergence r9 §3-S): the whole /drivers list is read only by dispatcher surfaces; a driver reads its own record
  '/drivers/.read': `${G}`,
  '/drivers/$driver_id/.read': ABSENT,
  '/order_control/$rid/.read': ABSENT,
  '/order_timelines/$order_id/.read': ABSENT,
  '/kds_cancel_acks/.read': `${Q0} && root.child('kitchen').child(auth.uid).exists()`,
  '/kds_cancel_acks/$order_id/.read': ABSENT,
  '/kds_cancel_acks/$order_id/.write': `${Q0} && root.child('kitchen').child(auth.uid).exists()`,
};
const KITCHEN_OF_ORDER = `(${ORDER_RID}.isString() && ${kitchen(`${ORDER_RID}.val()`)})`;
// the new value of every changed leaf (undefined = the key is removed)
function target(variant) {
  const full = variant === 'N-full';
  return {
    '/orders/.read': `${G} && (${DISP} || ${LOC_QUERY(full)} || ${HIST_QUERY})${full ? ` || (${DEVICE})` : ''}`,
    '/orders/$order_id/.read': `${G} && ((data.child('restaurant_id').isString() && ${scope("data.child('restaurant_id').val()", full)}) || ${driverOrder('data')})`,
    '/orders/$order_id/status/.write': SRC['/orders/$order_id/status/.write'].replaceAll("root.child('kitchen').child(auth.uid).exists()", KITCHEN_OF_ORDER),
    '/orders/$order_id/status/.validate': SRC['/orders/$order_id/status/.validate'].replaceAll("root.child('kitchen').child(auth.uid).exists()", KITCHEN_OF_ORDER),
    '/tasks/.read': `${G} && (${DISP} || (query.orderByChild === 'assigned_driver_id' && query.equalTo === auth.uid && auth.uid !== 'svc-assigner'))`,
    '/tasks/$task_id/.read': `${G} && auth.uid !== 'svc-assigner' && data.child('assigned_driver_id').val() === auth.uid`,
    ...Object.fromEntries(SVC_TASK_READ_LEAVES.map((l) => [`/tasks/$task_id/${l}/.read`, SVC_READ])),
    '/order_timelines/.read': `${G} && ${DISP}`,
    '/drivers/.read': `${G} && ${DISP}`,
    '/drivers/$driver_id/.read': `${G} && (${DISP} || auth.uid === $driver_id)`,
    '/order_control/$rid/.read': full ? CONTROL_DEVICE : undefined,
    '/order_timelines/$order_id/.read': `${G} && (${DISP} || (${ORDER_RID}.isString() && ${scope(`${ORDER_RID}.val()`, full)}) || ${driverOrder("root.child('orders').child($order_id)")})`,
    '/kds_cancel_acks/.read': undefined,
    '/kds_cancel_acks/$order_id/.read': `${Q0} && ${KITCHEN_OF_ORDER}`,
    '/kds_cancel_acks/$order_id/.write': `${Q0} && ${KITCHEN_OF_ORDER}`,
  };
}
const VARIANTS = ['N-human', 'N-full', 'R-pre', 'R-post'];
const CHANGED_LEAVES = (variant) => Object.keys(SRC).filter((k) => {
  const t = target(variant)[k]; const s = SRC[k];
  return !(s === ABSENT ? t === undefined : t === s);
});

function narrow(base, variant) {
  if (!VARIANTS.includes(variant)) throw new Error(`unknown variant ${variant}`);
  const out = JSON.parse(JSON.stringify(base));   // never mutates the input
  if (variant === 'R-pre') return out;
  const v = variant === 'R-post' ? 'N-human' : variant;
  const T = target(v);
  for (const leaf of Object.keys(SRC)) {
    const segs = leaf.split('/').filter(Boolean); const key = segs.pop();
    let node = out.rules; const made = [];   // nodes this leaf CREATED (absent in the input): pruned again if they end up empty
    for (const s of segs) { if (!node[s] || typeof node[s] !== 'object') { node[s] = {}; made.push([node, s]); } node = node[s]; }
    const have = Object.prototype.hasOwnProperty.call(node, key) ? node[key] : ABSENT;
    if (have !== SRC[leaf]) throw new Error(`source drift at ${leaf}: expected ${SRC[leaf] === ABSENT ? 'ABSENT' : JSON.stringify(SRC[leaf]).slice(0, 120)}, found ${have === ABSENT ? 'ABSENT' : JSON.stringify(have).slice(0, 120)}`);
    if (T[leaf] === undefined) delete node[key]; else node[key] = T[leaf];
    for (const [parent, k] of made.reverse()) if (Object.keys(parent[k]).length === 0) delete parent[k];   // e.g. N-human's order_control/$rid
  }
  return out;
}
const serialize = (rules) => `${JSON.stringify(rules, null, 2)}\n`;

module.exports = { narrow, serialize, CHANGED_LEAVES, DEVICE_ALTERNATIVES, SVC_TASK_READ_LEAVES, VARIANTS };

if (require.main === module) {
  const REF = path.join(__dirname, '..', '..', 'xpizza-reference');
  const base = JSON.parse(fs.readFileSync(path.join(REF, 'database.rules.json'), 'utf8'));
  const mode = process.argv[2];
  if (mode !== '--write' && mode !== '--check') { console.error('usage: f2-narrow-rules.js --write | --check'); process.exit(2); }
  let bad = 0;
  for (const variant of ['N-human', 'N-full']) {
    const file = path.join(REF, 'f2-narrow', `${variant}.rules.json`);
    const want = serialize(narrow(base, variant));
    if (mode === '--write') { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, want); console.log(`wrote ${path.relative(process.cwd(), file)}`); }
    else if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== want) { console.error(`STALE ${variant}`); bad += 1; }
  }
  process.exit(bad ? 1 : 0);
}
