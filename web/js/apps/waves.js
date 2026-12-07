// EEG waves test: a live viewer. Each brain rhythm has its own graph, plotted
// continuously from the band; every new reading goes on the right-hand end.
// The last 30 minutes are kept (history.js) and can be scrolled back through.
// The graphs need a baseline. If the visitor has none, the screen first shows
// only the baseline window (the red dot in a countdown ring) for 2 minutes;
// the graphs appear only once a baseline exists, each with its average as a
// dotted line and a live value beside it. Under them, the
// band's own signal-strength scores (FRENZ sqc_scores) have a graph of their own.
import { live, on, send } from '../bus.js';
import { BANDS, buildBaseline, formatRatio, visitor } from '../store.js';
import { appFrame, bandPens, card, every, fit, h, wavePanel } from '../ui.js';
import { MIN_CLEAN_FRAMES, record } from '../recording.js';
import { HISTORY_SECONDS, history, indexAt, timeOfDay } from '../history.js';

// One honest line per rhythm. At the forehead, delta also picks up eye
// movements and gamma picks up muscle, so the copy says so.
const MEANING = {
  delta: 'Slow waves of deep sleep. Awake, at the forehead, mostly eye movement.',
  theta: 'Drowsiness, daydreaming and inward focus.',
  alpha: 'The brain idling while relaxed. Grows when you close your eyes.',
  beta: 'Active thinking, concentration and alertness.',
  gamma: 'Fast activity. At the forehead, often tiny face-muscle tension.',
};
// Time shown across the graphs, and the gridline spacing for each.
const WINDOWS = [
  { s: 30, label: '30 s', step: 10 },
  { s: 60, label: '1 min', step: 10 },
  { s: 120, label: '2 min', step: 30 },
  { s: 300, label: '5 min', step: 60 },
  { s: HISTORY_SECONDS, label: '30 min', step: 300 },
];
const GAP_SECONDS = 0.8; // readings further apart than this are drawn as a gap
const READING_SECONDS = 0.25; // the server sends band powers four times a second
const VALUE_SMOOTH_SECONDS = 1.0; // smoothing of the number beside each graph
// Blinks and jaw movement are plotted, as a paler stretch of the line, since
// they are real signal; only moments with a forehead electrode off the skin
// are left out (their power is not a measurement).
const ARTIFACT_ALPHA = 0.35;
/** Whether a reading is drawn on the rhythm graphs. */
const plottable = (pt) => Boolean(pt.p) && !pt.rail;
/** What made a reading an artifact, for the hover readout. */
const artifactName = (pt) => (pt.blink && pt.emg ? 'blink and jaw movement' : pt.blink ? 'blink' : pt.emg ? 'jaw movement' : '');
const INK = '#1b2541';
const INK_2 = '#4d5a73';
const INK_3 = '#8592a6';
const GRID = '#d5e3d7';
const PAPER_HI = '#f7faf6';
// The four electrodes' signal-quality lines, top to bottom. `i` is the index in
// the band's sqc_scores (LF, OTEL, RF, OTER). Scores are mostly exactly 0 or 1,
// so each line sits a few pixels off the true value (`off`) to keep all four
// visible when they agree. Colours: a validated categorical set (adjacent pairs
// stay apart for colourblind viewers); every line is also named in its chip.
const ELECTRODES = [
  { i: 0, name: 'LF', title: 'Left forehead', color: '#00b894', off: 0.12 },
  { i: 2, name: 'RF', title: 'Right forehead', color: '#257de0', off: 0.04 },
  { i: 1, name: 'OTEL', title: 'Behind the left ear', color: '#f2a600', off: -0.04 },
  { i: 3, name: 'OTER', title: 'Behind the right ear', color: '#e24d8b', off: -0.12 },
];
const SQC_RANGE = [-0.35, 1.35]; // room above 1 and below 0 for the staggered lines

