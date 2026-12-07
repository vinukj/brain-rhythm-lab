// Shared UI pieces: DOM helper, frame ticker, live trace, strip chart, band pens.
import { live, recentWave, on } from './bus.js';
import { BANDS, addScore, bandRatios, board, formatRatio } from './store.js';

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') {
      for (const [prop, val] of Object.entries(v)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, val); else el.style[prop] = val;
      }
    }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- frame ticker --------------------------------------------------------------
const tickers = new Set();
let last = performance.now();
function loop(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  tickers.forEach((fn) => {
    try { fn(dt, now); } catch (err) { console.error(err); }
  });
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
export function every(fn) {
  tickers.add(fn);
  return () => tickers.delete(fn);
}

/** Size a canvas to its CSS box at device resolution; returns {ctx, w, h} in CSS px. */
export function fit(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hgt * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h: hgt };
}

export function paperGrid(ctx, w, hgt, step = 24, offset = 0) {
  ctx.lineWidth = 1;
  for (let x = -((offset % step) + step) % step; x < w; x += step) {
    ctx.strokeStyle = '#d5e3d7';
    ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, hgt); ctx.stroke();
  }
  for (let y = 0; y < hgt; y += step) {
    ctx.strokeStyle = '#d5e3d7';
    ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); ctx.stroke();
  }
}

// ---- live frontal trace -----------------------------------------------------------
export class WaveView {
  constructor(canvas, { seconds = 4, grid = true, lineWidth = 1.6 } = {}) {
    this.canvas = canvas;
    this.n = Math.round(125 * seconds);
    this.grid = grid;
    this.lineWidth = lineWidth;
    this.scale = 60;
    this.stop = every(() => this.draw());
  }
  draw() {
    const { ctx, w, h: hgt } = fit(this.canvas);
    ctx.clearRect(0, 0, w, hgt);
    if (this.grid) paperGrid(ctx, w, hgt, 20);
    const data = recentWave(this.n);
    if (data.length < 2) return;
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v));
    // Ease the vertical scale so blinks visibly spike without the trace jumping.
    const target = Math.max(40, Math.min(peak * 1.1, 400));
    this.scale += (target - this.scale) * (target > this.scale ? 0.2 : 0.02);
    const mid = hgt / 2;
    const k = (hgt * 0.46) / this.scale;
    ctx.strokeStyle = '#d7263d';
    ctx.lineWidth = this.lineWidth;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const dx = w / (this.n - 1);
    const startX = w - (data.length - 1) * dx;
    for (let i = 0; i < data.length; i++) {
      const x = startX + i * dx;
      const y = mid - data[i] * k;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.fillStyle = '#1b2541';
    ctx.beginPath();
    ctx.arc(w - 3, mid - data[data.length - 1] * k, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  destroy() { this.stop(); }
}

// ---- strip chart of ratios against baseline ---------------------------------------
export class StripChart {
  /**
   * series: [{ key, label, color, width? }]; values are ratios to baseline,
   * drawn on a log scale with the baseline (×1) as the centre line.
   */
  constructor(canvas, { seconds = 60, series, min = 0.25, max = 4 } = {}) {
    this.canvas = canvas;
    this.seconds = seconds;
    this.series = series;
    this.min = min;
    this.max = max;
    this.points = [];
    this.regions = [];
    this.marks = [];
    this.stop = every(() => this.draw());
  }
  push(values, t = performance.now()) {
    this.points.push({ t, v: values });
    const cutoff = t - this.seconds * 1000 - 2000;
    while (this.points.length && this.points[0].t < cutoff) this.points.shift();
  }
  region(color, label, start = performance.now()) {
    const r = { start, end: null, color, label };
    this.regions.push(r);
    return r;
  }
  endRegion(r, t = performance.now()) { if (r) r.end = t; }
  mark(color, t = performance.now()) { this.marks.push({ t, color }); }
  clear() { this.points = []; this.regions = []; this.marks = []; }
  freeze() { this.frozenAt = performance.now(); }
  y(v, hgt) {
    const lv = Math.log(Math.max(this.min, Math.min(this.max, v)));
    const a = Math.log(this.min);
    const b = Math.log(this.max);
    return hgt - 6 - ((lv - a) / (b - a)) * (hgt - 12);
  }
  draw() {
    const { ctx, w, h: hgt } = fit(this.canvas);
    ctx.clearRect(0, 0, w, hgt);
    const now = this.frozenAt || performance.now();
    const span = this.seconds * 1000;
    const x = (t) => w - ((now - t) / span) * w;

    for (const r of this.regions) {
      const x0 = Math.max(0, x(r.start));
      const x1 = Math.min(w, x(r.end ?? now));
      if (x1 <= 0) continue;
      ctx.fillStyle = r.color;
      ctx.fillRect(x0, 0, x1 - x0, hgt);
      if (r.label && x1 - x0 > 30) {
        ctx.fillStyle = '#4d5a73';
        ctx.font = '600 11px "Avenir Next", system-ui';
        ctx.fillText(r.label, x0 + 4, 13);
      }
    }
    // guide lines at ×0.5, ×1 (baseline), ×2
    ctx.font = '11px "Avenir Next", system-ui';
    for (const g of [0.5, 1, 2]) {
      if (g < this.min || g > this.max) continue;
      const gy = Math.round(this.y(g, hgt)) + 0.5;
      ctx.strokeStyle = g === 1 ? '#1b2541' : '#b9cfbd';
      ctx.lineWidth = g === 1 ? 1.5 : 1;
      ctx.setLineDash(g === 1 ? [] : [4, 4]);
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#8592a6';
      ctx.fillText(g === 1 ? 'your baseline' : `×${g}`, 4, gy - 4);
    }
    for (const m of this.marks) {
      const mx = x(m.t);
      if (mx < 0) continue;
      ctx.fillStyle = m.color;
      ctx.fillRect(mx - 1.5, hgt - 14, 3, 14);
    }
    for (const s of this.series) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 2.2;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let started = false;
      let lastPt = null;
      for (const p of this.points) {
        const v = p.v[s.key];
        if (v == null || !isFinite(v)) continue;
        const px = x(p.t);
        if (px < -10) continue;
        const py = this.y(v, hgt);
        if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
        lastPt = [px, py];
      }
      ctx.stroke();
      if (lastPt) {
        ctx.fillStyle = s.color;
        ctx.beginPath(); ctx.arc(lastPt[0], lastPt[1], 4, 0, Math.PI * 2); ctx.fill();
      }
    }
  }
  destroy() { this.stop(); }
}

