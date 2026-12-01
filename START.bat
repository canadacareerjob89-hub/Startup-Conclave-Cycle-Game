@echo off
title Cycling Power Challenge - keep this window open
cd /d "%~dp0"
echo Starting Cycling Power Challenge...
echo (keep this window open while the game is running; close it to stop)
echo.
CyclingPowerChallenge.exe --serial
echo.
echo The program stopped. Read the messages above, then press any key to close.
pause >nul
