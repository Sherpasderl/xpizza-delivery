// THE portal formats shared by every Sherpa page that shows money or an order (U3 «Disputas», U1 «Pagos»): one module, no copies.
//   money(cents)  integer cents → «L 1 235.50» (a non-breaking unit; thousands by a non-breaking space). Anything else ⇒ null.
//   orderNo(n)    the kitchen's short number, «#47» — the platform rule (owner 10-12): a positive integer only, and the long order id
//                 is NEVER a fallback. No number ⇒ null, and the page leaves the number line out.
const NB = ' ';

export function money(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) return null;
  const whole = String(Math.floor(cents / 100)).replace(/(?<=\d)(?=(\d{3})+(?!\d))/g, NB);
  return `L${NB}${whole}.${String(cents % 100).padStart(2, '0')}`;
}

// ↓ SYNCED COPY of customer-app/form-order-number.js orderNumberOf — the line is byte-identical (portal-format.test.mjs guards drift).
// A stamped number: a positive integer. Anything else is "not yet".
function orderNumberOf(v) { return (typeof v === "number" && Number.isInteger(v) && v > 0) ? v : null; }

export function orderNo(v) {
  const n = orderNumberOf(v);
  return n === null ? null : `#${n}`;
}
