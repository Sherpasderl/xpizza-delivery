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
// the SCHEDULED boundary (Codex #280): the nightly's own failures (the lease, the config read, the registry, anything uncaught) are
// logged here with an allowlisted code and NOT rethrown — a rethrow would hand the raw error (message, paths, data) to the scheduler's
// logger. retryCount is 0, so nothing is lost by not rethrowing; the next day's run is the retry.
function scheduled(name, run) {
  return async () => {
    try {
      const out = await run();
      console.log(name, JSON.stringify(out));
    } catch (e) {
      console.error(`${name}_failed`, JSON.stringify({ code: codeOf(e) }));
    }
  };
}
module.exports = { handler, scheduled };
