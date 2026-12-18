@echo off
chcp 65001 >nul
title Fanqie Batch Import
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js not found. Please install Node.js 18+ from https://nodejs.org/
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\playwright-core" (
  echo.
  echo First run: installing dependencies ^(playwright-core^), please wait...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo [ERROR] Dependency installation failed. Check your network and try again.
    echo.
    pause
    exit /b 1
  )
)

node server.js
if errorlevel 1 (
  echo.
  echo Program exited with an error. See the messages above.
  pause
)
