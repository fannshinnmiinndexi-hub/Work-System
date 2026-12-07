@echo off
rem `claude` and `claudee` in a Work terminal (Work puts this folder first on its terminals' PATH):
rem the real one, plus Work's pop-up hooks (--settings %WORK_CLAUDE_ALERTS%, written by Work), so a
rem reply or an approval pops up as it does for Claude Code started from Work. Subcommands and
rem -p runs go through unchanged. Everywhere else, the command is the user's own.
setlocal
set "SELF=%~dp0"
set "NAME=%~n0"
set "REAL="
for /f "delims=" %%i in ('"%SystemRoot%\System32\where.exe" $PATH:%NAME% 2^>nul') do if not defined REAL if /i not "%%~dpi"=="%SELF%" set "REAL=%%i"
if not defined REAL (
  echo %NAME% is not installed: no %NAME% on PATH. 1>&2
  exit /b 1
)
set "EXTRA="
if defined WORK_CLAUDE_ALERTS if exist "%WORK_CLAUDE_ALERTS%" set "EXTRA=1"
for %%c in (agents attach auth auto-mode doctor gateway import install logs mcp plugin purge respawn rm setup-token stop ultrareview update -p --print -v --version -h --help) do if /i "%~1"=="%%c" set "EXTRA="
if defined EXTRA (
  "%REAL%" --settings "%WORK_CLAUDE_ALERTS%" %*
) else (
  "%REAL%" %*
)
exit /b %ERRORLEVEL%
