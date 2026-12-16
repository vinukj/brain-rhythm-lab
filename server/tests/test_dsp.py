import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dsp import Processor  # noqa: E402
from sources import SimSource  # noqa: E402

REAL_RECORDING = Path.home() / "projects/everbeat/frenz_toolkit_example/recorded_data/1793620184.117876/eeg.dat"


def simulate(sim: SimSource, seconds: float, chunk: int = 6):
    """Yield bursts of simulated rows without real-time sleeping."""
    sim._t0 = 1_000_000.0
    sim._next_natural_blink = 1e9  # no spontaneous blinks unless a test wants them
    n0 = getattr(sim, "_n", 0)
    total = int(seconds * sim.FS)
    for start in range(n0, n0 + total, chunk):
        rows = []
        for n in range(start, min(start + chunk, n0 + total)):
            t = n / sim.FS
            for key, value in sim._targets().items():
                sim._amp[key] += (value - sim._amp[key]) * (1 / (1.2 * sim.FS))
            rows.append(sim._sample(t, sim._events))
        sim._n = start + len(rows)
        yield rows


def run(processor, sim, seconds):
    out = []
    for rows in simulate(sim, seconds):
        out.extend(processor.ingest(rows))
    return out


def mean_alpha(messages):
    vals = [m["p"]["alpha"] for m in messages if m["t"] == "bands" and m["ok"]]
    return float(np.mean(vals))


def test_eyes_closed_raises_alpha_against_baseline():
    sim, proc = SimSource(seed=1), Processor()
    baseline = mean_alpha(run(proc, sim, 20)[20:])
    sim._held["eyes"] = True
    closed = mean_alpha(run(proc, sim, 12)[-120:])
    assert closed / baseline > 2.2


def test_band_messages_four_per_second_with_good_contact():
    sim, proc = SimSource(seed=2), Processor()
    bands = [m for m in run(proc, sim, 10) if m["t"] == "bands"]
    assert 30 <= len(bands) <= 42
    assert bands[-1]["contact"] == [2, 2, 2, 2]
    assert not bands[-1]["artifact"]


def test_deliberate_blink_spikes_blink_ratio():
    sim, proc = SimSource(seed=3), Processor()
    run(proc, sim, 15)
    sim._events.append(("blink", sim._n / sim.FS))
    fast = [m for m in run(proc, sim, 1.0) if m["t"] == "fast"]
    assert max(m["blink"] for m in fast) > 8


def test_clench_spikes_emg_ratio_and_flags_artifact():
    sim, proc = SimSource(seed=4), Processor()
    run(proc, sim, 15)
    sim._events.append(("clench", sim._n / sim.FS))
    out = run(proc, sim, 0.6)
    assert max(m["emg"] for m in out if m["t"] == "fast") > 4
    assert any(m["artifact"] for m in out if m["t"] == "bands")


def test_off_skin_rails_report_no_contact():
    proc = Processor()
    t0 = 5000.0
    out = []
    for start in range(0, 125 * 4, 6):
        rows = [[t0 + n / 125, -750000.0, -750000.0, 0, -750000.0, -750000.0, 0] for n in range(start, start + 6)]
        out.extend(proc.ingest(rows))
    bands = [m for m in out if m["t"] == "bands"]
    assert bands and bands[-1]["contact"] == [0, 0, 0, 0]
    assert bands[-1]["ok"] is False


def synthetic_rows(seconds, hum=0.0, t0=1000.0, fs=125.0):
    """10 Hz alpha plus noise on the band's DC offset and a slow drift, optional 50 Hz hum."""
    t = np.arange(0, seconds, 1 / fs)
    rng = np.random.default_rng(0)
    sig = 10 * np.sin(2 * np.pi * 10 * t) + 3 * rng.standard_normal(len(t)) - 700000 + 50 * t
    sig = sig + hum * np.sin(2 * np.pi * 50 * t)
    zero = np.zeros_like(t)
    return np.column_stack([t0 + t, sig, sig, zero, sig, sig, zero])


def band_frames(proc, rows):
    out = []
    for start in range(0, len(rows), 6):
        out.extend(proc.ingest(rows[start:start + 6].tolist()))
    return [m for m in out if m["t"] == "bands"]


def test_mains_hum_does_not_change_band_power():
    quiet = band_frames(Processor(), synthetic_rows(20))[20:]
    humming = band_frames(Processor(), synthetic_rows(20, hum=200.0))[20:]
    for band in ("delta", "theta", "alpha", "beta", "gamma"):
        a = np.median([m["p"][band] for m in quiet])
        b = np.median([m["p"][band] for m in humming])
        assert abs(b / a - 1) < 0.05, band


def test_band_power_recovers_after_electrode_off_the_skin():
    rows = synthetic_rows(16)
    rows[5 * 125:7 * 125, [1, 4]] = -750000.0  # LF and RF off the skin for 2 s
    frames = band_frames(Processor(), rows)
    off = [m for m in frames if 1005.5 < m["ts"] < 1007.0]
    assert off and all(not m["ok"] for m in off)
    after = [m for m in frames if m["ts"] > 1011.0]
    assert after and all(m["ok"] for m in after)
    alpha = np.median([m["p"]["alpha"] for m in after])
    assert 40 < alpha < 60  # a 10 uV sine has about 50 uV^2 of power


@pytest.mark.skipif(not REAL_RECORDING.exists(), reason="real FRENZ recording not available")
def test_real_recording_produces_sane_output():
    data = np.fromfile(REAL_RECORDING, dtype=np.float64)
    rows = data[: len(data) // 7 * 7].reshape(-1, 7)
    proc = Processor()
    out = []
    for start in range(0, len(rows), 6):
        out.extend(proc.ingest(rows[start:start + 6].tolist()))
    bands = [m for m in out if m["t"] == "bands" and m["ok"]]
    assert len(bands) > 200
    clean = [m for m in bands if not m["artifact"]]
    assert len(clean) > len(bands) * 0.5
    assert all(c >= 1 for c in clean[-1]["contact"][::2])  # LF and RF in contact
