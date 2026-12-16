"""Real-time EEG feature extraction for the booth apps.

Input: raw FRENZ rows ``[ts, LF, OTEL, REF1, RF, OTER, REF2]`` in microvolts
at 125 Hz, arriving in small bursts.  Output: messages for the browser.

* ``fast`` (every burst, ~20 Hz): blink and jaw-clench strength, expressed as
  a multiple of that person's recent typical level so no absolute unit
  thresholds are needed, plus filtered frontal samples for the live trace.
* ``bands`` (every 250 ms): absolute band power over the last 2 s of the
  frontal channels, an artifact flag, and per-electrode contact quality.
  Before the power spectrum, each frontal channel is notch-filtered at the
  mains frequency and its harmonic and band-passed to 1-45 Hz, as a causal
  filter that keeps its state between bursts.

Baselines and "relative to baseline" values are computed in the browser, so
this module is stateless with respect to visitors.
"""
from __future__ import annotations

import collections
from typing import Any, Deque, Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy.signal import butter, iirnotch, sosfilt, sosfilt_zi, sosfiltfilt, tf2sos, welch

CHANNELS = ("LF", "OTEL", "REF1", "RF", "OTER", "REF2")
COL = {name: index + 1 for index, name in enumerate(CHANNELS)}
# The four electrodes that touch skin; REF1/REF2 are zero-filled references.
CONTACT_CHANNELS = ("LF", "OTEL", "RF", "OTER")
BANDS: Tuple[Tuple[str, float, float], ...] = (
    ("delta", 1.0, 4.0),
    ("theta", 4.0, 8.0),
    ("alpha", 8.0, 13.0),
    ("beta", 13.0, 30.0),
    ("gamma", 30.0, 45.0),
)
# The band reports -750000 (its rail) or exact zeros when an electrode is off
# the skin.  Treat anything at or beyond this as "no contact".
RAIL = -749_000.0

# Windows containing a blink or clench this strong are flagged so the browser
# can leave them out of baselines and smoothing.
BLINK_ARTIFACT_RATIO = 10.0
EMG_ARTIFACT_RATIO = 4.0
# The band-pass applied before band power: it spans the five bands, removes
# slow drift below delta and, with the notch, keeps mains hum out of gamma.
BAND_PASS = (1.0, 45.0)


def _notch_sos(fs: float, mains: float) -> Optional[np.ndarray]:
    sections = []
    for freq in (mains, mains * 2):
        if freq < fs / 2 - 1:
            b, a = iirnotch(freq, Q=30.0, fs=fs)
            sections.append(tf2sos(b, a))
    return np.vstack(sections) if sections else None


def _chain(*parts: Optional[np.ndarray]) -> np.ndarray:
    return np.vstack([part for part in parts if part is not None])


def _is_railed(values: np.ndarray) -> np.ndarray:
    return (values <= RAIL) | (values == 0.0)


class StreamFilter:
    """A causal SOS filter that keeps its state between bursts."""

    def __init__(self, sos: np.ndarray):
        self.sos = sos
        self.zi: Optional[np.ndarray] = None

    def reset(self) -> None:
        self.zi = None

    def __call__(self, x: np.ndarray) -> np.ndarray:
        if self.zi is None:
            # Start from steady state at the first sample so the band's large
            # DC offset (~-700000 uV) does not ring through the filter.
            self.zi = sosfilt_zi(self.sos)[:, :, None] * x[0][None, None, :]
        y, self.zi = sosfilt(self.sos, x, axis=0, zi=self.zi)
        return y


class GatedFilter:
    """A StreamFilter for one channel that restarts when the electrode leaves the skin.

    Railed samples (-750000 or exact zeros) would ring through an IIR filter
    for seconds, so they are not fed to it: they come out as NaN, and the
    filter starts afresh from the next sample in contact.
    """

    def __init__(self, sos: np.ndarray):
        self._filter = StreamFilter(sos)

    def reset(self) -> None:
        self._filter.reset()

    def __call__(self, x: np.ndarray) -> np.ndarray:
        out = np.full(x.shape, np.nan)
        bad = _is_railed(x)
        n = len(x)
        i = 0
        while i < n:
            j = i
            while j < n and bad[j] == bad[i]:
                j += 1
            if bad[i]:
                self._filter.reset()
            else:
                out[i:j] = self._filter(x[i:j, None])[:, 0]
            i = j
        return out


class RelativeLevel:
    """Express a value as a multiple of its quiet level over the last ~30 s.

    The reference is the 25th percentile, not the median: during a game a
    visitor may blink or clench every half second, and a median would soon
    treat that as normal and fade the trigger out.
    """

    def __init__(self, maxlen: int = 600, floor: float = 1e-6):
        self.history: Deque[float] = collections.deque(maxlen=maxlen)
        self.floor = floor

    def reset(self) -> None:
        self.history.clear()

    def __call__(self, value: float) -> float:
        if len(self.history) >= 10:
            reference = max(float(np.percentile(self.history, 25)), self.floor)
            ratio = value / reference
        else:
            ratio = 1.0
        self.history.append(value)
        return float(min(ratio, 99.0))


