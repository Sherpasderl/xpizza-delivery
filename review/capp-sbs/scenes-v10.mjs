// ═══ V-10 — edit / delete a saved address (MOCKUP-capp-address-edit, owner-APPROVED 11-27; feat/capp-v10-addr + Codex #481 fixes) ═══
// Rule 15: every frame here is NEW (never checked) — 1, 2, 4a, 4b, 5, 6, 7, 8a, 8b, 9 and B3's inline error (B3 is not drawn as its own
// frame: «the shell's existing field-error idiom», so it is measured against frame 2 with the error as the recorded content diff).
// NOT shot (already checked screens, rule 15): frame 3 = the existing pin editor (only its entry is new — the s7a2 cells V10-PIN /
// V10-PIN-BACK); 8c = Inicio's existing device-location fallback («Nothing new on Inicio», the mockup's own words).
// FIXTURES: the member's book and every write answer are fixtures/addr/addr.json — 3a's REAL getMyProfile / editMyAddress /
// deleteMyAddress at 0d09c0357 over the frozen form's real writer (gen-addr.mjs). Never hand-built. getMyProfile answers in ORDER
// (the boot read, then the owned re-read after a non-200); the write answers are the scenario's recorded ones.
// MOCK: the mockup's own frame of THIS theme (#fN .pair: Light, Dark), the device normalised to 390 × 844 (as offFrame).
// DESK (1280): no mockup frame exists — the probe + 16b only (as DIR3's desk rows).
// Run from a tree that carries BOTH this harness and fixtures/addr with the V-10 scenarios (the local V-10 ⊕ harness union).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEMBER_SEED } from './fixtures.mjs';
import { homeReady, GEO } from './scenes-s2.mjs';
import { tab } from './scenes.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';
import { addrFx, bookReady } from './scenes-owed.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
const ADDR = () => { const f = path.join(ROOT, 'customer-app/fixtures/addr/addr.json'); if (!fs.existsSync(f)) throw new Error('v10: fixtures/addr is not on this tip');
  const X = JSON.parse(fs.readFileSync(f, 'utf8')); if (!X.scenarios.v10_edit_retry_label) throw new Error('v10: fixtures/addr has no V-10 / Codex #481 scenarios (run on the V-10 ⊕ harness union)'); return X; };
const MK = 'MOCKUP-capp-address-edit.html';
const ERR_B3 = 'Escribí una referencia de al menos 3 letras.';

// the world per frame: `reads` = getMyProfile in order (the last repeats), `edit` / `del` = the write's recorded answer, `delay` = held
const WORLD = {
  list: { reads: ['profile_default_casa'] },
  hold: { reads: ['profile_default_casa'], edit: 'v10_edit_trabajo', delay: 9000 },
  saved: { reads: ['profile_default_casa'], edit: 'v10_edit_trabajo' },
  fail: { reads: ['profile_default_casa'], edit: 'v10_edit_bad' },   // 3a's real 400 (a non-stale refusal) ⇒ the re-read, then frame 5's calm line
  stale: { reads: ['v10_profile_edited_trabajo', 'v10_profile_edited_casa'], edit: 'v10_edit_stale' },   // the device saw rev 0; another device moved Casa's pin (rev 1)
  del: { reads: ['profile_default_casa'], del: 'v10_del_trabajo' },
  delcasa: { reads: ['profile_default_casa'], del: 'v10_del_casa' },
  dellast: { reads: ['v10_profile_no_trabajo'], del: 'v10_del_last' },
};
const v10Fx = (mode) => () => { const A = ADDR().scenarios, W = WORLD[mode], inner = addrFx(); let rn = 0;
  for (const k of [...W.reads, W.edit, W.del].filter(Boolean)) if (!A[k]) throw new Error(`v10: no scenario ${k}`);
  return { ...inner, extra: (req, u) => {
    if (u.host.endsWith('cloudfunctions.net') && req.method === 'GET' && u.pathname.endsWith('/getMyProfile')) { const s = A[W.reads[Math.min(rn++, W.reads.length - 1)]]; return json(s.body, s.status); }
    if (u.host.endsWith('cloudfunctions.net') && req.method === 'POST' && u.pathname.endsWith('/editMyAddress')) { if (!W.edit) return null; const s = A[W.edit]; return { ...json(s.body, s.status), ...(W.delay ? { delay: W.delay } : {}) }; }
    if (u.host.endsWith('cloudfunctions.net') && req.method === 'POST' && u.pathname.endsWith('/deleteMyAddress')) { if (!W.del) return null; const s = A[W.del]; return json(s.body, s.status); }
    return inner.extra(req, u); } }; };   // an unexpected write answers null ⇒ unmapped ⇒ the run fails (never a silent pass)

