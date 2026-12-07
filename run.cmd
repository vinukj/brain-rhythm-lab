@echo off
rem Start the Brain Rhythm Lab booth on Windows. Options are the same as run.sh:
rem   run.cmd  [--sim]  [--no-browser]  [--fullscreen]
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1" %*
exit /b %ERRORLEVEL%
