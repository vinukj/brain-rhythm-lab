// The resting-baseline recording, shared by the baseline screen and the EEG waves test:
// a fixation dot inside a countdown ring, while every band-power frame is collected.
import { live, on } from './bus.js';
import { h } from './ui.js';
import { countBeep } from './audio.js';

export const BASELINE_SECONDS = 120;
/** At least 10 s of clean signal (frames arrive 4 per second) to trust a baseline. */
export const MIN_CLEAN_FRAMES = 40;

export const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * Collect a resting baseline without any display of its own.
 *   settle:  seconds to wait first, so the click that started it is not recorded
 *   onTick({ phase: 'settle' | 'record', left, elapsed }): about 10 times a second
 *   onDone({ series, frames, total, seconds }): series has every frame with its
 *            time, frames only the clean ones (the baseline is built from these)
 *   onAbort(): the band stopped streaming, so nothing is kept
 * Returns a function that stops collecting.
 */
export function collect({ seconds = BASELINE_SECONDS, settle = 0, onTick, onDone, onAbort } = {}) {
  const series = [];
  const frames = [];
  let total = 0;
  let t0 = null; // when recording (not settling) began
  let timer = null;

  const offFrames = on('bands', (f) => {
    if (t0 == null) return;
    total++;
    const t = (performance.now() - t0) / 1000;
    if (!f.ok) { series.push({ t, p: null, clean: false }); return; }
    series.push({ t, p: f.p, clean: !f.artifact });
    if (!f.artifact) frames.push(f);
  });
  const offStatus = on('status', () => {
    if (live.status.state === 'streaming' || timer == null) return;
    stop();
    onAbort?.();
  });
  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    offFrames();
    offStatus();
  }

  const opened = performance.now();
  let lastLeft = null;
  timer = setInterval(() => {
    const now = performance.now();
    if (t0 == null) {
      const wait = settle - (now - opened) / 1000;
      if (wait > 0) { onTick?.({ phase: 'settle', left: Math.ceil(wait), elapsed: 0 }); return; }
      t0 = now;
      countBeep(true);
    }
    const elapsed = (now - t0) / 1000;
    const left = Math.max(0, Math.ceil(seconds - elapsed));
    if (left !== lastLeft) {
      lastLeft = left;
      if (left <= 3 && left > 0) countBeep();
    }
    onTick?.({ phase: 'record', left, elapsed: Math.min(elapsed, seconds) });
    if (elapsed >= seconds) {
      stop();
      countBeep(true);
      onDone?.({ series, frames, total, seconds });
    }
  }, 100);
  return stop;
}

/** The same recording shown as a fixation dot inside a countdown ring, in `container`. */
export function record(container, { seconds = BASELINE_SECONDS, settle = 0, onDone, onAbort } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 200 200');
  const r = 90;
  const c = 2 * Math.PI * r;
  svg.innerHTML = `<circle class="ring-bg" cx="100" cy="100" r="${r}"/><circle class="ring" cx="100" cy="100" r="${r}" stroke-dasharray="${c}" stroke-dashoffset="${c}"/><circle class="dot" cx="100" cy="100" r="7"/>`;
  const ring = svg.querySelector('.ring');
  const title = h('h2', {}, settle ? `Starting in ${settle}` : clock(seconds));
  const hint = h('p', {}, 'Look at the red dot. Relax your face and jaw, keep your eyes open and breathe normally.');
  container.replaceChildren(svg, h('div', { class: 'fix-text' }, title, hint));
  return collect({
    seconds, settle, onDone, onAbort,
    onTick: ({ phase, left, elapsed }) => {
      if (phase === 'settle') { title.textContent = `Starting in ${left}`; return; }
      ring.setAttribute('stroke-dashoffset', String(c * (1 - elapsed / seconds)));
      title.textContent = clock(left);
      // Two minutes is long: a word of encouragement on the way.
      if (left === Math.ceil(seconds / 2)) hint.textContent = 'Halfway there. Keep your eyes on the dot.';
      if (left === 15) hint.textContent = 'Nearly done. Stay still and relaxed.';
    },
  });
}
