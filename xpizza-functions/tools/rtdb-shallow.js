'use strict';
// G7a A0 (Codex #620 P2-6) — the SHALLOW key list of one RTDB node: its child KEYS only, never their values. The Admin SDK has no
// shallow read (a query page returns every child whole), so this is the database's REST read with `shallow=true`, authorised as
// the same admin identity the SDK uses. Read-only.
//   shallowKeys(app)(path) → Promise<string[]>   (an absent node → [])
// Emulator: FIREBASE_DATABASE_EMULATOR_HOST is honoured exactly as the SDK does (plain http, the namespace in `ns`, the emulator's
// admin bearer `owner`).
function shallowKeys(app) {
  const url = new URL(app.options.databaseURL);
  const emu = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
  const ns = url.searchParams.get('ns') || url.hostname.split('.')[0];
  const base = emu ? `http://${emu}` : url.origin;
  return async (path) => {
    if (typeof path !== 'string' || !/^[A-Za-z0-9_\-/]+$/.test(path)) throw new Error('rtdb-shallow: a plain node path is required');
    const token = emu ? 'owner' : (await app.options.credential.getAccessToken()).access_token;
    const r = await fetch(`${base}/${path}.json?shallow=true${emu ? `&ns=${encodeURIComponent(ns)}` : ''}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) { const e = new Error(`rtdb-shallow: HTTP ${r.status}`); e.code = 'shallow_read_failed'; throw e; }
    const body = await r.json();
    if (body === null) return [];
    if (typeof body !== 'object' || Array.isArray(body)) throw new Error('rtdb-shallow: the node is not a map');
    return Object.keys(body);
  };
}

module.exports = { shallowKeys };
