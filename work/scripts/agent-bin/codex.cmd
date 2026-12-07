@echo off
rem `codex` in a Work terminal (Work puts this folder first on its terminals' PATH): Codex without
rem its shared background server, so the tools it starts (Work's browser tools among them) run in
rem this terminal and find its Work window. Everywhere else, `codex` is Codex's own.
setlocal
set "SELF=%~dp0"
set "REAL="
for /f "delims=" %%i in ('"%SystemRoot%\System32\where.exe" $PATH:codex 2^>nul') do if not defined REAL if /i not "%%~dpi"=="%SELF%" set "REAL=%%i"
if not defined REAL (
  echo Codex is not installed: no codex on PATH. 1>&2
  exit /b 1
)
"%REAL%" --no-daemon -c "tui.notifications=true" -c "tui.notification_method=osc9" -c "tui.notification_condition=always" %*
exit /b %ERRORLEVEL%
