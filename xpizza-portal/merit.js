// «Tu nivel» v2 — its OWN nav entry (Nav B, owner 11-14: «Ventas» → «Calificaciones» → «Tu nivel»), EXACT to the OWNER-APPROVED
// MOCKUP-merit-v2.html (12-07, version 1796664459-990d): F1–F7 the page, F8 the row states, F9 the page error, F10/F10b «Cómo funcionan
// los niveles», F11 «Cómo se calcula».
// Per BRANCH: a pill with the scope's branches the member may read (stats.read), never «Todas». ONE getMerchantLevel per branch per
// session (cached-first, rule 7); the first paint is the final frame (row labels drawn, values fill in place: no reflow).
// The page FORMATS the server's facts (merit-logic.js) — it never computes a level, a target, a status or a benefit.
import { registerView } from './shell.js';
import { token } from './auth.js';
import { fetchMerchantLevel } from './api.js';
import { model, levelsModel, mCopy, MERIT_COPY, CALC_ITEMS, CALC_OFF, rowLabel } from './merit-logic.js';
import { MERIT_LIVE } from './merit-flag.js';   // DARK until app go-live (merit-flag.js)

export { MERIT_LIVE };

export { MERIT_COPY };
const NS = 'http://www.w3.org/2000/svg';
// the mockup's symbols (level marks, the four objectives, flag, chevrons, the calc panel's list icons)
const ICONS = Object.freeze({
  base: ['M3 18.5c3.5-5 6.5-7 9-7s5.5 2 9 7', 'M3 18.5h18'],
  ascenso: ['M3 19l6.5-10 3.5 5 2.5-3.5L21 19z', 'M12 14l1.5 2'],
  cumbre: ['M3 19L12 4.5 21 19z', 'M9.6 8.4l1.4 1.6 1-1.2 1 1.2 1.4-1.6'],
  orders: ['M5 3h14v18l-2.3-1.5L14.3 21 12 19.5 9.7 21l-2.4-1.5L5 21zM9 8h6M9 12h6M9 16h4'],
  rating: ['M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z'],
  accept: ['M13 3L5 14h6l-1 7 9-12h-6z'],
  paused: [{ x: 6, y: 5, width: 4, height: 14, rx: 1 }, { x: 14, y: 5, width: 4, height: 14, rx: 1 }],
  flag: ['M5 21V4h11l-1.5 4L16 12H5'],
  info: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 11v5M12 8h.01'],
  alert: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 8v5M12 16.5h.01'],
  chev: ['M9 6l6 6-6 6'],
  x: ['M6 6l12 12M18 6L6 18'],
  bike: ['M8.5 17h7', 'M14 6h3l2.5 8.5', 'M4 11h7l2 6'],
  help: ['M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01'],
  list: ['M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01'],
  back: ['M15 6l-6 6 6 6'],
  ok: ['M5 12l5 5L20 7'],
  retry: ['M3 12a9 9 0 0 1 15.5-6.3L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.3L3 16M3 21v-5h5'],   // the mockup's I.retry («Reintentar», F7 / F9)
  down: ['M6 9l6 6 6-6'],
});
const NAV_ICON = 'M3 19L12 4.5 21 19z';

const CACHE = new Map();   // rid → { state: 'ok', m, lv } for the session (an error is never cached: «Reintentar» reads again)
const S = { host: null, rid: null, menu: false, gen: 0, err: null, calc: false, page: null, tab: 'ben', doc: null, closeBtn: null };
let BRANCHES = [];   // the shell's scope branches (shell.js renderChrome → `portal:branches`); the view's sel carries no branch list
// Codex #820: ONE read in flight per branch (shared by every caller); a read writes the cache only while it is still the newest for its
// branch (PENDING owns it). A sign-in change drops every outstanding read (PENDING cleared) and clears what the view shows AT ONCE.
const PENDING = new Map();   // rid -> { seq, p }
let SEQ = 0;
document.addEventListener('portal:auth', () => {
  S.gen += 1; PENDING.clear();
  CACHE.clear(); BRANCHES = []; S.rid = null; S.err = null; S.page = null; S.calc = false; S.menu = false;
  render();   // the loading shape, never the previous account's figures
});
document.addEventListener('portal:branches', (e) => {
  const before = S.host ? ridOf() : null;
  const list = e && e.detail && Array.isArray(e.detail.branches) ? e.detail.branches : [];
  BRANCHES = list.filter((b) => b && typeof b.rid === 'string' && typeof b.name === 'string' && Array.isArray(b.caps));
  if (!S.host) return;
  const after = ridOf();
  if (after !== before) { S.page = null; S.err = null; S.menu = false; }
  render(); load(after);
});
document.addEventListener('keydown', (e) => { if (e && e.key === 'Escape' && S.host && S.calc) closeCalc(); });

