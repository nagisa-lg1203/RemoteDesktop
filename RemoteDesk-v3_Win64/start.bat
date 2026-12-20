@echo off
cd /d "%~dp0"
title RemoteDesk

if not exist config.json (
  echo [ERROR] config.json not found. Run setup.bat first.
  pause
  exit /b 1
)

start "RemoteDesk Server" cmd /k py server.py --plain
timeout /t 2 /nobreak >nul
start "RemoteDesk Agent" cmd /k py agent.py

echo Started. To stop, press Ctrl+C in each window.
timeout /t 3 /nobreak >nul
