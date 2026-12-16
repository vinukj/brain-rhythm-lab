# Brain Rhythm Lab

A conference-stall demo for the FRENZ band. A visitor puts on the band and records a 2-minute resting baseline, ideally with the EEG waves test, which then shows their five brain rhythms. Then they pick one of four short apps. Each app shows their brain rhythms as a multiple of their own baseline (×2 means twice their normal level).

| App | What the visitor does | What it shows |
|---|---|---|
| **EEG waves test** | Opens it and sits still. If the visitor has no baseline yet, the screen first shows only the baseline window (red dot, 2-minute countdown, starting by itself after 3 seconds) and no graphs; the graphs appear once a baseline is saved. If they already have one, it is used straight away (**Measure again** records a new one). | A live viewer: five graphs, one per rhythm (delta, theta, alpha, beta, gamma), plotted continuously from the band. New readings arrive on the right; the graphs fill and then scroll (30 s, 1 min or 2 min shown). Once there is a baseline, each graph gets its average as a dotted line, and beside each graph the current level shows as a large ×value with a small bar (×¼ to ×4). A sixth graph shows signal strength: the band's own quality score (FRENZ `sqc_scores`, 1 (good) or 0 per electrode, updated about every 5 s), drawn as four step lines (LF, RF, OTEL, OTER) in their own colours, staggered slightly so all four stay visible when they agree, with each electrode's current score beside it. Point at a graph to read any moment on all of them. The last 30 minutes are kept (even while other apps are open, reset for each new visitor): drag a graph, scroll, or use the timeline bar to look back, and press **Back to live** to follow again. The 5 min and 30 min views show more at once. The recording becomes the visitor's baseline for the other apps. |
| **Alpha Bloom** | A guided 52 s run: eyes open, eyes closed, twice. Chimes mark each change. | Sand on a Chladni plate settles into a pattern as alpha rises. A hum rises with alpha while the eyes are closed. Results compare eyes closed with eyes open. |
| **Pressure Test: mental maths** | 3 sums solved in the head against a countdown, with a 5 s rest before each. | Theta, alpha and beta against baseline, shaded per question, plus a results table for each question. |
| **Pressure Test: Stroop sprint** | Name the ink colour (keys 1–4 or tap) for 45 s. Each correct answer shortens the time allowed. Wrong or late answers buzz. | Easy warm-up compared with the pressure phase. Leaderboard. |
| **Neuron Hop** | Blink or clench the jaw to make the neuron hop through gaps. Three-action calibration first. | Eye-muscle (EOG) and jaw-muscle (EMG) signals as an instant controller. Leaderboard. |
| **Thread the Needle** | Focus (beta against alpha + theta) or calm (alpha against beta) sets the pen's height. Steer it through gates for 60 s. | Holding a mental state. Leaderboard per mode. |

## Run it

```bash
./run.sh          # real band
./run.sh --sim    # simulated band, no hardware
./run.sh --fullscreen   # true full screen, hiding the menu bar and Dock (combine with --sim if needed)
```

`run.sh` starts the server on http://127.0.0.1:8777 and opens Chrome in app mode, sized to fill the screen below the menu bar. Press Cmd+Ctrl+F to switch to true full screen. The booth window uses its own Chrome profile (`data/chrome-profile`), so it opens at full size even when your everyday Chrome is running, and its leaderboards stay separate from your normal browsing. Then press **Connect** at the top right to start the band. The simulator also waits for Connect. The live graphs draw only while a band is connected.

**Stopping:** press Ctrl+C in the terminal, or quit the app window (Cmd+Q). Either way the band is disconnected first. The band is also released if the terminal window is closed, if `run.sh` or the server is killed (even with `kill -9`), or if no app window has been open for 20 seconds (`BOOTH_IDLE_DISCONNECT` changes this). If the toolkit hangs while disconnecting, the band worker exits after 12 seconds anyway, and macOS then drops the Bluetooth link.

If the band can't be found or drops out, the header shows the reason and a **Try again** button. The server and `run.sh` keep running. Press **Cancel** to stop a connection attempt, and **Disconnect** to release the band. To connect automatically on start, set `BOOTH_AUTOCONNECT=1`.

### On Windows

```bat
run.cmd               :: real band
run.cmd --sim         :: simulated band, no hardware
run.cmd --fullscreen  :: true full screen
run.cmd --no-browser  :: server only
```

`run.cmd` works from Command Prompt, PowerShell (`.\run.cmd --sim`) or a double-click, and needs no change to PowerShell's execution policy (it runs `run.ps1` with the policy bypassed for that one script). It opens the booth in Chrome's app mode if Chrome is installed, otherwise in Edge's, each with its own profile in `data\`. Closing the booth window or pressing Ctrl+C stops everything and releases the band, as on macOS.

