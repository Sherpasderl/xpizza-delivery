'use strict';
/* THE ONE PLACE A TEST GIVES THE QUOTE ISSUER A KEY (PLAN-quote-token-secret r3; advisor ruling 2026-12-14).
 *
 * The server signs and verifies a quote token only with a key of at least 32 bytes. About forty suites used to set the
 * key's environment variable themselves, most with a key shorter than that: under the 32-byte rule each of them would
 * have issued quotes with NO token and kept passing. So no test file names the variable any more
 * (tools/quote-test-key.guard.test.js); every one of them asks here.
 *
 * A TEST KEY IS RECOGNISABLE: `<label>-test-` padded with `x` to exactly 48 bytes. The helper never accepts a value that
 * is not of that form — a process that already holds anything else (a real key that escaped tools/secret-env.js's scrub)
 * is refused, never used and never overwritten. Nothing here prints, logs or returns a value it did not build itself.
 */
const ENV = 'QUOTE_TOKEN_KEY_V1';   // the secret the server reads the key from (index.js quoteKey()); stated once for every suite
const KEY_BYTES = 48;
const LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TEST_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*-test-x+$/;

const isTestKey = (v) => typeof v === 'string' && Buffer.byteLength(v, 'utf8') === KEY_BYTES && TEST_KEY.test(v);

// the test key for a label: deterministic, so a golden captured under it is reproducible
function testKey(label) {
  if (typeof label !== 'string' || !LABEL.test(label)) throw new Error('quote-test-key: a label is lowercase words joined by single hyphens');
  const stem = `${label}-test-`;
  if (stem.length >= KEY_BYTES) throw new Error('quote-test-key: the label is too long to pad');
  return stem.padEnd(KEY_BYTES, 'x');
}

const refuseForeign = () => { throw new Error(`quote-test-key: refusing to run under a non-test ${ENV} (the value is not printed)`); };
const held = () => (Object.prototype.hasOwnProperty.call(process.env, ENV) ? process.env[ENV] : undefined);

/* install(label): the suite's key for the whole process. The first install in a process wins (a suite that loads a
   shared seed keeps the seed's key, exactly as the `X = X || '…'` lines it replaces did); a test key inherited from a
   parent test process is kept too. Anything else already in the variable is refused. Returns the key in force. */
function install(label) {
  const want = testKey(label);
  const cur = held();
  if (cur !== undefined && cur !== '') { if (!isTestKey(cur)) refuseForeign(); return cur; }
  process.env[ENV] = want;
  return want;
}

// key(): the key in force (installed here or inherited from a parent test process); throws when there is none
function key() {
  const cur = held();
  if (cur === undefined || cur === '') throw new Error('quote-test-key: no key is installed — call install(label) first');
  if (!isTestKey(cur)) refuseForeign();
  return cur;
}

const absent = () => { const cur = held(); return cur === undefined || cur === ''; };

// run fn with the variable set to exactly `value` (or removed when `value` is undefined), then put back what was there.
// `value` is NOT required to be a usable key: cells that prove what a short or empty key does need to set one.
function swap(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(process.env, ENV);
  const prev = process.env[ENV];
  if (had && prev !== '' && !isTestKey(prev) && !swap.depth) refuseForeign();
  const restore = () => { swap.depth -= 1; if (had) process.env[ENV] = prev; else delete process.env[ENV]; };
  if (value === undefined) delete process.env[ENV]; else process.env[ENV] = value;
  swap.depth += 1;
  let out;
  try { out = fn(); } catch (e) { restore(); throw e; }
  if (out && typeof out.then === 'function') return out.then((v) => { restore(); return v; }, (e) => { restore(); throw e; });
  restore();
  return out;
}
swap.depth = 0;
// A replacement the server would USE as a key (the one rule, quote-key.js) must itself be a test key: a usable value of any other shape is
// refused, never set. Unusable fixtures (empty, short) stay allowed — the cells that prove what they do need them.
const withKey = (value, fn) => {
  if (typeof value !== 'string') throw new Error('quote-test-key: withKey takes a string');
  if (require('../quote-key').usableKey(value) !== null && !isTestKey(value)) refuseForeign();
  return swap(value, fn);
};
const withoutKey = (fn) => swap(undefined, fn);

// current(): what the server's reader would be handed right now — the value in force, or undefined. For a unit test that calls the
// issuer directly and passes the key as its argument, as a handler passes quoteKey().
const current = () => { const cur = held(); if (cur === undefined || cur === '') return undefined; if (!isTestKey(cur) && !swap.depth) refuseForeign(); return cur; };

/* forReleasedTree(): for the few differentials that load a tree RELEASED BEFORE the key moved (an issuer taken from an older commit, or a
   capture pointed at a base checkout). Such a tree reads the key from the old plain variable, so the SAME test key is put there too and
   both trees sign with one key. Only ever a test key; a current tree ignores that variable (tools/quote-key-wiring.guard.test.js). */
const RELEASED_ENV = 'QUOTE_TOKEN_SECRET';
function forReleasedTree() { const k = key(); process.env[RELEASED_ENV] = k; return k; }

module.exports = { ENV, KEY_BYTES, testKey, isTestKey, install, key, current, absent, withKey, withoutKey, forReleasedTree };
