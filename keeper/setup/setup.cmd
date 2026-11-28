@echo off
rem Агентоград: what the installer runs once it has unpacked itself. It finds a Node.js to go on
rem with (the one that came inside the installer, or the one of this computer), makes sure that
rem Node.js runs the program as it is written (TypeScript: Node.js 22.18 or newer does), and hands
rem over to setup.ts beside it.
chcp 65001 >nul
title Агентоград
setlocal
set "HERE=%~dp0"
set "NODE="
if exist "%HERE%node.exe" set "NODE=%HERE%node.exe"
if defined NODE goto run
for /f "delims=" %%N in ('where node 2^>nul') do if not defined NODE set "NODE=%%N"
if not defined NODE goto nonode

:run
"%NODE%" -e "var v=process.versions.node.split('.').map(Number);process.exit(v[0]>22||(v[0]===22&&v[1]>=18)?0:1)"
if errorlevel 1 goto oldnode
"%NODE%" "%HERE%setup.ts"
if errorlevel 1 goto failed
exit /b 0

:nonode
echo.
echo На этом компьютере не найден Node.js, а Агентограду он нужен (версии 22.18 или новее).
echo Установите его с https://nodejs.org и запустите установку Агентограда ещё раз.
echo.
pause
exit /b 1

:oldnode
echo.
echo Агентограду нужен Node.js версии 22.18 или новее, а на этом компьютере стоит версия:
"%NODE%" -p "process.versions.node"
echo Обновите его с https://nodejs.org и запустите установку Агентограда ещё раз.
echo.
pause
exit /b 1

:failed
echo.
echo Установка не доведена до конца: что помешало, написано выше.
echo.
pause
exit /b 1