const ids = () => ADDR().ids;
const vclick = (sel) => ({ run: `(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length); if (!b) throw new Error('no visible ' + ${JSON.stringify(sel)}); b.click(); })()` });
const typeIn = (sel, v) => ({ run: `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('no ${sel}'); el.focus(); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.blur(); })()` });
const toDir = [homeReady, bookReady, ...tab('account'), { until: 'document.querySelector("[data-act=addresses]")', ms: 8000 }, vclick('[data-act="addresses"]'),
  { until: 'document.querySelector(".addrlist [data-act=addr-edit]")', ms: 8000 }, { wait: 400 }];
// the ids are the fixture's (resolved at load — a scene never guesses them)
const editOf = (which) => { const I = (() => { try { return ids(); } catch (_) { return { casa: null, trabajo: null }; } })(); const id = which === 'casa' ? I.casa : I.trabajo;
  return [...toDir, vclick(`.addrlist [data-act="addr-edit"][data-id="${id}"]`), { until: 'document.querySelector(".edaddr")', ms: 8000 }, { wait: 400 }]; };
const save = [vclick('[data-act="aedit-save"]')];

// the probe: the step / list / sheet as drawn — every line the verdicts read, the pencils' hit size, the toast, 16b over the root
const PROBE = (root) => `(() => { const R = document.querySelector(${JSON.stringify(root)}); if (!R) throw new Error('no ${root}'); const q = (s) => document.querySelector(s), t = (s) => { const e = q(s); return e ? e.textContent.trim() : null; };
  const ref = q('#aedit-ref'), fld = ref && ref.closest('.fld'), pill = q('[data-act="aedit-save"]');
  return { h1: t('.flow .topbar h1'), label: q('#aedit-label') && q('#aedit-label').value, ref: ref && ref.value, refBad: !!(fld && fld.classList.contains('bad')), refErr: fld && fld.querySelector('.err') ? fld.querySelector('.err').textContent.trim() : null,
    refBorder: ref ? getComputedStyle(ref).borderColor : null,
    pill: pill && [pill.textContent.trim(), pill.disabled, pill.getAttribute('aria-busy')], back: q('[data-act="aedit-back"]') && q('[data-act="aedit-back"]').disabled, delRow: q('[data-act="aedit-del"]') && q('[data-act="aedit-del"]').getAttribute('aria-disabled'),
    sand: t('.edaddr .sandline'), err: t('.edaddr > .err span'), where: t('.edaddr .where'),
    rows: [...document.querySelectorAll('.addrlist .addrrow')].map((r) => (r.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80)),
    pens: [...document.querySelectorAll('.addrlist [data-act="addr-edit"]')].filter((b) => b.getClientRects().length).map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height), b.getAttribute('aria-label')]; }),
    empty: t('.addrlist .empty b') || t('.empty.book b'), sheet: t('#layer .errsheet h2'), sheetP: t('#layer .errsheet p'), sheetSand: t('#layer .errsheet .sandline'), sheetBtns: [...document.querySelectorAll('#layer .errsheet button')].map((b) => b.textContent.trim()),
    toast: q('#toast.on') ? t('#toast') : null, fit: ${FIT(root)} }; })()`;
