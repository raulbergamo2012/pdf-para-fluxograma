@echo off
chcp 65001 >nul
title Fluxograma IA
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js nao foi encontrado neste computador.
  echo  Vou abrir a pagina de download. Instale a versao LTS e depois
  echo  clique de novo em INICIAR.bat
  start https://nodejs.org/pt
  pause
  exit /b
)
rem Atualizacao geral: encerra servidores Node antigos do app (de QUALQUER copia da pasta) nas portas 3210-3229,
rem para que nenhuma janela esquecida continue mostrando uma versao anterior.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -ge 3210 -and $_.LocalPort -le 3229 } | ForEach-Object { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Write-Host ('  Servidor antigo encerrado (porta ' + $_.LocalPort + ', processo ' + $p.Id + ').') } }"
echo.
echo  Pasta deste app: %~dp0
node server.js
pause