One-time setup: install [Python 3.9](https://www.python.org/downloads/release/python-3913/) (64-bit; tick "Add python.exe to PATH" or keep the `py` launcher), then in the project folder:

```bat
py -3.9 -m venv .venv
.venv\Scripts\pip install -r server\requirements.txt
```

`frenztoolkit` 0.3.2 publishes a 64-bit Windows wheel. Bluetooth must be switched on in Windows Settings, and the band should not be paired with Windows itself (the toolkit connects to it directly). Band credentials are imported from prepsense's config at `%APPDATA%\prepsense\config.json` if it exists, otherwise enter them in Settings.

**Python:** `frenztoolkit` 0.3.2 needs CPython 3.9. `run.sh` uses `./.venv` if it exists, otherwise prepsense's venv (`../prepsense/python-backend/.venv`), which already has everything installed. To make a standalone venv:

```bash
python3.9 -m venv .venv && .venv/bin/pip install -r server/requirements.txt
```

**Band credentials:** on first run they are imported from the prepsense app's saved config. You can also set them in Settings (the gear icon), or with the `FRENZ_DEVICE_ID` and `FRENZ_PRODUCT_KEY` environment variables. They are saved to `data/config.json`, readable only by your user account. The product key is never sent to the browser.

**Mains frequency:** 50 Hz by default (India). Change it in Settings, or with `BOOTH_MAINS_HZ=60`, at venues on 60 Hz power.

### Simulator keys (with `--sim`)

Hold **C** for eyes closed, **F** for focus, **R** for relax. Press **B** to blink and **J** to clench. The simulator produces raw EEG at the same scale and 125 Hz rate as the band, so the whole pipeline runs.

## Running the stall

1. Start each visitor on the **EEG waves test**. Its 2-minute recording is their baseline. Or use **New visitor** in the top bar, which takes an optional first name and then records the 2-minute baseline on its own. Either way: eyes open, jaw relaxed, looking at the red dot.
2. Electrode contact is shown beside the baseline recording, and the EEG waves test's Signal strength graph shows the band's own score for each electrode (LF, RF, OTEL, OTER). The forehead pair (LF, RF) matters most.
3. The baseline is kept for that visitor across all apps. Use **Retake baseline** if the band was adjusted.
4. Leaderboards are stored in this browser. Clear them in Settings at the start of each day.

Tips: wipe the electrodes between visitors, and keep phones and chargers away from the band. Alpha Bloom and Neuron Hop are the most reliable demos. Focus and calm in Thread the Needle vary more from person to person.

## How it works

```
FRENZ band ──BLE──► frenz_worker.py (subprocess; owns frenztoolkit; raw EEG every 50 ms)
                       │ socket
                       ▼
                    app.py (FastAPI) ── dsp.py ──WebSocket──► web/ (vanilla JS, canvas)
```

- **`server/dsp.py`** processes the frontal channels (LF, RF) at 125 Hz.
  - Every 250 ms it computes band power for delta, theta, alpha, beta and gamma (Welch, 2 s window). Each channel is first notch-filtered at the mains frequency and its harmonic and band-passed to 1–45 Hz, so slow drift doesn't inflate delta and mains hum stays out of the bands.
  - It flags windows containing artifacts (strong blinks, clenches, lost contact) and rates each electrode's contact.
  - About 20 times a second it reports **blink strength** (0.5–6 Hz frontal envelope) and **clench strength** (20–45 Hz envelope, with the mains frequency notched out). Both are multiples of the person's recent quiet level, so no absolute thresholds are needed.
- **Baseline** (in the browser) is the trimmed mean of the clean 250 ms band-power frames over 2 minutes, taken in the log domain. One stray blink can't drag it.
- **Smoothing** has a 1 s time constant and holds through short artifacts.
- The worker is adapted from prepsense. It runs the toolkit in its own process, in its own session and process group. The toolkit needs the process's main thread for Bluetooth and installs its own signal handlers, so when it fails, only the worker goes down. The server reports the error and starts a fresh worker on the next Connect. `run.sh` cleans up any leftover worker when it exits.

## Tests

```bash
../prepsense/python-backend/.venv/bin/python server/tests/run_tests.py
```

The tests cover alpha rising with eyes closed, band frame rate, blink and clench detection, and off-skin detection. If the recording at `frenz_toolkit_example/recorded_data` is present, they also run the pipeline on that real FRENZ data.
