@echo off
cd /d "%~dp0"
start "ScreenGuard Client" /min cmd /c npm.cmd --workspace @screenguard/client-app run start
exit /b 0
