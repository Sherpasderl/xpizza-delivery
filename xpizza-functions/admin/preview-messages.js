'use strict';
// G6 S2 (advisor ruling 2026-12-03) — adminPreviewMessages({ rid, draft: { items_emoji, ack_emoji } }): what a customer of this
// branch would read with the admin's DRAFT phrases, rendered by the LIVE renderers over ONE fixed sample order. A READ: nothing
// is written or sent, no customer data is involved (the sample is a constant), and the draft is validated exactly as a save
// validates it (the schema's own section check).
//   → 200 { order_received, auto_reply } | 400 bad_request { field } | 404 not_found (the rid is no branch)
//   order_received = whatsapp.js's order-received message exactly as a real send renders it (tplOrderReceived + renderTemplate, the
//                    branch's own brand resolved as a send resolves it), with ONE substitution: on the items line the restaurant's
//                    current emoji is replaced by the draft's. The live module is NOT changed (it is byte-pinned by the order-path
//                    guards); if the renderer ever stops producing that one line, the preview fails (503) instead of showing
//                    a message the draft is not in.
//   auto_reply     = whatsapp_inbound.js tplShortAck with the draft's ack emoji (the one value that template reads).
// The «listo para recoger» line is NOT previewed (ruling: no pickup-ready).
const W = require('../whatsapp');
const WI = require('../whatsapp_inbound');
const { readLiveBrand } = require('../pickup-label');   // the identity's two names, as a real send reads them
const SCH = require('../platform-config/schema');
const SRC = require('../platform-config/source');
const { brandOfRid } = require('../branches/branch-store');
const { exactBody, reply } = require('./endpoint');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// the fixed sample: no real customer, order or link
const SAMPLE = Object.freeze({ customerName: 'Ana', orderId: 'ejemplo', itemsText: '1× Ejemplo de producto', total: 350, trackingToken: 'ejemplo' });
// the draft is checked by the schema's whatsapp_copy validator: the two phrases under edit + a placeholder for the third, required field
const READY_LINE_PLACEHOLDER = '-';

function parse(body) {
  if (!exactBody(body, ['rid', 'draft'])) return { ok: false };
  if (typeof body.rid !== 'string' || !SRC.RID_RE.test(body.rid)) return { ok: false, field: 'rid' };
  const d = body.draft;
  if (!isObj(d) || !exactBody(d, ['items_emoji', 'ack_emoji'])) return { ok: false, field: 'draft' };
  try {
    SCH.validateFields({ whatsapp_copy: { items_emoji: d.items_emoji, ready_line: READY_LINE_PLACEHOLDER, ack_emoji: d.ack_emoji }, rewards: null, ready_time: { cold_start_min: 1, has_items_schema: false } });
  } catch (e) {
    const m = /^platform_config_invalid: whatsapp_copy\.(items_emoji|ack_emoji)$/.exec(String(e && e.message));
    return { ok: false, field: m ? `draft.${m[1]}` : 'draft' };
  }
  return { ok: true, args: { rid: body.rid, itemsEmoji: d.items_emoji, ackEmoji: d.ack_emoji } };
}

// the live text with the draft emoji on its items line (the line must be there exactly once)
function withDraftEmoji(text, rid, itemsEmoji) {
  const line = `\n${W.itemsEmojiFor(rid)} ${SAMPLE.itemsText}\n`;
  if (text.split(line).length !== 2) throw new Error('admin-preview: the order-received message has no single items line');
  return text.replace(line, () => `\n${itemsEmoji} ${SAMPLE.itemsText}\n`);
}
async function core({ db }, { rid, itemsEmoji, ackEmoji }, { render = W.renderTemplate } = {}) {
  if ((await brandOfRid(db, rid)) === null) return reply(404, { error: 'not_found' });
  const brand = await W.resolveBrand(rid, { readBrand: (r) => readLiveBrand(db, r) });   // this request's database handle; a draft has no identity yet ⇒ the neutral wording
  return reply(200, {
    order_received: withDraftEmoji(render(W.tplOrderReceived({ ...SAMPLE, restaurantId: rid }), brand), rid, itemsEmoji),
    auto_reply: WI.tplShortAck({ ackEmoji }),
  });
}

const ENDPOINTS = { adminPreviewMessages: { name: 'adminPreviewMessages', kind: 'read', parse, core } };
module.exports = { ENDPOINTS, SAMPLE };
