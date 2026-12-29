@echo off
rem Reopen inside a window that never closes by itself, so any message stays readable.
if "%~1"=="run" goto run
cmd /k ""%~f0" run"
exit /b

:run
title Refrain
cd /d "%~dp0"
if not exist "app\main.py" goto notextracted
if not exist "requirements.txt" goto notextracted

if exist ".venv\Scripts\python.exe" goto install
echo First run: setting things up. This can take a few minutes.
call py -3 -m venv .venv
if exist ".venv\Scripts\python.exe" goto install
call python -m venv .venv
if exist ".venv\Scripts\python.exe" goto install
echo.
echo PROBLEM: Python could not set up the app.
echo Install Python from https://www.python.org/downloads/ and run start.bat again.
goto stopped

:install
echo Checking the parts the app needs...
".venv\Scripts\python.exe" -m pip install -q --disable-pip-version-check -r requirements.txt
if errorlevel 1 goto pipfailed
if not exist ".env" copy ".env.example" ".env" >nul
echo Starting...
".venv\Scripts\python.exe" -m app
goto stopped

:pipfailed
echo.
echo PROBLEM: the download of the app's parts failed. The reason is in the lines above.
echo Check your internet connection and run start.bat again.
goto stopped

:notextracted
echo.
echo PROBLEM: start.bat is on its own, without the rest of the app.
echo This happens when it is opened from inside the zip file.
echo.
echo   1. Close this window and close the zip.
echo   2. Right-click refrain.zip and choose "Extract Here" or "Extract All".
echo   3. Open the new "refrain" folder and double-click start.bat there.

:stopped
echo.
echo The app is not running. You can close this window.
