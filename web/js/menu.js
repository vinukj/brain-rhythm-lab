import { h, WaveView } from './ui.js';
import { board } from './store.js';
import { live } from './bus.js';

const TILES = [
  {
    id: 'waves', title: 'EEG waves test', tint: '#1b2541',
    text: 'Watch your five brain rhythms live, with up to 30 minutes to scroll back through. Start here: it sets your baseline.',
    best: null,
    art: `<svg viewBox="0 0 200 110" aria-hidden="true">${wavesArt()}</svg>`,
  },
  {
    id: 'alpha', title: 'Alpha Bloom', tint: '#ef7d16',
    text: 'Close your eyes and watch scattered sand settle into a resonance pattern as your alpha rhythm rises.',
    best: null,
    art: `<svg viewBox="0 0 200 110" aria-hidden="true">${chladniArt()}</svg>`,
  },
  {
    id: 'pressure', title: 'Pressure Test', tint: '#d7263d',
    text: 'Mental maths against the clock, or a Stroop colour sprint with a buzzer. See what effort does to your waves.',
    best: 'stroop',
    art: `<svg viewBox="0 0 200 110" aria-hidden="true"><circle cx="100" cy="58" r="40" fill="none" stroke="#1b2541" stroke-width="5"/><path d="M100 58V30" stroke="#d7263d" stroke-width="5" stroke-linecap="round"/><path d="M100 58l20 12" stroke="#1b2541" stroke-width="4" stroke-linecap="round"/><rect x="92" y="6" width="16" height="10" rx="2" fill="#1b2541"/><text x="20" y="40" font-family="Avenir Next Condensed" font-weight="700" font-size="26" fill="#1982c4">BLUE</text><text x="150" y="98" font-family="Avenir Next Condensed" font-weight="700" font-size="22" fill="#d7263d">7×8</text></svg>`,
  },
  {
    id: 'hop', title: 'Neuron Hop', tint: '#1982c4',
    text: 'Blink or clench your jaw to make the neuron hop through the gaps. Your face is the controller.',
    best: 'hop',
    art: `<svg viewBox="0 0 200 110" aria-hidden="true"><rect x="120" y="0" width="26" height="38" fill="#4d5a73"/><rect x="120" y="78" width="26" height="32" fill="#4d5a73"/><path d="M30 80q20-40 45-28" fill="none" stroke="#b9cfbd" stroke-width="3" stroke-dasharray="5 5"/>${neuronArt(80, 52)}</svg>`,
  },
  {
    id: 'needle', title: 'Thread the Needle', tint: '#6a4c93',
    text: 'Hold your focus, or your calm, to steer the recorder pen through each gate. No buttons, just your state of mind.',
    best: 'needle-focus',
    art: `<svg viewBox="0 0 200 110" aria-hidden="true"><rect x="120" y="0" width="10" height="34" fill="#1b2541"/><rect x="120" y="70" width="10" height="40" fill="#1b2541"/><rect x="170" y="0" width="10" height="56" fill="#1b2541"/><rect x="170" y="92" width="10" height="18" fill="#1b2541"/><path d="M5 80c20 0 25-30 45-30s30 6 45 2 20-4 30 0" fill="none" stroke="#d7263d" stroke-width="3"/><path d="M125 52l-14-6 0 12z" fill="#1b2541"/></svg>`,
  },
];

function chladniArt() {
  // A few hundred dots placed on the nodal lines of a (3,5) Chladni mode.
  let out = '';
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let placed = 0;
  for (let i = 0; i < 6000 && placed < 420; i++) {
    const x = rnd();
    const y = rnd();
    const f = Math.cos(3 * Math.PI * x) * Math.cos(5 * Math.PI * y) - Math.cos(5 * Math.PI * x) * Math.cos(3 * Math.PI * y);
    if (Math.abs(f) < 0.06) {
      out += `<rect x="${(45 + x * 110).toFixed(1)}" y="${(2 + y * 106).toFixed(1)}" width="1.8" height="1.8" fill="${placed % 5 ? '#1b2541' : '#ef7d16'}"/>`;
      placed++;
    }
  }
  return `<rect x="44" y="1" width="112" height="108" fill="none" stroke="#b9cfbd"/>${out}`;
}

export function neuronArt(cx, cy, r = 14) {
  const dendrites = [0, 60, 120, 200, 260, 320].map((deg) => {
    const a = (deg * Math.PI) / 180;
    const x1 = cx + Math.cos(a) * r;
    const y1 = cy + Math.sin(a) * r;
    const x2 = cx + Math.cos(a) * r * 1.9;
    const y2 = cy + Math.sin(a) * r * 1.9;
    return `<path d="M${x1} ${y1}L${x2} ${y2}" stroke="#1b2541" stroke-width="3" stroke-linecap="round"/>`;
  }).join('');
  return `${dendrites}<path d="M${cx - r} ${cy + 4}q-22 10-40 4" fill="none" stroke="#1b2541" stroke-width="3"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="#1b2541"/><circle cx="${cx + 3}" cy="${cy - 2}" r="${r * 0.42}" fill="#ef7d16"/>`;
}

// Five little traces, one per rhythm, each over a dotted baseline.
function wavesArt() {
  const colors = ['#6a4c93', '#1982c4', '#ef7d16', '#d7263d', '#5f8f3e'];
  return colors.map((color, i) => {
    const y = 12 + i * 21;
    const f = 1 + i * 0.9;
    let d = `M10 ${y}`;
    for (let x = 10; x <= 190; x += 4) d += `L${x} ${(y + Math.sin((x / 180) * Math.PI * 2 * f + i) * (3 + (i % 2) * 2)).toFixed(1)}`;
    return `<path d="M10 ${y}H190" stroke="#1b2541" stroke-width="1" stroke-dasharray="1.5 3"/><path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"/>`;
  }).join('');
}

export function mount(root, ctx) {
  const canvas = h('canvas');
  const tag = h('span', { class: 'hero-tag' });
  const hero = h('div', { class: 'hero' }, canvas, tag);
  const view = new WaveView(canvas, { seconds: 6, grid: false, lineWidth: 2.4 });
  const updateTag = () => {
    tag.textContent = live.status.state === 'streaming'
      ? 'Live: the signal from the forehead electrodes right now'
      : 'The live signal appears here once the band is connected. Press Connect at the top right.';
  };
  updateTag();
  const timer = setInterval(updateTag, 1000);

  const tiles = TILES.map((t) => {
    const best = t.best ? board(t.best)[0] : null;
    return h('button', { class: 'tile', type: 'button', style: { '--tint': t.tint }, onclick: () => ctx.go(t.id) },
      h('div', { html: t.art }),
      h('h2', {}, t.title),
      h('p', {}, t.text),
      h('span', { class: 'best' }, best ? `Today's best: ${best.name}, ${best.score}` : ''));
  });

  root.append(h('div', { class: 'menu' },
    hero,
    h('div', { class: 'intro' },
      h('h1', {}, 'Watch your brain change its rhythm'),
      h('p', {}, 'Put on the band and sit still for 2 minutes while we learn your normal rhythm. Every game then compares you with yourself, not with anyone else.')),
    h('div', { class: 'tiles' }, tiles)));

  return () => { view.destroy(); clearInterval(timer); };
}
