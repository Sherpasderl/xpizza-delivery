// «Tu nivel» v2 — the PURE half, EXACT to the OWNER-APPROVED MOCKUP-merit-v2.html (12-07, version 1796664459-990d; owner rulings
// in D4c-grill/BRIEF-fable-merit-v2.md). The page FORMATS getMerchantLevel's body (NOTE-merit-getMerchantLevel-shape.md):
// `{ month, today, days_left, level: { current, computed_from_month, first_compute_date }, next, objectives, levels }`, or the degraded
// `{ ...head, progress: null, degraded: ['progress'] }`. It NEVER computes a level, a target, a status or a benefit (rule 18: Sherpa-set;
// rule 1: the same for every restaurant): targets, min_ratings and the benefits matrix are the server's data.
// Units: accept / median and paused in SECONDS; rating 0–5 at one decimal + its count. Dates and units carry NBSP where the mockup does (16b).

export const NB = ' ';
const LEVEL_NAME = Object.freeze({ base: 'Estándar', ascenso: 'Recomendado', cumbre: 'Favorito Sherpa' });   // OWNER 11-14 (ids never reach the screen)
export const levelLabel = (lv) => LEVEL_NAME[lv] || '';

// fixed approved copy (no data in it). Lines that carry data are built below, next to their data.
export const MERIT_COPY = Object.freeze({
  title: 'Tu nivel', branchAria: 'Sucursal',
  degTitle: 'No pudimos cargar tus objetivos de este mes.', degBody: 'Tu nivel sigue igual. Probá de nuevo en un momento.',
  errTitle: 'No pudimos cargar tu nivel', errBody: 'Probá de nuevo en un momento.', retry: 'Reintentar',
  hObj: 'Objetivo', hThis: 'Este mes', hState: 'Estado', metaMob: 'Meta: ', stepTitle: 'Tu siguiente paso',
  howLevels: 'Cómo funcionan los niveles', howCalc: 'Cómo se calcula',
  // «Cómo funcionan los niveles» (F10 / F10b)
  crumb: 'Tu nivel', levelsTitle: 'Cómo funcionan los niveles',
  levelsLede: `Un programa gratis, con las mismas reglas para todos los restaurantes. Cada${NB}1${NB}del${NB}mes calculamos tu nivel con lo que pasó el mes anterior.`,
  tBenefits: 'Beneficios', tObjectives: 'Objetivos', toggleAria: 'Qué ver', tableAria: 'Niveles', baseSub: 'Todos los restaurantes',
  // «Cómo se calcula» (F11)
  calcTitle: 'Cómo se calcula',
  calcSub: `Cada${NB}1${NB}del${NB}mes, con el mes anterior completo, hora de Honduras. Solo cuenta lo que Sherpa registra en cada pedido.`,
  calcObjTitle: 'Los 4 objetivos', calcOffTitle: 'Qué no cuenta todavía', close: 'Cerrar',
});
export const mCopy = (k) => (typeof MERIT_COPY[k] === 'string' ? MERIT_COPY[k] : `⟦merit.${k}⟧`);
export const CALC_ITEMS = Object.freeze([
  ['orders', 'Pedidos en el mes', 'Pedidos completados por Sherpa en el mes calendario. Los cancelados no cuentan.'],
  ['rating', 'Calificación', 'Promedio de las calificaciones de tus clientes después de la entrega. Con menos de 10 el objetivo queda como «Faltan N calificaciones»: no te resta, pero sin 10 no se llega a Favorito Sherpa.'],
  ['accept', 'Aceptación de pedidos', 'Minutos desde que el pedido entra hasta que lo aceptás. Un pedido programado cuenta desde que aparece en tu cocina. Medimos la mediana y cuántos de cada 10 entran dentro del tiempo.'],
  ['paused', 'Horas en pausa', 'Horas con los pedidos pausados mientras la sucursal estaba en su horario de apertura. Pausar fuera de horario no cuenta.']]);
