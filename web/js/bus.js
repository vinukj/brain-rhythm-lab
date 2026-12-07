// Live data from the booth server, smoothed and shared by every screen.

const listeners = {};
export function on(type, fn) {
  (listeners[type] ||= new Set()).add(fn);
  return () => listeners[type].delete(fn);
}
function emit(type, data) {
  listeners[type]?.forEach((fn) => {
    try { fn(data); } catch (err) { console.error(err); }
  });
}

export const BAND_KEYS = ['delta', 'theta', 'alpha', 'beta', 'gamma'];
const WAVE_LEN = 125 * 8;
const SMOOTH_TAU = 1.0; // seconds
const FRAME_DT = 0.25;

export const live = {
  status: { state: 'offline', simulate: false, detail: 'Connecting to the booth server…' },
  contact: [null, null, null, null],
  fast: { blink: 0, emg: 0, rail: false },
  frame: null, // { at, p, sp, artifact, focus, sfocus }
  wave: new Float32Array(WAVE_LEN),
  waveCount: 0,
};

let smooth = null;
let smoothFocus = null;
let artifactRun = 0;
let ws = null;

// Forget the old signal when the band drops, so nothing stale is drawn or smoothed into the next session.
function resetLive() {
  live.wave.fill(0);
  live.waveCount = 0;
  live.frame = null;
  live.contact = [null, null, null, null];
  live.fast = { blink: 0, emg: 0, rail: false };
  smooth = null;
  smoothFocus = null;
  artifactRun = 0;
}

export function send(message) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

export function connectServer() {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onmessage = (event) => {
    for (const message of JSON.parse(event.data)) handle(message);
  };
  ws.onclose = () => {
    resetLive();
    live.status = { ...live.status, state: 'offline', detail: 'Lost the connection to the booth server. Retrying…' };
    emit('status', live.status);
    setTimeout(connectServer, 1500);
  };
}

function handle(m) {
  if (m.t === 'status') {
    if (m.state !== 'streaming' && live.status.state === 'streaming') resetLive();
    live.status = m;
    emit('status', m);
  } else if (m.t === 'fast') {
    live.fast = m;
    for (const v of m.wave) {
      live.wave[live.waveCount % WAVE_LEN] = v;
      live.waveCount++;
    }
    emit('fast', m);
  } else if (m.t === 'bands') {
    live.contact = m.contact;
    if (!m.ok) {
      emit('bands', { ok: false, contact: m.contact, sqc: sqcOf(m.sqc) });
      return;
    }
    // Hold the smoothed value through short artifacts (blinks, clenches);
    // after 1.5 s of continuous artifact, follow the data anyway.
    artifactRun = m.artifact ? artifactRun + 1 : 0;
    const k = 1 - Math.exp(-FRAME_DT / SMOOTH_TAU);
    if (!smooth) {
      smooth = Object.fromEntries(BAND_KEYS.map((b) => [b, Math.log(m.p[b] + 1e-9)]));
    } else if (!m.artifact || artifactRun > 6) {
      for (const b of BAND_KEYS) smooth[b] += (Math.log(m.p[b] + 1e-9) - smooth[b]) * k;
    }
    if (m.focus != null) smoothFocus = smoothFocus == null ? m.focus : smoothFocus + (m.focus - smoothFocus) * k;
    const frame = {
      ok: true,
      at: performance.now(),
      p: m.p,
      sp: Object.fromEntries(BAND_KEYS.map((b) => [b, Math.exp(smooth[b])])),
      artifact: m.artifact,
      // what the artifact was: the EEG waves test plots blinks and jaw movement, never rail
      blink: Boolean(m.blink),
      emg: Boolean(m.emg),
      rail: Boolean(m.rail),
      focus: m.focus,
      sfocus: smoothFocus,
      contact: m.contact,
      sqc: sqcOf(m.sqc),
    };
    live.frame = frame;
    emit('bands', frame);
  }
}

/** Last `n` samples of the frontal trace, oldest first. */
/**
 * The band's own signal-quality scores (FRENZ sqc_scores), one 0-1 value per
 * electrode in LF, left ear, RF, right ear order; the band updates them about
 * every 5 s. Null when the band has not sent any yet.
 */
function sqcOf(raw) {
  if (!Array.isArray(raw)) return null;
  const flat = raw.flat().map(Number);
  if (flat.length < 4 || flat.slice(0, 4).some((v) => !Number.isFinite(v))) return null;
  return flat.slice(0, 4).map((v) => Math.max(0, Math.min(1, v)));
}

export function recentWave(n) {
  // Only a connected band has a signal to draw.
  const count = live.status.state === 'streaming' ? Math.min(n, live.waveCount, WAVE_LEN) : 0;
  const out = new Float32Array(count);
  const start = live.waveCount - count;
  for (let i = 0; i < count; i++) out[i] = live.wave[(start + i) % WAVE_LEN];
  return out;
}
