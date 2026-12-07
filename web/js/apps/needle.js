// Thread the Needle: focus (or calm) against baseline sets the pen's height.
// The pen inks a trace as it goes; the visitor holds a mental state to keep
// it inside each gate.
import { on } from '../bus.js';
import { BAND, formatRatio, settings, stateRatio, visitor } from '../store.js';
import { appFrame, bandPens, boardList, card, every, fit, h, paperGrid, scoreEntry, stripPanel } from '../ui.js';
import { countBeep, crash, good } from '../audio.js';

const ROUND_SECONDS = 60;
const GATE_EVERY = 5.5; // seconds
const SPEED = 0.13; // screen widths per second; slow because EEG changes over seconds
const GAP = 0.32;
const PEN_X = 0.3;

const KINDS = {
  focus: {
    label: 'Focus', color: BAND.beta.color,
    how: 'Rise by concentrating hard: count back from 300 in sevens, or name animals A to Z. Sink by letting your mind wander.',
    hint: 'Up: concentrate. Down: drift off.',
  },
  calm: {
    label: 'Calm', color: BAND.alpha.color,
    how: 'Rise by relaxing: slow breaths out, soften your gaze, drop your shoulders. Sink by tensing up or thinking hard.',
    hint: 'Up: relax and breathe out. Down: tense up.',
  },
};

