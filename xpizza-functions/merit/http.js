'use strict';
// MERIT — the HTTPS wrapper, PURE (no Admin app, no firebase-functions): every merit onRequest calls a core through it, and the
// wrapper's catch is the one place an unexpected failure is logged — with an allowlisted code (log-code.js), never the message
// (r1 P2-4). merit-admin.test.js ML-LOG drives it directly.
const { codeOf } = require('./log-code');
function handler(name, core, depsOf) {
  return async (req, res) => {
    try {
      const out = await core(depsOf(req), req);
      return res.status(out.status).json(out.body);
    } catch (e) {
      console.error('merit_http_failed', JSON.stringify({ fn: name, code: codeOf(e) }));
      return res.status(500).json({ error: 'error' });
    }
  };
}
module.exports = { handler };