export const CALC_OFF = Object.freeze([
  ['bike', 'La espera del repartidor en tu local', 'Todavía no la registramos por pedido.'],
  ['x', 'Pedidos rechazados por el restaurante', 'No todas las sucursales lo registran igual, así que no entra.'],
  ['help', 'Reclamos de clientes', 'Contarán solo cuando una disputa se resuelva en tu contra.'],
  ['list', 'Precios iguales a tu menú del local', 'Sherpa no puede verificarlo, así que no se mide.']]);

const ORDER = ['orders', 'rating', 'accept', 'paused'];          // the drawn order of the rows (the server's order)
const CONTROL_FIRST = ['accept', 'paused', 'orders', 'rating'];  // the step names the first pending one, in this order
const STATUSES = new Set(['met', 'pending', 'insufficient', 'no_data']);
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MSHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const YM = /^(\d{4})-(\d{2})$/;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const ymd = (s) => { const m = YMD.exec(String(s || '')); return m ? { y: +m[1], mo: +m[2], d: +m[3] } : null; };
const ym = (s) => { const m = YM.exec(String(s || '')); return m ? { y: +m[1], mo: +m[2] } : null; };
const lastDay = (y, mo) => new Date(Date.UTC(y, mo, 0)).getUTCDate();
const prevMonth = (mo) => MONTHS[(mo + 10) % 12];   // mo is 1-based

const one = (x) => { const r = Math.round(x * 10) / 10; return Number.isInteger(r) ? String(r) : r.toFixed(1); };
export const minutes = (s) => one(s / 60);
export const hours = (s) => one(s / 3600);
const plural = (n, s, p) => (n === 1 ? s : p);

// the four rows' fixed labels (the loading state draws them before the answer, rule 7 / Codex #820-5)
export const rowLabel = (id) => (ROW[id] ? ROW[id][0] : '');
const ROW = {
  orders: ['Pedidos en el mes', () => 'Pedidos completados por Sherpa'],
  rating: ['Calificación', (min) => `Cuenta desde ${min} calificaciones`],
  accept: ['Aceptación de pedidos', () => 'Desde que entra hasta que lo aceptás'],
  paused: ['Horas en pausa', () => 'Con la sucursal en horario de apertura'],
};

function valueOf(o, min) {
  if (o.status === 'insufficient' && Number.isInteger(o.secondary)) {
    const left = Math.max(0, min - o.secondary);
    return { main: `${plural(left, 'Falta', 'Faltan')} ${left} ${plural(left, 'calificación', 'calificaciones')}`, sub: `tenés ${o.secondary} de ${min}`, none: true };
  }
  if (o.status === 'no_data' || o.status === 'insufficient' || o.value === null || o.value === undefined) return { main: 'Aún sin datos este mes', none: true };
  if (o.id === 'orders') return { main: String(o.value), sub: plural(o.value, 'pedido', 'pedidos') };
  if (o.id === 'rating') return { main: one(o.value), ...(Number.isInteger(o.secondary) ? { sub: `${o.secondary} ${plural(o.secondary, 'calificación', 'calificaciones')}` } : {}) };
  if (o.id === 'accept') return { main: `9 de 10 en ${minutes(o.value)} min`, ...(Number.isFinite(o.secondary) ? { sub: `mediana ${minutes(o.secondary)} min` } : {}) };
  return { main: `${hours(o.value)} h`, sub: 'en pausa' };
}
function metaOf(id, tg) {
  if (id === 'orders') return { main: `${tg} o más` };
  if (id === 'rating') return { main: `${one(tg)} o más` };
  if (id === 'accept') return { main: `9 de 10 en${NB}${minutes(tg.p90_s)}${NB}min`, ...(Number.isFinite(tg.median_s) ? { sub: `mediana ${minutes(tg.median_s)}${NB}min o${NB}menos` } : {}) };   // the mockup's metaOf NBs (16b)
  return { main: `${hours(tg)}${NB}h o${NB}menos` };
}
const STATE = { met: ['mint', 'Cumplido'], pending: ['pend', 'Pendiente'] };
const targetOk = (o) => (o.id === 'accept' ? !!o.target && Number.isFinite(o.target.p90_s) : Number.isFinite(o.target));
const dateNb = (d, mo) => `${d}${NB}de${NB}${MONTHS[mo - 1]}`;

