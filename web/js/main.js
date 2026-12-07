import { connectServer, live, on, send } from './bus.js';
import './history.js'; // starts keeping the last 30 minutes of readings
import { settings, saveSettings, visitor, clearBoards, hasScores } from './store.js';
import { card, confirmDialog, h } from './ui.js';
import * as menu from './menu.js';
import * as baseline from './baseline.js';
import * as waves from './apps/waves.js';
import * as alpha from './apps/alpha.js';
import * as pressure from './apps/pressure.js';
import * as hop from './apps/hop.js';
import * as needle from './apps/needle.js';

const SCREENS = { menu, baseline, waves, alpha, pressure, hop, needle };
const NEEDS_BASELINE = new Set(['alpha', 'pressure', 'hop', 'needle']);
// Screens that need a live band (the EEG waves test records its own baseline).
const APP_SCREENS = new Set(['waves', ...NEEDS_BASELINE]);
const screenEl = document.getElementById('screen');
let cleanup = null;
let current = 'menu';

export const ctx = {
  go(name, opts = {}) {
    if (NEEDS_BASELINE.has(name) && !visitor.baseline) {
      return ctx.go('baseline', { next: name });
    }
    cleanup?.();
    cleanup = null;
    screenEl.replaceChildren();
    current = name;
    cleanup = SCREENS[name].mount(screenEl, ctx, opts) || null;
    screenEl.focus({ preventScroll: true });
    renderVisitor();
    bandLost = null;
    guardBand();
  },
  get current() { return current; },
  refresh() { renderVisitor(); },
};

// ---- band guard for the apps ----------------------------------------------------------
// Every app needs a live signal. While the band is not streaming, cover the game
// area (the header's Back button stays usable). When it streams again, restart
// the app so no run or result is built on a gap in the signal.
let bandLost = null;
function guardBand() {
  if (!APP_SCREENS.has(current)) return;
  const body = screenEl.querySelector('.stage-body');
  if (!body) return;
  const s = live.status;
  // Finished results (marked data-offline-ok) stay readable without the band.
  if (body.querySelector('[data-offline-ok]')) {
    bandLost?.remove();
    bandLost = null;
    screenEl.querySelector('.app')?.classList.remove('no-signal');
    return;
  }
  screenEl.querySelector('.app')?.classList.toggle('no-signal', s.state !== 'streaming');
  if (s.state === 'streaming') {
    if (bandLost) { bandLost = null; ctx.go(current); }
    return;
  }
  const text = {
    connecting: 'Connecting to the band… The app starts as soon as it is streaming.',
    error: `${s.detail || 'The band could not connect.'}`,
    offline: 'The booth server is not running. Start it again with run.sh.',
  }[s.state] || 'Connect the band to play. Anything that was in progress starts again once it is streaming.';
  const actions = h('div', { class: 'row' },
    s.state === 'idle' || s.state === 'error'
      ? h('button', { class: 'btn big', type: 'button', onclick: () => send({ t: 'connect' }) }, s.state === 'error' ? 'Try again' : 'Connect the band')
      : null,
    h('button', { class: 'btn ghost', type: 'button', onclick: () => ctx.go('menu') }, 'Choose another app'));
  const panel = card(() => ctx.go('menu'), {},
    h('h2', {}, s.state === 'connecting' ? 'Connecting…' : 'The band is not connected'),
    h('p', { class: s.state === 'error' ? 'note err' : '' }, text),
    actions);
  const layer = h('div', { class: 'overlay band-lost' }, panel);
  if (bandLost) bandLost.replaceWith(layer); else body.append(layer);
  bandLost = layer;
}
on('status', guardBand);

// ---- top bar ------------------------------------------------------------------------
const simHint = document.getElementById('simHint');
const visitorBox = document.getElementById('visitorBox');
const deviceBox = document.getElementById('deviceBox');
document.getElementById('homeBtn').onclick = () => ctx.go('menu');

function ago(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  return s < 60 ? 'just now' : `${Math.round(s / 60)} min ago`;
}