export function mount(root, ctx) {
  let baseline = null; // set when this screen's recording finishes
  let win = WINDOWS[1];
  let hoverAge = null; // seconds before the right edge under the pointer, shared by all graphs
  // Following live (newest at the right edge), or parked at a moment in the past.
  let follow = true;
  let parkedEnd = 0;

  // ---- what is on screen ----
  const nowT = () => Date.now() / 1000;
  /** The range the history can show: from the oldest kept reading to now. */
  function extent() {
    const now = nowT();
    const first = history.points[0]?.t ?? now;
    // Until there is a full window of data, the window starts at the first reading and fills rightwards.
    return { first, now, liveEnd: Math.max(now, first + win.s) };
  }
  function viewRange() {
    const { first, now, liveEnd } = extent();
    const end = follow ? liveEnd : Math.min(liveEnd, Math.max(first + win.s, parkedEnd));
    return { start: end - win.s, end, now, first, liveEnd };
  }
  /** Move the window by `seconds` (negative = back in time). Reaching the live edge resumes following. */
  function pan(seconds) {
    const range = viewRange();
    parkedEnd = Math.min(range.liveEnd, Math.max(range.first + win.s, range.end + seconds));
    follow = parkedEnd >= range.liveEnd - 0.01;
  }
  function goLive() { follow = true; }

  // ---- layout ----
  const windowButtons = WINDOWS.map((w) => h('button', {
    type: 'button', 'aria-pressed': String(w === win),
    onclick: () => {
      const end = viewRange().end; // keep the same right edge when zooming
      win = w;
      if (!follow) pan(end - viewRange().end);
      windowButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(WINDOWS[i] === win)));
    },
  }, w.label));
  const progress = h('div', { class: 'base-progress' });
  const contactNote = h('p', { class: 'note' });
  const wave = wavePanel(4);
  // The same "against your baseline" bars as the other apps; shown once there is a baseline.
  const pens = bandPens();
  const pensBlock = h('div', { hidden: true }, h('h3', {}, 'All rhythms against your baseline'), pens.el);
  const frame = appFrame({
    onBack: () => ctx.go('menu'), title: 'EEG waves test', sub: 'Your five brain rhythms, live',
    rail: [progress, h('div', {}, h('h3', {}, 'Electrode contact'), contactNote), wave.el, pensBlock],
  });
  const segmented = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Time shown' }, windowButtons);
  frame.head.querySelector('.back').before(segmented);
  root.append(frame.root);

  // Every graph canvas: hover reads a moment, drag or scroll moves through time.
  function wireCanvas(canvas, last) {
    let drag = null;
    const plotWidth = () => { const r = canvas.getBoundingClientRect(); return plotBox(r.width, r.height, last).w; };
    canvas.addEventListener('pointermove', (e) => {
      const r = canvas.getBoundingClientRect();
      const plot = plotBox(r.width, r.height, last);
      if (drag) {
        pan(-((e.clientX - drag.x) / plot.w) * win.s);
        drag.x = e.clientX;
        hoverAge = null;
        return;
      }
      const range = viewRange();
      const t = range.start + ((e.clientX - r.left - plot.x) / plot.w) * win.s;
      hoverAge = Math.max(0, range.end - t);
    });
    canvas.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX };
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('dragging');
    });
    const endDrag = () => { drag = null; canvas.classList.remove('dragging'); };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', () => { if (!drag) hoverAge = null; });
    canvas.addEventListener('wheel', (e) => {
      // Trackpad sideways swipe, or an ordinary wheel: both move through time.
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!d) return;
      e.preventDefault();
      pan((d / plotWidth()) * win.s);
    }, { passive: false });
  }

  const charts = BANDS.map((band) => {
    const canvas = h('canvas', { 'aria-hidden': 'true' });
    const label = h('div', { class: 'wave-label' },
      h('div', { class: 'wave-name' }, h('span', { class: 'swatch', style: { background: band.color } }), band.label, h('small', {}, band.hz)),
      h('p', { class: 'wave-meaning' }, MEANING[band.key]));
    // Outside the graph: the current level, as a multiple of baseline once there is one,
    // with a small bar from the baseline mark (×¼ on the left to ×4 on the right).
    const num = h('div', { class: 'wv-num' }, '–');
    const unit = h('div', { class: 'wv-unit' }, '');
    const fill = h('i', { class: 'wv-fill', style: { background: band.color } });
    const meter = h('div', { class: 'wv-meter', hidden: true }, fill, h('b'));
    const value = h('div', { class: 'wave-value', 'aria-live': 'off' }, num, unit, meter);
    const row = h('div', { class: 'wave-row', role: 'img', 'aria-label': `${band.label}, live` }, label, canvas, value);
    wireCanvas(canvas, false);
    return { band, canvas, num, unit, fill, meter, row, yMax: null, yTarget: null, yKey: '' };
  });

  // ---- signal strength: the band's own scores ----
  const sqcCanvas = h('canvas', { 'aria-hidden': 'true' });
  const sqcNum = h('div', { class: 'wv-num' }, '–');
  const chips = ELECTRODES.map((e) => h('span', { title: e.title }, h('i', { style: { background: e.color } }), e.name, h('b', {}, '–')));
  const sqcRow = h('div', { class: 'wave-row signal-row', role: 'img', 'aria-label': 'Signal strength, live' },
    h('div', { class: 'wave-label' },
      h('div', { class: 'wave-name' }, 'Signal strength'),
      h('p', { class: 'wave-meaning', title: 'The FRENZ band scores each electrode 1 (good) or 0 (no usable signal) about every 5 seconds.' }, 'The band\'s own score, about every 5 s.'),
      h('div', { class: 'sqc-chips' }, chips)),
    sqcCanvas,
    h('div', { class: 'wave-value' }, sqcNum, h('div', { class: 'wv-unit' }, 'electrodes good')));
  wireCanvas(sqcCanvas, true);
  const signal = { canvas: sqcCanvas };

  // ---- timeline: the whole kept history, with the visible window as a handle ----
  const thumb = h('div', { class: 'tl-thumb', role: 'slider', tabindex: '0', 'aria-label': 'Time shown in the graphs' });
  const track = h('div', { class: 'tl-track' }, thumb);
  const tlStart = h('span', { class: 'tl-edge' });
  const tlEnd = h('span', { class: 'tl-edge' });
  const liveBtn = h('button', { class: 'btn small', type: 'button', onclick: goLive }, 'Back to live');
  const tlInfo = h('p', { class: 'tl-info' });
  const timeline = h('div', { class: 'wave-row timeline-row' },
    h('div', { class: 'wave-label' }, h('div', { class: 'wave-name', style: { fontSize: '18px' } }, 'Timeline'), tlInfo),
    h('div', { class: 'tl-body' }, tlStart, track, tlEnd, liveBtn));
  /** Time at a horizontal position on the track. */
  const trackTime = (clientX) => {
    const r = track.getBoundingClientRect();
    const { first, liveEnd } = extent();
    return first + Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * (liveEnd - first);
  };
  let tlDrag = null;
  track.addEventListener('pointerdown', (e) => {
    track.setPointerCapture(e.pointerId);
    const range = viewRange();
    if (e.target === thumb) {
      tlDrag = { offset: trackTime(e.clientX) - range.end };
    } else {
      // Click on the track: centre the window there, then keep dragging from it.
      pan(trackTime(e.clientX) + win.s / 2 - range.end);
      tlDrag = { offset: -win.s / 2 };
    }
  });
  track.addEventListener('pointermove', (e) => { if (tlDrag) pan(trackTime(e.clientX) - tlDrag.offset - viewRange().end); });
  track.addEventListener('pointerup', () => { tlDrag = null; });
  track.addEventListener('pointercancel', () => { tlDrag = null; });
  thumb.addEventListener('keydown', (e) => {
    const moves = { ArrowLeft: -win.s / 4, ArrowRight: win.s / 4, PageUp: -win.s, PageDown: win.s };
    if (e.key in moves) { e.preventDefault(); pan(moves[e.key]); }
    if (e.key === 'Home') { e.preventDefault(); pan(-HISTORY_SECONDS * 2); }
    if (e.key === 'End') { e.preventDefault(); goLive(); }
  });
  function drawTimeline(range) {
    const span = Math.max(1e-6, range.liveEnd - range.first);
    const left = (range.start - range.first) / span;
    const width = win.s / span;
    thumb.style.left = `${Math.max(0, left) * 100}%`;
    thumb.style.width = `${Math.min(1, width) * 100}%`;
    thumb.classList.toggle('live', follow);
    thumb.setAttribute('aria-valuetext', `${timeOfDay(range.start)} to ${timeOfDay(Math.min(range.end, range.now))}${follow ? ', live' : ''}`);
    tlStart.textContent = timeOfDay(range.first, false);
    tlEnd.textContent = 'now';
    liveBtn.hidden = follow;
    const kept = Math.round((range.now - range.first) / 60);
    tlInfo.textContent = follow
      ? `${kept < 1 ? 'Under a minute' : `${kept} min`} kept, up to 30. Drag a graph or this bar to look back.`
      : `Looking back at ${timeOfDay(range.start)} to ${timeOfDay(range.end)}. New readings are still being kept.`;
  }

  const offlineNote = h('div', { class: 'live-paused', hidden: true },
    h('span', {}, 'The band disconnected. The graphs carry on when it reconnects.'),
    h('button', { class: 'btn small', type: 'button', onclick: () => send({ t: 'connect' }) }, 'Connect'));
  const view = h('div', { class: 'waves-live' },
    h('p', { class: 'waves-intro' }, 'Each graph is one rhythm at your forehead, updated four times a second. New readings appear on the right. Paler stretches are blinks or jaw movement, which show up strongly at the forehead; gaps are moments an electrode lost contact. Point at a graph to read any moment; drag it or scroll to look back.'),
    h('div', { class: 'wave-rows' }, charts.map((c) => c.row), sqcRow),
    timeline,
    offlineNote);
  // The baseline window, shown instead of the graphs until there is a baseline.
  const recArea = h('div', { class: 'fix waves-fix' });
  /** Show either the graphs or the baseline window, never both. */
  function showGraphs(on) {
    frame.body.replaceChildren(on ? view : recArea);
    segmented.hidden = !on;
    pensBlock.hidden = !on;
  }

  // ---- readouts beside the graphs ----
  const offs = [];
  offs.push(on('bands', (f) => {
    if (f.sqc) {
      sqcNum.textContent = `${f.sqc.filter((q) => q >= 0.5).length}/4`;
      ELECTRODES.forEach((e, k) => {
        const q = f.sqc[e.i];
        chips[k].lastChild.textContent = q.toFixed(q % 1 ? 1 : 0);
        chips[k].classList.toggle('poor', q < 0.5);
      });
    }
    if (followValues(f)) renderValues(currentValues());
  }));
  offs.push(on('status', (s) => { if (s.state !== 'streaming') smoothedLog = null; }));
  // Smoothed over about a second so the number is readable. Unlike the other
  // apps' shared readout (bus.js), which holds still through blinks and jaw
  // movement, this follows them, so the number agrees with the graphs. Only
  // readings with a forehead electrode off the skin are skipped.
  let smoothedLog = null;
  function followValues(f) {
    if (!f.ok || !f.p || f.rail) return false;
    const k = 1 - Math.exp(-READING_SECONDS / VALUE_SMOOTH_SECONDS);
    if (!smoothedLog) {
      smoothedLog = Object.fromEntries(BANDS.map((b) => [b.key, Math.log(f.p[b.key] + 1e-9)]));
    } else {
      for (const b of BANDS) smoothedLog[b.key] += (Math.log(f.p[b.key] + 1e-9) - smoothedLog[b.key]) * k;
    }
    return true;
  }
  const currentValues = () => smoothedLog && Object.fromEntries(BANDS.map((b) => [b.key, Math.exp(smoothedLog[b.key])]));
  function renderValues(values) {
    if (!values) return;
    for (const c of charts) {
      const v = values[c.band.key];
      c.meter.hidden = !baseline;
      if (!baseline) { c.num.textContent = fmt(v); c.unit.textContent = 'µV² now'; continue; }
      const ratio = v / baseline.p[c.band.key];
      c.num.textContent = formatRatio(ratio);
      c.unit.textContent = 'of baseline';
      // log scale: ×¼ at 0%, ×1 at 50%, ×4 at 100%
      const pos = Math.max(0, Math.min(1, 0.5 + Math.log(ratio) / Math.log(16)));
      c.fill.style.left = `${Math.min(pos, 0.5) * 100}%`;
      c.fill.style.width = `${Math.abs(pos - 0.5) * 100}%`;
    }
  }
  function clearValues() {
    for (const c of charts) { c.num.textContent = '–'; c.unit.textContent = ''; c.meter.hidden = true; }
  }
  const updateContact = () => {
    const c = live.contact;
    const streaming = live.status.state === 'streaming';
    const front = c[0] >= 1 && c[2] >= 1;
    contactNote.textContent = !streaming ? 'Waiting for the band to stream.'
      : front ? 'Forehead electrodes are touching the skin.' : 'Move the band so both forehead pads sit flat on the skin.';
    contactNote.className = `note${streaming && !front ? ' err' : ''}`;
    offlineNote.hidden = streaming || !baseline;
  };
  offs.push(on('bands', updateContact), on('status', updateContact));
  updateContact();

  // ---- the baseline, recorded alongside the live graphs ----
  let stopCollect = null;
  function measure() {
    stopCollect?.();
    baseline = null;
    view.removeAttribute('data-offline-ok');
    clearValues();
    showGraphs(false);
    recArea.replaceChildren();
    progress.replaceChildren(
      h('h3', {}, 'First, your baseline'),
      h('p', { class: 'note' }, 'For 2 minutes the band measures each of your brain rhythms while you rest. Look at the red dot, relax your face and jaw, and keep your eyes open. The live graphs appear when it is done, each with your baseline as a dotted line.'));
    // Not streaming: the band guard covers the screen and reopens it once the band streams.
    if (live.status.state !== 'streaming') return;
    stopCollect = record(recArea, {
      settle: 3,
      onDone: ({ frames, total }) => { stopCollect = null; finished(frames, total); },
      onAbort: () => { stopCollect = null; }, // the band guard takes over and restarts it
    });
  }


  function finished(frames, total) {
    const quality = total ? frames.length / total : 0;
    if (frames.length < MIN_CLEAN_FRAMES) {
      // Still no graphs: they need a baseline.
      recArea.replaceChildren(h('div', { class: 'overlay' }, card(() => ctx.go('menu'), {},
        h('h2', {}, 'Not enough clean signal'),
        h('p', {}, `Only ${Math.round(quality * 100)}% of the 2 minutes was clean, so no baseline was saved. Adjust the band until the electrode contact note on the right says the forehead pads are touching the skin, then measure again.`),
        h('div', { class: 'row' }, h('button', { class: 'btn big', type: 'button', onclick: measure }, 'Measure again')))));
      return;
    }
    visitor.baseline = buildBaseline(frames, total); // the other apps use this recording as the baseline
    ctx.refresh();
    useBaseline(visitor.baseline, true);
  }

  /** Show a baseline: dotted lines, values as multiples of it, and a summary beside the graphs. */
  function useBaseline(base, fresh) {
    baseline = base;
    showGraphs(true);
    // From here the graphs are useful even if the band drops: keep them, don't restart.
    view.setAttribute('data-offline-ok', '');
    renderValues(currentValues() || live.frame?.sp);
    const quality = base.totalFrames ? base.goodFrames / base.totalFrames : 1;
    const totalPower = BANDS.reduce((s, b) => s + base.p[b.key], 0);
    const strongest = [...BANDS].sort((a, b) => base.p[b.key] - base.p[a.key])[0];
    progress.replaceChildren(
      h('h3', {}, fresh ? 'Baseline set' : 'Using your baseline'),
      h('p', { class: 'note' }, `${fresh ? '' : `Recorded at ${timeOfDay(base.takenAt / 1000, false)}. `}${Math.round(quality * 100)}% of its 2 minutes was clean. The dotted line on each graph is that rhythm's average. Every other app compares you with it: ×2 means twice this level.`),
      h('p', { class: 'note' }, `Strongest rhythm: ${strongest.label}, ${Math.round((base.p[strongest.key] / totalPower) * 100)}% of all power.${strongest.key === 'delta' ? ' That is usual at the forehead.' : ''}`),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: () => ctx.go('alpha') }, 'Try Alpha Bloom'),
        h('button', { class: 'btn ghost', type: 'button', onclick: measure }, 'Measure again')));
    updateContact();
  }

  // ---- drawing: every animation frame, so the graphs glide rather than tick ----
  const stopDraw = every(() => {
    if (!view.isConnected) return; // the baseline window is showing
    const range = viewRange();
    const points = history.points;
    for (const c of charts) drawChart(c, range, points, baseline, hoverAge, win);
    drawSignal(signal, range, points, hoverAge, win);
    drawTimeline(range);
  });

  // Only measure when this visitor has no baseline yet; otherwise show the one they have.
  if (visitor.baseline) useBaseline(visitor.baseline, false); else measure();
  return () => {
    stopCollect?.();
    stopDraw();
    offs.forEach((off) => off());
    wave.destroy();
    pens.destroy();
  };
}