export function mount(root, ctx) {
  const readVal = h('span', { class: 'val' }, '–');
  const readLbl = h('span', { class: 'lbl' }, 'of your', h('br'), 'baseline');
  const readTitle = h('h3', {}, 'Your level');
  const strip = stripPanel('Level over time', {
    seconds: 60, min: 0.4, max: 2.5,
    series: [{ key: 'v', label: 'Your level', color: '#1b2541', width: 3 }],
  });
  const pens = bandPens();
  const boardBox = h('div', {});
  const frame = appFrame({ onBack: () => ctx.go('menu'),
    title: 'Thread the Needle', sub: 'Steer with your state of mind',
    rail: [h('div', {}, readTitle, h('div', { class: 'readout' }, readVal, readLbl)), strip.el,
      h('div', {}, h('h3', {}, 'All rhythms against your baseline'), pens.el), h('div', {}, h('h3', {}, 'Leaderboard'), boardBox)],
  });
  root.append(frame.root);
  const canvas = h('canvas', { class: 'fill' });
  const overlay = h('div', { class: 'overlay' });
  const cue = h('div', { class: 'cue top-cue', hidden: true, style: { fontSize: '30px' } });
  frame.body.append(canvas, cue, overlay);

  let kind = null;
  let phase = 'choose'; // choose | countdown | play | over
  let ratio = 1;
  let penY = 0.5;
  let trace = []; // {x (world), y}
  let gates = [];
  let world = 0; // distance travelled in screen widths
  let elapsed = 0;
  let nextGate = 0;
  let threaded = 0;
  let passedTotal = 0;
  let lastCenter = 0.5;
  let gateFlash = 0;
  let inZone = 0;
  let spawned = 0;

  const offBands = on('bands', (f) => {
    if (!kind) return;
    const r = stateRatio(kind, f);
    if (r == null || !isFinite(r)) return;
    ratio = r;
    readVal.textContent = formatRatio(r);
    strip.chart.push({ v: r });
  });

  /** ×1 sits mid-screen; doubling the ratio moves the pen `gain` of the height up. */
  const targetY = () => {
    const gain = settings.needleGain || 0.35;
    return Math.max(0.05, Math.min(0.95, 0.5 - gain * Math.log2(Math.max(0.05, ratio))));
  };

  const stopTick = every((dt) => {
    const { ctx: g, w, h: hgt } = fit(canvas);
    if (phase === 'play' || phase === 'countdown') {
      penY += (targetY() - penY) * (1 - Math.exp(-dt / 0.5));
    }
    if (phase === 'play') {
      elapsed += dt;
      world += SPEED * dt;
      trace.push({ x: world + PEN_X, y: penY });
      if (elapsed >= nextGate && elapsed < ROUND_SECONDS - 3) {
        // Gates alternate above and below the baseline, so a visitor who does
        // nothing misses them. The first sits on the line as a warm-up and
        // the offset grows from ~×1.4 to ~×1.7 (at the default steering strength).
        const index = spawned++;
        const offset = index === 0 ? 0 : Math.min(0.26, 0.16 + index * 0.015);
        const side = index % 2 ? -1 : 1; // odd gates above (more), even gates below (less)
        const center = Math.max(GAP / 2 + 0.03, Math.min(0.97 - GAP / 2, 0.5 + side * offset + (Math.random() - 0.5) * 0.04));
        lastCenter = center;
        gates.push({ x: world + 1.05, center, state: 'open' });
        nextGate = elapsed + GATE_EVERY;
      }
      for (const gate of gates) {
        if (gate.state === 'open' && gate.x <= world + PEN_X) {
          const inside = Math.abs(penY - gate.center) <= GAP / 2;
          gate.state = inside ? 'hit' : 'miss';
          passedTotal++;
          if (inside) { threaded++; good(); gateFlash = 1; } else crash();
        }
      }
      const open = gates.find((gt) => gt.state === 'open');
      if (open && Math.abs(penY - open.center) <= GAP / 2) inZone += dt;
      if (elapsed >= ROUND_SECONDS) finish();
    }
    gateFlash = Math.max(0, gateFlash - dt * 2);
    trace = trace.filter((p) => p.x > world - 0.05);
    gates = gates.filter((gt) => gt.x > world - 0.1);

    // ---- draw ----
    g.clearRect(0, 0, w, hgt);
    paperGrid(g, w, hgt, 24, world * w);
    // midline = baseline
    g.strokeStyle = '#8592a6';
    g.setLineDash([6, 6]);
    g.beginPath(); g.moveTo(0, hgt / 2 + 0.5); g.lineTo(w, hgt / 2 + 0.5); g.stroke();
    g.setLineDash([]);
    g.fillStyle = '#8592a6';
    g.font = '13px "Avenir Next", system-ui';
    g.fillText('your baseline', 8, hgt / 2 - 6);
    if (kind) {
      g.fillText(`more ${KINDS[kind].label.toLowerCase()}`, 8, 20);
      g.fillText(`less ${KINDS[kind].label.toLowerCase()}`, 8, hgt - 10);
    }
    // gates
    for (const gate of gates) {
      const gx = (gate.x - world) * w;
      const top = (gate.center - GAP / 2) * hgt;
      const bottom = (gate.center + GAP / 2) * hgt;
      g.fillStyle = gate.state === 'hit' ? '#2b8a57' : gate.state === 'miss' ? '#d7263d' : '#1b2541';
      g.fillRect(gx - 6, 0, 12, top);
      g.fillRect(gx - 6, bottom, 12, hgt - bottom);
      g.fillRect(gx - 14, top - 6, 28, 6);
      g.fillRect(gx - 14, bottom, 28, 6);
      if (gate.state === 'open') {
        g.fillStyle = 'rgba(239,125,22,.10)';
        g.fillRect(gx - 6, top, 12, bottom - top);
      }
    }
    // ink trace
    g.strokeStyle = '#d7263d';
    g.lineWidth = 3;
    g.lineJoin = 'round';
    g.beginPath();
    trace.forEach((p, i) => {
      const x = (p.x - world) * w;
      const y = p.y * hgt;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    });
    g.stroke();
    drawPen(g, PEN_X * w, penY * hgt, hgt);
    // score + clock
    if (phase === 'play' || phase === 'over') {
      g.textAlign = 'right';
      g.font = `700 ${Math.round(hgt * 0.07)}px "Avenir Next Condensed", sans-serif`;
      g.fillStyle = gateFlash > 0 ? '#2b8a57' : '#1b2541';
      g.fillText(`${threaded} / ${passedTotal}`, w - 24, hgt * 0.1);
      g.font = '600 18px "Avenir Next", system-ui';
      g.fillStyle = '#4d5a73';
      g.fillText(`${Math.max(0, Math.ceil(ROUND_SECONDS - elapsed))} s left`, w - 24, hgt * 0.1 + 26);
      g.textAlign = 'left';
    }
  });

  function choose() {
    phase = 'choose';
    cue.hidden = true;
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, 'Steer with focus or with calm?'),
      h('p', {}, 'The pen rises when your chosen state goes above your baseline and sinks when it falls. Hold it inside each gate for a point. Brain rhythms change over a few seconds, so plan ahead.'),
      h('div', { class: 'choices' },
        h('button', { class: 'choice', type: 'button', onclick: () => start('focus') }, h('strong', {}, 'Focus'),
          h('span', {}, settings.focusSource === 'band' ? 'Uses the band’s own focus score.' : 'Beta rising against alpha and theta.')),
        h('button', { class: 'choice', type: 'button', onclick: () => start('calm') }, h('strong', {}, 'Calm'), h('span', {}, 'Alpha rising against beta.')))));
  }

  function start(which) {
    kind = which;
    const k = KINDS[which];
    readTitle.textContent = `${k.label} right now`;
    readVal.style.color = k.color;
    boardBox.replaceChildren(boardList(`needle-${which}`));
    strip.chart.clear();
    trace = []; gates = []; world = 0; elapsed = 0; nextGate = 4; threaded = 0; passedTotal = 0; inZone = 0; lastCenter = 0.5; spawned = 0;
    penY = targetY();
    phase = 'countdown';
    let n = 5;
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, `${k.label}: find your level`), h('p', {}, k.how),
      h('p', { class: 'note' }, 'Watch the pen settle while the countdown runs.')));
    countBeep();
    const timer = setInterval(() => {
      n--;
      if (n > 0) { countBeep(); return; }
      clearInterval(timer);
      countBeep(true);
      overlay.replaceChildren();
      cue.hidden = false;
      cue.textContent = k.hint;
      phase = 'play';
    }, 1000);
    cleanupTimer = () => clearInterval(timer);
  }
  let cleanupTimer = () => {};

  function finish() {
    phase = 'over';
    cue.hidden = true;
    const game = `needle-${kind}`;
    const score = threaded * 10 + Math.round(inZone);
    const entryRow = scoreEntry(game, score, visitor.name, (entry) => boardBox.replaceChildren(boardList(game, entry)));
    overlay.replaceChildren(card(() => ctx.go('menu'), {},
      h('h2', {}, `${threaded} of ${passedTotal} gates threaded`),
      h('p', {}, `${score} points: 10 per gate plus a point for every second you held the pen in line with the next gate. You steered with nothing but your ${KINDS[kind].label.toLowerCase()} level.`),
      entryRow,
      h('div', { class: 'row' },
        h('button', { class: 'btn big', type: 'button', onclick: () => start(kind) }, 'Play again'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => start(kind === 'focus' ? 'calm' : 'focus') }, kind === 'focus' ? 'Try calm' : 'Try focus'))));
  }

  choose();
  return () => { stopTick(); offBands(); cleanupTimer(); strip.destroy(); pens.destroy(); };
}

/** A chart-recorder pen: a navy arm with a red nib touching the paper. */
function drawPen(g, x, y, hgt) {
  const s = hgt * 0.03;
  g.save();
  g.translate(x, y);
  g.fillStyle = '#1b2541';
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(-s * 1.6, -s * 0.7);
  g.lineTo(-s * 4.5, -s * 0.7);
  g.lineTo(-s * 4.5, s * 0.7);
  g.lineTo(-s * 1.6, s * 0.7);
  g.closePath();
  g.fill();
  g.fillStyle = '#d7263d';
  g.beginPath(); g.arc(0, 0, s * 0.45, 0, Math.PI * 2); g.fill();
  g.restore();
}
