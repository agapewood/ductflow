@echo off
REM ============================================================
REM  DuctFlow - one-time setup
REM  Double-click this ONCE. It installs what the app needs.
REM  You only do this the first time.
REM ============================================================
setlocal
title DuctFlow - Setup
cd /d "%~dp0"

echo.
echo  ============================================
echo    DuctFlow - first-time setup
echo  ============================================
echo.

REM ---- check Node.js is installed ----
where node >nul 2>nul
if errorlevel 1 goto nonode

for /f "tokens=*" %%v in ('node --version') do set NODEVER=%%v
echo  Found Node.js %NODEVER%
echo.

REM ---- check Node is new enough (need 20.6+) ----
for /f "tokens=1 delims=." %%a in ("%NODEVER:~1%") do set MAJOR=%%a
if %MAJOR% LSS 20 goto oldnode

REM ---- install dependencies ----
if exist node_modules (
  echo  Dependencies already installed - skipping.
) else (
  echo  Installing DuctFlow's components - this can take a minute...
  echo  Please wait, this window will tell you when it is done.
  echo.
  call npm install --no-fund --no-audit
  if errorlevel 1 goto installfailed
)

echo.
echo  ============================================
echo    Setup complete.
echo    Now double-click "DuctFlow - Start.bat"
echo    to open the program.
echo  ============================================
echo.
pause
exit /b 0

:nonode
echo.
echo  ---------------------------------------------------------
echo   Node.js is NOT installed on this computer.
echo.
echo   DuctFlow needs a free helper program called Node.js.
echo   Steps:
echo     1. Go to:  https://nodejs.org
echo     2. Download the big green "LTS" button.
echo     3. Run the installer and click Next/Install
echo        until it finishes (just accept the defaults).
echo     4. Restart this setup by double-clicking it again.
echo  ---------------------------------------------------------
echo.
start "" https://nodejs.org
pause
exit /b 1

:oldnode
echo.
echo  ---------------------------------------------------------
echo   Your Node.js is too old (found %NODEVER%, need 20.6+).
echo   Install the current LTS from https://nodejs.org
echo   (run the installer, accept the defaults), then run this
echo   setup again.
echo  ---------------------------------------------------------
echo.
start "" https://nodejs.org
pause
exit /b 1

:installfailed
echo.
echo  ---------------------------------------------------------
echo   Setup could not finish installing.
echo   Common causes: no internet, or a firewall blocking it.
echo   Try double-clicking this setup again once you have a
echo   connection.
echo  ---------------------------------------------------------
echo.
pause
exit /b 1
