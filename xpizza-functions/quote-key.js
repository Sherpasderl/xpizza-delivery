'use strict';
/* THE QUOTE KEY RULE — the only statement of it (PLAN-quote-token-secret r3 §2.1).
 *
 * A quote token is signed and verified with ONE key. A key is usable when it is a string of at least 32 UTF-8 BYTES;
 * anything else (missing, empty, short, not a string) is not a key at all. The signer and the verifier both ask here
 * before they compute anything, so no HMAC is ever taken under a key an attacker could guess or reproduce: with the old
 * falsy test an EMPTY key signed and verified, and anyone can compute a signature under the empty key.
 *
 * Pure: no I/O, no Firebase import, no environment read. The key is handed in by the caller (index.js quoteKey()).
 */
const MIN_KEY_BYTES = 32;
const usableKey = (v) => (typeof v === 'string' && Buffer.byteLength(v, 'utf8') >= MIN_KEY_BYTES ? v : null);

module.exports = { MIN_KEY_BYTES, usableKey };
