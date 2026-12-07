// Settings, the current visitor and their baseline, and leaderboards.
import { BAND_KEYS } from './bus.js';

export const BANDS = [
  { key: 'delta', label: 'Delta', hz: '1–4 Hz', color: '#6a4c93' },
  { key: 'theta', label: 'Theta', hz: '4–8 Hz', color: '#1982c4' },
  { key: 'alpha', label: 'Alpha', hz: '8–13 Hz', color: '#ef7d16' },
  { key: 'beta', label: 'Beta', hz: '13–30 Hz', color: '#d7263d' },
  { key: 'gamma', label: 'Gamma', hz: '30–45 Hz', color: '#5f8f3e' },
];
export const BAND = Object.fromEntries(BANDS.map((b) => [b.key, b]));

const SETTINGS_KEY = 'booth.settings';
const DEFAULTS = {
  focusSource: 'index',
  mathSeconds: 20,
  stroopSeconds: 45,
  needleGain: 0.35,
  hopSensitivity: 1,
  sound: true,
};

export const settings = { ...DEFAULTS, ...safeParse(localStorage.getItem(SETTINGS_KEY)) };
export function saveSettings(patch) {
  Object.assign(settings, patch);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

function safeParse(text) {
  try { return JSON.parse(text) || {}; } catch { return {}; }
}

// ---- visitor & baseline ---------------------------------------------------

// id changes with every new visitor, so per-visitor data (like the EEG history) can reset.
export const visitor = { name: '', baseline: null, id: 1 };

export function newVisitor(name) {
  visitor.name = (name || '').trim();
  visitor.baseline = null;
  visitor.id += 1;
}

export const engagementOf = (p) => p.beta / (p.alpha + p.theta);
export const calmOf = (p) => p.alpha / p.beta;

/** Average of the middle 70% of values: an average that one stray blink can't drag. */
export function trimmedMean(values, trim = 0.15) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const cut = Math.floor(sorted.length * trim);
  const kept = sorted.slice(cut, sorted.length - cut || undefined);
  return kept.reduce((s, v) => s + v, 0) / kept.length;
}

/** Build a baseline from the clean band frames of the 2-minute recording. */
export function buildBaseline(frames, totalFrames) {
  const p = {};
  for (const b of BAND_KEYS) {
    // Average in the log domain: band power is skewed, so this is the
    // geometric mean, which matches how the ratios are shown.
    p[b] = Math.exp(trimmedMean(frames.map((f) => Math.log(f.p[b] + 1e-9))));
  }
  const focusValues = frames.map((f) => f.focus).filter((v) => v != null);
  return {
    p,
    engagement: Math.exp(trimmedMean(frames.map((f) => Math.log(engagementOf(f.p))))),
    calm: Math.exp(trimmedMean(frames.map((f) => Math.log(calmOf(f.p))))),
    focus: focusValues.length ? trimmedMean(focusValues) : null,
    goodFrames: frames.length,
    totalFrames,
    takenAt: Date.now(),
  };
}

/** Smoothed band power as a multiple of this visitor's baseline. */
export function bandRatios(frame) {
  const base = visitor.baseline;
  if (!base || !frame?.sp) return null;
  return Object.fromEntries(BAND_KEYS.map((b) => [b, frame.sp[b] / base.p[b]]));
}

/** 'focus' or 'calm' as a multiple of baseline (1 = same as baseline). */
export function stateRatio(kind, frame) {
  const base = visitor.baseline;
  if (!base || !frame?.sp) return null;
  if (kind === 'calm') return calmOf(frame.sp) / base.calm;
  if (settings.focusSource === 'band' && base.focus && frame.sfocus != null) {
    return Math.max(0.05, frame.sfocus) / Math.max(1, base.focus);
  }
  return engagementOf(frame.sp) / base.engagement;
}

export function formatRatio(r) {
  if (r == null || !isFinite(r)) return '–';
  return `×${r >= 10 ? r.toFixed(0) : r.toFixed(1)}`;
}

// ---- leaderboards ------------------------------------------------------------

const BOARD_KEY = 'booth.boards';
const boards = safeParse(localStorage.getItem(BOARD_KEY));

export function board(game) {
  return boards[game] || [];
}
/** Add a score and return { rank, list, entry }. Higher is better. */
export function addScore(game, name, score) {
  const entry = { name: name || 'Guest', score, at: Date.now() };
  const list = [...board(game), entry].sort((a, b) => b.score - a.score || a.at - b.at).slice(0, 10);
  boards[game] = list;
  localStorage.setItem(BOARD_KEY, JSON.stringify(boards));
  return { rank: list.indexOf(entry) + 1, list, entry };
}
export function hasScores() {
  return Object.values(boards).some((list) => list && list.length > 0);
}
export function clearBoards() {
  for (const key of Object.keys(boards)) delete boards[key];
  localStorage.removeItem(BOARD_KEY);
}