// the scope's branches this member may read (rule 20: the server re-checks stats.read on every read)
const branches = () => BRANCHES.filter((b) => b.caps.includes('stats.read'));
function ridOf() {
  const list = branches();
  if (S.rid && list.some((b) => b.rid === S.rid)) return S.rid;
  return list.length ? list[0].rid : null;
}
function read(rid) {
  const seq = ++SEQ;
  const p = (async () => {
    let hit = null;
    try {
      const body = await fetchMerchantLevel({ rid, token });
      const m = model(body);
      if (m) hit = { state: 'ok', m, lv: levelsModel(body) };
    } catch (_) { hit = null; }
    const cur = PENDING.get(rid);
    if (!cur || cur.seq !== seq) return { stale: true };   // dropped by a sign-in change, or a newer read owns this branch
    PENDING.delete(rid);
    if (hit) CACHE.set(rid, hit);
    return { hit };
  })();
  const job = { seq, p }; PENDING.set(rid, job);
  return job;
}
async function load(rid, { force = false } = {}) {
  if (!rid || (!force && CACHE.has(rid))) return;
  const gen = ++S.gen;
  const job = !force && PENDING.has(rid) ? PENDING.get(rid) : read(rid);
  const r = await job.p;
  if (r.stale || !S.host || gen !== S.gen) return;
  S.err = r.hit ? null : rid;
  render();
}

// el(tag, 'cls', text): the portal's element shape (portal-wiring resolves a click target through it); a button is never a submit
const el = (tag, cls, text) => { const n = S.doc.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; if (tag === 'button') n.type = 'button'; return n; };
// «Reintentar» EXACT to the mockup (F7 / F9): its retry icon first, then the word — ONE builder for both states
function retryBtn(onClick) { const b = el('button', 'btn'); b.append(icon(ICONS.retry), S.doc.createTextNode(mCopy('retry'))); b.addEventListener('click', onClick); return b; }
function icon(parts) {
  const s = S.doc.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
  for (const p of parts) {
    if (typeof p === 'string') { const e = S.doc.createElementNS(NS, 'path'); e.setAttribute('d', p); s.append(e); continue; }
    const r = S.doc.createElementNS(NS, 'rect');   // the pause icon's two bars (the only non-path shape)
    r.setAttribute('x', String(p.x)); r.setAttribute('y', String(p.y)); r.setAttribute('width', String(p.width)); r.setAttribute('height', String(p.height)); r.setAttribute('rx', String(p.rx));
    s.append(r);
  }
  return s;
}
const withSmall = (cls, main, sub, subCls) => { const n = el('div', cls, main); if (sub) n.append(el('small', subCls || null, sub)); return n; };

function title() { return el('h1', 'mr-title', mCopy('title')); }
function pill(rid, monthLine) {
  const filt = el('div', 'mr-filt'); filt.setAttribute('role', 'group'); filt.setAttribute('aria-label', mCopy('branchAria'));
  const list = branches();
  const cur = list.find((b) => b.rid === rid);
  if (list.length <= 1) filt.append(el('span', 'mr-pill one', cur ? cur.name : ''));
  else {
    const wrap = el('div', 'mr-kebab');
    const btn = el('button', 'mr-pill dd', cur ? cur.name : '');
    btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', S.menu ? 'true' : 'false');
    btn.append(icon(ICONS.down));
    btn.addEventListener('click', () => { S.menu = !S.menu; render(); });
    const menu = el('div', `mr-menu${S.menu ? '' : ' hidden'}`); menu.setAttribute('role', 'listbox');
    for (const b of list) {
      const o = el('button', 'mr-opt', b.name); o.setAttribute('role', 'option'); o.setAttribute('aria-selected', b.rid === rid ? 'true' : 'false');
      if (b.rid === rid) o.append(el('span', 'mr-dot'));
      o.addEventListener('click', () => { S.rid = b.rid; S.menu = false; S.page = null; S.err = null; render(); load(b.rid); });
      menu.append(o);
    }
    wrap.append(btn, menu);
    filt.append(wrap);
  }
  if (monthLine) filt.append(el('span', 'mr-vrl', monthLine));
  return filt;
}

