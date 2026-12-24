@echo off
REM ============================================================
REM  DuctFlow - Start the program
REM  Double-click this to open DuctFlow in your web browser.
REM  Keep the black window open while you use it.
REM  Close the black window (or press Ctrl+C) to stop.
REM ============================================================
setlocal
title DuctFlow - running (close this window to stop)
cd /d "%~dp0"

REM ---- make sure setup was run first ----
if not exist node_modules goto needsSetup
where node >nul 2>nul
if errorlevel 1 goto needsSetup

echo.
echo  =============================================
echo    DuctFlow is starting...
echo.
echo    Your web browser should open in a moment.
echo    If it does not, open this address yourself:
echo.
echo        http://localhost:5173
echo.
echo    KEEP THIS BLACK WINDOW OPEN while you work.
echo    Close it when you are done.
echo  =============================================
echo.

REM ---- give the dev server a moment, then open the browser ----
REM (a delayed separate helper, so the quotes don't collide)
start "" /min cmd /c "timeout /t 4 >nul & start http://localhost:5173"

REM ---- run the app (this stays in the foreground) ----
call npx --no-install vite --port 5173

echo.
echo  DuctFlow has stopped. You can close this window.
pause
exit /b 0

:needsSetup
echo.
echo  ---------------------------------------------------------
echo   DuctFlow is not set up yet.
echo   Please double-click "DuctFlow - Setup.bat" FIRST,
echo   wait for it to finish, then double-click this again.
echo  ---------------------------------------------------------
echo.
pause
exit /b 1