function fmt(v) {
  return v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
}

function plotBox(w, hgt, last) {
  return { x: 6, y: 6, w: Math.max(10, w - 6 - 96), h: Math.max(10, hgt - 6 - (last ? 24 : 6)) };
}

/** Vertical gridlines at round clock times. */
function timeGrid(g, plot, range, win, X) {
  g.strokeStyle = GRID;
  g.lineWidth = 1;
  g.beginPath();
  for (let t = Math.ceil(range.start / win.step) * win.step; t <= range.end; t += win.step) {
    const x = Math.round(X(t)) + 0.5;
    g.moveTo(x, plot.y); g.lineTo(x, plot.y + plot.h);
  }
  g.stroke();
}

/** Clock-time labels under the last graph (all six share the axis). */
function timeAxis(g, plot, range, win, X) {
  g.fillStyle = INK_3;
  g.font = '12px "Avenir Next", system-ui, sans-serif';
  g.textBaseline = 'top';
  for (let t = Math.ceil(range.start / win.step) * win.step; t <= range.end; t += win.step) {
    const label = timeOfDay(t, win.step < 60);
    const tw = g.measureText(label).width;
    const x = X(t) - tw / 2;
    if (x >= plot.x - 2 && x + tw <= plot.x + plot.w + 2) g.fillText(label, x, plot.y + plot.h + 7);
  }
}

