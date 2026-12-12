@echo off
setlocal
set SCRIPT_DIR=%~dp0
set TASK_NAME=ExiumMUPS_ERP_2Hr_Sync
set CMD=python -u "%SCRIPT_DIR%scripts\sync_erp.py" ^&^& python -u "%SCRIPT_DIR%scripts\build_pages.py" ^&^& git -C "%SCRIPT_DIR%" add docs data ^&^& git -C "%SCRIPT_DIR%" commit -m "chore: 2h ERP sales auto-sync" ^&^& git -C "%SCRIPT_DIR%" push

echo Creating Windows Scheduled Task (%TASK_NAME%) running every 2 hours...
schtasks /Create /F /TN "%TASK_NAME%" /SC HOURLY /MO 2 /TR "cmd /c %CMD%"
if %ERRORLEVEL%==0 (
  echo Success! ERP data and GitHub Pages will auto-sync every 2 hours while this PC is on.
) else (
  echo Failed to create task. Try running as Administrator.
)
pause