function renderVisitor() {
  const b = visitor.baseline;
  visitorBox.replaceChildren(...[
    h('span', {}, 'Visitor ', h('strong', {}, visitor.name || 'Guest')),
    h('span', {}, b ? `Baseline taken ${ago(b.takenAt)}` : 'No baseline yet'),
    h('button', { class: 'link', type: 'button', onclick: () => ctx.go('baseline', { next: NEEDS_BASELINE.has(current) ? current : null, fresh: true }) }, 'New visitor'),
    b ? h('button', { class: 'link', type: 'button', onclick: () => ctx.go('baseline', { next: NEEDS_BASELINE.has(current) ? current : null }) }, 'Retake baseline') : null,
  ].filter(Boolean));
}
setInterval(renderVisitor, 30000);

const STATE_TEXT = {
  streaming: 'Band streaming', connecting: 'Connecting…', idle: 'Band not connected', error: 'Band error', offline: 'Server offline',
};

function bandButton(state) {
  const make = (label, t, ghost) => h('button', { class: `btn small${ghost ? ' ghost' : ''}`, type: 'button', onclick: () => send({ t }) }, label);
  if (state === 'idle') return make('Connect', 'connect');
  if (state === 'error') return make('Try again', 'connect');
  if (state === 'connecting') return make('Cancel', 'disconnect', true);
  if (state === 'streaming') return make('Disconnect', 'disconnect', true);
  return null; // server offline: nothing to press
}

function renderDevice() {
  const s = live.status;
  deviceBox.replaceChildren(...[
    s.battery != null ? h('span', { title: 'Band battery' }, `${s.battery}%`) : null,
    h('span', { title: s.detail || '' }, h('i', { class: 'state-dot', 'data-s': s.state }), s.simulate ? `${STATE_TEXT[s.state]} (simulated)` : STATE_TEXT[s.state] || s.state),
    s.state === 'error' && s.detail ? h('span', { class: 'state-detail', title: s.detail }, s.detail) : null,
    bandButton(s.state),
  ].filter(Boolean));
  renderSettingsBand(s);
  simHint.hidden = !s.simulate;
}

// The Settings dialog's band controls follow the same states as the header.
function renderSettingsBand(s) {
  const connectBtn = document.getElementById('connectBtn');
  const disconnectBtn = document.getElementById('disconnectBtn');
  const note = document.getElementById('connNote');
  const PRIMARY = {
    idle: ['Connect band', true], error: ['Try again', true], connecting: ['Connecting…', false],
    streaming: ['Connected', false], offline: ['Server offline', false],
  };
  const [label, enabled] = PRIMARY[s.state] || ['Connect band', false];
  connectBtn.textContent = label;
  connectBtn.disabled = !enabled;
  connectBtn.classList.toggle('done', s.state === 'streaming');
  disconnectBtn.textContent = s.state === 'connecting' ? 'Cancel' : 'Disconnect';
  disconnectBtn.hidden = !(s.state === 'connecting' || s.state === 'streaming');
  // The simulator ignores the device fields, so say so rather than look editable.
  for (const name of ['deviceId', 'productKey']) form[name].disabled = Boolean(s.simulate);
  note.className = `note${s.state === 'error' ? ' err' : ''}`;
  note.textContent = s.simulate
    ? 'Simulated band: the device ID and product key are not used. Restart without --sim to use the real band.'
    : s.state === 'streaming' && (form.deviceId.value.trim() !== (s.device || '') || form.productKey.value.trim())
      ? 'Disconnect and connect again to use the new device details.'
      : s.state === 'error' ? s.detail || '' : s.state === 'connecting' ? s.detail || '' : '';
}
on('status', renderDevice);

