"""Where EEG comes from: the real band (via the worker) or a simulator."""
from __future__ import annotations

import hmac
import json
import math
import os
import random
import secrets
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

WORKER = Path(__file__).with_name("frenz_worker.py")
STARTUP_TIMEOUT = float(os.environ.get("BOOTH_STARTUP_TIMEOUT", "240"))
WORKER_CONNECT_TIMEOUT = 30.0  # Windows: time for the worker to start Python and connect back
IS_WINDOWS = sys.platform == "win32"


class Source:
    """Common surface: start() blocks until data flows or raises."""

    battery: Optional[int] = None

    def start(self) -> None:
        raise NotImplementedError

    def stop(self) -> None:
        raise NotImplementedError

    def drain(self) -> Tuple[List[List[float]], Optional[Dict[str, Any]]]:
        raise NotImplementedError

    def failure(self) -> Optional[str]:
        """A reason the stream stopped, or None while healthy."""
        return None

    def control(self, key: str, on: bool) -> None:
        """Simulator controls; ignored by the real band."""


class BandSource(Source):
    def __init__(self, device_id: str, product_key: str, data_dir: Path, read_battery: bool = True):
        self.device_id = device_id
        self.product_key = product_key
        self.read_battery = read_battery
        stamp = time.strftime("%Y%m%d-%H%M%S")
        self.session_dir = data_dir / "recordings" / stamp
        self.log_path = data_dir / "logs" / f"worker-{stamp}.log"
        self._lock = threading.Lock()
        self._rows: List[List[float]] = []
        self._scores: Optional[Dict[str, Any]] = None
        self._started = threading.Event()
        self._error: Optional[str] = None
        self._exited = False
        self._stopping = False
        self._process: Optional[subprocess.Popen] = None
        self._socket: Optional[socket.socket] = None

    def start(self) -> None:
        self.session_dir.mkdir(parents=True, exist_ok=True)
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self._socket = self._spawn_windows() if IS_WINDOWS else self._spawn_posix()
        threading.Thread(target=self._read, daemon=True, name="band-reader").start()
        self._send({
            "cmd": "configure",
            "device_id": self.device_id,
            "product_key": self.product_key,
            "data_folder": str(self.session_dir / "recorded_data"),
            "read_battery": self.read_battery,
        })
        if not self._started.wait(STARTUP_TIMEOUT):
            self.stop()
            raise RuntimeError(f"The band did not start streaming within {STARTUP_TIMEOUT:.0f} s.")
        # _started is also set by an error event or by the worker exiting.
        if self._error or self._exited:
            detail = self._error or "The band worker exited before streaming."
            self.stop()
            raise RuntimeError(self._friendly(detail))

    def _spawn_posix(self) -> socket.socket:
        """The worker inherits one end of a socket pair."""
        parent, child = socket.socketpair()
        log = open(self.log_path, "ab", buffering=0)
        try:
            self._process = subprocess.Popen(
                [sys.executable, str(WORKER), "--socket-fd", str(child.fileno())],
                cwd=str(WORKER.parent),
                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                close_fds=True, pass_fds=(child.fileno(),),
                # Own session and process group: the toolkit installs signal
                # handlers and can tear down its process group on errors. Kept
                # apart, a failed connection can never take the server (or
                # run.sh) down with it, and Connect can simply be pressed again.
                start_new_session=True,
            )
        finally:
            child.close()
            log.close()
        return parent

    def _spawn_windows(self) -> socket.socket:
        """The worker connects back over loopback and proves itself with a token.

        Windows cannot hand a socket to a child by number, and a venv's
        python.exe is a launcher that starts the real interpreter as its own
        child, so nothing keyed to the child's PID (socket.share) would work.
        """
        token = secrets.token_hex(32)
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        log = open(self.log_path, "ab", buffering=0)
        try:
            listener.bind(("127.0.0.1", 0))
            listener.listen(4)
            listener.settimeout(0.5)
            port = listener.getsockname()[1]
            self._process = subprocess.Popen(
                [sys.executable, str(WORKER), "--connect", str(port)],
                cwd=str(WORKER.parent),
                env={**os.environ, "BOOTH_WORKER_TOKEN": token},
                stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                close_fds=True,
                # The Windows counterpart of a new session: no share in this
                # console, so Ctrl+C or closing the window reaches only the
                # server, which then stops the worker in an orderly way.
                creationflags=subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW,
            )
            deadline = time.monotonic() + WORKER_CONNECT_TIMEOUT
            while time.monotonic() < deadline:
                if self._process.poll() is not None:
                    raise RuntimeError(f"The band worker exited before connecting. See {self.log_path}")
                try:
                    connection, _ = listener.accept()
                except socket.timeout:
                    continue
                if self._handshake(connection, token):
                    return connection
                connection.close()
            self._process.kill()
            raise RuntimeError(f"The band worker did not connect. See {self.log_path}")
        finally:
            listener.close()
            log.close()

    @staticmethod
    def _handshake(connection: socket.socket, token: str) -> bool:
        connection.settimeout(5.0)
        received = b""
        try:
            while not received.endswith(b"\n") and len(received) <= 128:
                chunk = connection.recv(1)
                if not chunk:
                    return False
                received += chunk
        except OSError:
            return False
        connection.settimeout(None)
        return hmac.compare_digest(received.strip(), token.encode("ascii"))

    @staticmethod
    def _friendly(detail: str) -> str:
        lowered = detail.lower()
        if "unable to find device" in lowered or "could not find" in lowered:
            return "Could not find the band. Check it is switched on, charged, nearby and not connected to a phone."
        if "frenztoolkit" in lowered and "no module" in lowered:
            return "frenztoolkit is not installed for this Python. Run the server with Python 3.9 and frenztoolkit 0.3.2."
        return detail

    def _send(self, payload: Dict[str, Any]) -> None:
        if self._socket is None:
            return
        self._socket.sendall((json.dumps(payload) + "\n").encode("utf-8"))

    def _read(self) -> None:
        buffer = b""
        sock = self._socket
        try:
            while sock is not None:
                data = sock.recv(262144)
                if not data:
                    break
                buffer += data
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    try:
                        self._on_event(json.loads(line))
                    except (ValueError, UnicodeDecodeError):
                        continue
        except OSError:
            pass
        finally:
            self._exited = True
            if not self._stopping and self._error is None:
                self._error = f"The band stream stopped. See {self.log_path}"
            self._started.set()

    def _on_event(self, event: Dict[str, Any]) -> None:
        name = event.get("event")
        if name == "raw":
            rows = event.get("eeg") or []
            with self._lock:
                self._rows.extend(rows)
        elif name == "scores":
            with self._lock:
                self._scores = event.get("scores") or {}
        elif name == "started":
            self._started.set()
        elif name == "battery":
            level = event.get("level")
            if isinstance(level, int) and 0 <= level <= 100:
                self.battery = level
        elif name == "error":
            self._error = str(event.get("detail") or "Band worker error")
            self._started.set()

    def drain(self):
        with self._lock:
            rows, self._rows = self._rows, []
            scores, self._scores = self._scores, None
        return rows, scores

    def failure(self) -> Optional[str]:
        if self._stopping:
            return None
        if self._exited:
            return self._friendly(self._error or "The band stream stopped.")
        return None

    def stop(self) -> None:
        self._stopping = True
        process = self._process
        try:
            if process and process.poll() is None:
                try:
                    self._send({"cmd": "stop"})
                except OSError:
                    pass
                process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
        finally:
            if self._socket is not None:
                try:
                    self._socket.close()
                except OSError:
                    pass
                self._socket = None