// the step card (rule: the first pending objective in CONTROL_FIRST order). Approved lines: accept (v1 note 7 + v2 frames), paused /
// orders / rating (OWNER 12-12, as proposed), keep and new (v2 frames). The target is bold, as in the approved accept line.
// «Es lo único que te separa de…» only when the other three are MET (an insufficient rating also blocks Favorito Sherpa) and not keeping.
const STEP_LINE = {
  accept: (o) => { const tm = minutes(o.target.p90_s); return ['Aceptá cada pedido en menos de ', `${tm}${NB}${plural(Number(tm), 'minuto', 'minutos')}`, `. Hoy 9 de 10 entran en ${minutes(o.value)}.`]; },
  paused: (o) => ['Mantené la sucursal en pausa ', `${hours(o.target)}${NB}h`, ` o menos en el mes. Llevás ${hours(o.value)} h.`],
  orders: (o) => ['Llegá a ', String(o.target), ` pedidos completados este mes. Llevás ${o.value}.`],
  rating: (o) => ['Subí tu calificación a ', one(o.target), ` o más. Hoy tenés ${one(o.value)}.`],
  // OWNER-APPROVED 12-12 (Codex #820-4): the p90 is within its target and only the MEDIAN misses
  median: (o) => { const tm = minutes(o.target.median_s); return ['Aceptá la mitad de tus pedidos en menos de ', `${tm}${NB}${plural(Number(tm), 'minuto', 'minutos')}`, `. Hoy la mitad entra en ${minutes(o.secondary)}.`]; },
};
function stepOf(cur, objs, next, fecha) {
  const first = CONTROL_FIRST.find((id) => objs[id].status === 'pending');
  // Codex #820-3: «Seguí así» only when the server counts every needed objective MET (no_data / insufficient never promise the level)
  if (!first) return next.keep && next.met === next.of ? { kind: 'keep', text: `Seguí así: con esto seguís en ${levelLabel(next.level)} el ${fecha}.` } : null;
  const o = objs[first];
  if (o.value === null || o.value === undefined) return null;   // a pending row always carries its value; never draw «Llevás null»
  let line = first;   // Codex #820-4: the p90 line only when the p90 misses; a median-only miss says the median line; neither served ⇒ no card
  if (first === 'accept' && !(o.value > o.target.p90_s)) {
    if (!(Number.isFinite(o.target.median_s) && Number.isFinite(o.secondary) && o.secondary > o.target.median_s)) return null;
    line = 'median';
  }
  const [lead, strong, tail] = STEP_LINE[line](o);
  const only = !next.keep && ORDER.every((id) => id === first || objs[id].status === 'met');
  return { kind: 'objective', id: first, lead, strong, tail: `${tail}${only ? ` Es lo único que te separa de ${levelLabel(next.level)} el ${fecha}.` : ''}` };
}

