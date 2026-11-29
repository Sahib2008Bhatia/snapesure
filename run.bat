@echo off
rem First run: installs everything and creates the "Snapesure" shortcuts. Later runs: starts the app.
cd /d "%~dp0"
if exist .venv\Scripts\python.exe goto :run

echo Setting up Snapesure (first run only)...
set "PYCMD="
py -3.12 -c "" >nul 2>&1 && set "PYCMD=py -3.12"
if not defined PYCMD py -3 -c "" >nul 2>&1 && set "PYCMD=py -3"
if not defined PYCMD python -c "" >nul 2>&1 && set "PYCMD=python"
if not defined PYCMD (
  echo Python 3.10+ is needed. Install it from https://www.python.org/downloads/ and run this again.
  goto :err
)
%PYCMD% -m venv .venv || goto :err
.venv\Scripts\python -m pip install --upgrade pip

rem NVIDIA GPU -> CUDA build of PyTorch (fast, ~2.5 GB). Otherwise the CPU build (~200 MB).
rem Older cards (GTX 10-series and earlier, compute capability below 7) need the CUDA 12.6 build.
set "CUDA=cu128"
set "CCMAJOR="
for /f "tokens=1 delims=." %%a in ('nvidia-smi --query-gpu^=compute_cap --format^=csv^,noheader 2^>nul') do if not defined CCMAJOR set "CCMAJOR=%%a"
if defined CCMAJOR if %CCMAJOR% LSS 7 set "CUDA=cu126"
nvidia-smi >nul 2>&1
if %errorlevel%==0 (
  echo NVIDIA GPU found: installing PyTorch with CUDA ^(%CUDA%^)...
  .venv\Scripts\python -m pip install torch torchvision --index-url https://download.pytorch.org/whl/%CUDA% || goto :err
) else (
  echo No NVIDIA GPU: installing the CPU version of PyTorch. Detection will be slower, about a minute per photo.
  .venv\Scripts\python -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu || goto :err
)
.venv\Scripts\python -m pip install -r requirements.txt || goto :err
powershell -NoProfile -ExecutionPolicy Bypass -File make_shortcuts.ps1
echo.
echo Done. Copy the "Snapesure" shortcut in this folder to your desktop to start it with one click.
echo.

:run
.venv\Scripts\python app.py
pause
exit /b
:err
echo Setup failed.
pause