// ---- band pens: five bars against baseline -----------------------------------------
export function bandPens() {
  const rows = BANDS.map((b) => {
    const bar = h('div', { class: 'bar', style: { left: '50%', width: '0%' } });
    const x = h('div', { class: 'x' }, '–');
    const row = h('div', { class: 'pen', style: { '--c': b.color } },
      h('div', { class: 'name' }, b.label, h('small', {}, b.hz)),
      h('div', { class: 'track' }, bar), x);
    return { key: b.key, bar, x, row };
  });
  const el = h('div', { class: 'pens' },
    rows.map((r) => r.row),
    h('div', { class: 'pens-scale' }, h('span'), h('div', {}, h('span', {}, '×¼'), h('span', {}, 'baseline'), h('span', {}, '×4')), h('span')));
  const off = on('bands', (frame) => {
    const ratios = bandRatios(frame);
    if (!ratios) return;
    for (const r of rows) {
      const v = ratios[r.key];
      const pos = Math.max(-1, Math.min(1, Math.log2(v) / 2)); // ×¼ .. ×4
      const left = pos < 0 ? 50 + pos * 50 : 50;
      r.bar.style.left = `${left}%`;
      r.bar.style.width = `${Math.abs(pos) * 50}%`;
      r.x.textContent = formatRatio(v);
    }
  });
  return { el, destroy: off };
}

// ---- countdown ring ---------------------------------------------------------------------
export function countRing(size = 120) {
  const r = 50;
  const c = 2 * Math.PI * r;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('class', 'count-ring');
  svg.style.width = svg.style.height = `${size}px`;
  svg.innerHTML = `<circle class="bg" cx="60" cy="60" r="${r}"/><circle class="fg" cx="60" cy="60" r="${r}" stroke-dasharray="${c}" stroke-dashoffset="0"/><text x="60" y="62"></text>`;
  const fg = svg.querySelector('.fg');
  const text = svg.querySelector('text');
  return {
    el: svg,
    set(fraction, label, hot = false) {
      fg.setAttribute('stroke-dashoffset', String(c * (1 - Math.max(0, Math.min(1, fraction)))));
      fg.style.stroke = hot ? '#d7263d' : '#1b2541';
      text.textContent = label;
    },
  };
}

// ---- app frame: stage on the left, live rail on the right ------------------------------
// The one "close" glyph, shared by every card and dialog.
export function closeButton(onclick, label = 'Close') {
  const svg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  return h('button', { class: 'icon-btn card-close', type: 'button', 'aria-label': label, title: label, onclick, html: svg });
}

