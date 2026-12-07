"""Band credentials and server options.

Precedence: environment variables, then data/config.json, then (first run
only) the prepsense app's saved config so an already-paired band just works.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, Dict

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "web"
DATA_DIR = Path(os.environ.get("BOOTH_DATA_DIR", ROOT / "data"))
CONFIG_PATH = DATA_DIR / "config.json"
IS_WINDOWS = sys.platform == "win32"


def _app_data_dir() -> Path:
    """Where Electron apps such as prepsense keep their userData folder."""
    if IS_WINDOWS:
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    return Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")


PREPSENSE_CONFIG = _app_data_dir() / "prepsense" / "config.json"

PORT = int(os.environ.get("BOOTH_PORT", "8777"))
SIMULATE = os.environ.get("BOOTH_SIMULATE", "").strip().lower() in ("1", "true", "yes")
AUTOCONNECT = os.environ.get("BOOTH_AUTOCONNECT", "0").strip().lower() in ("1", "true", "yes")

DEFAULTS: Dict[str, Any] = {"deviceId": "", "productKey": "", "mains": 50, "readBattery": True}


def load() -> Dict[str, Any]:
    config = dict(DEFAULTS)
    if CONFIG_PATH.exists():
        try:
            config.update(json.loads(CONFIG_PATH.read_text()))
        except (OSError, ValueError):
            pass
    elif PREPSENSE_CONFIG.exists():
        try:
            imported = json.loads(PREPSENSE_CONFIG.read_text())
            config["deviceId"] = imported.get("deviceId") or ""
            config["productKey"] = imported.get("productKey") or ""
        except (OSError, ValueError):
            pass
    if os.environ.get("FRENZ_DEVICE_ID"):
        config["deviceId"] = os.environ["FRENZ_DEVICE_ID"]
    if os.environ.get("FRENZ_PRODUCT_KEY"):
        config["productKey"] = os.environ["FRENZ_PRODUCT_KEY"]
    if os.environ.get("BOOTH_MAINS_HZ"):
        config["mains"] = int(os.environ["BOOTH_MAINS_HZ"])
    return config


def save(updates: Dict[str, Any]) -> Dict[str, Any]:
    config = load()
    for key in ("deviceId", "productKey", "mains", "readBattery"):
        if key in updates and updates[key] is not None:
            config[key] = updates[key]
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(config, indent=2))
    try:
        os.chmod(CONFIG_PATH, 0o600)  # no effect on Windows, where folder ACLs apply
    except OSError:
        pass
    return config


def public(config: Dict[str, Any]) -> Dict[str, Any]:
    """What the browser may see: never the product key itself."""
    return {
        "deviceId": config.get("deviceId", ""),
        "hasProductKey": bool(config.get("productKey")),
        "mains": config.get("mains", 50),
        "simulate": SIMULATE,
    }
