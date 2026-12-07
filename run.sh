#!/usr/bin/env bash
# Start the Brain Rhythm Lab booth.
#   ./run.sh            real FRENZ band
#   ./run.sh --sim      simulated band (keyboard-driven), no hardware needed
#   ./run.sh --no-browser   start the server only
#   ./run.sh --fullscreen   open the app in true full screen (no menu bar or Dock)
set -euo pipefail
cd "$(dirname "$0")"

OPEN_BROWSER=1
FULLSCREEN=0
for arg in "$@"; do
  case "$arg" in
    --sim) export BOOTH_SIMULATE=1 ;;
    --no-browser) OPEN_BROWSER=0 ;;
    --fullscreen) FULLSCREEN=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

# frenztoolkit 0.3.2 needs CPython 3.9. Prefer this project's venv, then
# prepsense's (which already has the toolkit), then whatever python3 is.
PY="${BOOTH_PYTHON:-}"
if [ -z "$PY" ]; then
  for candidate in .venv/bin/python ../prepsense/python-backend/.venv/bin/python; do
    if [ -x "$candidate" ]; then PY="$candidate"; break; fi
  done
fi
PY="${PY:-python3}"

PORT="${BOOTH_PORT:-8777}"
export BOOTH_PORT="$PORT"
URL="http://127.0.0.1:$PORT"
echo "Python: $PY"
echo "Booth:  $URL ${BOOTH_SIMULATE:+(simulated band)}"

# The server watches this PID and shuts down (releasing the band) if this script dies, even by kill -9.
export BOOTH_PARENT_PID=$$
"$PY" server/app.py &
SERVER=$!
# Every way out releases the band: the server's shutdown tells the worker to
# disconnect, and any worker still running afterwards is ended (ending the
# process makes macOS drop the Bluetooth link). HUP is the terminal closing.
CLEANED=0
cleanup() {
  [ "$CLEANED" = 1 ] && return
  CLEANED=1
  echo "Stopping: disconnecting the band…"
  kill "$SERVER" 2>/dev/null || true
  wait "$SERVER" 2>/dev/null || true
  pkill -f "$(pwd -P)/server/frenz_worker.py" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

for _ in $(seq 1 50); do
  curl -fs "$URL/api/config" >/dev/null 2>&1 && break
  sleep 0.2
done

if [ "$OPEN_BROWSER" = 1 ]; then
  if [ -d "/Applications/Google Chrome.app" ]; then
    # App mode (no tabs or address bar) in its own Chrome profile. A separate
    # profile is a separate Chrome instance, so the window flags below apply
    # even when your everyday Chrome is already open.
    PROFILE="${BOOTH_DATA_DIR:-$PWD/data}/chrome-profile"
    mkdir -p "$PROFILE"
    WINDOW=(--start-maximized)
    if [ "$FULLSCREEN" = 1 ]; then
      WINDOW=(--start-fullscreen)
    else
      # Fill the main screen's usable area (below the menu bar, beside the Dock).
      # --start-maximized alone is unreliable on macOS, so pass the size too.
      AREA=$(osascript -l JavaScript -e 'ObjC.import("AppKit"); const s=$.NSScreen.mainScreen, f=s.visibleFrame, h=s.frame.size.height; [f.origin.x, h - f.origin.y - f.size.height, f.size.width, f.size.height].map(Math.round).join(",")' 2>/dev/null || true)
      if [[ "$AREA" =~ ^-?[0-9]+,-?[0-9]+,[0-9]+,[0-9]+$ ]]; then
        IFS=, read -r WX WY WW WH <<< "$AREA"
        WINDOW+=(--window-position="$WX,$WY" --window-size="$WW,$WH")
      fi
    fi
    open -na "Google Chrome" --args --user-data-dir="$PROFILE" --no-first-run --no-default-browser-check \
      --app="$URL" --autoplay-policy=no-user-gesture-required "${WINDOW[@]}"
  else
    open "$URL"
  fi
fi
echo "Press Connect in the app header to start the band. Ctrl+C here, or quitting the app window (Cmd+Q), stops everything."

# Quitting the booth's own Chrome instance (Cmd+Q) shuts the whole booth down.
# Closing just the window may leave Chrome running on macOS; the server then
# releases the band by itself after 20 s without an app window.
booth_chrome() { [ -n "${PROFILE:-}" ] && pgrep -f -- "--user-data-dir=$PROFILE" >/dev/null 2>&1; }
SEEN_CHROME=0
while kill -0 "$SERVER" 2>/dev/null; do
  if booth_chrome; then
    SEEN_CHROME=1
  elif [ "$SEEN_CHROME" = 1 ]; then
    echo "App window quit."
    break
  fi
  sleep 1
done
