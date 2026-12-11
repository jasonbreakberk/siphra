@echo off
setlocal
title Siphra
cd /d "%~dp0"
if exist "%~dp0Siphra.exe" (
    start "Siphra" "%~dp0Siphra.exe" %*
    exit /b 0
)
if exist "%~dp0node\node.exe" (
    start "Siphra Sunucu" "%~dp0node\node.exe" "%~dp0src\server\index.js" --open %*
    exit /b 0
)
where node >nul 2>&1
if %errorlevel%==0 (
    start "Siphra Sunucu" node "%~dp0src\server\index.js" --open %*
    exit /b 0
)
echo [Siphra] Siphra.exe veya Node.js bulunamadi.
echo [Siphra] Siphra.exe or Node.js was not found.
pause
exit /b 1