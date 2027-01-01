@echo off
setlocal
rem Create junctions from this checkout to the lakar-meta repo.
rem Location of meta: argument %1, or env LAKAR_META, or the file %USERPROFILE%\.lakar-meta.
set "ROOT=%~dp0.."
if not "%~1"=="" (set "META=%~1") else if defined LAKAR_META (set "META=%LAKAR_META%") else if exist "%USERPROFILE%\.lakar-meta" (for /f "usebackq delims=" %%a in (`powershell -NoProfile -Command "(Get-Content -LiteralPath '%USERPROFILE%\.lakar-meta' -TotalCount 1).Trim()"`) do set "META=%%a") else (echo The lakar-meta location is required: scripts\link-meta.cmd ^<path^> or set LAKAR_META ^& exit /b 1)
if not exist "%META%\_bmad-output" (echo lakar-meta not found at "%META%" ^& exit /b 1)
if not exist "%ROOT%\.claude" mkdir "%ROOT%\.claude"
for %%P in (_bmad-output _bmad .claude\skills design) do (
  if exist "%ROOT%\%%~P" (echo EXISTS    %%~P) else if exist "%META%\%%~P" (mklink /J "%ROOT%\%%~P" "%META%\%%~P" ^>nul ^&^& echo JUNCTION  %%~P) else (echo SKIPPED   %%~P ^(not in meta^))
)
