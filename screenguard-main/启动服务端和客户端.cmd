@echo off
cd /d "%~dp0"
start "ScreenGuard Server" /min cmd /c npm.cmd --workspace @screenguard/server-app run electron
start "ScreenGuard Client" /min cmd /c npm.cmd --workspace @screenguard/client-app run start
exit /b 0
