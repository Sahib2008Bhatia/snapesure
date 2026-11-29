"""Local measurement app. Run:  .venv\\Scripts\\python app.py   then open http://127.0.0.1:8765"""
import atexit
import os
import sys
import threading
import time
import webbrowser

# Started with pythonw.exe (no console) and no redirect: stdout/stderr are None and the
# web server's logger would crash on start. Send them to server.log instead.
if sys.stdout is None or sys.stderr is None:
    _log = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "server.log"), "a", buffering=1)
    sys.stdout = sys.stdout or _log
    sys.stderr = sys.stderr or _log

import uvicorn
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import detect

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("PORT", 8765))

app = FastAPI()


@app.exception_handler(RequestValidationError)
async def _bad_request(request, exc):
    return JSONResponse({"error": "The request was missing or had invalid values. Please reload the page."}, status_code=400)


@app.exception_handler(Exception)
async def _crash(request, exc):
    return JSONResponse({"error": f"Something went wrong on my side ({type(exc).__name__}). Try again?"}, status_code=500)


LAST_USE = [time.time()]


@app.middleware("http")
async def no_cache(request, call_next):
    LAST_USE[0] = time.time()
    resp = await call_next(request)
    resp.headers["Cache-Control"] = "no-cache"
    return resp


CHOICE = os.path.join(HERE, "models", "choice.txt")


def _saved_model():
    try:
        k = open(CHOICE).read().strip()
        return k if k in detect.MODELS else "fast"
    except OSError:
        return "fast"


@app.on_event("startup")
def _load_model():
    threading.Thread(target=detect.SAM.load, args=(_saved_model(),), daemon=True).start()


@app.get("/api/status")
def status():
    S = detect.SAM
    return {"ready": S.ready.is_set(), "device": S.device, "ai": S.model is not None,
            "error": S.error, "state": S.state, "progress": round(S.progress, 3),
            "model": S.key, "loading_model": None if S.ready.is_set() else _saved_model(),
            "models": {k: {"label": v[2], "downloaded": os.path.exists(os.path.join(HERE, "models", v[1]))}
                       for k, v in detect.MODELS.items()}}


class ModelReq(BaseModel):
    model: str


def _remember(model):
    if model in detect.MODELS:
        with open(CHOICE, "w") as f:
            f.write(model)


@app.post("/api/model")
def set_model(req: ModelReq):
    if req.model not in detect.MODELS:
        return JSONResponse({"error": "Unknown model."}, status_code=400)
    _remember(req.model)
    detect.SAM.switch(req.model)
    return {"ok": True}


def _run(fn, *args):
    try:
        return fn(*args)
    except Exception as e:
        msg = e.args[0] if isinstance(e, (KeyError, ValueError, RuntimeError)) and e.args else f"{type(e).__name__}: {e}"
        return JSONResponse({"error": str(msg)}, status_code=400)


@app.post("/api/analyze")
def analyze(file: UploadFile = File(...), mode: str = Form("auto"), detail: str = Form("normal"),
            enhance: str = Form("auto"), model: str = Form("")):
    _remember(model)
    return _run(detect.analyze, file.file.read(), mode, detail, enhance, model or None)


class RegionReq(BaseModel):
    image_id: str
    box: list[float]
    method: str = "ai"
    detail: str = "normal"
    model: str = ""


class PointReq(BaseModel):
    image_id: str
    x: float
    y: float
    model: str = ""


class CircleReq(BaseModel):
    image_id: str
    cx: float
    cy: float
    r: float


@app.post("/api/region")
def region(req: RegionReq):
    _remember(req.model)
    return _run(detect.detect_box, req.image_id, req.box, req.method, req.detail, req.model or None)


@app.post("/api/point")
def point(req: PointReq):
    _remember(req.model)
    return _run(detect.detect_point, req.image_id, req.x, req.y, req.model or None)


@app.post("/api/circle")
def circle(req: CircleReq):
    return _run(detect.snap_circle, req.image_id, req.cx, req.cy, req.r)


os.makedirs(os.path.join(HERE, "samples"), exist_ok=True)
app.mount("/samples", StaticFiles(directory=os.path.join(HERE, "samples")), name="samples")
if os.path.isdir(os.path.join(HERE, "demo")):  # pre-computed results for the online demo (?demo)
    app.mount("/demo", StaticFiles(directory=os.path.join(HERE, "demo")), name="demo")
app.mount("/", StaticFiles(directory=os.path.join(HERE, "static"), html=True), name="static")

def _idle_watch(minutes):
    """Background server (started from the shortcut): quit after `minutes` unused,
    so it doesn't hold GPU memory forever. The shortcut starts it again on demand."""
    while True:
        time.sleep(60)
        if time.time() - LAST_USE[0] > minutes * 60:
            print(f"Idle for {minutes} min, shutting down.", flush=True)
            os._exit(0)


if __name__ == "__main__":
    pid_file = os.path.join(HERE, "server.pid" if PORT == 8765 else f"server-{PORT}.pid")
    with open(pid_file, "w") as f:
        f.write(str(os.getpid()))
    def _rm_pid():
        try:
            if open(pid_file).read().strip() == str(os.getpid()):
                os.remove(pid_file)
        except OSError:
            pass
    atexit.register(_rm_pid)
    if "--idle-exit" in sys.argv:
        idle = float(os.environ.get("MEASURE_IDLE_MIN", 120))
        threading.Thread(target=_idle_watch, args=(idle,), daemon=True).start()
    if "--no-browser" not in sys.argv:
        threading.Timer(1.5, lambda: webbrowser.open(f"http://127.0.0.1:{PORT}")).start()
    uvicorn.run(app, host="127.0.0.1", port=PORT)
