'use strict';
// G7a A0 (Codex #633 P2) — the document IDS of one top-level Firestore collection, ONE PAGE per call, parents present or not
// (a `restaurants/{id}` that exists only as the parent of subcollections is listed too). The Admin SDK's listDocuments() pages
// through the WHOLE collection before it returns, so a bound can only be checked after everything is in memory; this is the
// database's own REST list (documents.list: pageSize, pageToken, showMissing, an id-only field mask), authorised as the same
// admin identity the SDK uses. Read-only.
//   idPager(app, collection, pageSize)(pageToken | null) → Promise<{ ids: string[], next: string | null }>
// Emulator: FIRESTORE_EMULATOR_HOST is honoured as the SDK does (plain http, the emulator's admin bearer `owner`).
function idPager(app, collection, pageSize) {
  if (typeof collection !== 'string' || !/^[A-Za-z0-9_]+$/.test(collection)) throw new Error('firestore-ids: a plain collection id is required');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error('firestore-ids: a page size 1–1000 is required');
  const projectId = app.options.projectId;
  if (typeof projectId !== 'string' || !projectId) throw new Error('firestore-ids: the app carries no project id');
  const emu = process.env.FIRESTORE_EMULATOR_HOST;
  const base = `${emu ? `http://${emu}` : 'https://firestore.googleapis.com'}/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${collection}`;
  return async (pageToken) => {
    const token = emu ? 'owner' : (await app.options.credential.getAccessToken()).access_token;
    const q = new URLSearchParams({ pageSize: String(pageSize), showMissing: 'true', 'mask.fieldPaths': '__name__' });
    if (typeof pageToken === 'string' && pageToken) q.set('pageToken', pageToken);
    const r = await fetch(`${base}?${q}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) { const e = new Error(`firestore-ids: HTTP ${r.status}`); e.code = 'firestore_list_failed'; throw e; }
    const body = await r.json();
    const docs = Array.isArray(body.documents) ? body.documents : [];
    return { ids: docs.map((d) => String(d.name).split('/').pop()), next: typeof body.nextPageToken === 'string' && body.nextPageToken ? body.nextPageToken : null };
  };
}

module.exports = { idPager };