// a body → what the page draws; anything not the documented shape → null (the page shows its error state, never a half page)
export function model(body) {
  if (!body || typeof body !== 'object') return null;
  const mo = ym(body.month); const td = ymd(body.today);
  if (!mo || !td || !Number.isInteger(body.days_left) || body.days_left < 0 || !body.level || typeof body.level !== 'object') return null;
  const cur = body.level.current;
  if (cur !== null && !LEVEL_NAME[cur]) return null;
  const cm = cur ? ym(body.level.computed_from_month) : null;
  if (cur && !cm) return null;
  const fcd = cur ? null : ymd(body.level.first_compute_date);
  const degraded = body.progress === null && Array.isArray(body.degraded) && body.degraded.includes('progress');
  let objs = null; let next = null;
  if (!degraded) {
    if (!Array.isArray(body.objectives) || !body.next || !LEVEL_NAME[body.next.level] || !Number.isInteger(body.next.met) || !Number.isInteger(body.next.of)) return null;
    objs = {};
    for (const id of ORDER) {
      const o = body.objectives.find((x) => x && x.id === id);
      if (!o || !STATUSES.has(o.status) || !targetOk(o)) return null;
      objs[id] = o;
    }
    next = body.next;
  }
  const L = levelsModel(body);
  const minR = body.levels && Number.isInteger(body.levels.min_ratings) ? body.levels.min_ratings : 10;
  const mes = MONTHS[mo.mo - 1];
  const fin = `${lastDay(mo.y, mo.mo)} ${MSHORT[mo.mo - 1]}`;
  const fecha = `1${NB}de${NB}${MONTHS[mo.mo % 12]}`;
  const dias = `${body.days_left}${NB}${plural(body.days_left, 'día', 'días')}`;
  const progressLine = `objetivos cumplidos · hasta el ${fin}, ${plural(body.days_left, 'queda', 'quedan')} ${dias}`;
  const toward = (dated) => (next ? { label: `${next.keep ? 'Para seguir en ' : 'Para llegar a '}${levelLabel(next.level)}${dated ? ` el ${fecha}` : ''}`,
    figure: `${next.met} de ${next.of}`, line: progressLine } : { label: '', figure: '', line: '' });
  let hero;
  if (cur) {
    const cmes = MONTHS[cm.mo - 1]; const pm = prevMonth(mo.mo);
    hero = { kind: 'level', level: cur, name: levelLabel(cur), sub: `Tu nivel de ${cmes}${cmes !== pm ? ` · el de ${pm} todavía no${NB}está${NB}listo` : ''}`, ...toward(true) };
  } else if (fcd) {
    const from = prevMonth(fcd.mo);
    hero = { kind: 'new', level: null, name: 'Todavía sin nivel', sub: `Tu primer nivel llega el ${dateNb(fcd.d, fcd.mo)}, con tu primer mes completo en${NB}Sherpa.`,
      label: 'Primer cálculo', figure: `${fcd.d} ${MSHORT[fcd.mo - 1]}`, line: `con los pedidos de ${from}${from === mes ? ` · ${plural(body.days_left, 'queda', 'quedan')} ${dias}` : ''}` };
  } else {
    hero = { kind: 'none', level: null, name: 'Sin nivel por ahora',
      sub: `No hay un nivel vigente para esta sucursal. Los niveles se calculan cada${NB}1${NB}del${NB}mes, con el mes anterior completo.`, ...toward(false) };
  }
  if (degraded) Object.assign(hero, { label: '', figure: '', line: '' });   // progress: null ⇒ no right figure (build notes)
  const rows = degraded ? null : ORDER.map((id) => {
    const o = objs[id]; const st = STATE[o.status];
    return { id, status: o.status, label: ROW[id][0], sub: ROW[id][1](minR), value: valueOf(o, minR), meta: metaOf(id, o.target), dot: st ? st[0] : null, state: st ? st[1] : null };
  });
  let step = null;
  if (!degraded) {
    if (fcd) { const s = ymd(body.level.first_compute_date); step = { kind: 'new', text: `Empezá a recibir pedidos por Sherpa. Tus pedidos cuentan desde el 1${NB}de${NB}${prevMonth(s.mo)}; el ${dateNb(s.d, s.mo)} verás tu primer nivel aquí.` }; }
    else if (cur) step = stepOf(cur, objs, next, fecha);
  }
  const nv = next ? levelLabel(next.level) : '';
  const dow = WEEKDAYS[new Date(Date.UTC(td.y, td.mo - 1, td.d)).getUTCDay()];
  return {
    hero, rows, step, next, current: cur, degraded,
    monthLine: `${cap(mes)} ${mo.y} · hoy es ${dow} ${td.d}`,
    objTitle: `Objetivos de ${mes}`,
    objMeta: next ? `Meta: ${nv} · hasta el ${fin}` : '',
    headMeta: next ? `Meta ${nv}` : '',
    levelsLink: !degraded && L !== null,
  };
}

