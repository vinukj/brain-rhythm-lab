"""Read the FRENZ band's battery level before the toolkit takes the band.

The band takes one Bluetooth connection at a time, and frenztoolkit offers no
battery call once it holds it.  The FRENZ native worker therefore calls
``read_battery_level`` first: a short connect, one read of the standard
Battery Level characteristic (service 180F, characteristic 2A19), and a
disconnect.  The toolkit then connects as usual.

On a FRENZN12 this read and the toolkit's own BLE_CMD_GET_BATTERY_LEVEL (0x02)
gave the same value (tools/frenz_battery_testbed.py).

The read is best effort: any failure returns None so connecting never depends
on it.  It runs ``asyncio.run`` and must be called from the worker's main
thread, before the toolkit starts its own event loop.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Optional

logger = logging.getLogger(__name__)

BATTERY_LEVEL_UUID = "00002a19-0000-1000-8000-00805f9b34fb"
SCAN_TIMEOUT_SECONDS = 8.0
CONNECT_TIMEOUT_SECONDS = 10.0
# Hard cap on the whole read, so a stuck scan or connect never delays the
# toolkit's own connection by more than this.
TOTAL_TIMEOUT_SECONDS = 20.0


def parse_level(data: bytes) -> Optional[int]:
    """Battery percentage from a Battery Level value, or None if not 0–100."""
    if not data:
        return None
    level = data[0]
    return level if 0 <= level <= 100 else None


async def _read(device_name: str) -> Optional[int]:
    from bleak import BleakClient, BleakScanner

    wanted = device_name.strip().lower()
    device = await BleakScanner.find_device_by_filter(
        lambda d, _ad: bool(d.name) and d.name.strip().lower() == wanted,
        timeout=SCAN_TIMEOUT_SECONDS,
    )
    if device is None:
        logger.info("Battery read skipped: %s was not found", device_name)
        return None
    async with BleakClient(device, timeout=CONNECT_TIMEOUT_SECONDS) as client:
        if client.services.get_characteristic(BATTERY_LEVEL_UUID) is None:
            logger.info("Battery read skipped: %s has no Battery Level characteristic", device_name)
            return None
        return parse_level(bytes(await client.read_gatt_char(BATTERY_LEVEL_UUID)))


def read_battery_level(device_name: str) -> Optional[int]:
    """The band's battery percentage, or None if it could not be read."""
    if not device_name or not device_name.strip():
        return None
    try:
        return asyncio.run(asyncio.wait_for(_read(device_name), TOTAL_TIMEOUT_SECONDS))
    except Exception as exc:  # best effort: never block the toolkit connection
        logger.info("Battery read failed for %s: %s: %s", device_name, type(exc).__name__, exc)
        return None
