// Neuron Hop: a blink or a jaw clench makes the neuron hop through gaps.
// Blinks are eye-muscle (EOG) signals and clenches are jaw-muscle (EMG)
// signals that the band picks up alongside EEG, and the copy says so.
import { on } from '../bus.js';
import { settings, visitor } from '../store.js';
import { appFrame, boardList, card, every, fit, h, paperGrid, scoreEntry, wavePanel } from '../ui.js';
import { crash, good, hop as hopSound } from '../audio.js';

const MODES = {
  // rise: how sharply the signal must be climbing to count as a new action.
  // The blink signal rebounds after each spike (a filter after-swing about 60%
  // of the peak), so it must climb clearly. That rebound is a step down, so it
  // can never retrigger.
  blink: { label: 'Blink', field: 'blink', fallback: 8, floor: 5, refractory: 250, rise: 1.15, verb: 'Blink hard', signal: 'eye-muscle (EOG)' },
  clench: { label: 'Jaw clench', field: 'emg', fallback: 3.5, floor: 2.5, refractory: 380, rise: 1.0, verb: 'Clench your jaw', signal: 'jaw-muscle (EMG)' },
};
const GRAVITY = 1.15;
const FLAP = -0.5;
const RADIUS = 0.038;
const PILLAR_W = 0.12;