// «Cómo funcionan los niveles» (F10 / F10b): the server's per-level block — `levels: { ascenso: { targets, benefits }, cumbre: { … },
// min_ratings, cumbre_needs_ratings }`. The benefits MATRIX is the server's (a boolean per id per level); their WORDS are approved copy.
// Estándar has no block (all «—»; orders «Sin mínimo»). Any malformed block → null: the page and its link are absent.
const BENEFITS = [['badge', 'Distintivo «Favorito Sherpa» en tu tarjeta de la app'], ['app_section', 'Sección «Favorito Sherpa» en la portada de la app'],
  ['ranking_signal', 'Señal de calidad en el ranking', 'La misma regla para todos; nunca se paga'], ['priority_support', 'Soporte prioritario de Central'],
  ['free_anuncio_week', 'Una semana de Anuncio gratis por trimestre', `L${NB}450, ISV incluido`]];
const MARKS = [['base', 'Todos los restaurantes empiezan aquí.'], ['ascenso', 'Buen servicio, mes a mes.'], ['cumbre', 'Los estándares de calidad de Sherpa.']];
const targetsOk = (tg) => !!tg && Number.isFinite(tg.orders_min) && Number.isFinite(tg.rating_min) && !!tg.accept && Number.isFinite(tg.accept.p90_s) && Number.isFinite(tg.paused_max_s);
const blockOk = (b) => !!b && typeof b === 'object' && targetsOk(b.targets) && !!b.benefits && typeof b.benefits === 'object' && Object.values(b.benefits).every((x) => typeof x === 'boolean');
export function levelsModel(body) {
  const L = body && body.levels;
  if (!L || !blockOk(L.ascenso) || !blockOk(L.cumbre) || !Number.isInteger(L.min_ratings) || typeof L.cumbre_needs_ratings !== 'boolean') return null;
  const lvs = [L.ascenso, L.cumbre];
  const has = (id) => lvs.some((b) => Object.prototype.hasOwnProperty.call(b.benefits, id));
  const benefits = BENEFITS.filter(([id]) => has(id)).map(([id, label, sub]) => ({ id, label, ...(sub ? { sub } : {}), cells: [false, ...lvs.map((b) => b.benefits[id] === true)] }));
  const tgt = (id, tg) => (id === 'orders' ? tg.orders_min : id === 'rating' ? tg.rating_min : id === 'accept' ? tg.accept : tg.paused_max_s);
  const objectives = ORDER.map((id) => ({ id, label: ROW[id][0], sub: id === 'paused' ? 'Con la sucursal abierta' : ROW[id][1](L.min_ratings),
    cells: [{ main: id === 'orders' ? 'Sin mínimo' : '—' }, ...lvs.map((b) => metaOf(id, tgt(id, b.targets)))] }));
  const lv = body.level || {};
  const cm = LEVEL_NAME[lv.current] ? ym(lv.computed_from_month) : null;
  const current = cm ? lv.current : null;
  const chip = cm ? `Tu nivel de ${MONTHS[cm.mo - 1]}` : null;
  return {
    marks: MARKS.map(([l, line]) => ({ lv: l, name: levelLabel(l), line })),
    current, nowChip: chip, nowMob: chip ? `${chip}:` : null,
    benefits, objectives,
    fineBen: 'Tu nivel se revisa cada noche; si se corrige un dato del mes, tu nivel se actualiza.',
    fineObj: `${L.cumbre_needs_ratings ? `Con menos de ${L.min_ratings} calificaciones podés llegar a Recomendado, pero no a Favorito Sherpa. ` : ''}Todo se calcula el${NB}1${NB}de cada mes, hora de${NB}Honduras.`,
  };
}