class Processor:
    def __init__(
        self,
        fs: float = 125.0,
        mains: float = 50.0,
        band_channels: Sequence[str] = ("LF", "RF"),
        band_interval: float = 0.25,
        window_seconds: float = 2.0,
    ):
        self.fs = float(fs)
        self.band_channels = tuple(band_channels)
        self.band_interval = band_interval
        self.window_seconds = window_seconds
        notch = _notch_sos(self.fs, mains)
        nyquist = self.fs / 2
        self._blink = StreamFilter(butter(2, [0.5, 6.0], btype="band", fs=self.fs, output="sos"))
        self._display = StreamFilter(_chain(notch, butter(2, [1.0, 40.0], btype="band", fs=self.fs, output="sos")))
        self._emg = StreamFilter(_chain(notch, butter(4, [20.0, min(45.0, nyquist - 2)], btype="band", fs=self.fs, output="sos")))
        self._contact_sos = _chain(notch, butter(2, [1.0, 40.0], btype="band", fs=self.fs, output="sos"))
        band_sos = _chain(notch, butter(4, [BAND_PASS[0], min(BAND_PASS[1], nyquist - 2)], btype="band", fs=self.fs, output="sos"))
        self._band_filters = [GatedFilter(band_sos) for _ in self.band_channels]
        self._blink_level = RelativeLevel()
        self._emg_levels = [RelativeLevel() for _ in CONTACT_CHANNELS]
        self._buffer = np.empty((0, 7))
        # The band channels after the notch and band-pass, row for row with _buffer.
        self._band_buffer = np.empty((0, len(self.band_channels)))
        self._max_rows = int(self.fs * (window_seconds + 2))
        self._last_ts: Optional[float] = None
        self._next_band_ts: Optional[float] = None
        self._recent: Deque[Tuple[float, float, float, bool]] = collections.deque()
        # Envelopes use a sliding 200 ms window, not the burst size, so the
        # ratios do not depend on how the band packs samples.
        self._env_len = int(self.fs * 0.2)
        self._blink_tail = np.zeros(0)
        self._emg_tail = np.zeros((0, len(CONTACT_CHANNELS)))
        self._contact = [2] * len(CONTACT_CHANNELS)
        self.vendor_focus: Optional[float] = None
        self.vendor_sqc: Optional[List[Any]] = None

    # -- public -----------------------------------------------------------
    def reset(self) -> None:
        for flt in (self._blink, self._display, self._emg, *self._band_filters):
            flt.reset()
        self._blink_level.reset()
        for level in self._emg_levels:
            level.reset()
        self._buffer = np.empty((0, 7))
        self._band_buffer = np.empty((0, len(self.band_channels)))
        self._last_ts = None
        self._next_band_ts = None
        self._recent.clear()
        self._blink_tail = np.zeros(0)
        self._emg_tail = np.zeros((0, len(CONTACT_CHANNELS)))

    def update_scores(self, scores: Dict[str, Any]) -> None:
        focus = scores.get("focus_score")
        try:
            self.vendor_focus = float(focus) if focus is not None else None
        except (TypeError, ValueError):
            self.vendor_focus = None
        sqc = scores.get("sqc_scores")
        self.vendor_sqc = list(sqc) if isinstance(sqc, (list, tuple)) else None

    def ingest(self, rows: Sequence[Sequence[Any]]) -> List[Dict[str, Any]]:
        x = self._matrix(rows)
        if x.shape[0] == 0:
            return []
        if self._last_ts is not None and (x[0, 0] - self._last_ts > 0.5 or x[0, 0] < self._last_ts - 1.0):
            # A gap or a clock jump: filter state and history no longer apply.
            self.reset()
        self._last_ts = float(x[-1, 0])
        self._buffer = np.vstack([self._buffer, x])[-self._max_rows:]
        filtered = np.column_stack([
            flt(x[:, COL[name]]) for flt, name in zip(self._band_filters, self.band_channels)
        ])
        self._band_buffer = np.vstack([self._band_buffer, filtered])[-self._max_rows:]

        signal = x[:, [COL[name] for name in CONTACT_CHANNELS]]
        railed = _is_railed(signal)
        frontal = signal[:, [0, 2]].mean(axis=1, keepdims=True)
        frontal_railed = bool(railed[:, [0, 2]].any())

        blink = self._blink(frontal)[:, 0]
        display = self._display(frontal)[:, 0]
        emg = self._emg(signal)

        self._blink_tail = np.concatenate([self._blink_tail, blink])[-self._env_len:]
        self._emg_tail = np.vstack([self._emg_tail, emg])[-self._env_len:]
        blink_ratio = self._blink_level(float(np.max(np.abs(self._blink_tail))))
        emg_rms = np.sqrt(np.mean(self._emg_tail ** 2, axis=0))
        # Every channel's level keeps learning; only electrodes in contact vote.
        ratios = [level(float(value)) for level, value in zip(self._emg_levels, emg_rms)]
        usable = [r for r, ok, c in zip(ratios, ~railed.any(axis=0), self._contact) if ok and c >= 1]
        emg_ratio = float(np.median(usable)) if usable else 0.0
        if frontal_railed:
            blink_ratio = 0.0
            display = np.zeros_like(display)

        now = self._last_ts
        messages: List[Dict[str, Any]] = [{
            "t": "fast",
            "ts": now,
            "blink": round(blink_ratio, 2),
            "emg": round(emg_ratio, 2),
            "rail": frontal_railed,
            "wave": np.round(display, 1).tolist(),
        }]

        self._recent.append((now, blink_ratio, emg_ratio, frontal_railed))
        while self._recent and self._recent[0][0] < now - self.window_seconds:
            self._recent.popleft()

        if self._next_band_ts is None:
            self._next_band_ts = now + self.band_interval
        if now >= self._next_band_ts:
            self._next_band_ts = max(self._next_band_ts + self.band_interval, now)
            band_message = self._bands()
            if band_message is not None:
                messages.append(band_message)
        return messages

    # -- internals ----------------------------------------------------------
    @staticmethod
    def _matrix(rows: Sequence[Sequence[Any]]) -> np.ndarray:
        if not rows:
            return np.empty((0, 7))
        try:
            matrix = np.asarray([row[:7] for row in rows if len(row) >= 7], dtype=float)
        except (TypeError, ValueError):
            return np.empty((0, 7))
        if matrix.ndim != 2 or matrix.shape[0] == 0:
            return np.empty((0, 7))
        matrix = matrix[np.all(np.isfinite(matrix), axis=1)]
        return matrix[np.argsort(matrix[:, 0], kind="stable")]

    def _bands(self) -> Optional[Dict[str, Any]]:
        buffer = self._buffer
        if buffer.shape[0] < self.fs:
            return None
        in_window = buffer[:, 0] >= buffer[-1, 0] - self.window_seconds
        window = buffer[in_window]
        if window.shape[0] < self.fs:
            return None
        filtered = self._band_buffer[in_window]

        contact = [self._contact_of(window[:, COL[name]]) for name in CONTACT_CHANNELS]
        self._contact = contact
        spectra = []
        frequencies = None
        segment = int(self.fs)
        for k in range(len(self.band_channels)):
            values = filtered[:, k]
            missing = np.isnan(values)  # railed samples
            if missing.mean() > 0.02:
                continue
            # A few railed samples are left at zero, the filtered signal's mean.
            values = np.where(missing, 0.0, values)
            frequencies, power = welch(
                values, fs=self.fs, nperseg=segment,
                noverlap=segment // 2, detrend="linear",
            )
            spectra.append(power)

        message: Dict[str, Any] = {
            "t": "bands",
            "ts": float(buffer[-1, 0]),
            "contact": contact,
            "focus": self.vendor_focus,
            "sqc": self.vendor_sqc,
        }
        if not spectra or frequencies is None:
            message.update({"ok": False, "p": None, "artifact": True})
            return message

        power = np.mean(spectra, axis=0)
        powers = {}
        for name, low, high in BANDS:
            mask = (frequencies >= low) & (frequencies < high)
            powers[name] = float(np.trapz(power[mask], frequencies[mask])) if np.any(mask) else 0.0
        # Which kinds of artifact touched this window. `artifact` (any of them)
        # keeps readings out of baselines and the apps; the EEG waves test
        # still plots blinks and jaw movement and leaves out only `rail`
        # (a forehead electrode off the skin, whose power is meaningless).
        blink = any(b > BLINK_ARTIFACT_RATIO for _, b, _, _ in self._recent)
        emg = any(e > EMG_ARTIFACT_RATIO for _, _, e, _ in self._recent)
        rail = any(r for _, _, _, r in self._recent)
        message.update({
            "ok": True, "p": powers, "artifact": blink or emg or rail,
            "blink": blink, "emg": emg, "rail": rail,
        })
        return message

    def _contact_of(self, values: np.ndarray) -> int:
        """2 = good, 1 = fair, 0 = no contact.

        Uses a robust spread (median absolute deviation) of the 1-40 Hz signal
        so that blinks do not make a good electrode look bad.  Worn
        electrodes measure roughly 5-30 uV here; off-skin ones are rails or
        thousands of uV.
        """
        if _is_railed(values).mean() > 0.05:
            return 0
        filtered = sosfiltfilt(self._contact_sos, values - np.median(values))
        spread = 1.4826 * float(np.median(np.abs(filtered - np.median(filtered))))
        if spread < 40.0:
            return 2
        if spread < 120.0:
            return 1
        return 0
