@echo off
cd /d "%~dp0"
start "ScreenGuard Server" /min cmd /c npm.cmd --workspace @screenguard/server-app run electron
exit /b 0