export function mount(root, ctx) {
  const strength = h('span', { class: 'val' }, '–');
  const wave = wavePanel(5);
  const boardBox = h('div', {}, boardList('hop'));
  const explainer = h('p', { class: 'note' });
  const frame = appFrame({ onBack: () => ctx.go('menu'),
    title: 'Neuron Hop', sub: 'Your face is the controller',
    rail: [
      wave.el,
      h('div', {}, h('h3', {}, 'Trigger strength'), h('div', { class: 'readout' }, strength, h('span', { class: 'lbl' }, 'times your', h('br'), 'normal level'))),
      h('div', { class: 'panel' }, explainer),
      h('div', {}, h('h3', {}, 'Leaderboard'), boardBox),
    ],
  });
  root.append(frame.root);
  const canvas = h('canvas', { class: 'fill' });
  const fill = h('div', { class: 'fillbar' });
  const thrLine = h('div', { class: 'thr' });
  const meter = h('div', { class: 'meter', title: 'Trigger strength; the red line is the threshold' }, fill, thrLine);
  const overlay = h('div', { class: 'overlay' });
  frame.body.append(canvas, meter, overlay);

  let mode = null;
  let threshold = 5;
  let armed = true;
  let lastFire = 0;
  let firePeak = 0; // highest value since the last hop
  let value = 0;
  let prev = 0;
  let phase = 'choose'; // choose | calibrate | ready | play | over
  let calib = null;

  const meterPos = (v) => Math.max(0, Math.min(1, Math.log(Math.max(v, 0.5) / 0.5) / Math.log(80)));
  function renderMeter(fired) {
    fill.style.height = `${meterPos(value) * 100}%`;
    thrLine.style.bottom = `${meterPos(threshold) * 100}%`;
    meter.classList.toggle('fire', fired);
  }

  const offFast = on('fast', (m) => {
    if (!mode) return;
    value = m[MODES[mode].field] ?? 0;
    strength.textContent = `×${value.toFixed(value >= 10 ? 0 : 1)}`;
    const now = performance.now();
    let fired = false;
    if (phase === 'calibrate') calib.feed(value, now);
    else {
      const cfg = MODES[mode];
      // Re-arm as soon as the signal falls well off the spike that fired, not
      // only once it is back at rest. Waiting for rest merged quick taps.
      if (!armed) {
        firePeak = Math.max(firePeak, value);
        if (value < threshold * 0.8 || value < firePeak * 0.65) armed = true;
      }
      const rising = value > prev * cfg.rise;
      if (armed && rising && value >= threshold && now - lastFire > cfg.refractory) {
        armed = false;
        firePeak = value;
        lastFire = now;
        fired = true;
        trigger();
      }
    }
    prev = value;
    renderMeter(fired || now - lastFire < 150);
  });
  const onKey = (e) => {
    if (e.code === 'Space' && (phase === 'ready' || phase === 'play')) { e.preventDefault(); trigger(); }
  };
  window.addEventListener('keydown', onKey);

  // ---- game state ----
  let bird = { y: 0.45, v: 0, tilt: 0 };
  let pillars = [];
  let score = 0;
  let distance = 0;
  let speed = 0.3;
  let nextPillarAt = 0;
  let lastGap = 0.5;
  let gridOffset = 0;
  let flash = 0;

  function trigger() {
    if (phase === 'ready') { phase = 'play'; overlay.replaceChildren(); }
    if (phase !== 'play') return;
    bird.v = FLAP;
    hopSound();
  }

  function reset() {
    bird = { y: 0.45, v: 0, tilt: 0 };
    pillars = [];
    score = 0;
    distance = 0;
    speed = 0.3;
    nextPillarAt = 0.75;
    lastGap = 0.5;
  }

  const stopTick = every((dt) => {
    const { ctx: g, w, h: hgt } = fit(canvas);
    const W = w / hgt;
    const birdX = W * 0.28;
    if (phase === 'play') {
      bird.v += GRAVITY * dt;
      bird.y += bird.v * dt;
      bird.tilt += (Math.max(-0.5, Math.min(0.9, bird.v * 1.4)) - bird.tilt) * Math.min(1, dt * 10);
      distance += speed * dt;
      if (distance >= nextPillarAt) {
        const gap = Math.max(0.27, 0.36 - score * 0.006);
        const center = Math.max(0.12 + gap / 2, Math.min(0.88 - gap / 2, lastGap + (Math.random() - 0.5) * 0.45));
        lastGap = center;
        pillars.push({ x: W + 0.05, gap, center, passed: false });
        nextPillarAt = distance + 0.95;
      }
      for (const p of pillars) {
        p.x -= speed * dt;
        if (!p.passed && p.x + PILLAR_W < birdX - RADIUS) {
          p.passed = true;
          score++;
          speed = Math.min(0.5, speed * 1.02);
          good();
          flash = 1;
        }
        const withinX = birdX + RADIUS > p.x && birdX - RADIUS < p.x + PILLAR_W;
        if (withinX && (bird.y - RADIUS < p.center - p.gap / 2 || bird.y + RADIUS > p.center + p.gap / 2)) gameOver();
      }
      pillars = pillars.filter((p) => p.x > -PILLAR_W - 0.1);
      if (bird.y + RADIUS > 0.97) gameOver();
      if (bird.y - RADIUS < 0) { bird.y = RADIUS; bird.v = 0; }
      gridOffset += speed * dt * hgt;
    } else if (phase === 'ready' || phase === 'calibrate' || phase === 'choose') {
      bird.y = 0.45 + Math.sin(performance.now() / 400) * 0.02;
      gridOffset += 20 * dt;
    }
    flash = Math.max(0, flash - dt * 2);

    g.clearRect(0, 0, w, hgt);
    paperGrid(g, w, hgt, 24, gridOffset);
    // floor
    g.fillStyle = '#1b2541';
    g.fillRect(0, hgt * 0.97, w, hgt * 0.03);
    // pillars as stacked myelin segments
    for (const p of pillars) drawPillar(g, p, hgt);
    drawNeuron(g, birdX * hgt, bird.y * hgt, RADIUS * hgt, bird.tilt, performance.now());
    // score
    g.font = `700 ${Math.round(hgt * 0.12)}px "Avenir Next Condensed", sans-serif`;
    g.textAlign = 'center';
    g.fillStyle = flash > 0 ? '#ef7d16' : '#1b2541';
    if (phase === 'play' || phase === 'over') g.fillText(String(score), w / 2, hgt * 0.16);
    g.textAlign = 'left';
  });

  function drawPillar(g, p, hgt) {
    const x = p.x * hgt;
    const pw = PILLAR_W * hgt;
    const top = (p.center - p.gap / 2) * hgt;
    const bottom = (p.center + p.gap / 2) * hgt;
    const seg = hgt * 0.07;
    const drawColumn = (y0, y1, capAtBottom) => {
      for (let y = y0; y < y1; y += seg) {
        const hh = Math.min(seg - 3, y1 - y);
        g.fillStyle = Math.round(y / seg) % 2 ? '#4d5a73' : '#5d6a83';
        roundRect(g, x, y, pw, hh, 6);
      }
      g.fillStyle = '#1b2541';
      roundRect(g, x - 5, capAtBottom ? y1 - 14 : y0, pw + 10, 14, 4);
    };
    drawColumn(-seg, top, true);
    drawColumn(bottom, hgt * 0.97, false);
  }

  function gameOver() {
    if (phase !== 'play') return;
    phase = 'over';
    crash();
    const entryRow = scoreEntry('hop', score, visitor.name, (entry) => boardBox.replaceChildren(boardList('hop', entry)));
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, score === 1 ? '1 gap cleared' : `${score} gaps cleared`),
      h('p', {}, `Every hop was a ${MODES[mode].signal} signal picked up by the same electrodes that read your brainwaves. EEG systems usually filter these out. Here they are the controller.`),
      entryRow,
      h('div', { class: 'row' },
        h('button', { class: 'btn big', type: 'button', onclick: ready }, 'Play again'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => calibrate(mode) }, 'Recalibrate'),
        h('button', { class: 'btn ghost', type: 'button', onclick: choose }, 'Switch control'))));
  }

  function choose() {
    phase = 'choose';
    mode = null;
    meter.hidden = true;
    explainer.textContent = 'Blinks and jaw clenches are muscle signals, not brainwaves, but the band picks them up loud and clear, which makes them a perfect instant controller.';
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, 'How do you want to hop?'),
      h('div', { class: 'choices' },
        h('button', { class: 'choice', type: 'button', onclick: () => calibrate('blink') }, h('strong', {}, 'Blink'), h('span', {}, 'A firm, deliberate blink. Watch the red trace spike.')),
        h('button', { class: 'choice', type: 'button', onclick: () => calibrate('clench') }, h('strong', {}, 'Jaw clench'), h('span', {}, 'Bite down briefly, like you are cracking a nut.')))));
  }

  function calibrate(which) {
    mode = which;
    phase = 'calibrate';
    meter.hidden = false;
    const cfg = MODES[which];
    explainer.textContent = `${cfg.label} mode reads ${cfg.signal} activity. The meter on the right of the game shows its strength, and the red line is the level that triggers a hop.`;
    const countEl = h('span', { class: 'num', style: { fontSize: '64px', fontWeight: 700 } }, '0');
    const status = h('p', {}, 'Go now. Leave a short pause between each one.');
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, `${cfg.verb} three times`),
      status,
      h('div', { class: 'row', style: { alignItems: 'baseline', gap: '10px' } }, countEl, h('span', {}, 'of 3 seen'))));
    const peaks = [];
    let inPeak = false;
    let peakMax = 0;
    const started = performance.now();
    calib = {
      feed(v) {
        if (!inPeak && v > 3.5) { inPeak = true; peakMax = v; }
        else if (inPeak) {
          peakMax = Math.max(peakMax, v);
          if (v < 2.5) { inPeak = false; peaks.push(peakMax); countEl.textContent = String(Math.min(3, peaks.length)); }
        }
        if (peaks.length >= 3 || performance.now() - started > 9000) finishCalibration();
      },
    };
    let done = false;
    function finishCalibration() {
      if (done) return;
      done = true;
      const top = [...peaks].sort((a, b) => b - a).slice(0, 3);
      let base;
      let note;
      if (top.length >= 2) {
        const median = top[Math.floor(top.length / 2)];
        base = Math.max(cfg.floor, median * 0.5);
        note = `Threshold set to ×${base.toFixed(1)}, half the strength of your ${cfg.label.toLowerCase()}s.`;
      } else {
        base = cfg.fallback;
        note = 'Not enough clear signals seen, so a standard threshold is in use. Press Recalibrate after the game to try again.';
      }
      threshold = base / (settings.hopSensitivity || 1);
      ready(note);
    }
  }

  function ready(note) {
    reset();
    phase = 'ready';
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, `${MODES[mode].verb} to start`),
      h('p', {}, typeof note === 'string' ? note : 'Each one makes the neuron hop. Steer through the gaps between the columns.'),
      h('p', { class: 'note' }, 'The operator can test with the space bar.')));
  }

  choose();
  return () => { stopTick(); offFast(); window.removeEventListener('keydown', onKey); wave.destroy(); };
}

