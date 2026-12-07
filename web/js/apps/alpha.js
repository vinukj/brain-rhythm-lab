// Alpha Bloom: sand on a vibrating (Chladni) plate settles into a resonance
// pattern as alpha power rises above the visitor's own baseline.
import { on } from '../bus.js';
import { bandRatios, formatRatio, visitor } from '../store.js';
import { appFrame, bandPens, card, every, fit, h, stripPanel, wavePanel } from '../ui.js';
import { Hum, cueClose, cueOpen } from '../audio.js';

const PHASES = [
  { kind: 'open', seconds: 8 },
  { kind: 'closed', seconds: 15 },
  { kind: 'open', seconds: 8 },
  { kind: 'closed', seconds: 15 },
  { kind: 'open', seconds: 6 },
];
const MODES = [[3, 5], [2, 7], [4, 7], [1, 6], [5, 8]];
const GRAINS = 2800;
const SETTLE_SKIP = 2.5; // seconds at the start of a phase left out of the averages

/** Map an alpha ratio to how settled the sand is: ×1.15 → 0, ×2.5 → 1. */
const orderFor = (ratio) => Math.max(0, Math.min(1, (ratio - 1.15) / 1.35));

export function mount(root, ctx) {
  const readVal = h('span', { class: 'val', style: { color: '#ef7d16' } }, '×1.0');
  const readout = h('div', {}, h('h3', {}, 'Alpha right now'),
    h('div', { class: 'readout' }, readVal, h('span', { class: 'lbl' }, 'of your', h('br'), 'baseline')));
  const strip = stripPanel('Alpha over time', {
    seconds: 60, min: 0.33, max: 6,
    series: [{ key: 'alpha', label: 'Alpha', color: '#ef7d16', width: 3 }, { key: 'beta', label: 'Beta', color: 'rgba(215,38,61,.55)', width: 1.5 }],
  }, true);
  const pens = bandPens();
  const wave = wavePanel(4);
  const frame = appFrame({ onBack: () => ctx.go('menu'), title: 'Alpha Bloom', sub: 'Close your eyes and let the sand settle', rail: [readout, strip.el, h('div', {}, h('h3', {}, 'All rhythms against your baseline'), pens.el), wave.el] });
  root.append(frame.root);

  const canvas = h('canvas', { class: 'fill' });
  const overlay = h('div', { class: 'overlay' });
  const cue = h('div', { class: 'cue top-cue', hidden: true, style: { fontSize: '52px', padding: '8px 22px' } });
  frame.body.append(canvas, cue, overlay);

  // ---- sand simulation ----
  const xs = new Float32Array(GRAINS);
  const ys = new Float32Array(GRAINS);
  for (let i = 0; i < GRAINS; i++) { xs[i] = Math.random(); ys[i] = Math.random(); }
  let mode = MODES[0];
  let order = 0;
  let ratio = 1;
  let highSince = null;
  let modeIndex = 0;

  function step(dt) {
    const target = orderFor(ratio);
    order += (target - order) * (1 - Math.exp(-dt / 0.8));
    const [n, m] = mode;
    const pn = Math.PI * n;
    const pm = Math.PI * m;
    const pull = Math.min(1, 6 * order * dt);
    const jitter = (0.0015 + 0.03 * Math.pow(1 - order, 1.6)) * dt * 60;
    for (let i = 0; i < GRAINS; i++) {
      const x = xs[i];
      const y = ys[i];
      const cnx = Math.cos(pn * x); const cmy = Math.cos(pm * y);
      const cmx = Math.cos(pm * x); const cny = Math.cos(pn * y);
      const f = cnx * cmy - cmx * cny;
      const fx = -pn * Math.sin(pn * x) * cmy + pm * Math.sin(pm * x) * cny;
      const fy = -pm * cnx * Math.sin(pm * y) + pn * cmx * Math.sin(pn * y);
      const g2 = fx * fx + fy * fy + 1e-3;
      // Newton step towards the nodal lines (f = 0), capped so grains slide.
      let dx = (-f * fx / g2) * pull;
      let dy = (-f * fy / g2) * pull;
      const len = Math.hypot(dx, dy);
      if (len > 0.02) { dx *= 0.02 / len; dy *= 0.02 / len; }
      let nx = x + dx + (Math.random() - 0.5) * jitter;
      let ny = y + dy + (Math.random() - 0.5) * jitter;
      if (nx < 0) nx = -nx; if (nx > 1) nx = 2 - nx;
      if (ny < 0) ny = -ny; if (ny > 1) ny = 2 - ny;
      xs[i] = nx; ys[i] = ny;
    }
  }

  function draw() {
    const { ctx: g, w, h: hgt } = fit(canvas);
    g.clearRect(0, 0, w, hgt);
    // Leave room above the plate for the eyes open / closed cue.
    const size = Math.max(120, Math.min(w * 0.86, hgt - 170));
    const ox = (w - size) / 2;
    const oy = hgt - size - 34;
    g.fillStyle = '#f7faf6';
    g.fillRect(ox, oy, size, size);
    g.strokeStyle = '#1b2541';
    g.lineWidth = 2;
    g.strokeRect(ox, oy, size, size);
    const [n, m] = mode;
    const hot = order > 0.35;
    const grain = Math.max(1.6, size / 380);
    for (let i = 0; i < GRAINS; i++) {
      const x = xs[i];
      const y = ys[i];
      if (hot) {
        const f = Math.cos(Math.PI * n * x) * Math.cos(Math.PI * m * y) - Math.cos(Math.PI * m * x) * Math.cos(Math.PI * n * y);
        g.fillStyle = Math.abs(f) < 0.07 ? '#ef7d16' : '#1b2541';
      } else {
        g.fillStyle = '#1b2541';
      }
      g.fillRect(ox + x * size, oy + y * size, grain, grain);
    }
    // a slim "resonance" gauge under the plate
    g.fillStyle = '#d5e3d7';
    g.fillRect(ox, oy + size + 12, size, 8);
    g.fillStyle = '#ef7d16';
    g.fillRect(ox, oy + size + 12, size * order, 8);
  }

  const stopTick = every((dt) => {
    step(dt);
    draw();
    if (state === 'free') {
      if (order > 0.8) {
        highSince ??= performance.now();
        if (performance.now() - highSince > 6000) { nextMode(); highSince = null; }
      } else highSince = null;
    }
  });

  function nextMode() {
    modeIndex = (modeIndex + 1) % MODES.length;
    mode = MODES[modeIndex];
  }

  // ---- live data ----
  let state = 'intro';
  let phase = null; // { kind, start, region }
  const samples = []; // { kind, ratio, t }
  const hum = new Hum();
  const offBands = on('bands', (f) => {
    const r = bandRatios(f);
    if (!r) return;
    ratio = r.alpha;
    readVal.textContent = formatRatio(ratio);
    strip.chart.push({ alpha: r.alpha, beta: r.beta });
    hum.set(orderFor(ratio));
    if (phase && (performance.now() - phase.start) / 1000 > SETTLE_SKIP && !f.artifact) {
      samples.push({ kind: phase.kind, ratio: f.p.alpha / visitor.baseline.p.alpha, smooth: ratio });
    }
  });

  // ---- guided run ----
  let runTimer = null;
  function guided() {
    state = 'guided';
    overlay.replaceChildren();
    samples.length = 0;
    strip.chart.clear();
    let index = -1;
    let phaseEnd = 0;
    const advance = () => {
      if (phase?.region) strip.chart.endRegion(phase.region);
      index++;
      if (index >= PHASES.length) return finish();
      const p = PHASES[index];
      phase = { kind: p.kind, start: performance.now() };
      phaseEnd = performance.now() + p.seconds * 1000;
      if (p.kind === 'closed') {
        mode = MODES[Math.floor(index / 2) % MODES.length];
        phase.region = strip.chart.region('rgba(239,125,22,.16)', 'eyes closed');
        cueClose();
        hum.start();
      } else {
        if (index > 0) cueOpen();
        hum.stop();
      }
    };
    advance();
    runTimer = setInterval(() => {
      const left = Math.ceil((phaseEnd - performance.now()) / 1000);
      if (left <= 0) { advance(); return; }
      cue.hidden = false;
      cue.replaceChildren(
        phase.kind === 'closed' ? 'Eyes closed' : 'Eyes open',
        h('small', {}, phase.kind === 'closed'
          ? `Keep them closed and relax. Open at the chime, in ${left} s`
          : index === 0 ? `Look at the plate. Close your eyes at the chime, in ${left} s` : `Look at the plate for ${left} s`));
    }, 200);
  }

  function finish() {
    clearInterval(runTimer);
    runTimer = null;
    hum.stop();
    phase = null;
    cue.hidden = true;
    state = 'results';
    const avg = (kind) => {
      const v = samples.filter((s) => s.kind === kind).map((s) => Math.log(s.ratio));
      return v.length ? Math.exp(v.reduce((a, b) => a + b, 0) / v.length) : null;
    };
    const closed = avg('closed');
    const open = avg('open');
    const peak = Math.max(1, ...samples.filter((s) => s.kind === 'closed').map((s) => s.smooth));
    const rose = closed && open && closed / open >= 1.25;
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, rose ? `Your alpha rose to ${formatRatio(closed)} with your eyes closed` : 'Alpha barely moved this time'),
      h('p', {}, rose
        ? 'Closing your eyes cuts off most visual input, and the brain idles into a slower 8–13 Hz rhythm. That rhythm is alpha, first recorded by Hans Berger in 1929.'
        : 'A tense jaw, a busy mind or a loose band can mask it. Relax your forehead, let your shoulders drop and try once more.'),
      h('table', { class: 'results' },
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Alpha against your baseline'))),
        h('tbody', {},
          h('tr', {}, h('td', {}, 'Eyes open'), h('td', { class: 'num' }, formatRatio(open))),
          h('tr', {}, h('td', {}, 'Eyes closed'), h('td', { class: 'num up' }, formatRatio(closed))),
          h('tr', {}, h('td', {}, 'Highest moment'), h('td', { class: 'num' }, formatRatio(peak))))),
      h('div', { class: 'row' },
        h('button', { class: 'btn big', type: 'button', onclick: guided }, 'Run it again'),
        h('button', { class: 'btn ghost', type: 'button', onclick: free }, 'Free play'))));
  }

  function free() {
    state = 'free';
    overlay.replaceChildren();
    cue.hidden = false;
    cue.replaceChildren('Free play', h('small', {}, 'Close your eyes whenever you like. Hold the pattern for 6 s to unlock the next one.'));
    hum.start();
    const stopBtn = h('button', { class: 'btn ghost small', type: 'button', onclick: () => { hum.stop(); stopBtn.remove(); intro(); } }, 'End free play');
    frame.head.querySelector('.back').before(stopBtn); // keep Back to the menu last
  }

  function intro() {
    state = 'intro';
    cue.hidden = true;
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, 'Close your eyes, settle the sand'),
      h('p', {}, 'Alpha is the brain’s idling rhythm. It grows when you close your eyes and relax. As your alpha rises above your baseline, the sand on this plate stops jittering and gathers into a pattern.'),
      h('p', {}, 'You will hear a chime when to close and open your eyes. While they are closed, a soft hum rises as your alpha rises.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn big', type: 'button', onclick: guided }, 'Start the guided run (52 s)'),
        h('button', { class: 'btn ghost', type: 'button', onclick: free }, 'Free play'))));
  }
  intro();

  return () => {
    stopTick(); offBands(); hum.stop();
    if (runTimer) clearInterval(runTimer);
    strip.destroy(); pens.destroy(); wave.destroy();
  };
}
