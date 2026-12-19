// G7a A1 COPY (owner-approved 2026-12-13, advisor relay): the manager's two held-section notices, chosen by the server's
// publish_via_request. The EXACT hunks, [now, was], cut against G7C_BASE (5f's A1 tip it is built on). Folded out FIRST by
// portalui-guards (the newest layer), so every older pin judges exactly what it judged before. Regenerated only from the change's
// diff (scratch g7c-fold-gen.py); an edit outside these hunks, or inside one, fails.
export const G7C_BASE = "c3d3d283";
export const G7C_FOLD = {
 "app.js": [
  [
   "// G7a A1 copy (OWNER-APPROVED 2026-12-13): a manager who SENDS (the server's publish_via_request) never publishes, so the same two\n// holds tell him to send to the owner; the owner's lines above stay exactly as approved\nconst RENAME_NOTICE_REQUEST = {\n  others: 'Hay cambios sin publicar. Un cambio de nombre se publica solo: enviá esos cambios al dueño o descartalos primero.',\n  renames: 'Hay un cambio de nombre esperando publicarse. Envialo al dueño o descartalo para seguir editando precios, fotos o agregando productos.',\n  // line 3 (owner 2026-12-13): the saved rename was SENT and nothing changed since — it is with the owner\n  sent: 'Tu cambio de nombre está con el dueño. Cuando lo publique o lo descarte, podés seguir editando precios, fotos o agregando productos.',\n};\nconst renameNotice = (kind) => {\n  if (!state.publishViaRequest) return RENAME_NOTICE[kind];\n  const sent = kind === 'renames' && state.requestSent === true && !!state.draft && pendingRenames(state.draft).length === 0;   // a new local rename = a changed draft\n  return RENAME_NOTICE_REQUEST[sent ? 'sent' : kind];\n};\n",
   ""
  ],
  [
   "head.after(renameNote(renameNotice('others')));",
   "head.after(renameNote(RENAME_NOTICE.others));"
  ],
  [
   "notice: nameHold ? renameNotice('renames') : (otherHold && (rename || categoriesUnnamed(state.draft)) ? renameNotice('others') : null),",
   "notice: nameHold ? RENAME_NOTICE.renames : (otherHold && (rename || categoriesUnnamed(state.draft)) ? RENAME_NOTICE.others : null),"
  ],
  [
   "  state.requestSent = !!(data && data.publish_request_sent === true);   // G7a A1 line 3: absent (read failed) = unknown, never «sent»\n",
   ""
  ],
  [
   "    // Codex #850-1: the save wrote a NEW draft revision, so no earlier request names it any more (the server's freshness is bound\n    // to the draft revision) — line 3 returns only after THIS draft's request is accepted below, never from an older send\n    state.requestSent = false;\n",
   ""
  ],
  [
   "    state.requestSent = true;                  // G7a A1 line 3: THIS draft is now with the owner (the server's publish_request_sent on reload)\n",
   ""
  ],
  [
   "note.textContent = ' · el dueño confirma y publica';",
   "note.textContent = ' · el dueño confirma y publica con la autorización fiscal';"
  ]
 ]
};