/** The shared crosshair and its readout box. */
function crosshair(g, plot, x, text) {
  g.strokeStyle = INK;
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(x, plot.y); g.lineTo(x, plot.y + plot.h); g.stroke();
  g.font = '600 12px "Avenir Next", system-ui, sans-serif';
  g.textBaseline = 'top';
  const tw = g.measureText(text).width + 12;
  const tx = Math.min(Math.max(x + 8, plot.x), plot.x + plot.w - tw);
  g.fillStyle = 'rgba(247, 250, 246, .94)';
  g.fillRect(tx, plot.y, tw, 20);
  g.fillStyle = INK;
  g.fillText(text, tx + 6, plot.y + 4);
}

function drawChart(c, range, points, baseline, hoverAge, win) {
  const { ctx: g, w, h: hgt } = fit(c.canvas);
  g.clearRect(0, 0, w, hgt);
  const plot = plotBox(w, hgt, false);
  const key = c.band.key;
  const base = baseline?.p[key] ?? null;
  const X = (t) => plot.x + ((t - range.start) / win.s) * plot.w;
  const from = indexAt(points, range.start - 1);
  const to = indexAt(points, range.end + 1);

  // Scale: linear from zero, fitted to what is on screen (and to twice the
  // baseline once there is one). Recomputed only when the view moves on by a
  // reading or so, and eased, so the line never jumps. Only clean readings set
  // it: a blink can be 50x the usual delta, and letting it set the scale would
  // flatten everything else, so blink and jaw peaks clip at the top instead.
  const yKey = `${from}:${to}:${base}`;
  if (yKey !== c.yKey) {
    c.yKey = yKey;
    const visible = [];
    for (let i = from; i < to; i++) { const pt = points[i]; if (pt.clean && pt.p) visible.push(pt.p[key]); }
    visible.sort((a, b) => a - b);
    const p98 = visible.length ? visible[Math.floor(0.98 * (visible.length - 1))] : 1;
    c.yTarget = Math.max(base ? base * 2 : 0, p98 * 1.15, 1e-6);
  }
  c.yMax = c.yMax == null ? c.yTarget : c.yMax + (c.yTarget - c.yMax) * (c.yTarget > c.yMax ? 0.15 : 0.03);
  const Y = (v) => plot.y + plot.h - (Math.min(v, c.yMax) / c.yMax) * plot.h;

  timeGrid(g, plot, range, win, X);
  g.strokeStyle = GRID;
  g.beginPath(); g.moveTo(plot.x, Math.round(Y(0)) - 0.5); g.lineTo(plot.x + plot.w, Math.round(Y(0)) - 0.5); g.stroke();

  // left-out moments (a forehead electrode off the skin): a light tick along the floor
  g.fillStyle = '#c9d3cb';
  for (let i = from; i < to; i++) {
    const pt = points[i];
    if (plottable(pt)) continue;
    const t1 = points[i + 1]?.t ?? pt.t + READING_SECONDS;
    g.fillRect(X(pt.t), plot.y + plot.h - 4, Math.max(1.5, X(t1) - X(pt.t)), 4);
  }

  // the rhythm: a 2px line in its colour, broken across gaps. A segment that
  // touches a blink or jaw-movement reading is drawn paler, in its own path.
  g.save();
  g.beginPath(); g.rect(plot.x, plot.y - 2, plot.w, plot.h + 4); g.clip();
  g.lineWidth = win.s > 300 ? 1.25 : 2; // thinner when 30 minutes are squeezed in
  g.lineJoin = 'round';
  g.lineCap = 'round';
  const solid = new Path2D();
  const pale = new Path2D();
  let prev = null;
  let head = null;
  for (let i = from; i < to; i++) {
    const pt = points[i];
    if (!plottable(pt)) { prev = null; head = null; continue; }
    const x = X(pt.t);
    const y = Y(pt.p[key]);
    if (prev && pt.t - prev.t <= GAP_SECONDS) {
      const path = prev.clean && pt.clean ? solid : pale;
      path.moveTo(prev.x, prev.y);
      path.lineTo(x, y);
    } else {
      // a lone reading after a gap: a dot-sized segment, so it still shows
      (pt.clean ? solid : pale).moveTo(x, y);
      (pt.clean ? solid : pale).lineTo(x + 0.01, y);
    }
    prev = { x, y, t: pt.t, clean: pt.clean };
    head = { x, y, t: pt.t, clean: pt.clean };
  }
  g.strokeStyle = c.band.color;
  g.globalAlpha = ARTIFACT_ALPHA;
  g.stroke(pale);
  g.globalAlpha = 1;
  g.stroke(solid);
  // the newest reading: a dot at the end of the line (only when it is on screen)
  if (head && range.now - head.t < 1) {
    g.fillStyle = c.band.color;
    g.globalAlpha = head.clean ? 1 : ARTIFACT_ALPHA;
    g.beginPath(); g.arc(head.x, head.y, 3.5, 0, Math.PI * 2); g.fill();
    g.globalAlpha = 1;
  }
  g.restore();

  // the baseline: a dotted ink line, labelled in the right gutter
  g.textBaseline = 'middle';
  if (base != null) {
    const by = Math.round(Y(base)) + 0.5;
    g.strokeStyle = INK;
    g.lineWidth = 1.5;
    g.setLineDash([2, 4]);
    g.beginPath(); g.moveTo(plot.x, by); g.lineTo(plot.x + plot.w, by); g.stroke();
    g.setLineDash([]);
    g.fillStyle = INK;
    g.font = '600 12px "Avenir Next", system-ui, sans-serif';
    g.fillText('baseline', plot.x + plot.w + 8, by - 7);
    g.fillStyle = INK_2;
    g.font = '12px "Avenir Next", system-ui, sans-serif';
    g.fillText(`${fmt(base)} µV²`, plot.x + plot.w + 8, by + 8);
  } else {
    g.fillStyle = INK_3;
    g.font = '12px "Avenir Next", system-ui, sans-serif';
    g.fillText('baseline:', plot.x + plot.w + 8, plot.y + plot.h / 2 - 7);
    g.fillText('measuring…', plot.x + plot.w + 8, plot.y + plot.h / 2 + 8);
  }

  // shared crosshair: the same moment on all six graphs
  if (hoverAge != null) {
    const t = range.end - hoverAge;
    const x = Math.round(X(t)) + 0.5;
    const near = nearest(points, t);
    let text = `${timeOfDay(t)}  no reading`;
    if (near && Math.abs(near.t - t) < Math.max(0.5, win.s / plot.w)) {
      if (plottable(near)) {
        const v = near.p[key];
        const what = near.clean ? '' : `  (${artifactName(near) || 'artifact'})`;
        text = `${timeOfDay(t)}  ${base ? `${formatRatio(v / base)} of baseline` : `${fmt(v)} µV²`}${what}`;
        g.fillStyle = c.band.color;
        g.beginPath(); g.arc(X(near.t), Y(v), 4, 0, Math.PI * 2); g.fill();
        g.strokeStyle = PAPER_HI; g.lineWidth = 2; g.stroke();
      } else {
        text = `${timeOfDay(t)}  left out (forehead electrode off the skin)`;
      }
    }
    crosshair(g, plot, x, text);
  }
}

