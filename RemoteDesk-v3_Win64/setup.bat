@echo off
setlocal
cd /d "%~dp0"
title RemoteDesk Setup

echo ========================================
echo  RemoteDesk Setup
echo ========================================
echo.

rem --- 1. Check Python ---
where py >nul 2>nul
if not errorlevel 1 goto python_ok
echo [ERROR] Python launcher "py" was not found.
echo Install Python from https://www.python.org/downloads/
echo and check "Add python.exe to PATH" during setup.
pause
exit /b 1
:python_ok
py --version
echo.

rem --- 2. Install dependencies ---
echo Installing dependencies...
py -m pip install --upgrade pip
py -m pip install -r requirements.txt
if not errorlevel 1 goto pip_ok
echo [ERROR] pip install failed. Check the messages above.
pause
exit /b 1
:pip_ok
echo.

rem --- 3. Create config.json (only if missing) ---
if not exist config.json goto make_config
echo config.json already exists. Skipping config creation.
echo Delete config.json first if you want to redo it.
goto config_done

:make_config
if exist config.example.json goto example_ok
echo [ERROR] config.example.json not found in this folder.
pause
exit /b 1
:example_ok
set /p PCNAME=Enter a PC name [a-z, 0-9, hyphen, 3-24 chars]:
powershell -NoProfile -ExecutionPolicy Bypass -Command "$name = $env:PCNAME; if ($name -notmatch '^[a-z0-9-]{3,24}$') { Write-Host '[ERROR] Invalid PC name.'; exit 1 }; $bytes = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); $secret = [Convert]::ToBase64String($bytes); $cfg = Get-Content config.example.json -Raw | ConvertFrom-Json; $cfg.pc_name = $name; $cfg.host_secret = $secret; $json = $cfg | ConvertTo-Json; [System.IO.File]::WriteAllText((Join-Path (Get-Location) 'config.json'), $json, (New-Object System.Text.UTF8Encoding($false))); Write-Host ('config.json created for PC name: ' + $name)"
if not errorlevel 1 goto config_done
echo [ERROR] Failed to create config.json.
pause
exit /b 1
:config_done
echo.

rem --- 4. Set passwords ---
echo Set two passwords [connection / control, 12+ chars, different].
py server.py --set-passwords
if not errorlevel 1 goto passwords_ok
echo [ERROR] Password setup failed.
pause
exit /b 1
:passwords_ok
echo.
echo ========================================
echo  Setup complete.
echo  Run start.bat to launch RemoteDesk.
echo ========================================
pause
