'use strict';
// A STORED staff / driver phone → the E.164 a customer can dial, or null. Not a second parser: it is phone/intl.js (the server's ONE
// wire-contract parser — separators, the supported countries and their national lengths) restricted to QUALIFIED input: a leading
// «+» or «00», then a supported country code and exactly that country's national length. The parser's bare-8 ⇒ +504 rule is NOT
// applied here: that rule exists for a versionless legacy customer client, and a driver's number shown to a customer is never
// given a country it was not typed with. Anything else is null. Pure, never throws, never logs its input.
const { parseSubmitted, splitSubmitted } = require('./intl');

function toE164(raw) {
  const x = splitSubmitted(raw);
  if (!x || x.qualified !== true) return null;
  const p = parseSubmitted(raw);
  return p ? p.canonical : null;
}

module.exports = { toE164 };
