// PLAN-driver-min-version-gate r2 B — Central's «app desactualizada» warning (manual Dispatch assign and reassign are EXEMPT from the
// server gate; the owner sees which on-shift drivers the automatic routes would skip and hand-assigns knowingly). Pure; no DOM.
// The rule mirrors xpizza-functions/driver-build-gate.js buildOk EXACTLY (dispatch-min-version.test.mjs CM-PARITY): a driver on a live
// shift is outdated unless driver_build/{uid} carries that shift id AND build_code ≥ config/driver_min_version. No floor (absent or
// malformed) ⇒ nobody is flagged; the server raises its own keyed alert for a malformed floor.
export const OUTDATED_LABEL = 'app desactualizada';
const isFloor = (v) => Number.isSafeInteger(v) && v > 0;

export function outdatedApp(floor, rec, driver) {
  if (!isFloor(floor)) return false;
  const shift = driver && typeof driver.current_shift_id === 'string' && driver.current_shift_id ? driver.current_shift_id : null;
  if (!shift) return false;   // no live shift ⇒ nothing to place
  const fresh = rec !== null && typeof rec === 'object' && Number.isSafeInteger(rec.build_code) && rec.build_code >= floor && rec.shift_id === shift;
  return !fresh;
}

// the server's keyed dispatcher_alerts/driver_min_version_invalid card (reason: invalid | unavailable)
export function minVersionAlertContent(a, escapeHtml) {
  const unavailable = a && a.reason === 'unavailable';
  return {
    title: 'Versión mínima de la app inválida',
    detail: escapeHtml(unavailable
      ? 'No se pudo leer config/driver_min_version — asignación automática detenida mientras tanto'
      : 'config/driver_min_version no es un número entero positivo — asignación automática detenida hasta corregirlo'),
  };
}