// ---- settings -----------------------------------------------------------------------
const dialog = document.getElementById('settings');
const form = document.getElementById('settingsForm');
document.getElementById('settingsBtn').onclick = async () => {
  for (const key of ['focusSource', 'mathSeconds', 'stroopSeconds', 'needleGain', 'hopSensitivity']) form[key].value = settings[key];
  form.sound.checked = settings.sound;
  form.productKey.value = '';
  try {
    const cfg = await (await fetch('/api/config')).json();
    form.deviceId.value = cfg.deviceId || '';
    form.mains.value = String(cfg.mains || 50);
    form.productKey.placeholder = cfg.hasProductKey ? 'Saved. Leave blank to keep it' : 'Paste the product key';
  } catch { /* server offline: still allow app settings */ }
  renderDevice();
  const clear = document.getElementById('clearBoards');
  clear.disabled = !hasScores();
  clear.title = clear.disabled ? 'There are no scores yet' : '';
  dialog.showModal();
};
form.addEventListener('submit', async (event) => {
  if (event.submitter?.value !== 'save') return;
  saveSettings({
    focusSource: form.focusSource.value,
    mathSeconds: Number(form.mathSeconds.value) || 20,
    stroopSeconds: Number(form.stroopSeconds.value) || 45,
    needleGain: Number(form.needleGain.value),
    hopSensitivity: Number(form.hopSensitivity.value),
    sound: form.sound.checked,
  });
  await saveBandConfig();
});
async function saveBandConfig() {
  const body = { deviceId: form.deviceId.value, mains: Number(form.mains.value) };
  if (form.productKey.value.trim()) body.productKey = form.productKey.value.trim();
  try {
    await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { /* shown via status */ }
}
document.getElementById('connectBtn').onclick = async () => {
  if (!['idle', 'error'].includes(live.status.state)) return;
  if (!live.status.simulate) await saveBandConfig(); // connect with what is typed in the dialog
  send({ t: 'connect' });
};
form.deviceId.addEventListener('input', () => renderSettingsBand(live.status));
form.productKey.addEventListener('input', () => renderSettingsBand(live.status));
document.getElementById('disconnectBtn').onclick = () => send({ t: 'disconnect' });
document.getElementById('clearBoards').onclick = async () => {
  if (await confirmDialog('Clear every leaderboard on this computer?', { ok: 'Clear leaderboards' })) {
    clearBoards();
    document.getElementById('clearBoards').disabled = true;
    if (current === 'menu') ctx.go('menu');
  }
};

// ---- simulator keys -----------------------------------------------------------------
// B is held too: holding it keeps blinking (Neuron Hop climbs), releasing stops.
const HOLD = { c: 'eyes', f: 'focus', r: 'relax', b: 'blink' };
const TAP = { j: 'clench' };
const held = {};
function renderSimHint() {
  simHint.replaceChildren(
    h('strong', {}, 'Simulated band'),
    h('span', { class: held.eyes ? 'on' : '' }, 'Hold ', h('kbd', {}, 'C'), ' eyes closed'),
    h('span', { class: held.focus ? 'on' : '' }, 'Hold ', h('kbd', {}, 'F'), ' focus'),
    h('span', { class: held.relax ? 'on' : '' }, 'Hold ', h('kbd', {}, 'R'), ' relax'),
    h('span', { class: held.blink ? 'on' : '' }, h('kbd', {}, 'B'), ' blink (hold to repeat)'),
    h('span', {}, h('kbd', {}, 'J'), ' clench'),
  );
}
renderSimHint();
function typing(event) {
  const t = event.target;
  return t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement;
}
window.addEventListener('keydown', (event) => {
  if (!live.status.simulate || event.repeat || typing(event) || event.metaKey || event.ctrlKey) return;
  const k = event.key.toLowerCase();
  if (HOLD[k]) { held[HOLD[k]] = true; send({ t: 'sim', key: HOLD[k], on: true }); renderSimHint(); }
  if (TAP[k]) send({ t: 'sim', key: TAP[k], on: true });
});
window.addEventListener('keyup', (event) => {
  if (!live.status.simulate) return;
  const k = event.key.toLowerCase();
  if (HOLD[k]) { held[HOLD[k]] = false; send({ t: 'sim', key: HOLD[k], on: false }); renderSimHint(); }
});

// A key released while the window is in the background never sends keyup, so let go of everything.
window.addEventListener('blur', () => {
  for (const name of Object.values(HOLD)) {
    if (held[name]) { held[name] = false; send({ t: 'sim', key: name, on: false }); }
  }
  renderSimHint();
});

connectServer();
renderDevice();
ctx.go('menu');