// the hero: the level (or none) on the left; the right figure only when the model has one (F6 without progress, F7: solo)
function hero(m) {
  const right = !m || !!m.hero.label;
  const box = el('div', right ? 'mr-hero' : 'mr-hero mr-solo');
  const id = el('div', 'mr-id');
  const mark = el('span', m && m.hero.level ? 'mr-mark' : 'mr-mark mr-markless');
  mark.append(icon(ICONS[m && m.hero.level ? m.hero.level : 'base']));
  const t = el('div', 'mr-idt');
  t.append(el('div', 'mr-name', m ? m.hero.name : ' '), el('div', 'mr-sub', m ? m.hero.sub : ' '));
  id.append(mark, t);
  box.append(id);
  if (right) {
    const fig = el('div', 'mr-fig');
    fig.append(el('div', 'mr-fl', m ? m.hero.label : ' '), el('div', 'mr-fn', m ? m.hero.figure : ' '), el('div', 'mr-fs', m ? m.hero.line : ' '));
    box.append(fig);
  }
  return box;
}

const ROW_IDS = ['orders', 'rating', 'accept', 'paused'];
function rows(m) {
  const out = [];
  const sect = el('div', 'mr-sect');
  sect.append(el('h2', null, m ? m.objTitle : ' '));
  if (!m || m.objMeta) sect.append(el('span', 'mr-cnt', m ? m.objMeta : ' '));   // reserved while loading (#820-5: its own row at 390 px)
  out.push(sect);
  if (m && m.degraded) {   // F7: the calm note — the level stays; the objectives could not be read
    const calm = el('div', 'mr-calm'); calm.setAttribute('role', 'status');
    const ic = el('span', 'mr-stico'); ic.append(icon(ICONS.info));
    const ct = el('div', 'mr-ct'); ct.append(el('b', null, mCopy('degTitle')), el('span', null, mCopy('degBody')));
    const b = retryBtn(() => { const rid = ridOf(); CACHE.delete(rid); S.err = null; load(rid, { force: true }); });
    calm.append(ic, ct, b);
    out.push(calm);
    return out;
  }
  const head = el('div', 'mr-objh');
  head.append(el('span'), el('span', null, mCopy('hObj')), el('span', null, mCopy('hThis')), el('span', null, m ? m.headMeta : ''), el('span', null, mCopy('hState')));
  out.push(head);
  for (const id of ROW_IDS) {
    const r = m ? m.rows.find((x) => x.id === id) : null;
    const row = el('div', 'mr-obj');
    const ic = el('span', 'mr-ico'); ic.append(icon(ICONS[id]));
    const subCls = id === 'rating' || id === 'accept' ? 'mr-sp' : null;   // the phone's «· » joiner (the mockup's small.sp)
    const ol = r ? withSmall('mr-ol', r.label, r.sub) : withSmall('mr-ol', rowLabel(id), ' ');   // the fixed label while loading (#820-5)
    const ov = r ? withSmall(r.value.none ? 'mr-ov mr-ovnone' : 'mr-ov', r.value.main, r.value.sub, subCls) : withSmall('mr-ov', ' ', ' ');   // main + small, as the loaded value (#820-5)
    const om = el('div', 'mr-om');
    om.append(el('span', 'mr-mob', mCopy('metaMob')));
    if (r) { om.append(el('span', null, r.meta.main)); if (r.meta.sub) om.append(el('small', null, r.meta.sub)); } else om.append(el('span', null, ' '));
    let st = r ? el('span') : el('span', 'mr-st', ' ');   // the state cell's line reserved while loading (#820-5)
    if (r && r.dot) {   // dot + word (the mockup's ::before, as an element: colour sites stay plain classes)
      st = el('span', 'mr-st'); st.append(el('span', `mr-sdot ${r.dot === 'mint' ? 'mr-mint' : 'mr-pend'}`), S.doc.createTextNode(r.state));
    }
    row.append(ic, ol, ov, om, st);
    out.push(row);
  }
  return out;
}

function step(m) {
  if (!m || !m.step) return null;
  const card = el('div', 'mr-step');
  const ic = el('span', 'mr-stico'); ic.append(icon(m.step.kind === 'objective' ? ICONS[m.step.id] : ICONS.flag));
  const t = el('div');
  const p = el('p');
  if (m.step.kind === 'objective') p.append(S.doc.createTextNode(m.step.lead), el('strong', null, m.step.strong), S.doc.createTextNode(m.step.tail));
  else p.textContent = m.step.text;
  t.append(el('b', null, mCopy('stepTitle')), p);
  card.append(ic, t);
  return card;
}

