'use strict';
// #436 P2-8 — r4.2 §2.6 inbound PIN redaction, at the ONE entry of onIncomingWhatsApp (before incoming_messages, the classifier and the
// staff thread). Adapted to r4 (PINs are issued before enforcement): a body with NO 4-digit token passes unchanged with ZERO reads; otherwise
// ONE query of the LIVE records in delivery_pins (final absent; the record itself — no separate index to fall behind): a token equal to
// an active PIN — also spaced, dotted or dashed — becomes «[código]»; a read FAILURE redacts every 4-digit token (over-redaction bounded to
// failure windows; never a raw active PIN in a sink).
const TOKEN = /(?<![\d])(\d)[ .\-]?(\d)[ .\-]?(\d)[ .\-]?(\d)(?![\d])/g;
const MASK = '[código]';
async function redactBody(db, body) {
  if (typeof body !== 'string' || !body) return body;
  TOKEN.lastIndex = 0;
  if (!TOKEN.test(body)) return body;
  let active = null;
  try { active = new Set(Object.values((await db.ref('delivery_pins').orderByChild('final').equalTo(null).once('value')).val() || {}).filter((r) => r && typeof r.pin === 'string' && !r.retired).map((r) => r.pin)); } catch (_) { active = null; }
  return body.replace(TOKEN, (m, a, b, c, d) => (active === null || active.has(a + b + c + d) ? MASK : m));
}
async function redactEventData(db, data) {
  if (!data || typeof data.body !== 'string') return data;
  const body = await redactBody(db, data.body);
  return body === data.body ? data : { ...data, body };   // a COPY: the caller's event is never mutated
}
module.exports = { redactBody, redactEventData, MASK };