const need = (c, m) => { if (!c) throw new Error('v10: ' + m); };
const V = {
  f1: (p) => { need(p.rows.length === 2, `frame 1: ${p.rows.length} rows (want Casa + Trabajo)`); need(p.pens.length === 2 && p.pens.every((x) => x[0] >= 44 && x[1] >= 44), `frame 1: the pencils ${JSON.stringify(p.pens)} (want 2, ≥ 44 px)`); },
  f2: (p) => { need(p.h1 === 'Editar dirección', `frame 2: h1 «${p.h1}»`); need(p.pill && p.pill[0] === 'Guardar' && p.pill[1] === true, `frame 2: «Guardar» ${JSON.stringify(p.pill)} (want disabled until a change)`); need(!p.refBad && !p.refErr, 'frame 2: a valid stored reference is marked'); },
  f4a: (p) => { need(p.pill && p.pill[0] === 'Guardando…' && p.pill[1] && p.pill[2] === 'true', `4a: the pill ${JSON.stringify(p.pill)}`); need(p.back === true && p.delRow === 'true', `4a: back ${p.back} / delete row ${p.delRow} (want inert)`); },
  f4b: (p) => { need(p.toast === 'Dirección guardada.', `4b: the toast «${p.toast}»`); need(p.rows.some((r) => r.startsWith('Oficina')), `4b: the list ${JSON.stringify(p.rows)} (want «Oficina»)`); },   /* a row's text runs label + address together */
  f5: (p) => { need(String(p.err).replace(/\u00a0/g, ' ') === 'No pudimos guardar los cambios. Probá de nuevo.', `5: the line «${p.err}»`);   /* the app glues its last two words (noOrphan, U+00A0) */ need(p.pill && p.pill[0] === 'Guardar' && p.pill[1] === false, `5: «Guardar» ${JSON.stringify(p.pill)} (want live)`); },
  f6: (p) => { need(/^Esta dirección cambió en otro dispositivo\./.test(p.sand || ''), `6: the sand line «${p.sand}»`); need(p.label === 'Trabajo', `6: the typed label «${p.label}» (want kept)`); },
  f7: (p) => { need(p.sheet === '¿Eliminar esta dirección?', `7: the sheet «${p.sheet}»`); need(!p.sheetSand, '7: an in-use caution for Trabajo'); need(p.sheetBtns.join('|') === 'Eliminar dirección|Cancelar', `7: buttons ${JSON.stringify(p.sheetBtns)}`); },
  f8a: (p) => { need(p.sheet === '¿Eliminar esta dirección?' && !!p.sheetSand, `8a: the in-use caution (sheet «${p.sheet}», sand «${p.sheetSand}»)`); },
  f8b: (p) => { need(p.toast === 'Dirección eliminada.', `8b: the toast «${p.toast}»`); need(p.rows.length === 1 && !p.rows.some((r) => /en uso/.test(r)), `8b: the list ${JSON.stringify(p.rows)} (want Trabajo, nothing «en uso»)`); },
  f9: (p) => { need(p.rows.length === 0 && !!p.empty, `9: rows ${p.rows.length}, empty block «${p.empty}»`); },
  b3: (p) => { need(p.refBad && p.refErr === ERR_B3, `B3: .bad ${p.refBad}, the line «${p.refErr}»`); need(p.pill && p.pill[1] === true, 'B3: «Guardar» must wait with a short reference'); need(p.refBorder && p.refBorder !== 'rgba(0, 0, 0, 0)', 'B3: the field border'); },
};
const verify = (k) => (row) => { V[k](row.probe); fit16b(row); };
const mock = (frameId, note) => (theme) => ({ file: MK, label: `MOCKUP-capp-address-edit · frame ${frameId.slice(1)} · ${theme}${note ? ' · ' + note : ''}`, vw: 1500, vh: 1100,
  clip: `(() => { const fr = document.querySelectorAll('#${frameId} .pair .mk')[${JSON.stringify(theme)} === 'dark' ? 1 : 0]; if (!fr) throw new Error('no frame ${frameId}');
  const d = fr.querySelector('.device'), f = fr.querySelector('.device .frame'); d.style.padding = '0'; d.style.borderRadius = '0'; d.style.boxShadow = 'none'; d.style.width = '390px'; d.style.height = '844px'; f.style.borderRadius = '0'; f.scrollIntoView();
  const r = f.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
// desktop (owner-approved 11-29, option (b), MOCKUP-capp-address-edit-desk): frame 2 at 1280 vs the mockup's (b) frame of THIS theme (its 1280
// stage unscaled, cut to the scene's 800); the other desk rows stay probe + 16b
const deskMock = (theme) => ({ file: 'MOCKUP-capp-address-edit-desk.html', label: `MOCKUP-capp-address-edit-desk · (b) · ${theme}`, vw: 1500, vh: 1100,
  clip: `(() => { const fr = document.querySelectorAll('#fb .pair .mk')[${JSON.stringify(theme)} === 'dark' ? 1 : 0]; if (!fr) throw new Error('no frame fb');
  const d = fr.querySelector('.desk'), f = d.querySelector('.frame'); f.style.transform = 'none'; f.style.height = '800px'; d.style.height = '800px'; d.style.width = '1280px'; d.style.borderRadius = '0'; d.style.boxShadow = 'none';
  const r = f.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const sc = (name, w, mode, steps, root, k, mk, note) => ({ name, width: w, height: w === 390 ? 844 : 800, seed: MEMBER_SEED(), geo: GEO, fixtures: v10Fx(mode), steps, probe: PROBE(root), verify: verify(k),
  themes: ['light', 'dark'], mock: w === 390 ? mk : k === 'f2' && !note ? deskMock : null, note: note || (w === 390 ? '' : k === 'f2' ? 'desk (b): vs the approved desktop frame' : 'desk: no mockup frame — the probe + 16b') });
const toast = (txt) => [{ until: `document.querySelector('#toast.on') && document.querySelector('#toast').textContent.trim() === ${JSON.stringify(txt)}`, ms: 10000 }, { wait: 200 }];
const steps = {
  f1: () => toDir,
  f2: () => editOf('trabajo'),
  f4a: () => [...editOf('trabajo'), typeIn('#aedit-label', 'Oficina'), typeIn('#aedit-ref', 'Torre 2, piso 6'), ...save, { until: 'document.querySelector("[data-act=aedit-save][aria-busy=true]")', ms: 5000 }, { wait: 400 }],
  f4b: () => [...editOf('trabajo'), typeIn('#aedit-label', 'Oficina'), typeIn('#aedit-ref', 'Torre 2, piso 6'), ...save, ...toast('Dirección guardada.')],
  f5: () => [...editOf('trabajo'), typeIn('#aedit-ref', 'Torre 2, piso 7'), ...save, { until: 'document.querySelector(".edaddr > .err")', ms: 15000 }, { wait: 400 }],
  f6: () => [...editOf('trabajo'), typeIn('#aedit-label', 'Trabajo'), ...save, { until: 'document.querySelector(".edaddr .sandline")', ms: 15000 }, { wait: 400 }],
  f7: () => [...editOf('trabajo'), vclick('[data-act="aedit-del"]'), { until: 'document.querySelector("#layer .errsheet h2")', ms: 5000 }, { wait: 500 }],
  f8a: () => [...editOf('casa'), vclick('[data-act="aedit-del"]'), { until: 'document.querySelector("#layer .errsheet h2")', ms: 5000 }, { wait: 500 }],
  f8b: () => [...editOf('casa'), vclick('[data-act="aedit-del"]'), { until: 'document.querySelector("#layer [data-act=adel-confirm]")', ms: 5000 }, vclick('#layer [data-act="adel-confirm"]'), ...toast('Dirección eliminada.')],
  f9: () => [...editOf('casa'), vclick('[data-act="aedit-del"]'), { until: 'document.querySelector("#layer [data-act=adel-confirm]")', ms: 5000 }, vclick('#layer [data-act="adel-confirm"]'), ...toast('Dirección eliminada.')],
  b3: () => [...editOf('trabajo'), typeIn('#aedit-ref', 'ab'), { until: 'document.querySelector(".fld.bad .err")', ms: 3000 }, { wait: 300 }],
};
const ROWS = [
  ['f1', 'list', '#app', 'f1'], ['f2', 'list', '#app', 'f2'], ['f4a', 'hold', '#app', 'f4a'], ['f4b', 'saved', '#app', 'f4b'], ['f5', 'fail', '#app', 'f5'], ['f6', 'stale', '#app', 'f6'],
  ['f7', 'del', '#layer', 'f7'], ['f8a', 'delcasa', '#layer', 'f8a'], ['f8b', 'delcasa', '#app', 'f8b'], ['f9', 'dellast', '#app', 'f9'], ['b3', 'list', '#app', 'f2', 'B3 is not drawn as a frame: the inline error is the recorded content diff'],
];
export const V10_SCENES = [390, 1280].flatMap((w) => ROWS.map(([k, mode, root, fid, note]) => sc(`V10-${k}-${w}`, w, mode, steps[k](), root, k, mock(fid, note), note && w === 390 ? note : undefined)));
