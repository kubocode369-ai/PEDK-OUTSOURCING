@echo off
title Monitor Vizo
cd /d "%~dp0"
where node >nul 2>nul || (echo Falta Node.js: instalelo desde https://nodejs.org y vuelva a abrir esto. & pause & exit /b)
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:8290"
node servidor.mjs
pause
