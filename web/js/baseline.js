// 2-minute resting baseline: the average power of each band for this visitor.
import { live, on, send } from './bus.js';
import { BANDS, buildBaseline, newVisitor, visitor } from './store.js';
import { card, h, wavePanel } from './ui.js';
import { MIN_CLEAN_FRAMES, record } from './recording.js';

const APP_NAMES = { waves: 'EEG waves test', alpha: 'Alpha Bloom', pressure: 'Pressure Test', hop: 'Neuron Hop', needle: 'Thread the Needle' };

export function mount(root, ctx, opts = {}) {
  const left = h('section', { class: 'fix' });
  const wave = wavePanel(4);
  const contactNote = h('p', { class: 'note' });
  const rail = h('aside', { class: 'rail' },
    wave.el,
    h('div', {}, h('h3', {}, 'Electrode contact'), contactNote),
    h('div', { class: 'panel' },
      h('p', { class: 'note' }, 'The baseline is the average power of each brain rhythm while you sit relaxed with your eyes open. Every app shows your waves as a multiple of it, so ×2 means twice your own normal level.')));
  root.append(h('div', { class: 'baseline' }, left, rail));

  const offs = [];
  const updateContact = () => {
    const c = live.contact;
    const front = c[0] >= 1 && c[2] >= 1;
    contactNote.textContent = live.status.state !== 'streaming'
      ? 'Waiting for the band to stream.'
      : front
        ? 'Forehead electrodes are touching the skin. Good to go.'
        : 'Move the band so both forehead pads sit flat on the skin.';
    contactNote.className = `note${front ? '' : ' err'}`;
  };
  offs.push(on('bands', updateContact), on('status', updateContact));
  updateContact();

  const streaming = () => live.status.state === 'streaming';

  // A line under the Start button that explains why it is disabled, with a way to fix it.
  function bandGate(button) {
    const text = h('span', {});
    const connect = h('button', { class: 'btn small', type: 'button', onclick: () => send({ t: 'connect' }) }, 'Connect the band');
    const el = h('div', { class: 'row gate', style: { alignItems: 'center', gap: '12px' } }, text, connect);
    const sync = () => {
      const s = live.status.state;
      button.disabled = s !== 'streaming';
      el.hidden = s === 'streaming';
      connect.hidden = !(s === 'idle' || s === 'error');
      text.className = `note${s === 'error' ? ' err' : ''}`;
      text.textContent = s === 'connecting' ? 'Connecting to the band… The baseline can start once it is streaming.'
        : s === 'error' ? 'The band could not connect. Check it is on and nearby, then try again.'
          : s === 'offline' ? 'The booth server is not running.'
            : 'Connect the band first. The baseline needs a live signal.';
    };
    offs.push(on('status', sync));
    sync();
    return el;
  }

  function intro(message) {
    const name = h('input', { value: opts.fresh ? '' : visitor.name, placeholder: 'First name (optional)', 'aria-label': 'Visitor name', style: { fontSize: '22px', padding: '10px 14px', border: '2px solid #1b2541', borderRadius: '8px', maxWidth: '320px' } });
    const start = h('button', { class: 'btn big', type: 'button' }, 'Start the 2-minute baseline');
    const panel = card(() => ctx.go('menu'), {},
      h('h2', {}, 'First, your normal rhythm'),
      message ? h('p', { class: 'note err', style: { fontSize: '17px' } }, message) : null,
      h('p', {}, 'Sit back, relax your face and jaw, and look at the red dot. Keep your eyes open and breathe normally. It takes 2 minutes.'),
      name,
      h('div', { class: 'row' }, start, h('button', { class: 'btn ghost', type: 'button', onclick: () => ctx.go('menu') }, 'Back to the menu')),
      bandGate(start));
    start.onclick = () => {
      if (!streaming()) return;
      if (opts.fresh || name.value.trim() !== visitor.name) newVisitor(name.value);
      ctx.refresh();
      capture();
    };
    left.replaceChildren(h('div', { class: 'overlay', style: { position: 'relative' } }, panel));
    if (!opts.fresh && visitor.name === '') name.focus();
  }

  let stopRecording = null;
  function capture() {
    if (!streaming()) { intro(); return; }
    stopRecording = record(left, {
      onDone: ({ frames, total }) => { stopRecording = null; finish(frames, total); },
      // If the band drops mid-way, stop rather than save a baseline built partly from no signal.
      onAbort: () => { stopRecording = null; intro('The band disconnected during the baseline, so nothing was saved. Reconnect it and start again.'); },
    });
  }

  function finish(frames, total) {
    const enough = frames.length >= MIN_CLEAN_FRAMES;
    const quality = total ? frames.length / total : 0;
    if (enough) visitor.baseline = buildBaseline(frames, total);
    ctx.refresh();
    const base = visitor.baseline;
    const totalPower = base ? BANDS.reduce((s, b) => s + base.p[b.key], 0) : 1;
    const table = base && enough
      ? h('table', { class: 'results base-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Rhythm'), h('th', {}, 'Average power'), h('th', {}, 'Share'))),
        h('tbody', {}, BANDS.map((b) => h('tr', {},
          h('td', {}, h('span', { class: 'swatch', style: { background: b.color } }), `${b.label} `, h('small', { style: { color: '#8592a6' } }, b.hz)),
          h('td', { class: 'num' }, `${base.p[b.key].toFixed(1)} µV²`),
          h('td', { class: 'num' }, `${Math.round((base.p[b.key] / totalPower) * 100)}%`)))))
      : null;
    const next = opts.next;
    const retake = h('button', { class: `btn${enough ? ' ghost' : ' big'}`, type: 'button', onclick: () => capture() }, 'Retake the baseline');
    const panel = card(() => ctx.go('menu'), {},
      h('h2', {}, enough ? (quality < 0.5 ? 'Baseline saved, but it was noisy' : 'Got your baseline') : 'Not enough clean signal'),
      h('p', {}, enough
        ? (quality < 0.5
          ? `Only ${Math.round(quality * 100)}% of the 2 minutes was clean. Blinks and jaw tension get filtered out, so a retake with a relaxed face gives steadier results.`
          : `${Math.round(quality * 100)}% of the 2 minutes was clean. Your waves will now be shown against these averages.`)
        : 'The forehead pads may not be touching the skin. Adjust the band until the electrode contact note on the right says they are, and try again.'),
      table,
      h('div', { class: 'row' },
        enough && next ? h('button', { class: 'btn big', type: 'button', onclick: () => ctx.go(next) }, `Start ${APP_NAMES[next]}`) : null,
        enough && !next ? h('button', { class: 'btn big', type: 'button', onclick: () => ctx.go('menu') }, 'Choose an app') : null,
        retake),
      bandGate(retake));
    left.replaceChildren(h('div', { class: 'overlay', style: { position: 'relative' } }, panel));
  }

  intro();
  return () => {
    offs.forEach((off) => off());
    stopRecording?.();
    wave.destroy();
  };
}
