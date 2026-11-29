#!/usr/bin/env bash
# Snapesure for macOS / Linux. First run installs everything (a few minutes), later runs just start it.
#   chmod +x run.sh && ./run.sh
set -e
cd "$(dirname "$0")"

if [ ! -x .venv/bin/python ]; then
  echo "Setting up Snapesure (first run only)..."
  PY=""
  for c in python3.12 python3.11 python3.10 python3; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'; then PY="$c"; break; fi
  done
  if [ -z "$PY" ]; then echo "Python 3.10+ is needed: https://www.python.org/downloads/"; exit 1; fi
  "$PY" -m venv .venv
  .venv/bin/python -m pip install --upgrade pip
  if [ "$(uname)" = "Darwin" ]; then
    echo "macOS: installing PyTorch (runs on the CPU)..."
    .venv/bin/python -m pip install torch torchvision
  elif command -v nvidia-smi >/dev/null 2>&1; then
    echo "NVIDIA GPU found: installing PyTorch with CUDA..."
    .venv/bin/python -m pip install torch torchvision
  else
    echo "No NVIDIA GPU: installing the CPU version of PyTorch (about a minute per photo)."
    .venv/bin/python -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
  fi
  .venv/bin/python -m pip install -r requirements.txt
fi

echo "Starting Snapesure at http://127.0.0.1:8765  (Ctrl+C to stop)"
.venv/bin/python app.py