// F9: the page could not load (any non-200 that is not an auth refusal, or a body that is not the documented shape)
function errorBox(rid) {
  const box = el('div', 'mr-empty'); box.setAttribute('role', 'alert');
  const ic = icon(ICONS.alert); ic.classList.add('mr-eic');
  const b = retryBtn(() => { S.err = null; render(); load(rid, { force: true }); });
  box.append(ic, el('b', null, mCopy('errTitle')), el('span', null, mCopy('errBody')), b);
  return box;
}

function more(m, lv) {
  const box = el('div', 'mr-more');
  if (m.levelsLink && lv) {   // the levels page needs the server's per-level block (absent when progress is degraded)
    const l = el('button', 'mr-morerow', mCopy('howLevels')); l.append(icon(ICONS.chev));
    l.addEventListener('click', () => { S.page = 'levels'; S.tab = 'ben'; render(); });
    box.append(l);
  }
  const b = el('button', 'mr-morerow', mCopy('howCalc')); b.append(icon(ICONS.chev));
  b.addEventListener('click', () => { S.calc = true; render(); });
  box.append(b);
  return box;
}

// F10 / F10b «Cómo funcionan los niveles»: a page of its own — crumb, title + lede, the three marks, the Beneficios / Objetivos
// toggle, ONE table (the current level's column marked), the fine line. The matrix and the targets are the server's (levelsModel).
function levelsPage(lv) {
  const page = el('div', 'mr-levels');
  const crumb = el('button', 'mr-crumb'); crumb.append(icon(ICONS.back), S.doc.createTextNode(mCopy('crumb')));
  crumb.addEventListener('click', () => { S.page = null; render(); });
  const h = el('h1', 'mr-title', mCopy('levelsTitle'));
  const lede = el('p', 'mr-llede', mCopy('levelsLede'));
  const row = el('div', 'mr-lvrow');
  for (const x of lv.marks) {
    const c = el('div', 'mr-lvcell');
    const mark = el('span', 'mr-mark'); mark.append(icon(ICONS[x.lv]));
    const t = el('div'); t.append(el('b', null, x.name), el('span', null, x.line));
    c.append(mark, t); row.append(c);
  }
  const filt = el('div', 'mr-filt'); filt.setAttribute('role', 'group'); filt.setAttribute('aria-label', mCopy('toggleAria'));
  for (const [k, key] of [['ben', 'tBenefits'], ['obj', 'tObjectives']]) {
    const b = el('button', `mr-tog${S.tab === k ? ' mr-togon' : ''}`, mCopy(key));
    b.setAttribute('aria-pressed', S.tab === k ? 'true' : 'false');
    b.addEventListener('click', () => { S.tab = k; render(); });
    filt.append(b);
  }
  page.append(crumb, h, lede, row, filt);
  if (lv.nowMob) {   // the phone's one line above the table (the chip's words)
    const p = el('p', 'mr-nowmob', `${lv.nowMob} `); p.append(el('b', null, lv.marks.find((x) => x.lv === lv.current).name)); page.append(p);
  }
  const wrap = el('div', 'mr-lvtwrap');
  const tbl = el('div', 'mr-lvt'); tbl.setAttribute('role', 'table'); tbl.setAttribute('aria-label', mCopy('tableAria'));
  const now = (i) => ['base', 'ascenso', 'cumbre'][i] === lv.current;
  const corner = el('div', 'mr-th'); corner.setAttribute('role', 'columnheader'); tbl.append(corner);
  lv.marks.forEach((x, i) => {
    const th = el('div', now(i) ? 'mr-th mr-now' : 'mr-th'); th.setAttribute('role', 'columnheader');
    if (now(i)) { const chip = el('span', 'mr-nowchip'); chip.append(el('span', 'mr-nowdot'), S.doc.createTextNode(lv.nowChip)); th.append(chip); }
    th.append(S.doc.createTextNode(x.name));
    if (i === 0) th.append(el('small', null, mCopy('baseSub')));
    tbl.append(th);
  });
  const rl = (label, sub) => { const n = withSmall('mr-rl', label, sub); n.setAttribute('role', 'rowheader'); return n; };
  if (S.tab === 'obj') {
    for (const r of lv.objectives) {
      tbl.append(rl(r.label, r.sub));
      r.cells.forEach((c, i) => {
        const cell = el('div', `mr-rv${now(i) ? ' mr-now' : ''}`);
        if (c.main === '—') cell.append(el('span', 'mr-dash', '—'));
        else { cell.append(el('span', 'mr-tx', c.main)); if (c.sub) cell.append(el('small', null, c.sub)); }
        tbl.append(cell);
      });
    }
  } else {
    for (const r of lv.benefits) {
      tbl.append(rl(r.label, r.sub));
      r.cells.forEach((on, i) => {
        const cell = el('div', `mr-rv${now(i) ? ' mr-now' : ''}`);
        if (on) { const ok = icon(ICONS.ok); ok.classList.add('mr-ok'); ok.setAttribute('role', 'img'); ok.setAttribute('aria-label', 'Sí'); ok.removeAttribute('aria-hidden'); cell.append(ok); }
        else cell.append(el('span', 'mr-dash', '—'));
        tbl.append(cell);
      });
    }
  }
  wrap.append(tbl);
  page.append(wrap, el('p', 'mr-fine', S.tab === 'obj' ? lv.fineObj : lv.fineBen));
  return page;
}

