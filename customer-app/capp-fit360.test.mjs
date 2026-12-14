// 16b at 360 (advisor 12-14, found by the arrival slot's SBS): the tracker's status title (.mk-title, v6's copy) never leaves its last word
// alone on a line («Tu pedido se está / preparando» at 360). The title goes through the ONE shared no-orphan glue (capp-text.js noOrphan,
// as capp-home / capp-push do): its last two words joined by U+00A0, for EVERY status the tracker draws, both modes, scheduled too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CappOrder = require('./capp-order.js');
const NB = ' ';
// the pure renderer's own markup: <div class="mk-title…">TEXT</div> (TEXT is escaped text, no inner tags)
const titleOf = (html) => { const m = /<div class="mk-title[^"]*">([^<]*)<\/div>/.exec(html); return m ? m[1] : null; };

test('FIT360-1 every tracker status title glues its last two words (no orphan at 360), both modes, scheduled too', () => {
  const lines = [{ n: 1, name: 'Plato', total: 100 }];
  const seen = new Set();
  for (const mode of ['delivery', 'pickup']) for (const status of ['new', 'preparing', 'ready', 'out', 'arriving', 'delivered', 'collected', 'cancelled']) for (const scheduled of [false, true]) {
    const o = { mode, status, storeName: 'Tienda', display_number: 12, driver: 'Marvin', addr: 'Col. Centro', windowText: '7:40 – 7:55 p. m.', lines, fee: 45, pay: 'cash',
      scheduled, scheduledFor: scheduled ? Date.UTC(2026, 11, 16, 23) : null, whenText: scheduled ? 'mañana · 5:00 – 5:30 p. m.' : 'Lo antes posible' };
    const t = titleOf(CappOrder.orderHtml(o, { entry: 'app', now: Date.UTC(2026, 11, 15, 18), helpOk: false, shareOk: true }));
    const where = `${mode} · ${status}${scheduled ? ' · scheduled' : ''}`;
    assert.ok(t !== null, `premise: ${where} draws a title`);
    if (t.split(/[  ]+/).filter(Boolean).length < 2) continue;   // a one-word (or empty) title has nothing to glue
    assert.ok(new RegExp(`\\S${NB}\\S+$`).test(t), `🔴 FIT360-1: ${where} «${t}» — the last two words are not glued`);
    assert.equal(t.split(NB).length - 1, 1, `ONE glue only: ${where} «${t}»`);
    seen.add(t);
  }
  assert.ok(seen.size >= 6, `premise: the distinct titles checked (${[...seen].join(' | ')})`);
});
