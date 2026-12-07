"""Booth server: owns the band connection, computes features, serves the UI.

Run:  python server/app.py            (real band)
      BOOTH_SIMULATE=1 python server/app.py   (no band needed)
"""
from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import signal
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional, Set

sys.path.insert(0, str(Path(__file__).resolve().parent))

import uvicorn  # noqa: E402
from fastapi import Body, FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402

import settings  # noqa: E402
from dsp import Processor  # noqa: E402
from sources import BandSource, SimSource, Source  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("booth")

TICK_SECONDS = 0.05
# With no app window open for this long, release the band (a reload reconnects in under a second).
IDLE_DISCONNECT_SECONDS = float(os.environ.get("BOOTH_IDLE_DISCONNECT", "20"))


class Hub:
    def __init__(self) -> None:
        self.clients: Set[WebSocket] = set()
        self.source: Optional[Source] = None
        self.processor = Processor(mains=float(settings.load().get("mains", 50)))
        self.state = "idle"
        self.detail = ""
        self._connect_lock = threading.Lock()
        self._pending: Optional[Source] = None  # a source that is still starting
        self._status_dirty = True

    # -- connection -------------------------------------------------------
    def status(self) -> Dict[str, Any]:
        config = settings.load()
        return {
            "t": "status",
            "state": self.state,
            "detail": self.detail,
            "simulate": settings.SIMULATE,
            "battery": getattr(self.source, "battery", None) if self.source else None,
            "device": config.get("deviceId", ""),
            "configured": settings.SIMULATE or bool(config.get("deviceId") and config.get("productKey")),
        }

    def _set(self, state: str, detail: str = "") -> None:
        self.state, self.detail = state, detail
        self._status_dirty = True
        log.info("band state: %s %s", state, detail)

    def connect(self) -> None:
        if self.state in ("connecting", "streaming"):
            return
        threading.Thread(target=self._connect, daemon=True, name="connect").start()

    def _connect(self) -> None:
        if not self._connect_lock.acquire(blocking=False):
            return
        try:
            config = settings.load()
            if settings.SIMULATE:
                source: Source = SimSource()
            else:
                if not (config.get("deviceId") and config.get("productKey")):
                    self._set("idle", "Add the band's device ID and product key in Settings.")
                    return
                source = BandSource(config["deviceId"], config["productKey"], settings.DATA_DIR,
                                    read_battery=bool(config.get("readBattery", True)))
            self._set("connecting", "Pairing with the simulated band…" if settings.SIMULATE
                      else "Starting the band. This can take a minute the first time.")
            self.processor = Processor(mains=float(config.get("mains", 50)))
            self._pending = source
            source.start()
            if self._pending is not source:  # Cancel was pressed while starting
                source.stop()
                return
            self._pending = None
            self.source = source
            self._set("streaming")
        except Exception as exc:  # surface every failure to the UI; Connect can be pressed again
            cancelled = self._pending is None
            self._pending = None
            if not cancelled:
                log.warning("connect failed: %s", exc)
                self._set("error", f"{exc} Press Connect to try again.")
        finally:
            self._connect_lock.release()

    def disconnect(self) -> None:
        source, self.source = self.source, None
        pending, self._pending = self._pending, None
        for item in (source, pending):
            if item is not None:
                threading.Thread(target=item.stop, daemon=True).start()
        self._set("idle", "Connection cancelled." if pending is not None else "Band disconnected.")

    # -- loop ---------------------------------------------------------------
    async def run(self) -> None:
        last_status = 0.0
        last_client = time.monotonic()
        while True:
            await asyncio.sleep(TICK_SECONDS)
            now = time.monotonic()
            if self.clients:
                last_client = now
            elif self.state in ("connecting", "streaming") and now - last_client > IDLE_DISCONNECT_SECONDS:
                log.info("no app window for %.0f s; disconnecting the band", IDLE_DISCONNECT_SECONDS)
                self.disconnect()
                self.detail = "Disconnected because the app window was closed."
            messages = []
            source = self.source
            if source is not None:
                failure = source.failure()
                if failure:
                    self.source = None
                    threading.Thread(target=source.stop, daemon=True).start()
                    self._set("error", f"{failure} Press Connect to try again.")
                else:
                    rows, scores = source.drain()
                    if scores:
                        self.processor.update_scores(scores)
                    if rows:
                        messages.extend(self.processor.ingest(rows))
            now = time.monotonic()
            if self._status_dirty or now - last_status > 5:
                self._status_dirty = False
                last_status = now
                messages.append(self.status())
            if messages and self.clients:
                await self._broadcast(messages)

    async def _broadcast(self, messages) -> None:
        payload = json.dumps(messages, separators=(",", ":"))
        dead = []
        for client in list(self.clients):
            try:
                await client.send_text(payload)
            except Exception:
                dead.append(client)
        for client in dead:
            self.clients.discard(client)


