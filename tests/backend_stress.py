"""Backend stress test: odd files, bad parameters, edge-case geometry. Prints PASS/FAIL per case."""
import io, sys, time, json, threading, traceback
import os
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
SAMPLES = os.path.join(ROOT, "samples")
import numpy as np, cv2
from PIL import Image
import detect

detect.SAM.load("fast")
results = []


def case(name, fn, expect="ok"):
    t = time.time()
    try:
        out = fn()
        status = "ok"
    except Exception as e:
        out, status = f"{type(e).__name__}: {e}", "error"
        if expect == "ok":
            out += "\n" + traceback.format_exc(limit=3)
    passed = (status == expect) or expect == "any"
    results.append((passed, name))
    print(f"{'PASS' if passed else 'FAIL'} [{time.time()-t:5.1f}s] {name}: {str(out)[:300]}")
    return out if status == "ok" else None


def enc(img, fmt=".png"):
    return cv2.imencode(fmt, img)[1].tobytes()


def pil_bytes(im, fmt):
    b = io.BytesIO(); im.save(b, fmt); return b.getvalue()


def summary(r):
    return f"{len(r['shapes'])} shapes, mode={r['mode']}, card={bool(r['card'])}, ruler={bool(r['ruler'])}, {r['width']}x{r['height']}"


top = open(os.path.join(SAMPLES, "topdown.jpg"), "rb").read()
rgb = cv2.imread(os.path.join(SAMPLES, "topdown.jpg"))

# ---------------- inputs that should work
case("normal sample", lambda: summary(detect.analyze(top)))
case("1x1 image (rejected)", lambda: detect.analyze(enc(np.zeros((1, 1, 3), np.uint8))), "error")
case("16x16 image", lambda: summary(detect.analyze(enc(np.full((16, 16, 3), 128, np.uint8)))))
case("all white", lambda: summary(detect.analyze(enc(np.full((600, 800, 3), 255, np.uint8)))))
case("all black", lambda: summary(detect.analyze(enc(np.zeros((600, 800, 3), np.uint8)))))
case("random noise", lambda: summary(detect.analyze(enc(np.random.default_rng(0).integers(0, 255, (600, 800, 3), dtype=np.uint8)))))
case("grayscale png", lambda: summary(detect.analyze(enc(cv2.cvtColor(rgb, cv2.COLOR_BGR2GRAY)))))
case("RGBA png w/ transparency", lambda: summary(detect.analyze(pil_bytes(Image.fromarray(cv2.cvtColor(rgb, cv2.COLOR_BGR2RGBA)), "PNG"))))
case("palette (P mode) gif", lambda: summary(detect.analyze(pil_bytes(Image.fromarray(rgb[..., ::-1]).convert("P"), "GIF"))))
case("CMYK jpeg", lambda: summary(detect.analyze(pil_bytes(Image.fromarray(rgb[..., ::-1]).convert("CMYK"), "JPEG"))))
case("16-bit png", lambda: summary(detect.analyze(enc((rgb.astype(np.uint16) * 257)))))
case("webp", lambda: summary(detect.analyze(pil_bytes(Image.fromarray(rgb[..., ::-1]), "WEBP"))))
case("bmp", lambda: summary(detect.analyze(pil_bytes(Image.fromarray(rgb[..., ::-1]), "BMP"))))
case("tiff", lambda: summary(detect.analyze(pil_bytes(Image.fromarray(rgb[..., ::-1]), "TIFF"))))
# EXIF rotated: image stored sideways with orientation=6 must come back upright (wider than tall)
def exif_rot():
    im = Image.fromarray(np.ascontiguousarray(np.rot90(rgb[..., ::-1], 1)))   # stored rotated
    ex = Image.Exif(); ex[0x0112] = 6
    b = io.BytesIO(); im.save(b, "JPEG", exif=ex.tobytes())
    r = detect.analyze(b.getvalue())
    assert r["width"] > r["height"], "EXIF orientation ignored"
    return summary(r)
case("EXIF orientation 6", exif_rot)
def heic():
    import pillow_heif
    pillow_heif.register_heif_opener()
    return summary(detect.analyze(pil_bytes(Image.fromarray(rgb[..., ::-1]), "HEIF")))
case("iPhone HEIC", heic)
def friendly(data, words):
    try:
        detect.analyze(data)
    except ValueError as e:
        assert words in str(e), str(e)
        return str(e)
    raise AssertionError("no error raised")
