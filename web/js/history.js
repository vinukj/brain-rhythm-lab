// The last 30 minutes of band-power readings, kept for the whole page (not
// just while the EEG waves test is open), so its timeline can be scrolled
// back. Starts afresh for each new visitor.
import { on } from './bus.js';
import { visitor } from './store.js';

export const HISTORY_SECONDS = 30 * 60;

/**
 * points, oldest first: { t (epoch seconds), p (band powers) | null, clean,
 * blink, emg, rail, sqc }. `clean` means no artifact of any kind; `rail` means a
 * forehead electrode was off the skin, so `p` is not a real measurement.
 */
export const history = { points: [], visitorId: visitor.id };

on('bands', (f) => {
  if (history.visitorId !== visitor.id) {
    history.points = [];
    history.visitorId = visitor.id;
  }
  const t = Date.now() / 1000;
  history.points.push(f.ok
    ? { t, p: f.p, clean: !f.artifact, blink: f.blink, emg: f.emg, rail: f.rail, sqc: f.sqc }
    : { t, p: null, clean: false, blink: false, emg: false, rail: true, sqc: f.sqc });
  const cutoff = t - HISTORY_SECONDS;
  let drop = 0;
  while (drop < history.points.length && history.points[drop].t < cutoff) drop++;
  if (drop) history.points.splice(0, drop);
});

/** Index of the first point at or after time t (binary search; points are in time order). */
export function indexAt(points, t) {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** Clock time for an axis or readout: 14:05:30, or 14:05 when seconds don't matter. */
export function timeOfDay(t, withSeconds = true) {
  const d = new Date(t * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return withSeconds ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
