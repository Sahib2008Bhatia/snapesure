"""One-click launcher (no console window).

    launch.pyw          start the server in the background if needed, then open Chrome
    launch.pyw --stop   stop the background server (frees the GPU)
"""
import ctypes
import os
import subprocess
import sys
import time
import urllib.request
import webbrowser

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("PORT", 8765))
URL = f"http://127.0.0.1:{PORT}"
PYW = os.path.join(HERE, ".venv", "Scripts", "pythonw.exe")
PID = os.path.join(HERE, "server.pid" if PORT == 8765 else f"server-{PORT}.pid")
LOG = os.path.join(HERE, "server.log")


def msg(text, icon=0x40):
    if os.environ.get("MEASURE_QUIET"):  # for scripted tests
        print(text)
        return
    ctypes.windll.user32.MessageBoxW(None, text, "Snapesure", icon)


def alive():
    try:
        urllib.request.urlopen(URL + "/api/status", timeout=1).read()
        return True
    except Exception:
        return False


def open_browser():
    for p in (r"%ProgramFiles%\Google\Chrome\Application\chrome.exe",
              r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
              r"%LocalAppData%\Google\Chrome\Application\chrome.exe"):
        p = os.path.expandvars(p)
        if os.path.exists(p):
            subprocess.Popen([p, URL])
            return
    webbrowser.open(URL)  # no Chrome: default browser


def listening_pid():
    """PID of whatever is listening on our port (robust even if server.pid is stale)."""
    try:
        out = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True,
                             creationflags=subprocess.CREATE_NO_WINDOW).stdout
    except OSError:
        return None
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[3] == "LISTENING" and parts[1].endswith(f":{PORT}"):
            return int(parts[4])
    return None


def stop():
    pid = listening_pid()
    if pid is None:
        try:
            pid = int(open(PID).read().strip())
        except (OSError, ValueError):
            msg("Snapesure isn't running.")
            return
    subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True,
                   creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        os.remove(PID)
    except OSError:
        pass
    msg("Snapesure stopped. The GPU memory is free again.")


def start():
    if not alive():
        if not os.path.exists(PYW):
            msg("Snapesure isn't set up yet.\n\nRun run.bat once (it installs everything), then use this shortcut.", 0x30)
            return
        log = open(LOG, "w")
        flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
        subprocess.Popen([PYW, os.path.join(HERE, "app.py"), "--no-browser", "--idle-exit"], cwd=HERE,
                         stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, creationflags=flags)
        for _ in range(240):  # up to 2 minutes (first start loads the AI model)
            if alive():
                break
            time.sleep(0.5)
        else:
            msg(f"The Snapesure server didn't start.\n\nDetails are in:\n{LOG}", 0x10)
            return
    open_browser()


if __name__ == "__main__":
    stop() if "--stop" in sys.argv else start()
