// B12b CATEGORY AUTHORING (PLAN-portal-B12b-category-authoring-r0; mockup OWNER-APPROVED 12-14; 5f PLAN-5f-B12b-server-r3): the slice's EXACT
// hunks, [now, was] per frozen file, cut against B12B_BASE (5f's B12b server 1/4, the base feat/portal-b12b is built on). Folded out FIRST by
// portalui-guards (the newest layer of all, below every read), so RL, STR34, RGUI, RGB, REND and every older pin judge exactly what they judged
// before. Regenerated only from the change's diff (portal-ui-durable/b12b/gen_b12b_fold.py); an edit outside these hunks, or inside one, fails.
export const B12B_BASE = '83f7abc55';
export const B12B_FOLD = {
 "app.js": [
  [
   "import { firstMenuBlock } from './editor.js';   // B12b frame 2: a first publication with no product stays blocked\n",
   ""
  ],
  [
   "import { categoryAvailability, promotionHold, setCategoryAvailability } from './editor.js';\n",
   ""
  ],
  [
   "    const fmb = firstMenuBlock(state.firstMenuRead, state.draft ? draftSource(state.draft) : null);   // B12b frame 2\n    rev.disabled = owned || state.menuLoading === true || !state.draft || !valid || uploader.busy() || state.platformPending === true || copyDirty() || fmb.blocked;\n    rev.title = state.platformPending === true ? PLATFORM_COPY.bar : (copyDirty() ? UNSAVED_HINT : ((state.draft && !valid) ? 'Hay un precio sin valor válido' : (fmb.blocked ? fmb.title : '')));\n",
   "    rev.disabled = owned || state.menuLoading === true || !state.draft || !valid || uploader.busy() || state.platformPending === true || copyDirty();\n    rev.title = state.platformPending === true ? PLATFORM_COPY.bar : (copyDirty() ? UNSAVED_HINT : ((state.draft && !valid) ? 'Hay un precio sin valor válido' : ''));\n"
  ],
  [
   "  // B12b: a STAGED (still empty) category is a place too — kept when selected, and the page opens on the first one when nothing else exists\n  // (a reload of a first menu with one saved category), never on the no-catalog line\n  const stagedIds = stagedNow().map((c) => String(c.id));\n  if (!state.groups.some((g) => g.category.id === state.selectedCat) && !stagedIds.includes(String(state.selectedCat))) {\n    state.selectedCat = (state.groups[0] && state.groups[0].category.id) || stagedIds[0] || null;\n",
   "  if (!state.groups.some((g) => g.category.id === state.selectedCat)) {\n    state.selectedCat = (state.groups[0] && state.groups[0].category.id) || null;\n"
  ],
  [
   "  // B12b (5f r3 §2.2): a never-published catalog's read — kept only when the server says so; null = today's path (fail closed to it)\n  state.firstMenuRead = data && data.first_publication === true ? { first_publication: true, can_publish: data.can_publish === true, publish_blocked: typeof data.publish_blocked === 'string' ? data.publish_blocked : null } : null;\n",
   ""
  ],
  [
   "  if (state.sections === true && promotionHold(state.draft, catId) === 'product') { sectionLine = { cat: String(catId), text: AVAIL_HOLD.product }; paint(); return; }   // Codex #901\n",
   ""
  ],
  [
   "    tagsOf: catTagsOf,   // B12b frame 5\n",
   ""
  ],
  [
   "    if (!m.ok) { rowLine(id, m.code === 'subsection_empty' ? IE.COPY.cat.subsection_empty : m.code === 'section_empty' ? IE.COPY.cat.section_empty : m.code === 'staged_flags_unsaved' ? AVAIL_HOLD.product : UNDO_REFUSED); return; }\n",
   "    if (!m.ok) { rowLine(id, m.code === 'subsection_empty' ? IE.COPY.cat.subsection_empty : m.code === 'section_empty' ? IE.COPY.cat.section_empty : UNDO_REFUSED); return; }\n"
  ],
  [
   "function detailS4(staged, rename = null) {\n",
   "function detailS4(staged) {\n"
  ],
  [
   "    // B12b frames 4a / 5: «Más acciones» (rename + «Disponibilidad») and the availability tags\n    more: bound((from) => headMenuOpen(cat, from, rename)), tags: catTagsOf(cat.id),\n",
   ""
  ],
  [
   "  menuShow(key, from, pop, first);\n}\n// the menu layer's placement + its listeners — shared by a row's «Más acciones» and (B12b frame 4a) the category header's\nfunction menuShow(key, from, pop, first) {\n",
   ""
  ],
  [
   "    rowLine(key, r.code === 'section_empty' ? IE.COPY.cat.section_empty : r.code === 'subsection_empty' ? IE.COPY.cat.subsection_empty : r.code === 'staged_flags_unsaved' ? AVAIL_HOLD.product : UNDO_REFUSED);\n",
   "    rowLine(key, r.code === 'section_empty' ? IE.COPY.cat.section_empty : r.code === 'subsection_empty' ? IE.COPY.cat.subsection_empty : UNDO_REFUSED);\n"
  ],
  [
   "}\n// B12b frame 5 — a category's availability as its tags (the draft's own reading: a live id in the lists, a staged entry's flag)\nconst AVAIL_TAGS = [['pickup_only', 'Solo para recoger'], ['weekend_only', 'Fin de semana']];\nfunction catTagsOf(id) {\n  if (state.sections !== true || !state.draft) return [];\n  const a = categoryAvailability(state.draft, id);\n  return AVAIL_TAGS.filter(([f]) => a[f] === true).map(([, l]) => l);\n}\n// B12b frame 4a — the category header's «Más acciones»: «Cambiar nombre» (the approved rename, its rules unchanged: absent where the\n// rename is, unavailable while another change is pending) and «Disponibilidad». The row menu's layer (menuShow).\nfunction headMenuOpen(cat, from, rename) {\n  const key = `cat::${cat.id}`;\n  if (rowMenu) { const same = rowMenu.key === key; menuClose(false); if (same) return; }\n  const pop = document.createElement('div'); pop.className = 'mk-pop'; pop.setAttribute('role', 'menu');\n  let first = null;\n  if (rename) {\n    const headRename = document.createElement('button'); headRename.type = 'button'; headRename.className = 'mk-popi'; headRename.setAttribute('role', 'menuitem'); headRename.textContent = 'Cambiar nombre';\n    // read at OPEN time: a price typed since the last paint holds the rename too (the header is not repainted under the caret)\n    if (rename.mode === 'blocked' || (!renamesPending() && othersPending())) headRename.disabled = true;\n    else { headRename.addEventListener('click', bound(() => { menuClose(false); renameStart(cat.id); })); first = headRename; }\n    pop.append(headRename);\n  }\n  const headAvail = document.createElement('button'); headAvail.type = 'button'; headAvail.className = 'mk-popi'; headAvail.setAttribute('role', 'menuitem'); headAvail.textContent = 'Disponibilidad';\n  const held = availHeldBy(cat.id);   // read at OPEN time, like the rename's rule above\n  if (held) headAvail.disabled = true; else headAvail.addEventListener('click', bound(() => { menuClose(false); availOpen(cat, from); }));\n  pop.append(headAvail);\n  if (held) { const note = document.createElement('div'); note.className = 'mk-popnote'; note.textContent = AVAIL_HOLD[held]; pop.append(note); }\n  menuShow(key, from, pop, first || headAvail);\n}\n// B12b frame 4b — «Disponibilidad de {categoría}» (#xavail, the S4-A sheet pattern): two switches for the whole category; nothing is\n// written until «Guardar», which goes through setCategoryAvailability (all or nothing, the sections switch)\nlet availPick = null;\nconst AVAIL_LINE = 'No pudimos aplicar el cambio. Recargá la página.';\n// Codex #901 (12-15) — «Disponibilidad» and a category's first product, said BEFORE the server would refuse (editor.js promotionHold);\n// and a pending rename, which travels alone (R3b)\nconst AVAIL_HOLD = {\n  rename: 'Primero publicá el cambio de nombre. Después vas a poder cambiar la disponibilidad.',\n  availability: 'Esta categoría se publica con su primer producto. Después vas a poder cambiar su disponibilidad.',\n  product: 'Cambiaste la disponibilidad de esta categoría. Publicá ese cambio primero y después le agregás productos.',\n  undo: 'Cambiaste la disponibilidad de su categoría. Publicá ese cambio primero y después deshacés.',\n};\nconst availHeldBy = (catId) => (renamesPending() ? 'rename' : (state.draft && promotionHold(state.draft, catId) === 'availability' ? 'availability' : null));\nfunction availKey(e) {\n  if (!availPick) return;\n  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); availClose(true); return; }\n  if (e.key !== 'Tab') return;\n  const f = [...$('xavail').querySelectorAll('button')].filter((x) => !x.disabled); const i = f.indexOf(document.activeElement);\n  if (i === -1 || (e.shiftKey && i === 0) || (!e.shiftKey && i === f.length - 1)) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }\n}\nfunction availScrim(e) { if (e.target === $('xavail')) availClose(true); }\nfunction availOpen(cat, from) {\n  const a = categoryAvailability(state.draft, cat.id);\n  const n = (draftSource(state.draft).items || []).filter((r) => r && r.display && r.display.variantOf == null && String(r.display.cat) === String(cat.id)).length;\n  availPick = { cat, from, n, pickup: a.pickup_only === true, weekend: a.weekend_only === true, line: null };\n  $('xavail').classList.add('show'); sheetOpened('xavail', () => availClose(false));\n  document.addEventListener('keydown', availKey, true); $('xavail').addEventListener('click', availScrim);\n  availPaint('av:pickup');\n}\nfunction availClose(refocus) {\n  sheetClosed('xavail');\n  const p = availPick; availPick = null;\n  $('xavail').classList.remove('show'); $('xavail').querySelector('.modal').replaceChildren();\n  document.removeEventListener('keydown', availKey, true); $('xavail').removeEventListener('click', availScrim);\n  if (refocus && p && p.from && p.from.isConnected) p.from.focus();\n}\nfunction availPaint(focusK) {\n  const p = availPick;\n  if (!p) return;\n  const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };\n  const name = categoryName(String(p.cat.id));\n  const modal = $('xavail').querySelector('.modal');\n  const mh = mk('div', 'mh'); const t = mk('div', 'mt', `Disponibilidad de ${name}`); t.id = 'xav-t';\n  mh.append(t, mk('div', 'ms', `Categoría \\u00b7 ${nProd(p.n)}`));\n  const mb = mk('div', 'mb mk-form');\n  const row = (field, label, hint, k) => {\n    const box = mk('div', 'availbox'); const l = mk('div', 'albl'); l.append(mk('b', null, label), mk('span', null, hint));\n    const on = p[field] === true;\n    const avTog = document.createElement('button'); avTog.type = 'button'; avTog.className = 'tog'; if (!on) avTog.classList.add('off'); avTog.dataset.k = k;\n    avTog.setAttribute('role', 'switch'); avTog.setAttribute('aria-checked', String(on)); avTog.setAttribute('aria-label', label);\n    avTog.append(document.createElement('i'));\n    avTog.addEventListener('click', bound(() => { p[field] = !p[field]; p.line = null; availPaint(k); }));\n    box.append(l, avTog); mb.append(box);\n  };\n  row('pickup', 'Solo para recoger', 'No se ofrece a domicilio.', 'av:pickup');\n  row('weekend', 'Solo fines de semana', 'Se vende viernes, sábado y domingo.', 'av:weekend');\n  mb.append(mk('p', 'mk-avreach', p.n === 1 ? `Aplica a 1 producto de ${name}, y a los que agregues después.` : `Aplica a los ${p.n} productos de ${name}, y a los que agregues después.`));\n  if (p.line) { const l = mk('div', 'ferr mk-ferr', p.line); l.setAttribute('role', 'alert'); mb.append(l); }\n  const mf = mk('div', 'mf');\n  const avCancel = document.createElement('button'); avCancel.className = 'btn ghost'; avCancel.type = 'button'; avCancel.textContent = 'Cancelar'; avCancel.dataset.k = 'av:cancel';\n  avCancel.addEventListener('click', bound(() => availClose(true)));\n  const avSave = document.createElement('button'); avSave.className = 'btn accent'; avSave.type = 'button'; avSave.textContent = 'Guardar'; avSave.dataset.k = 'av:save';\n  avSave.addEventListener('click', bound(availSave));\n  mf.append(avCancel, avSave);\n  modal.replaceChildren(mh, mb, mf);\n  const f = focusK && modal.querySelector(`[data-k=\"${focusK}\"]`); if (f) f.focus();\n}\nfunction availSave() {\n  const p = availPick;\n  if (!p) return;\n  const r = setCategoryAvailability(state.draft, p.cat.id, { pickup_only: p.pickup, weekend_only: p.weekend }, S4ON());\n  if (!r.ok) { p.line = r.code === 'promotion_unsaved' ? AVAIL_HOLD.availability : AVAIL_LINE; availPaint('av:save'); return; }\n  availClose(false);\n  repaintFromDraft();\n  const m = $('detail').querySelector('.dhead button.mk-hmore'); if (m) m.focus();\n",
   ""
  ],
  [
   "      const first = state.groups[0]; const left = stagedNow()[0];\n      state.selectedCat = first ? first.category.id : (left ? String(left.id) : null);\n",
   "      const first = state.groups[0];\n      state.selectedCat = first ? first.category.id : null;\n"
  ],
  [
   "    s4: detailS4(staged, rename),\n    // B12b frame 1: a first menu with no category yet — its button opens the rail's own new-category box\n    firstMenu: (() => { const r = state.firstMenuRead && !state.groups.length && !stagedNow().length ? railS4() : null; return r ? { onCreate: r.onOpen } : null; })(),\n",
   "    s4: detailS4(staged),\n"
  ],
  [
   "    pendingOf: (it) => (pend.has(rowId(it)) ? { onUndo: bound(() => undoRemoval(rowId(it))), photo: pend.get(rowId(it)).photo || null, error: undoRefused === rowId(it) ? (undoRefusedWhy || UNDO_REFUSED) : null } : null),   // «Quitar del menú» (R3): + the snapshot's photo (Codex HIGH r1 P3)\n",
   "    pendingOf: (it) => (pend.has(rowId(it)) ? { onUndo: bound(() => undoRemoval(rowId(it))), photo: pend.get(rowId(it)).photo || null, error: undoRefused === rowId(it) ? UNDO_REFUSED : null } : null),   // «Quitar del menú» (R3): + the snapshot's photo (Codex HIGH r1 P3)\n"
  ],
  [
   "let undoRefusedWhy = null;   // Codex #902: the hold's own sentence when «Deshacer» would promote a category whose setting is unsaved\n",
   ""
  ],
  [
   "  if (!r.ok) { undoRefused = key; undoRefusedWhy = r.code === 'staged_flags_unsaved' ? AVAIL_HOLD.undo : null; paint(); return; }   // nothing restored; the row says so\n",
   "  if (!r.ok) { undoRefused = key; paint(); return; }   // nothing restored; the row says so\n"
  ],
  [
   "  sec.addEventListener('change', bound(() => { if (state.sections === true && promotionHold(state.draft, sec.value) === 'product') { state.drawerError = { target: id, field: 'cat', message: AVAIL_HOLD.product }; renderDrawer(); return; }   // Codex #901\n    setAddition(state.draft, id, 'cat', sec.value, { sections: state.sections === true }); state.selectedCat = sec.value; after(); renderDrawer(); holdDrawerForRename(); }));\n",
   "  sec.addEventListener('change', bound(() => { setAddition(state.draft, id, 'cat', sec.value, { sections: state.sections === true }); state.selectedCat = sec.value; after(); renderDrawer(); holdDrawerForRename(); }));\n"
  ]
 ],
 "editor.js": [
  [
   "  // Codex #902: the promotion below runs OUTSIDE sectionOp (no scratch copy), so its hold is read here, before the first write\n  if (backTo && promotionHold(draft, backTo.id) === 'product') return { ok: false, code: 'staged_flags_unsaved' };\n",
   ""
  ],
  [
   "// ── B12b — the FIRST publication's block (5f PLAN-5f-B12b-server-r3 §2.2; mockup frame 2): a never-published catalog's read says\n// first_publication:true, can_publish:false, publish_blocked:<code>. While the DRAFT holds no product «Revisar y publicar» stays disabled,\n// its title the code's approved line (an unknown code still blocks and invents no reason); a product in the draft lifts it — the\n// server re-judges at publication (409 publish_blocked). A published menu, or a read without the field: never blocked here.\nexport const PUBLISH_BLOCKED_COPY = Object.freeze({ no_products: 'Agregá al menos un producto para publicar' });\nexport function firstMenuBlock(read, source) {\n  if (!read || read.first_publication !== true) return { blocked: false, title: '' };\n  const hasProduct = !!(source && Array.isArray(source.items) && source.items.some((r) => r && r.display && r.display.variantOf == null));\n  if (hasProduct) return { blocked: false, title: '' };\n  const code = typeof read.publish_blocked === 'string' ? read.publish_blocked : 'no_products';\n  return { blocked: true, title: Object.prototype.hasOwnProperty.call(PUBLISH_BLOCKED_COPY, code) ? PUBLISH_BLOCKED_COPY[code] : '' };\n}\n// ── B12b — a category's availability (PLAN-portal-B12b r0 + 5f PLAN-5f-B12b-server-r3 §2.1; mockup frames 4b/5/6) ─────────────────────\n// LIVE (declared) category: membership of its id in structure.pickup_only_cats / weekend_only_cats — a list is ABSENT or NON-EMPTY,\n// never [] (the first entry makes the key appear, the last removal deletes it); appended, the stored order kept. STAGED category: the\n// flag on its staged entry, present ONLY when true; a staged id never enters a list (the promoting save writes it, promoteStaged).\n// weekend_policy is server-owned and never touched. All or nothing, sections ON only (sectionOp).\nconst AVAIL_FLAGS = [['pickup_only', 'pickup_only_cats'], ['weekend_only', 'weekend_only_cats']];\nconst listOf = (st, list) => (st && st.structure && Array.isArray(st.structure[list]) ? st.structure[list].map(String) : []);\nfunction setListed(st, list, id, on) {\n  const cur = Array.isArray(st.structure[list]) ? st.structure[list] : [];\n  const has = cur.map(String).includes(id);\n  if (on && !has) st.structure[list] = [...cur, id];\n  if (!on && has) { const next = cur.filter((x) => String(x) !== id); if (next.length) st.structure[list] = next; else delete st.structure[list]; }\n}\n// Codex #901 (12-15) — THE SERVER'S PROMOTION RULE (edit-preflight, r3 §2.1): when a STORED staged category is promoted, each list holds its\n// id exactly when the STORED entry carried the flag. So a stored empty category's first product and a change of its «Disponibilidad» can\n// never travel in one save; whichever comes second is refused here (never a 400 at «Revisar y publicar»):\n//   'availability' — it took its first product in this draft: its setting is the stored one until that is published;\n//   'product'      — its setting changed in this draft while still empty: a first product waits for that change to be saved;\n//   null           — nothing held (a category created in this draft is free: the server checks stored staged entries only).\nconst storedStaged = (draft, id) => stagedOf(draft && draft.orig).find((c) => c && String(c.id) === String(id)) || null;\nconst flagsDiffer = (a, b) => AVAIL_FLAGS.some(([flag]) => (a[flag] === true) !== (b[flag] === true));\nexport function promotionHold(draft, id) {\n  if (!draft || !draft.state) return null;\n  const stored = storedStaged(draft, id);\n  if (!stored) return null;\n  if (catsOf(draft.state).some((c) => c && String(c.id) === String(id))) return 'availability';\n  const now = stagedOf(draft.state).find((c) => c && String(c.id) === String(id));\n  return now && flagsDiffer(now, stored) ? 'product' : null;\n}\nexport function categoryAvailability(draft, id) {\n  const st = draftSource(draft); const k = String(id);\n  const staged = stagedOf(st).find((c) => c && String(c.id) === k);\n  const out = {};\n  for (const [flag, list] of AVAIL_FLAGS) out[flag] = staged ? staged[flag] === true : listOf(st, list).includes(k);\n  return out;\n}\nexport function setCategoryAvailability(draft, id, flags = {}, opts = {}) {\n  return sectionOp(draft, opts, (st) => {\n    const k = String(id);\n    const staged = stagedOf(st).find((c) => c && String(c.id) === k);\n    if (!staged && !catsOf(st).some((c) => c && String(c.id) === k)) throw sectionRefusal('category_unknown');\n    const stored = staged ? null : storedStaged(draft, k);   // promoted in this draft from a stored staged entry: only the stored setting is accepted\n    if (stored) { const want = {}; for (const [flag, list] of AVAIL_FLAGS) want[flag] = typeof flags[flag] === 'boolean' ? flags[flag] : listOf(st, list).includes(k); if (flagsDiffer(want, stored)) throw sectionRefusal('promotion_unsaved'); }\n    for (const [flag, list] of AVAIL_FLAGS) {\n      if (typeof flags[flag] !== 'boolean') continue;\n      if (staged) { if (flags[flag]) staged[flag] = true; else delete staged[flag]; } else setListed(st, list, k, flags[flag]);\n    }\n  });\n}\n",
   ""
  ],
  [
   "  if (fromStored && flagsDiffer(staged, storedStaged(draft, staged.id))) throw sectionRefusal('staged_flags_unsaved');   // Codex #901: the server writes the STORED intent\n",
   ""
  ],
  [
   "  for (const [flag, list] of AVAIL_FLAGS) if (staged[flag] === true) setListed(st, list, String(staged.id), true);   // B12b §2.1: the promoting save writes the intent\n",
   ""
  ],
  [
   "  const entry = stored ? { id: stored.id, name: c.name, after: stored.after } : { id: c.id, name: c.name, after: declaredBefore.length ? declaredBefore[declaredBefore.length - 1] : null };\n  for (const [flag, list] of AVAIL_FLAGS) if (listOf(st, list).includes(String(cat))) { entry[flag] = true; setListed(st, list, String(cat), false); }   // B12b: back to staged intent\n  // Codex #901: an extras group attached to it while it was declared leaves with the declaration — a staged category carries no\n  // attachment (the server refuses category_allow on an undeclared id); the group itself stays, unattached\n  const ex = st.structure.exposure;\n  if (ex && ex.category_allow && Object.prototype.hasOwnProperty.call(ex.category_allow, String(cat))) {\n    delete ex.category_allow[String(cat)];   // the map itself stays (the server requires it once exposure exists)\n  }\n",
   "  const entry = stored ? { ...clone(stored), name: c.name } : { id: c.id, name: c.name, after: declaredBefore.length ? declaredBefore[declaredBefore.length - 1] : null };\n"
  ],
  [
   "  // B12b (mockup frame 5, «1 cambio sin publicar · 1 categoría»): a category whose «Disponibilidad» differs from what was loaded is ONE\n  // category change — unless it is already counted above (a new / staged / renamed-staged one says it once)\n  const availOf = (st, id) => { const s = stagedOf(st).find((c) => c && String(c.id) === id); return AVAIL_FLAGS.map(([flag, list]) => (s ? s[flag] === true : listOf(st, list).includes(id))).join(); };\n  for (const id of [...ib, ...sb.map((c) => String(c.id))]) {\n    if (out.some((x) => x.kind === 'category' && x.id === id)) continue;\n    if (availOf(draft.orig, id) !== availOf(draft.state, id)) out.push({ kind: 'category', id, change: 'availability' });\n  }\n",
   ""
  ]
 ],
 "extras-logic.js": [
  [
   "import { draftSource, attachRefusal } from './editor.js';\n",
   "import { draftSource, attachRefusal, sectionIsNew } from './editor.js';\n"
  ],
  [
   "// `opts` (STRUCTURE S4-F, the sections switch): { sections, newLabel(name) } — a STAGED section (no product yet) cannot take a group (the\n// server: section_not_attachable_yet): listed disabled with the caller's reason, never selectable. B12b (5f r3): a section DECLARED in this\n// draft (promoted with its first product) is a live category like any other, judged by the writer's own attachRefusal\n",
   "// `opts` (STRUCTURE S4-F, the sections switch): { sections, newLabel(name) } — a NEW section (staged, or declared in this draft) cannot take\n// a group yet (the server: section_not_attachable_yet): listed disabled with the caller's reason, never selectable\n"
  ],
  [
   "      : `${c.name || String(c.id)} · ${refused.code === 'exposure_option_override' ? 'un producto tiene opciones con reglas propias' : 'sin productos'}`;\n",
   "      : `${c.name || String(c.id)} · ${refused.code === 'exposure_option_override' ? 'un producto tiene opciones con reglas propias' : 'sin productos'}`;\n    if (opts && opts.sections === true && typeof opts.newLabel === 'function' && sectionIsNew(draft, String(c.id))) return { cat: String(c.id), label: opts.newLabel(c.name || String(c.id)), disabled: true };\n"
  ]
 ],
 "render.js": [
  [
   "// B12b frame 4a — «Más acciones»'s vertical three dots, the same drawing as a row's «Más acciones»\nfunction kebab() {\n  const NS = 'http://www.w3.org/2000/svg';\n  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');\n  for (const cy of [5, 12, 19]) { const c = document.createElementNS(NS, 'circle'); c.setAttribute('cx', '12'); c.setAttribute('cy', String(cy)); c.setAttribute('r', '2'); svg.append(c); }\n  return svg;\n}\n// B12b frame 5 — the category's availability tags (sky pastel, owner 11-12: no amber), shared by the rail and the header\nfunction catTags(labels) {\n  const w = el('div', 'mk-ctags');\n  for (const l of labels) w.append(el('span', 'tag mk-ftag mk-ctag', l));\n  return w;\n}\n",
   ""
  ],
  [
   "    // B12b frame 5: a quiet pastel tag per active availability setting (the caller's labels; none ⇒ nothing drawn)\n    const tg = s4 && typeof s4.tagsOf === 'function' ? s4.tagsOf(id) : [];\n    if (tg.length) t.append(catTags(tg));\n",
   ""
  ],
  [
   "    // B12b frame 1 — a FIRST menu with no category yet: the approved empty state; its one button is the caller's (the rail's own\n    // new-category box). Anything else (read-only, a published menu, an old server): today's line, unchanged.\n    const fm = editable && opts.firstMenu && typeof opts.firstMenu.onCreate === 'function' ? opts.firstMenu : null;\n    if (fm) {\n      const e = el('div', 'empty mk-empty mk-first');\n      e.append(el('b', null, 'Tu menú está vacío'), el('span', null, 'Empezá creando una categoría, por ejemplo Bebidas o Platos fuertes. Después le agregás productos.'));\n      const acts = el('div', 'mk-emptyacts');\n      const go = el('button', 'btn accent'); go.type = 'button';\n      go.append(svgIcon('M12 5v14M5 12h14'), document.createTextNode('Crear la primera categoría'));\n      go.addEventListener('click', () => fm.onCreate(go));\n      acts.append(go); e.append(acts); detailEl.append(e);\n      return;\n    }\n",
   ""
  ],
  [
   "  else if (s4 && typeof s4.more === 'function') {\n    // B12b frames 4a / 5 (sections ON): the title (+ «Nueva»), the availability tags under it, and «Más acciones» — the approved rename\n    // («Cambiar nombre») and «Disponibilidad» live in its menu (the caller's), so no «Cambiar nombre» button beside the title\n    const title = el('div', 'dtitle', group.category.name);\n    const tags = Array.isArray(s4.tags) ? s4.tags : [];\n    if (tags.length) {\n      const nm = el('div', 'mk-dname'); const line = el('div', 'mk-dline'); line.append(title);\n      if (s4.isNew) line.append(el('span', 'tag new mk-htag', 'Nueva'));\n      nm.append(line, catTags(tags)); head.append(nm);\n    } else {\n      head.append(title);\n      if (s4.isNew) head.append(el('span', 'tag new mk-htag', 'Nueva'));\n    }\n    const mb = el('button', 'mk-more mk-hmore'); mb.type = 'button';\n    mb.setAttribute('aria-label', `Más acciones: ${group.category.name}`); mb.setAttribute('aria-haspopup', 'menu'); mb.setAttribute('aria-expanded', 'false');\n    mb.append(kebab());\n    mb.addEventListener('click', () => s4.more(mb));\n    head.append(mb);\n  }\n",
   ""
  ]
 ],
 "review.js": [
  [
   "      if (typeof r.reach === 'string') { row.classList.add('mk-crow'); v.append(el('span', 'mk-reach', r.reach)); }   // B12b frame 6: a category row's reach, its own quiet line\n",
   ""
  ],
  [
   "  // B12b (5f commit 3): a first menu with no product — retrying is refused again, so back to editing; frame 2's approved words\n  publish_blocked: {\n    icon: 'warn',\n    title: 'No se pudo publicar',\n    detail: 'Agregá al menos un producto para publicar.',\n    action: { id: PUBLISH_ACTIONS.BACK, label: 'Volver a editar' },\n  },\n",
   ""
  ],
  [
   "  // B12b (5f PLAN-5f-B12b-server-r3 §2.2, P2-7): two publications collided — 409, retryable, nothing written (was a 500 publish_failed).\n  // A KNOWN answer with today's approved generic words and «Reintentar»; no new copy.\n  publish_in_progress: {\n    icon: 'warn',\n    title: 'No se pudo publicar',\n    detail: 'Algo falló y no pudimos completar el cambio. Tu borrador está guardado. Probá de nuevo; si sigue fallando, recargá la página.',\n    action: { id: PUBLISH_ACTIONS.RETRY, label: 'Reintentar' },\n  },\n",
   ""
  ],
  [
   "    // B12b (5f r3 §2.2 «Response»; mockup frame 3): a FIRST publication of a restaurant that is not serving yet — the server's own field\n    notYetActive: !!(res && res.first_publication === true && res.active === false),\n    // advisor 12-14: 5f omits `active` when it could not be read — a first publication then claims nothing about customers\n    activeUnknown: !!(res && res.first_publication === true && res.active !== true && res.active !== false),\n",
   ""
  ],
  [
   "  if (receipt.notYetActive) r.append(el('p', null, 'Tu menú está publicado. Tus clientes lo van a ver cuando Sherpa active tu restaurante en la app.'));   // B12b frame 3\n  else if (receipt.activeUnknown) r.append(el('p', null, 'Tu menú está publicado.'));\n  else if (receipt.photoNames) r.append(el('p', null, PHOTO.receipt(receipt.photoNames)));\n",
   "  if (receipt.photoNames) r.append(el('p', null, PHOTO.receipt(receipt.photoNames)));\n"
  ]
 ]
};