/** The reading closest in time to t. */
function nearest(points, t) {
  const i = indexAt(points, t);
  const a = points[i - 1];
  const b = points[i];
  if (!a) return b || null;
  if (!b) return a;
  return t - a.t <= b.t - t ? a : b;
}

/** Signal strength: each electrode's score from the band (0 to 1) as its own step line. */
function drawSignal(c, range, points, hoverAge, win) {
  const { ctx: g, w, h: hgt } = fit(c.canvas);
  g.clearRect(0, 0, w, hgt);
  const plot = plotBox(w, hgt, true);
  const X = (t) => plot.x + ((t - range.start) / win.s) * plot.w;
  const [lo, hi] = SQC_RANGE;
  const Y = (q) => plot.y + plot.h - ((q - lo) / (hi - lo)) * plot.h;
  const from = indexAt(points, range.start - 6);
  const to = indexAt(points, range.end + 1);

  timeGrid(g, plot, range, win, X);
  g.strokeStyle = GRID;
  g.beginPath();
  for (const q of [0, 1]) { const y = Math.round(Y(q)) + 0.5; g.moveTo(plot.x, y); g.lineTo(plot.x + plot.w, y); }
  g.stroke();
  g.textBaseline = 'middle';
  g.font = '12px "Avenir Next", system-ui, sans-serif';
  g.fillStyle = INK_2;
  g.fillText('1  good', plot.x + plot.w + 8, Y(1));
  g.fillText('0  no signal', plot.x + plot.w + 8, Y(0));

  // one step line per electrode, staggered so all four stay visible
  g.save();
  g.beginPath(); g.rect(plot.x, plot.y - 2, plot.w, plot.h + 4); g.clip();
  g.lineWidth = win.s > 300 ? 1.5 : 2;
  g.lineJoin = 'miter';
  for (const e of ELECTRODES) {
    g.strokeStyle = e.color;
    g.beginPath();
    let prev = null;
    let head = null;
    for (let i = from; i < to; i++) {
      const pt = points[i];
      if (!pt.sqc) { prev = null; continue; }
      const x = X(pt.t);
      const y = Y(pt.sqc[e.i] + e.off);
      if (!prev || pt.t - prev.t > 6) g.moveTo(x, y);
      else if (y !== prev.y) { g.lineTo(x, prev.y); g.lineTo(x, y); }
      else g.lineTo(x, y);
      prev = { t: pt.t, y };
      head = { x, y, t: pt.t };
    }
    g.stroke();
    if (head && range.now - head.t < 1) {
      g.fillStyle = e.color;
      g.beginPath(); g.arc(head.x, head.y, 3, 0, Math.PI * 2); g.fill();
    }
  }
  g.restore();

  timeAxis(g, plot, range, win, X);

  if (hoverAge != null) {
    const t = range.end - hoverAge;
    let near = null;
    for (let i = Math.min(indexAt(points, t + 0.3), points.length) - 1; i >= 0 && i >= from; i--) {
      if (points[i].sqc) { near = points[i]; break; }
    }
    const text = near && t - near.t < 6
      ? `${timeOfDay(t)}  ${ELECTRODES.map((e) => `${e.name} ${near.sqc[e.i]}`).join(', ')}`
      : `${timeOfDay(t)}  no score`;
    crosshair(g, plot, Math.round(X(t)) + 0.5, text);
  }
}
