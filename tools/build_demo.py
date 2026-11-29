"""Pre-compute detection results for the sample photos, for the online demo (GitHub Pages).

The demo website has no Python / AI, so it loads these JSON files instead of calling the
server. Re-run after changing the detector:   .venv\\Scripts\\python tools\\build_demo.py
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import detect  # noqa: E402

SAMPLES = ["topdown.jpg", "angled.jpg", "tilted.jpg", "drawing.png"]
OUT = os.path.join(ROOT, "demo")
os.makedirs(OUT, exist_ok=True)

model = sys.argv[1] if len(sys.argv) > 1 else "best"
detect.SAM.load(model)
for name in SAMPLES:
    with open(os.path.join(ROOT, "samples", name), "rb") as f:
        r = detect.analyze(f.read(), "auto", "normal", "auto", model)
    r.pop("image_id", None)
    r["demo"] = True
    path = os.path.join(OUT, os.path.splitext(name)[0] + ".json")
    with open(path, "w") as f:
        json.dump(r, f, separators=(",", ":"), allow_nan=False)
    print(f"{name}: {len(r['shapes'])} shapes, {r['engine']} -> {os.path.relpath(path, ROOT)} "
          f"({os.path.getsize(path) / 1024:.0f} KB)")