function roundRect(g, x, y, w, hgt, r) {
  if (hgt <= 0) return;
  g.beginPath();
  g.roundRect(x, y, w, hgt, Math.min(r, hgt / 2));
  g.fill();
}

/** Our neuron: a navy soma, an amber nucleus, wiggling dendrites and an axon tail. */
export function drawNeuron(g, x, y, r, tilt, now) {
  g.save();
  g.translate(x, y);
  g.rotate(tilt);
  g.strokeStyle = '#1b2541';
  g.lineCap = 'round';
  g.lineWidth = Math.max(2, r * 0.16);
  // axon trailing behind
  g.beginPath();
  g.moveTo(-r * 0.8, r * 0.2);
  for (let i = 1; i <= 6; i++) {
    g.lineTo(-r * 0.8 - i * r * 0.32, r * 0.2 + Math.sin(now / 120 + i) * r * 0.18);
  }
  g.stroke();
  // dendrites
  const arms = [-1.9, -1.2, -0.5, 0.3, 1.0];
  for (let i = 0; i < arms.length; i++) {
    const a = arms[i] + Math.sin(now / 300 + i) * 0.12;
    const x1 = Math.cos(a) * r * 0.9;
    const y1 = Math.sin(a) * r * 0.9;
    const x2 = Math.cos(a) * r * 1.75;
    const y2 = Math.sin(a) * r * 1.75;
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    g.beginPath(); g.moveTo(x2, y2); g.lineTo(x2 + Math.cos(a + 0.6) * r * 0.45, y2 + Math.sin(a + 0.6) * r * 0.45); g.stroke();
  }
  g.fillStyle = '#1b2541';
  g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#ef7d16';
  g.beginPath(); g.arc(r * 0.22, -r * 0.15, r * 0.42, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#f7faf6';
  g.beginPath(); g.arc(r * 0.34, -r * 0.27, r * 0.12, 0, Math.PI * 2); g.fill();
  g.restore();
}