// A pop-up card over an app screen. Its X cancels: it leaves what is happening
// (a calibration, a countdown, results) and goes back where onCancel says.
export function card(onCancel, attrs = {}, ...children) {
  return h('div', { ...attrs, class: `card${attrs.class ? ` ${attrs.class}` : ''}` },
    closeButton(onCancel, 'Cancel and go back to the menu'), ...children);
}

// An in-app replacement for window.confirm(), with the same X as every other pop-up.
export function confirmDialog(message, { ok = 'OK', cancel = 'Cancel' } = {}) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: 'confirm', 'aria-label': message });
    const done = (value) => { dialog.close(); dialog.remove(); resolve(value); };
    dialog.append(
      closeButton(() => done(false), 'Cancel'),
      h('p', {}, message),
      h('div', { class: 'row end' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => done(false) }, cancel),
        h('button', { class: 'btn', type: 'button', onclick: () => done(true) }, ok)));
    dialog.addEventListener('cancel', (e) => { e.preventDefault(); done(false); }); // Escape key
    document.body.append(dialog);
    dialog.showModal();
  });
}

/**
 * Name box + "Add to leaderboard". Enter submits; once added the button reads
 * "Added to the leaderboard" and both lock, so a score can't be posted twice.
 */
export function scoreEntry(game, score, name, onAdded) {
  if (!(score > 0)) return h('p', { class: 'note' }, 'Score at least one point to get on the leaderboard.');
  const input = h('input', { value: name, placeholder: 'Your name', 'aria-label': 'Name for the leaderboard', style: { fontSize: '18px', padding: '8px 12px', border: '2px solid #1b2541', borderRadius: '8px' } });
  const button = h('button', { class: 'btn', type: 'button' }, 'Add to leaderboard');
  const add = () => {
    if (button.disabled) return;
    const { entry } = addScore(game, input.value.trim() || 'Guest', score);
    button.textContent = 'Added to the leaderboard';
    button.disabled = true;
    button.classList.add('done');
    input.disabled = true;
    onAdded?.(entry);
  };
  button.onclick = add;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
  return h('div', { class: 'row' }, input, button);
}

export function appFrame({ title, sub, rail = [], onBack }) {
  // Always-visible way out, even mid-run when no card is showing. Leaving
  // unmounts the app, whose cleanup stops its timers, sounds and listeners.
  const back = onBack ? h('button', { class: 'btn ghost small back', type: 'button', onclick: onBack }, 'Back to the menu') : null;
  const head = h('div', { class: 'stage-head' }, h('h1', {}, title), sub ? h('span', { class: 'sub' }, sub) : null, h('span', { class: 'spacer' }), back);
  const body = h('div', { class: 'stage-body' });
  const stage = h('section', { class: 'stage' }, head, body);
  const railEl = h('aside', { class: 'rail', 'aria-label': 'Live brain signals' }, rail);
  const root = h('div', { class: 'app' }, stage, railEl);
  return { root, head, body, rail: railEl };
}

export function wavePanel(seconds = 4) {
  const canvas = h('canvas');
  const panel = h('div', { class: 'panel wave' }, canvas);
  const view = new WaveView(canvas, { seconds });
  return { el: h('div', {}, h('h3', {}, 'Live forehead signal'), panel), destroy: () => view.destroy() };
}

export function stripPanel(title, opts, tall = false) {
  const canvas = h('canvas');
  const panel = h('div', { class: `panel strip${tall ? ' tall' : ''}` }, canvas);
  const chart = new StripChart(canvas, opts);
  const legend = h('div', { class: 'row', style: { fontSize: '13px', gap: '14px', marginTop: '6px' } },
    opts.series.map((s) => h('span', {}, h('span', { class: 'swatch', style: { background: s.color } }), s.label)));
  return { el: h('div', {}, h('h3', {}, title), panel, legend), chart, destroy: () => chart.destroy() };
}

export function boardList(game, highlight) {
  const list = board(game);
  if (!list.length) return h('p', { class: 'note' }, 'No scores yet. Be the first.');
  return h('div', { class: 'board' }, list.map((e, i) =>
    h('div', { class: e === highlight || (highlight && e.at === highlight.at) ? 'me' : '' },
      h('span', {}, `${i + 1}`), h('span', {}, e.name), h('strong', { class: 'num' }, e.score))));
}

/** Wait helper that resolves after ms unless cancelled via the returned signal. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(id); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
  });
}