hub = Hub()
app = FastAPI()
server: Optional[uvicorn.Server] = None
# run.ps1 sets this so it can stop the server gracefully: Windows has no SIGTERM
# to send another process, only a hard kill that skips releasing the band.
SHUTDOWN_TOKEN = os.environ.get("BOOTH_SHUTDOWN_TOKEN", "")


def request_shutdown() -> None:
    """uvicorn's graceful shutdown, which stops the band (see shutdown())."""
    if server is not None:
        server.should_exit = True
    else:
        os.kill(os.getpid(), signal.SIGTERM)


def _pid_alive(pid: int) -> bool:
    if not settings.IS_WINDOWS:
        return os.getppid() == pid  # orphaned children are re-parented on POSIX
    # Windows never re-parents, so ask whether the launcher process still runs.
    import ctypes

    kernel32 = ctypes.windll.kernel32
    handle = kernel32.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
    if not handle:
        return False
    try:
        return kernel32.WaitForSingleObject(handle, 0) == 0x102  # WAIT_TIMEOUT: still running
    finally:
        kernel32.CloseHandle(handle)


def _watch_parent(parent: int) -> None:
    """run.sh / run.ps1 pass their PID. If the launcher dies (even kill -9),
    shut down too, so the server never lingers in the background holding the band."""
    while True:
        time.sleep(1.0)
        if not _pid_alive(parent):
            log.info("the launcher has gone; shutting down")
            request_shutdown()
            return


@app.on_event("startup")
async def startup() -> None:
    asyncio.create_task(hub.run())
    # Closing the terminal sends SIGHUP (on Windows, closing the console window
    # sends SIGBREAK); treat it like Ctrl+C so the band is released.
    for name in ("SIGHUP", "SIGBREAK"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), lambda *_: request_shutdown())
    parent = os.environ.get("BOOTH_PARENT_PID", "")
    if parent.isdigit():
        threading.Thread(target=_watch_parent, args=(int(parent),), daemon=True, name="parent-watch").start()
    if settings.AUTOCONNECT:
        hub.connect()


@app.on_event("shutdown")
async def shutdown() -> None:
    log.info("shutting down; releasing the band")
    for source in (hub.source, hub._pending):
        if source is not None:
            source.stop()


@app.websocket("/ws")
async def websocket(ws: WebSocket) -> None:
    await ws.accept()
    hub.clients.add(ws)
    await ws.send_text(json.dumps([hub.status()]))
    try:
        while True:
            message = json.loads(await ws.receive_text())
            kind = message.get("t")
            if kind == "connect":
                hub.connect()
            elif kind == "disconnect":
                hub.disconnect()
            elif kind == "sim" and hub.source is not None:
                hub.source.control(str(message.get("key")), bool(message.get("on")))
    except (WebSocketDisconnect, ValueError):
        pass
    finally:
        hub.clients.discard(ws)


@app.get("/api/config")
def get_config() -> Dict[str, Any]:
    return settings.public(settings.load())


@app.post("/api/config")
def post_config(body: Dict[str, Any] = Body(...)) -> Dict[str, Any]:
    updates = {}
    if isinstance(body.get("deviceId"), str):
        updates["deviceId"] = body["deviceId"].strip()
    if isinstance(body.get("productKey"), str) and body["productKey"].strip():
        updates["productKey"] = body["productKey"].strip()
    if body.get("mains") in (50, 60):
        updates["mains"] = body["mains"]
    config = settings.save(updates)
    hub._status_dirty = True
    return settings.public(config)


@app.post("/api/shutdown")
def post_shutdown(x_booth_token: str = Header("")) -> Dict[str, Any]:
    # Only the launcher knows the token, so no web page can stop the booth.
    if not SHUTDOWN_TOKEN or not hmac.compare_digest(x_booth_token, SHUTDOWN_TOKEN):
        raise HTTPException(status_code=404)
    log.info("shutdown requested by the launcher")
    request_shutdown()
    return {"ok": True}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(settings.WEB_DIR / "index.html", headers={"Cache-Control": "no-store"})


class FreshStaticFiles(StaticFiles):
    """Make the browser revalidate CSS/JS on every load, so an edited file is never stale."""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


app.mount("/", FreshStaticFiles(directory=str(settings.WEB_DIR)), name="web")


if __name__ == "__main__":
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=settings.PORT, log_level="warning"))
    server.run()
