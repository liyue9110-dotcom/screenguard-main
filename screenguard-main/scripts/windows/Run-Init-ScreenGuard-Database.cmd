@echo off
setlocal
cd /d "%~dp0"
echo ScreenGuard database initialization
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Init-ScreenGuard-Database.ps1" -SqlFile "%~dp0init.sql"
echo.
echo If you see OK above, close this window and restart ScreenGuard Server.
pause
