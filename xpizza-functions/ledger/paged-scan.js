'use strict';
// PAYOUTS (PLAN-payouts-golive r9 §3, #371-1 / #367-2) — THE indexed range scan of the payouts jobs (the evidence deriver, S3; the seal
// run, S5): every row with `from ≤ child < to`, in (child, key) order, EXACTLY once, in pages, never a whole node.
//   · first page:  orderByChild(child).startAt(from).endBefore(to).limitToFirst(page)          — NO key (an empty key throws, #371-1)
//   · later pages: orderByChild(child).startAt(lastTs, lastKey).endBefore(to).limitToFirst(page + 1), dropping the first row when it
//     IS the cursor row (startAt is inclusive). RTDB orders equal child values by key, so (child, key) is a strict total order: a tie
//     group spanning a page boundary is neither skipped nor repeated (#367-2).
// A value that is not a safe integer is never YIELDED (RTDB's value order also returns strings / objects after numbers), but the CURSOR
// advances over ANY finite number (Codex #488 #8: a fractional value at a page boundary is still inside the numeric range — stopping
// there would drop every later row); only a non-number (string / object / boolean) ends the scan.
const PAGE = 200;
async function* pagedScan(db, path, child, from, to, { page = PAGE } = {}) {
  let cursor = null;
  for (;;) {
    let q = db.ref(path).orderByChild(child);
    q = cursor ? q.startAt(cursor.ts, cursor.key) : q.startAt(from);
    q = q.endBefore(to).limitToFirst(cursor ? page + 1 : page);
    const rows = [];
    (await q.once('value')).forEach((c) => { rows.push([c.key, c.val()]); });
    const fresh = cursor && rows.length && rows[0][0] === cursor.key && rows[0][1] && rows[0][1][child] === cursor.ts ? rows.slice(1) : rows;
    for (const [key, v] of fresh) if (v && Number.isSafeInteger(v[child]) && v[child] >= from && v[child] < to) yield [key, v];
    if (rows.length < (cursor ? page + 1 : page)) return;
    const [k, v] = rows[rows.length - 1];
    cursor = { ts: v && v[child], key: k };
    if (typeof cursor.ts !== 'number' || !Number.isFinite(cursor.ts)) return;   // past the numeric range (strings / objects sort after numbers)
  }
}
module.exports = { pagedScan, PAGE };
