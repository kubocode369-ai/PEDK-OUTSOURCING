@echo off
title Monitor Vizo - DEMO
cd /d "%~dp0"
where node >nul 2>nul || (echo Falta Node.js: instalelo desde https://nodejs.org y vuelva a abrir esto. & pause & exit /b)
echo Creando impresoras de ejemplo...
node simular.mjs --demo
set MONITOR_DEMO=1
set MONITOR_DATOS=datos-demo
set MONITOR_PUERTO=8091
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:8091"
node servidor.mjs
pause
