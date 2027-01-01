@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required: https://nodejs.org
  pause
  exit /b
)
powershell -NoProfile -WindowStyle Hidden -Command "Start-Process node -ArgumentList 'server.mjs','--open' -WindowStyle Hidden"