case("msg: not an image", lambda: friendly(b"hello", "can't read"))
case("msg: empty", lambda: friendly(b"", "empty"))
case("msg: truncated", lambda: friendly(top[: len(top) // 3], "incomplete"))
case("msg: 1x1 too small", lambda: friendly(enc(np.zeros((1, 1, 3), np.uint8)), "too small"))
case("huge 8000x6000", lambda: summary(detect.analyze(enc(cv2.resize(rgb, (8000, 6000)), ".jpg"))))
case("panorama 4000x300", lambda: summary(detect.analyze(enc(cv2.resize(rgb, (4000, 300))))))
case("tall 300x4000", lambda: summary(detect.analyze(enc(cv2.resize(rgb, (300, 4000))))))
case("drawing forced as photo", lambda: summary(detect.analyze(open(os.path.join(SAMPLES, "drawing.png"), "rb").read(), "photo")))
case("photo forced as drawing", lambda: summary(detect.analyze(top, "drawing")))
case("blank drawing", lambda: summary(detect.analyze(enc(np.full((500, 500, 3), 255, np.uint8)), "drawing")))
case("detail low/high", lambda: [len(detect.analyze(top, "photo", d)["shapes"]) for d in ("low", "high")])
case("enhance on/off", lambda: [detect.analyze(top, "photo", "normal", e)["enhanced"] for e in ("on", "off")])
case("unknown mode/detail strings", lambda: summary(detect.analyze(top, "banana", "ultra", "maybe")))
# JSON must be strict: no NaN / Infinity anywhere
def strict_json():
    for name in ("topdown.jpg", "angled.jpg", "tilted.jpg", "drawing.png"):
        r = detect.analyze(open(os.path.join(SAMPLES, name), "rb").read())
        json.dumps(r, allow_nan=False)
    return "all samples JSON-clean"
case("JSON has no NaN/Inf", strict_json)

# ---------------- inputs that must fail cleanly (error, not crash/hang)
case("empty file", lambda: detect.analyze(b""), "error")
case("text file", lambda: detect.analyze(b"hello, not an image"), "error")
case("truncated jpeg", lambda: detect.analyze(top[: len(top) // 3]), "any")
case("pdf header", lambda: detect.analyze(b"%PDF-1.4\n%...."), "error")

# ---------------- tools on a cached image
r = detect.analyze(top)
key = r["image_id"]
W, H = r["width"], r["height"]
case("box normal", lambda: len(detect.detect_box(key, [1000, 200, 1500, 500])["shapes"]))
case("box reversed corners", lambda: len(detect.detect_box(key, [1500, 500, 1000, 200])["shapes"]))
case("box partly outside image", lambda: len(detect.detect_box(key, [-500, -500, 300, 300])["shapes"]))
case("box fully outside image", lambda: detect.detect_box(key, [W + 10, H + 10, W + 500, H + 500]), "error")
case("box tiny", lambda: detect.detect_box(key, [10, 10, 12, 12]), "error")
case("box whole image", lambda: len(detect.detect_box(key, [0, 0, W, H])["shapes"]))
case("box edges method", lambda: len(detect.detect_box(key, [1000, 200, 1500, 500], "edges")["shapes"]))
case("box edges on blank area", lambda: len(detect.detect_box(key, [20, 1300, 120, 1400], "edges")["shapes"]))
case("box NaN coords", lambda: detect.detect_box(key, [float("nan"), 0, 100, 100]), "error")
case("point on washer", lambda: detect.detect_point(key, 1200, 260)["shapes"][0]["fit"]["kind"])
case("point on background", lambda: len(detect.detect_point(key, 30, 30)["shapes"]), "any")
case("point outside image", lambda: detect.detect_point(key, -100, 99999), "error")
case("point twice (cached embedding)", lambda: [len(detect.detect_point(key, 1680, 360)["shapes"]) for _ in range(2)])
case("circle on washer hole", lambda: detect.snap_circle(key, 1200, 360, 45)["shapes"][0]["fit"]["e"])
case("circle in empty area", lambda: detect.snap_circle(key, 200, 900, 40), "error")
case("circle radius 0", lambda: detect.snap_circle(key, 1200, 360, 0), "error")
case("circle huge radius", lambda: detect.snap_circle(key, 1000, 700, 5000), "any")
case("circle at image corner", lambda: detect.snap_circle(key, 0, 0, 30), "any")
case("expired image id", lambda: detect.detect_box("nope", [0, 0, 100, 100]), "error")

# ---------------- cache eviction: tools on an old image after 5 newer ones
old = key
for _ in range(5):
    detect.analyze(enc(np.full((50, 50, 3), 200, np.uint8)))
case("evicted image id gives clear error", lambda: detect.detect_point(old, 10, 10), "error")

# ---------------- concurrency: 3 analyses + point calls at once
def conc():
    errs = []
    k = detect.analyze(top)["image_id"]
    def a():
        try: detect.analyze(top)
        except Exception as e: errs.append(repr(e))
    def p():
        try: detect.detect_point(k, 1200, 260)
        except Exception as e: errs.append(repr(e))
    ts = [threading.Thread(target=f) for f in (a, a, p, p, a)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert not errs, errs
    return "5 parallel calls OK"
case("concurrent calls", conc)

# ---------------- model switch while analysing
def switch_during():
    th = threading.Thread(target=lambda: detect.analyze(top)); th.start()
    time.sleep(0.5); detect.SAM.switch("quality"); th.join()
    detect.SAM.ready.wait(); detect.SAM.ready.wait()
    time.sleep(1); detect.SAM.ready.wait()
    r2 = detect.analyze(top)
    detect.SAM.load("fast")
    return f"after switch: {len(r2['shapes'])} shapes, model now {detect.SAM.key}"
case("switch model mid-analysis", switch_during)

print(f"\n{sum(p for p, _ in results)}/{len(results)} passed")
for p, n in results:
    if not p: print("  FAILED:", n)
