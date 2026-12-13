// G7a A1 COPY (owner-approved 2026-12-13, advisor relay): the manager's two held-section notices, chosen by the server's
// publish_via_request. The EXACT hunks, [now, was], cut against G7C_BASE (5f's A1 tip it is built on). Folded out FIRST by
// portalui-guards (the newest layer), so every older pin judges exactly what it judged before. Regenerated only from the change's
// diff (scratch g7c-fold-gen.py); an edit outside these hunks, or inside one, fails.
export const G7C_BASE = "c3d3d283";
export const G7C_FOLD = {
 "app.js": [
  [
   "// G7a A1 copy (OWNER-APPROVED 2026-12-13): a manager who SENDS (the server's publish_via_request) never publishes, so the same two\n// holds tell him to send to the owner; the owner's lines above stay exactly as approved\nconst RENAME_NOTICE_REQUEST = {\n  others: 'Hay cambios sin publicar. Un cambio de nombre se publica solo: enviá esos cambios al dueño o descartalos primero.',\n  renames: 'Hay un cambio de nombre esperando publicarse. Envialo al dueño o descartalo para seguir editando precios, fotos o agregando productos.',\n};\nconst renameNotice = (kind) => (state.publishViaRequest ? RENAME_NOTICE_REQUEST : RENAME_NOTICE)[kind];\n",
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
   "note.textContent = ' · el dueño confirma y publica';",
   "note.textContent = ' · el dueño confirma y publica con la autorización fiscal';"
  ]
 ]
};
