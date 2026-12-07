// Small synthesised sounds: no audio files needed at the booth.
import { settings } from './store.js';

let ctx = null;
function audio() {
  if (!settings.sound) return null;
  ctx ||= new AudioContext();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, duration, { type = 'sine', gain = 0.18, at = 0, glide } = {}) {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + at;
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (glide) osc.frequency.exponentialRampToValueAtTime(glide, t0 + duration);
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.015);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(amp).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.05);
}

/** Two falling notes: close your eyes. */
export function cueClose() {
  tone(784, 0.7, { gain: 0.2 });
  tone(523, 1.1, { gain: 0.2, at: 0.35 });
}
/** Three rising notes: open your eyes. */
export function cueOpen() {
  tone(523, 0.35, { gain: 0.22 });
  tone(659, 0.35, { gain: 0.22, at: 0.18 });
  tone(988, 0.6, { gain: 0.22, at: 0.36 });
}
export function buzzer() {
  tone(140, 0.38, { type: 'sawtooth', gain: 0.16, glide: 90 });
  tone(147, 0.38, { type: 'square', gain: 0.08, glide: 95 });
}
export function tick() { tone(1400, 0.04, { type: 'triangle', gain: 0.08 }); }
export function good() { tone(880, 0.12, { gain: 0.12 }); tone(1320, 0.18, { gain: 0.1, at: 0.08 }); }
export function hop() { tone(520, 0.12, { type: 'triangle', gain: 0.1, glide: 900 }); }
export function crash() { tone(220, 0.5, { type: 'sawtooth', gain: 0.14, glide: 60 }); }
export function countBeep(final = false) { tone(final ? 1046 : 660, final ? 0.35 : 0.12, { gain: 0.15 }); }

/** A soft drone whose pitch and brightness follow a value, for eyes-closed feedback. */
export class Hum {
  start() {
    const ac = audio();
    if (!ac || this.nodes) return;
    const master = ac.createGain();
    master.gain.value = 0;
    master.connect(ac.destination);
    const filter = ac.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 600;
    filter.connect(master);
    const a = ac.createOscillator();
    const b = ac.createOscillator();
    a.type = 'triangle';
    b.type = 'sine';
    a.frequency.value = 174;
    b.frequency.value = 261;
    a.connect(filter);
    b.connect(filter);
    a.start();
    b.start();
    master.gain.setTargetAtTime(0.09, ac.currentTime, 0.8);
    this.nodes = { ac, master, filter, a, b };
  }
  /** level: 0 (baseline) .. 1 (strong). */
  set(level) {
    if (!this.nodes) return;
    const { ac, filter, a, b } = this.nodes;
    const l = Math.max(0, Math.min(1, level));
    const base = 174 * Math.pow(2, l * 1.0); // up to an octave higher
    a.frequency.setTargetAtTime(base, ac.currentTime, 0.4);
    b.frequency.setTargetAtTime(base * 1.5, ac.currentTime, 0.4);
    filter.frequency.setTargetAtTime(500 + l * 2200, ac.currentTime, 0.4);
  }
  stop() {
    if (!this.nodes) return;
    const { ac, master, a, b } = this.nodes;
    master.gain.setTargetAtTime(0, ac.currentTime, 0.3);
    a.stop(ac.currentTime + 1.5);
    b.stop(ac.currentTime + 1.5);
    this.nodes = null;
  }
}