SIM_CONNECT_SECONDS = float(os.environ.get("BOOTH_SIM_CONNECT_SECONDS", "1.5"))
# Holding B repeats a deliberate blink at this spacing: quick enough that
# Neuron Hop climbs steadily, slow enough that every blink is detected.
SIM_BLINK_REPEAT_SECONDS = 0.45


class SimSource(Source):
    """Synthetic EEG with the same shape and scale as the FRENZ band.

    Keyboard controls in the browser drive it: eyes closed raises alpha,
    focus raises beta, relax raises alpha and lowers beta, and blink/clench
    inject the matching artifacts.  Natural blinks happen on their own.
    """

    FS = 125.0
    DC = (-702000.0, -652000.0, 0.0, -703000.0, -645000.0, 0.0)

    def __init__(self, seed: Optional[int] = None):
        self.battery = 81
        self._rng = random.Random(seed)
        self._lock = threading.Lock()
        self._rows: List[List[float]] = []
        self._scores: Optional[Dict[str, Any]] = None
        self._stop = threading.Event()
        self._held: Dict[str, bool] = {"eyes": False, "focus": False, "relax": False}
        self._events: List[Tuple[str, float]] = []  # (kind, start time)
        self._amp = {"alpha": 6.0, "theta": 5.0, "beta": 2.5}
        self._focus = 50.0
        self._phase = [self._rng.random() * 6.28 for _ in range(5)]

    def start(self) -> None:
        # Mock pairing, so the booth flow (press Connect, wait, data) matches the real band.
        if self._stop.wait(SIM_CONNECT_SECONDS):
            raise RuntimeError("Connection cancelled.")
        self._t0 = time.time()
        self._n = 0
        self._next_natural_blink = 3.0
        self._next_held_blink: Optional[float] = None  # set while B is held
        # Signal quality per electrode (LF, OTEL, RF, OTER), refreshed every 5 s like the band's.
        self._sqc = [1.0, 1.0, 1.0, 1.0]
        self._next_sqc = 5.0
        self._last_clench = -99.0
        threading.Thread(target=self._run, daemon=True, name="sim").start()

    def stop(self) -> None:
        self._stop.set()

    def control(self, key: str, on: bool) -> None:
        with self._lock:
            if key in self._held:
                self._held[key] = on
            elif key == "blink":
                # Press: blink now. Hold: keep blinking. Release: stop.
                now = self._n / self.FS
                if on and self._next_held_blink is None:
                    self._events.append(("blink", now))
                    self._next_held_blink = now + SIM_BLINK_REPEAT_SECONDS
                elif not on:
                    self._next_held_blink = None
            elif key == "clench" and on:
                self._events.append((key, self._n / self.FS))
                self._last_clench = self._n / self.FS

    def drain(self):
        with self._lock:
            rows, self._rows = self._rows, []
            scores, self._scores = self._scores, None
        return rows, scores

    def _targets(self) -> Dict[str, float]:
        held = self._held
        alpha, theta, beta = 6.0, 5.0, 2.5
        if held["eyes"]:
            alpha = 11.0
        if held["focus"]:
            alpha, theta, beta = alpha * 0.6, 6.5, 5.5
        if held["relax"]:
            alpha, beta = max(alpha, 11.0), 1.8
        return {"alpha": alpha, "theta": theta, "beta": beta}

    def _run(self) -> None:
        last_scores = 0.0
        while not self._stop.is_set():
            elapsed = time.time() - self._t0
            target_n = int(elapsed * self.FS)
            rows = []
            with self._lock:
                targets = self._targets()
                eyes = self._held["eyes"]
                events = list(self._events)
            for n in range(self._n, target_n):
                t = n / self.FS
                for key, value in targets.items():
                    # ~1.2 s time constant so changes ramp like real EEG.
                    self._amp[key] += (value - self._amp[key]) * (1 / (1.2 * self.FS))
                with self._lock:
                    if self._next_held_blink is not None and t >= self._next_held_blink:
                        self._events.append(("blink", t))
                        events.append(("blink", t))
                        self._next_held_blink = t + SIM_BLINK_REPEAT_SECONDS
                    holding_blink = self._next_held_blink is not None
                if holding_blink and t >= self._next_natural_blink:
                    self._next_natural_blink = t + self._rng.uniform(4.0, 9.0)  # no stray blink mid-hold
                if not eyes and t >= self._next_natural_blink:
                    events.append(("natural", t))
                    with self._lock:
                        self._events.append(("natural", t))
                    self._next_natural_blink = t + self._rng.uniform(4.0, 9.0)
                rows.append(self._sample(t, events))
            self._n = target_n
            with self._lock:
                self._rows.extend(rows)
                self._events = [(k, s) for k, s in self._events if self._n / self.FS - s < 1.0]
                if elapsed - last_scores >= 1.0:
                    last_scores = elapsed
                    goal = 75.0 if self._held["focus"] else (35.0 if self._held["relax"] else 50.0)
                    self._focus += (goal - self._focus) * 0.3 + self._rng.gauss(0, 2)
                    t_now = self._n / self.FS
                    if t_now >= self._next_sqc:
                        self._next_sqc = t_now + 5.0
                        # Like the band: each electrode is 1 (good) or 0 (no usable
                        # signal). Mostly good, with the occasional loose electrode;
                        # a recent jaw clench (muscle noise) knocks out the forehead pair.
                        clenched = t_now - self._last_clench < 5.0
                        for i in range(4):
                            q = 0.0 if self._rng.random() < 0.08 else 1.0
                            if clenched and i in (0, 2):
                                q = 0.0
                            self._sqc[i] = q
                    self._scores = {"focus_score": round(max(0, min(100, self._focus)), 1),
                                    "sqc_scores": list(self._sqc)}
            time.sleep(0.04)

    def _sample(self, t: float, events: List[Tuple[str, float]]) -> List[float]:
        g = self._rng.gauss
        tau = 2 * math.pi
        p = self._phase
        brain = (
            8.0 * math.sin(tau * 2.0 * t + p[0])
            + self._amp["theta"] * math.sin(tau * 6.0 * t + p[1])
            + self._amp["alpha"] * math.sin(tau * 10.0 * t + p[2] + 0.8 * math.sin(0.7 * t))
            + self._amp["beta"] * (math.sin(tau * 18.0 * t + p[3]) + math.sin(tau * 23.0 * t + p[4])) * 0.7
        )
        mains = 20.0 * math.sin(tau * 50.0 * t)
        blink = 0.0
        clench = 0.0
        for kind, start in events:
            dt = t - start
            if kind in ("blink", "natural") and 0 <= dt < 0.5:
                height = 220.0 if kind == "blink" else 90.0
                # Peak 0.1 s after the key press: close to a real deliberate blink, without feeling laggy.
                blink += height * math.exp(-((dt - 0.10) ** 2) / (2 * 0.05 ** 2))
            elif kind == "clench" and 0 <= dt < 0.45:
                clench = 1.0
        row = [self._t0 + t]
        for index, dc in enumerate(self.DC):
            if dc == 0.0:
                row.append(0.0)
                continue
            frontal = index in (0, 3)
            gain = 1.0 if frontal else 0.8
            emg = g(0, 45.0 * (1.0 if frontal else 1.8)) if clench else 0.0
            value = dc + gain * brain + mains + g(0, 2.5) + emg + (blink if frontal else blink * 0.15)
            row.append(value)
        return row
