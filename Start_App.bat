@echo off
cd /d "%~dp0"
echo Starting Exium MUPS Budget and Sales...
start "" http://127.0.0.1:5055
python app.py
pause