// F11 «Cómo se calcula»: a side panel (a full-screen sheet on the phone) — the four definitions and «Qué no cuenta todavía»
function calcList(items, off) {
  const ul = el('ul', off ? 'mr-calc mr-calcoff' : 'mr-calc');
  for (const [ic, b, d] of items) {
    const li = el('li');
    const c = el('span', 'mr-ico'); c.append(icon(ICONS[ic]));
    const t = el('div'); t.append(el('b', null, b), el('span', null, d));
    li.append(c, t); ul.append(li);
  }
  return ul;
}
function panel() {
  const scrim = el('div', 'dscrim show mr-scrim');   // the portal's drawer scrim (its tint is pinned)
  scrim.addEventListener('click', () => closeCalc());
  const p = el('aside', 'mr-panel'); p.setAttribute('role', 'dialog'); p.setAttribute('aria-modal', 'true'); p.setAttribute('aria-label', mCopy('calcTitle'));
  const hd = el('div', 'mr-phd');
  const t = el('div'); t.append(el('h2', null, mCopy('calcTitle')), el('div', 'mr-psub', mCopy('calcSub')));
  const x = el('button', 'mr-px'); x.setAttribute('aria-label', mCopy('close')); x.append(icon(ICONS.x));
  x.addEventListener('click', () => closeCalc());
  hd.append(t, x);
  const body = el('div', 'mr-pbody');
  const s1 = el('div', 'mr-psec'); s1.append(el('h3', null, mCopy('calcObjTitle')), calcList(CALC_ITEMS.map(([id, b, d]) => [id, b, d]), false));
  const s2 = el('div', 'mr-psec'); s2.append(el('h3', null, mCopy('calcOffTitle')), calcList(CALC_OFF, true));
  body.append(s1, s2);
  p.append(hd, body);
  S.closeBtn = x;
  return [scrim, p];
}
function closeCalc() {
  S.calc = false; render();
  const rows = S.host ? S.host.querySelectorAll('.mr-morerow') : [];
  const back = rows.length ? rows[rows.length - 1] : null;   // focus returns to «Cómo se calcula»
  if (back && back.focus) back.focus();
}

function render() {
  if (!S.host) return;
  const rid = ridOf();
  const hit = rid ? CACHE.get(rid) : null;
  const m = hit ? hit.m : null;
  const root = el('div', 'merit');
  if (S.page === 'levels' && hit && hit.lv && m.levelsLink) { root.append(levelsPage(hit.lv)); S.host.replaceChildren(root); return; }
  S.page = null;
  const failed = !!S.err && S.err === rid && !m;
  root.append(title(), pill(rid, m ? m.monthLine : failed ? null : ' '));   // the month line's row reserved while loading (#820-5)
  if (failed) { root.append(errorBox(rid)); S.host.replaceChildren(root); return; }
  root.append(hero(m), ...rows(m));
  const s = step(m); if (s) root.append(s);
  if (m) root.append(more(m, hit.lv));
  if (S.calc && m) root.append(...panel());
  S.host.replaceChildren(root);
  if (S.calc && m && S.closeBtn && S.closeBtn.focus) S.closeBtn.focus();
}

registerView({
  id: 'nivel',
  group: 'Negocio',
  label: mCopy('title'),
  icon: NAV_ICON,
  // MERIT_LIVE false ⇒ never offered: no nav entry, and the shell sends a 'nivel' link to the default view (nothing is read)
  visible: (sel) => MERIT_LIVE && !!sel && sel.role === 'owner' && sel.caps.includes('stats.read'),
  mount(host) { S.host = host; S.doc = host.ownerDocument || globalThis.document; S.menu = false; S.calc = false; render(); load(ridOf()); },
  unmount() { S.host = null; S.menu = false; S.calc = false; S.page = null; S.closeBtn = null; },
  canLeave: () => true,
});

export const _meritViewState = S;   // test-only
