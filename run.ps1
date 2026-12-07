# Start the Brain Rhythm Lab booth on Windows (the counterpart of run.sh).
#   run.cmd                  real FRENZ band
#   run.cmd --sim            simulated band (keyboard-driven), no hardware needed
#   run.cmd --no-browser     start the server only
#   run.cmd --fullscreen     open the app in true full screen
# run.cmd calls this script with the execution policy bypassed, so it works on
# a fresh Windows install. Written for Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$Root = (Get-Location).Path

$OpenBrowser = $true
$Fullscreen = $false
foreach ($arg in $args) {
  switch -Regex ($arg) {
    '^--?sim$'        { $env:BOOTH_SIMULATE = '1' }
    '^--?no-?browser$' { $OpenBrowser = $false }
    '^--?fullscreen$' { $Fullscreen = $true }
    default { [Console]::Error.WriteLine("Unknown option: $arg"); exit 2 }
  }
}

# frenztoolkit 0.3.2 needs CPython 3.9. Prefer this project's venv, then
# prepsense's, then the py launcher's 3.9, then whatever python is on PATH.
$Py = $env:BOOTH_PYTHON
$PyArgs = @()
if (-not $Py) {
  foreach ($candidate in @('.venv\Scripts\python.exe', '..\prepsense\python-backend\.venv\Scripts\python.exe')) {
    if (Test-Path -LiteralPath $candidate) { $Py = (Resolve-Path -LiteralPath $candidate).Path; break }
  }
}
if (-not $Py -and (Get-Command py -ErrorAction SilentlyContinue)) {
  # Windows PowerShell turns a native command's stderr into errors; relax for the probe.
  $ErrorActionPreference = 'Continue'
  & py -3.9 -c "import sys" 2>&1 | Out-Null
  $ErrorActionPreference = 'Stop'
  if ($LASTEXITCODE -eq 0) { $Py = 'py'; $PyArgs = @('-3.9') }
}
if (-not $Py) { $Py = 'python' }

$Port = if ($env:BOOTH_PORT) { $env:BOOTH_PORT } else { '8777' }
$env:BOOTH_PORT = $Port
$Url = "http://127.0.0.1:$Port"
Write-Host "Python: $Py $PyArgs"
if ($env:BOOTH_SIMULATE) { Write-Host "Booth:  $Url (simulated band)" } else { Write-Host "Booth:  $Url" }

# The server watches this PID and shuts down (releasing the band) if this
# script dies, even when its window is closed or the process is killed.
$env:BOOTH_PARENT_PID = "$PID"
# Lets this script ask the server to stop gracefully (Windows has no SIGTERM).
$Token = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$env:BOOTH_SHUTDOWN_TOKEN = $Token

$AppPy = Join-Path $Root 'server\app.py'
$Worker = Join-Path $Root 'server\frenz_worker.py'
# Same console, so the server's log appears here and Ctrl+C reaches it too.
$Server = Start-Process -FilePath $Py -ArgumentList ($PyArgs + @("`"$AppPy`"")) -NoNewWindow -PassThru
$null = $Server.Handle  # without this, HasExited/WaitForExit are unreliable for -NoNewWindow

# Processes whose command line mentions $Path. A venv's python.exe is a launcher
# that runs the real interpreter as a child with the same command line, so
# matching on the command line finds both.
function Get-ProcessesRunning([string]$Path) {
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($Path, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
}

$BoothProfile = $null
$BrowserExe = $null
try {
  for ($i = 0; $i -lt 50; $i++) {
    if ($Server.HasExited) { break }
    try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 "$Url/api/config" | Out-Null; break } catch { Start-Sleep -Milliseconds 200 }
  }
  if ($Server.HasExited) { throw "The server exited during startup (see the messages above)." }

  if ($OpenBrowser) {
    # Chrome if installed, otherwise Edge (always present on Windows 10/11).
    # Both have an app mode (no tabs or address bar). A separate profile is a
    # separate browser instance, so the window flags apply even when your
    # everyday browser is already open.
    $DataDir = if ($env:BOOTH_DATA_DIR) { $env:BOOTH_DATA_DIR } else { Join-Path $Root 'data' }
    $Browsers = @(
      @{ Exe = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"; Profile = 'chrome-profile' },
      @{ Exe = "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe"; Profile = 'chrome-profile' },
      @{ Exe = "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"; Profile = 'chrome-profile' },
      @{ Exe = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"; Profile = 'edge-profile' },
      @{ Exe = "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"; Profile = 'edge-profile' }
    )
    $Browser = $Browsers | Where-Object { Test-Path -LiteralPath $_.Exe } | Select-Object -First 1
    if ($Browser) {
      $BrowserExe = $Browser.Exe
      $BoothProfile = Join-Path $DataDir $Browser.Profile
      New-Item -ItemType Directory -Force -Path $BoothProfile | Out-Null
      $Window = if ($Fullscreen) { '--start-fullscreen' } else { '--start-maximized' }
      Start-Process -FilePath $BrowserExe -ArgumentList @(
        "--user-data-dir=`"$BoothProfile`"", '--no-first-run', '--no-default-browser-check',
        "--app=$Url", '--autoplay-policy=no-user-gesture-required', $Window)
    } else {
      Start-Process $Url
    }
  }
  Write-Host "Press Connect in the app header to start the band. Ctrl+C here, or closing the app window, stops everything."

  # Closing the booth's own browser window shuts the whole booth down. (If the
  # browser keeps running in the background, the server still releases the
  # band by itself after 20 s without an app window.)
  $ExeName = if ($BrowserExe) { Split-Path -Leaf $BrowserExe } else { $null }
  $SeenBrowser = $false
  while (-not $Server.HasExited) {
    if ($BoothProfile) {
      $running = Get-CimInstance Win32_Process -Filter "Name='$ExeName'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($BoothProfile, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
      if ($running) { $SeenBrowser = $true }
      elseif ($SeenBrowser) { Write-Host "App window closed."; break }
    }
    Start-Sleep -Seconds 1
  }
}
finally {
  # Every way out releases the band: the server's shutdown tells the worker to
  # disconnect, and anything still running afterwards is ended (ending the
  # worker makes Windows drop the Bluetooth link).
  Write-Host "Stopping: disconnecting the band..."
  if (-not $Server.HasExited) {
    try {
      Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Method Post -Headers @{ 'X-Booth-Token' = $Token } "$Url/api/shutdown" | Out-Null
    } catch { }
    if (-not $Server.WaitForExit(15000)) { Stop-Process -Id $Server.Id -Force -ErrorAction SilentlyContinue }
  }
  foreach ($path in @($AppPy, $Worker)) {
    Get-ProcessesRunning $path | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  }
}
