@echo off
rem Gives this PC's running app a temporary https:// address for your phone.
where cloudflared >nul 2>nul
if errorlevel 1 (
  echo This needs Cloudflare's free tunnel program. No account is needed.
  echo Install it with this command, open a new window, then run phone.bat again:
  echo.
  echo   winget install --id Cloudflare.cloudflared
  echo.
  pause
  exit /b 1
)
echo Keep start.bat running. Open the https://....trycloudflare.com address below on your phone.
echo Anyone who has that address can use your app until you close this window.
echo.
cloudflared tunnel --url http://localhost:8000
pause
