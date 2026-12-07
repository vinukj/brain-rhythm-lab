"""Run frenztoolkit in its own process and stream raw EEG to the server.

Adapted from prepsense's frenz/native_worker.py.  The toolkit owns native
Bluetooth state, needs the process main thread for CoreBluetooth, and can
exit the whole process on vendor errors, so it lives outside the web server.

Protocol: newline-delimited JSON over a socket to the server: an inherited
socket-pair end on macOS/Linux (--socket-fd), or on Windows a loopback
connection back to the server (--connect PORT), whose first line is the
one-time token from BOOTH_WORKER_TOKEN.
  parent -> worker: {"cmd": "configure", device_id, product_key, data_folder, read_battery}
                    {"cmd": "stop"}
  worker -> parent: {"event": "battery", "level"}
                    {"event": "started"}
                    {"event": "raw", "eeg": [[ts, LF, OTEL, REF1, RF, OTER, REF2], ...]}
                    {"event": "scores", "scores": {...}}
                    {"event": "error", "detail"}

Unlike prepsense (one snapshot per second) this worker forwards new EEG rows
every 50 ms, so blink and clench games feel immediate.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import select
import socket
import sys
import threading
import time
import traceback
from typing import Any, Dict, Optional

RAW_INTERVAL = 0.05
SCORES_INTERVAL = 1.0
STARTUP_GRACE_SECONDS = 60.0
# After a stop request (or the server vanishing), give the toolkit this long to
# disconnect cleanly, then exit anyway. Exiting makes the OS drop the Bluetooth
# link, so the band is never left connected to an orphaned worker.
HARD_EXIT_SECONDS = 12.0
BATTERY_HANDOVER_SECONDS = 1.0


def trace(message: str) -> None:
    print(f"[frenz-worker] {message}", file=sys.stderr, flush=True)


class Protocol:
    def __init__(self, connection: socket.socket):
        self.connection = connection
        self.lock = threading.Lock()

    def send(self, payload: Dict[str, Any]) -> None:
        data = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        with self.lock:
            self.connection.sendall(data)


def read_command(connection: socket.socket, buffer: bytes, timeout: float = 0.0):
    try:
        ready, _, _ = select.select([connection], [], [], timeout)
    except (OSError, ValueError):
        return None, buffer, True
    if not ready:
        return None, buffer, False
    try:
        data = connection.recv(65536)
    except OSError:
        return None, buffer, True
    if not data:
        return None, buffer, True
    buffer += data
    if b"\n" not in buffer:
        return None, buffer, False
    line, buffer = buffer.split(b"\n", 1)
    try:
        return json.loads(line.decode("utf-8")), buffer, False
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None, buffer, False


def json_value(value: Any) -> Any:
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(k): json_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_value(v) for v in value]
    tolist = getattr(value, "tolist", None)
    if callable(tolist):
        try:
            return json_value(tolist())
        except Exception:
            pass
    try:
        return float(value)
    except (TypeError, ValueError):
        return str(value)


def raw_eeg(streamer: Any) -> Any:
    """The cumulative raw EEG array, as in the official streaming example."""
    try:
        raw = (streamer.DATA or {}).get("RAW", {})
        value = raw.get("EEG") if isinstance(raw, dict) else None
        if value is not None:
            return value
    except (AttributeError, TypeError, RuntimeError):
        pass
    try:
        return (streamer.get_raw_data_realtime() or {}).get("eeg")
    except (AttributeError, TypeError, RuntimeError):
        return None


def length_of(value: Any) -> int:
    try:
        return len(value) if value is not None else 0
    except TypeError:
        return 0


def has_started(streamer: Any) -> bool:
    try:
        if float(streamer.session_dur or 0.0) > 0:
            return True
    except (AttributeError, TypeError, ValueError):
        pass
    return length_of(raw_eeg(streamer)) > 0


def run(connection: socket.socket) -> int:
    protocol = Protocol(connection)
    buffer = b""
    config: Optional[Dict[str, Any]] = None
    deadline = time.monotonic() + 15
    while config is None and time.monotonic() < deadline:
        command, buffer, closed = read_command(connection, buffer, 0.1)
        if closed:
            return 2
        if command and command.get("cmd") == "configure":
            config = command
    if config is None:
        trace("no configuration received")
        return 2

    if config.get("read_battery", True):
        try:
            from battery import read_battery_level

            level = read_battery_level(config.get("device_id", ""))
            if level is not None:
                protocol.send({"event": "battery", "level": level})
            time.sleep(BATTERY_HANDOVER_SECONDS)
        except Exception as exc:  # best effort
            trace(f"battery read failed: {exc}")

    try:
        data_folder = os.path.abspath(config["data_folder"])
        os.makedirs(data_folder, exist_ok=True)
        # frenztoolkit 0.3.2 mishandles absolute data paths; use the exact
        # relative "./<name>" shape of the official example.
        os.chdir(os.path.dirname(data_folder))
        os.environ.setdefault("MPLBACKEND", "Agg")
        trace("loading frenztoolkit")
        from frenztoolkit import Streamer

        streamer = Streamer(
            device_id=config["device_id"],
            product_key=config["product_key"],
            data_folder=f"./{os.path.basename(data_folder)}",
            turn_off_light=True,
        )
        trace("Streamer constructed")
    except BaseException as exc:
        try:
            protocol.send({"event": "error", "detail": f"{type(exc).__name__}: {exc}",
                           "traceback": traceback.format_exc()})
        except OSError:
            pass
        return 1

    stop = threading.Event()
    start_error: list = []

    def commands() -> None:
        local = b""
        while not stop.is_set():
            command, local, closed = read_command(connection, local, 0.1)
            if closed or (command and command.get("cmd") == "stop"):
                trace("server went away; stopping" if closed else "stop requested")
                stop.set()
                # The main thread may be stuck inside streamer.start() (still
                # connecting) or streamer.stop(); don't let that keep us alive.
                timer = threading.Timer(HARD_EXIT_SECONDS, lambda: (trace("forced exit"), os._exit(0)))
                timer.daemon = True
                timer.start()
                return

    def monitor() -> None:
        started = False
        offset = 0
        next_scores = 0.0
        start_deadline = time.monotonic() + STARTUP_GRACE_SECONDS
        while not stop.is_set():
            if start_error:
                return
            if not started:
                if has_started(streamer):
                    started = True
                    protocol.send({"event": "started"})
                elif time.monotonic() > start_deadline:
                    protocol.send({"event": "error",
                                   "detail": "The band connected but sent no data within 60 seconds."})
                    stop.set()
                    return
                time.sleep(0.1)
                continue
            try:
                eeg = raw_eeg(streamer)
                length = length_of(eeg)
                if offset > length:
                    offset = 0  # the toolkit reset its array
                if length > offset:
                    rows = json_value(eeg[offset:length])
                    offset = length
                    if rows:
                        protocol.send({"event": "raw", "eeg": rows})
                now = time.monotonic()
                if now >= next_scores:
                    next_scores = now + SCORES_INTERVAL
                    scores = streamer.SCORES or {}
                    protocol.send({"event": "scores", "scores": {
                        "focus_score": json_value(scores.get("focus_score")),
                        "sqc_scores": json_value(scores.get("sqc_scores")),
                        "alpha": json_value(scores.get("alpha")),
                        "beta": json_value(scores.get("beta")),
                        "theta": json_value(scores.get("theta")),
                    }})
            except OSError:
                stop.set()
                return
            except Exception as exc:
                trace(f"monitor error: {exc}")
            time.sleep(RAW_INTERVAL)

    threading.Thread(target=commands, daemon=True).start()
    threading.Thread(target=monitor, daemon=True).start()

    try:
        streamer.start()  # CoreBluetooth needs the main thread
    except BaseException as exc:
        start_error.append(exc)
        try:
            protocol.send({"event": "error", "detail": f"{type(exc).__name__}: {exc}"})
        except OSError:
            pass
        return 1

    while not stop.is_set():
        time.sleep(0.05)
    trace("stopping stream")
    try:
        streamer.stop()
    except BaseException:
        pass
    return 0


def connect(args: argparse.Namespace) -> socket.socket:
    if args.socket_fd is not None:  # macOS / Linux: an inherited socket-pair end
        return socket.socket(fileno=args.socket_fd)
    # Windows: connect back to the server and prove we are the worker it started.
    connection = socket.create_connection(("127.0.0.1", args.connect), timeout=10)
    connection.settimeout(None)
    connection.sendall(os.environ.pop("BOOTH_WORKER_TOKEN", "").encode("ascii") + b"\n")
    return connection


def main() -> int:
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--socket-fd", type=int)
    group.add_argument("--connect", type=int, metavar="PORT")
    args = parser.parse_args()
    connection = connect(args)
    try:
        return run(connection)
    finally:
        try:
            connection.close()
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
