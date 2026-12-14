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
   "    const fmb = firstMenuBlock(state.firstMenuRead, state.draft ? draftSource(state.draft) : null);   // B12b frame 2\n    rev.disabled = owned || state.menuLoading === true || !state.draft || !valid || uploader.busy() || state.platformPending === true || copyDirty() || fmb.blocked;\n    rev.title = state.platformPending === true ? PLATFORM_COPY.bar : (copyDirty() ? UNSAVED_HINT : ((state.draft && !valid) ? 'Hay un precio sin valor válido' : (fmb.blocked ? fmb.title : '')));\n",
   "    rev.disabled = owned || state.menuLoading === true || !state.draft || !valid || uploader.busy() || state.platformPending === true || copyDirty();\n    rev.title = state.platformPending === true ? PLATFORM_COPY.bar : (copyDirty() ? UNSAVED_HINT : ((state.draft && !valid) ? 'Hay un precio sin valor válido' : ''));\n"
  ],
  [
   "  // B12b (5f r3 §2.2): a never-published catalog's read — kept only when the server says so; null = today's path (fail closed to it)\n  state.firstMenuRead = data && data.first_publication === true ? { first_publication: true, can_publish: data.can_publish === true, publish_blocked: typeof data.publish_blocked === 'string' ? data.publish_blocked : null } : null;\n",
   ""
  ],
  [
   "    // B12b frame 1: a first menu with no category yet — its button opens the rail's own new-category box\n    firstMenu: (() => { const r = state.firstMenuRead && !state.groups.length && !stagedNow().length ? railS4() : null; return r ? { onCreate: r.onOpen } : null; })(),\n",
   ""
  ]
 ],
 "editor.js": [
  [
   "// ── B12b — the FIRST publication's block (5f PLAN-5f-B12b-server-r3 §2.2; mockup frame 2): a never-published catalog's read says\n// first_publication:true, can_publish:false, publish_blocked:<code>. While the DRAFT holds no product «Revisar y publicar» stays disabled,\n// its title the code's approved line (an unknown code still blocks and invents no reason); a product in the draft lifts it — the\n// server re-judges at publication (409 publish_blocked). A published menu, or a read without the field: never blocked here.\nexport const PUBLISH_BLOCKED_COPY = Object.freeze({ no_products: 'Agregá al menos un producto para publicar' });\nexport function firstMenuBlock(read, source) {\n  if (!read || read.first_publication !== true) return { blocked: false, title: '' };\n  const hasProduct = !!(source && Array.isArray(source.items) && source.items.some((r) => r && r.display && r.display.variantOf == null));\n  if (hasProduct) return { blocked: false, title: '' };\n  const code = typeof read.publish_blocked === 'string' ? read.publish_blocked : 'no_products';\n  return { blocked: true, title: Object.prototype.hasOwnProperty.call(PUBLISH_BLOCKED_COPY, code) ? PUBLISH_BLOCKED_COPY[code] : '' };\n}\n// ── B12b — a category's availability (PLAN-portal-B12b r0 + 5f PLAN-5f-B12b-server-r3 §2.1; mockup frames 4b/5/6) ─────────────────────\n// LIVE (declared) category: membership of its id in structure.pickup_only_cats / weekend_only_cats — a list is ABSENT or NON-EMPTY,\n// never [] (the first entry makes the key appear, the last removal deletes it); appended, the stored order kept. STAGED category: the\n// flag on its staged entry, present ONLY when true; a staged id never enters a list (the promoting save writes it, promoteStaged).\n// weekend_policy is server-owned and never touched. All or nothing, sections ON only (sectionOp).\nconst AVAIL_FLAGS = [['pickup_only', 'pickup_only_cats'], ['weekend_only', 'weekend_only_cats']];\nconst listOf = (st, list) => (st && st.structure && Array.isArray(st.structure[list]) ? st.structure[list].map(String) : []);\nfunction setListed(st, list, id, on) {\n  const cur = Array.isArray(st.structure[list]) ? st.structure[list] : [];\n  const has = cur.map(String).includes(id);\n  if (on && !has) st.structure[list] = [...cur, id];\n  if (!on && has) { const next = cur.filter((x) => String(x) !== id); if (next.length) st.structure[list] = next; else delete st.structure[list]; }\n}\nexport function categoryAvailability(draft, id) {\n  const st = draftSource(draft); const k = String(id);\n  const staged = stagedOf(st).find((c) => c && String(c.id) === k);\n  const out = {};\n  for (const [flag, list] of AVAIL_FLAGS) out[flag] = staged ? staged[flag] === true : listOf(st, list).includes(k);\n  return out;\n}\nexport function setCategoryAvailability(draft, id, flags = {}, opts = {}) {\n  return sectionOp(draft, opts, (st) => {\n    const k = String(id);\n    const staged = stagedOf(st).find((c) => c && String(c.id) === k);\n    if (!staged && !catsOf(st).some((c) => c && String(c.id) === k)) throw sectionRefusal('category_unknown');\n    for (const [flag, list] of AVAIL_FLAGS) {\n      if (typeof flags[flag] !== 'boolean') continue;\n      if (staged) { if (flags[flag]) staged[flag] = true; else delete staged[flag]; } else setListed(st, list, k, flags[flag]);\n    }\n  });\n}\n",
   ""
  ],
  [
   "  for (const [flag, list] of AVAIL_FLAGS) if (staged[flag] === true) setListed(st, list, String(staged.id), true);   // B12b §2.1: the promoting save writes the intent\n",
   ""
  ],
  [
   "  const entry = stored ? { id: stored.id, name: c.name, after: stored.after } : { id: c.id, name: c.name, after: declaredBefore.length ? declaredBefore[declaredBefore.length - 1] : null };\n  for (const [flag, list] of AVAIL_FLAGS) if (listOf(st, list).includes(String(cat))) { entry[flag] = true; setListed(st, list, String(cat), false); }   // B12b: back to staged intent\n",
   "  const entry = stored ? { ...clone(stored), name: c.name } : { id: c.id, name: c.name, after: declaredBefore.length ? declaredBefore[declaredBefore.length - 1] : null };\n"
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
   "    // B12b frame 1 — a FIRST menu with no category yet: the approved empty state; its one button is the caller's (the rail's own\n    // new-category box). Anything else (read-only, a published menu, an old server): today's line, unchanged.\n    const fm = editable && opts.firstMenu && typeof opts.firstMenu.onCreate === 'function' ? opts.firstMenu : null;\n    if (fm) {\n      const e = el('div', 'empty mk-empty mk-first');\n      e.append(el('b', null, 'Tu menú está vacío'), el('span', null, 'Empezá creando una categoría, por ejemplo Bebidas o Platos fuertes. Después le agregás productos.'));\n      const acts = el('div', 'mk-emptyacts');\n      const go = el('button', 'btn accent'); go.type = 'button';\n      go.append(svgIcon('M12 5v14M5 12h14'), document.createTextNode('Crear la primera categoría'));\n      go.addEventListener('click', () => fm.onCreate(go));\n      acts.append(go); e.append(acts); detailEl.append(e);\n      return;\n    }\n",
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
