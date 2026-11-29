"""Shape detection + automatic scale references (credit card, ruler).

All coordinates returned are in *working image* pixels, continuous convention:
pixel (i, j) covers [i, i+1) x [j, j+1).
"""
import base64
import io
import os
import threading
import time
import urllib.request

import uuid
from collections import OrderedDict

import cv2
import numpy as np
from PIL import Image, ImageOps

import fitting

MAX_SIDE = 3000          # larger photos are downscaled to this for everything
SEG_SIDE = 1024          # resolution the AI segmenter works at
DRAW_SIDE = 2400         # resolution the line-drawing detector works at
CARD_MM = (85.60, 53.98) # ISO/IEC 7810 ID-1 (credit card)

HERE = os.path.dirname(os.path.abspath(__file__))
SAM_URL = "https://dl.fbaipublicfiles.com/segment_anything/"
MODELS = {  # key: (registry name, checkpoint file, label)
    "fast": ("vit_b", "sam_vit_b_01ec64.pth", "Fast (ViT-B, 0.4 GB)"),
    "quality": ("vit_l", "sam_vit_l_0b3195.pth", "Quality (ViT-L, 1.2 GB)"),
    "best": ("vit_h", "sam_vit_h_4b8939.pth", "Best (ViT-H, 2.5 GB)"),
}


# --------------------------------------------------------------------------- AI segmenter
class Segmenter:
    """Segment Anything, one model loaded at a time (switchable, downloaded on first use)."""

    def __init__(self):
        self.model = None
        self.key = None
        self.device = "cpu"
        self.error = None
        self.state = "loading"   # loading | downloading | ready | error
        self.progress = 0.0
        self.ready = threading.Event()
        self.lock = threading.Lock()
        self.switch_lock = threading.Lock()
        self.predictor = None

    def load(self, key="fast"):
        self.ready.clear()
        self.error = None
        try:
            import torch
            from segment_anything import sam_model_registry

            arch, fname, _ = MODELS[key]
            path = os.path.join(HERE, "models", fname)
            if not os.path.exists(path):
                self.state, self.progress = "downloading", 0.0
                os.makedirs(os.path.dirname(path), exist_ok=True)

                def hook(blocks, bs, total):
                    if total > 0:
                        self.progress = min(1.0, blocks * bs / total)
                urllib.request.urlretrieve(SAM_URL + fname, path + ".part", hook)
                os.replace(path + ".part", path)
            self.state = "loading"
            self.device = "cuda" if torch.cuda.is_available() else "cpu"
            with self.lock:
                self.model = self.predictor = None
                if self.device == "cuda":
                    torch.cuda.empty_cache()
                m = sam_model_registry[arch](checkpoint=path)
                m.to(self.device).eval()
                self.model, self.key = m, key
            self.state = "ready"
            print(f"SAM {arch} loaded on {self.device}")
        except Exception as e:  # keep the app usable without the AI model
            self.error = f"{type(e).__name__}: {e}"
            self.state = "error"
            print("SAM unavailable:", self.error)
        finally:
            self.ready.set()

    def switch(self, key):
        """Start loading another model in the background (returns immediately)."""
        if key not in MODELS:
            raise ValueError("Unknown model.")
        if key == self.key and self.model is not None and self.ready.is_set():
            return
        # mark busy *now*, so a detection started right after this waits for the new model
        self.ready.clear()
        self.state = "loading"
        threading.Thread(target=self._load_locked, args=(key,), daemon=True).start()

    def _load_locked(self, key):
        with self.switch_lock:
            if key == self.key and self.model is not None:
                self.ready.set()
                return
            for e in CACHE.values():   # cached image embeddings belong to the old model
                e.pop("feat", None)
            self.load(key)

    def ensure(self, key):
        """Make sure `key` is the loaded model before detecting (blocks while loading)."""
        if not key or key not in MODELS:
            self.ready.wait()
            return
        self.ready.wait()
        if self.key == key and self.model is not None:
            return
        self._load_locked(key)
        self.ready.wait()

    def masks(self, rgb, detail):
        self.ready.wait()
        if self.model is None:
            return None
        import torch
        from segment_anything import SamAutomaticMaskGenerator

        h, w = rgb.shape[:2]
        # high = extra pass on 4 zoomed tiles, which finds small parts (chain rollers, bolts)
        pps, layers = {"low": (20, 0), "normal": (32, 0), "high": (32, 1)}.get(detail, (32, 0))
        gen = SamAutomaticMaskGenerator(
            self.model,
            points_per_side=pps,
            points_per_batch=64,
            pred_iou_thresh=0.84,
            stability_score_thresh=0.90,
            box_nms_thresh=0.7,
            crop_n_layers=layers,
            crop_n_points_downscale_factor=1,
            min_mask_region_area=int(h * w * 0.0002),
        )
        with self.lock, torch.inference_mode():
            anns = gen.generate(rgb)
        if self.device == "cuda":
            torch.cuda.empty_cache()
        return [a["segmentation"] for a in anns]

    def prompt(self, rgb, point=None, box=None, cache=None):
        """Segment the one object at a clicked point and/or inside a box.
        `cache` (a dict) keeps the image embedding so repeat clicks are instant."""
        self.ready.wait()
        if self.model is None:
            return None, None
        import torch
        from segment_anything import SamPredictor

        with self.lock, torch.inference_mode():
            if self.predictor is None:
                self.predictor = SamPredictor(self.model)
            p = self.predictor
            if cache is not None and cache.get("feat") is not None and cache.get("feat_model") == self.key:
                p.features, p.original_size, p.input_size = cache["feat"]
                p.is_image_set = True
            else:
                p.set_image(rgb)
                if cache is not None:
                    cache["feat"], cache["feat_model"] = (p.features, p.original_size, p.input_size), self.key
            kw = {}
            if point is not None:
                kw["point_coords"] = np.array([point], np.float32)
                kw["point_labels"] = np.array([1])
            if box is not None:
                kw["box"] = np.array(box, np.float32)
            masks, scores, _ = p.predict(multimask_output=box is None, **kw)
        return masks, scores


SAM = Segmenter()


# --------------------------------------------------------------------------- helpers
try:  # iPhone HEIC/HEIF photos
    from pillow_heif import register_heif_opener
    register_heif_opener()
except ImportError:
    pass


def load_image(data):
    if not data:
        raise ValueError("That file is empty.")
    try:
        im = Image.open(io.BytesIO(data))
        im = ImageOps.exif_transpose(im).convert("RGB")
    except OSError as e:
        if "truncated" in str(e):
            raise ValueError("That image file looks incomplete or damaged. Try exporting it again.")
        raise ValueError("I can't read that file as an image. Use JPG, PNG, WebP, HEIC, BMP, TIFF or GIF.")
    if min(im.size) < 16:
        raise ValueError(f"That image is only {im.size[0]}×{im.size[1]} px, too small to measure anything.")
    w, h = im.size
    s = min(1.0, MAX_SIDE / max(w, h))
    if s < 1:
        im = im.resize((round(w * s), round(h * s)), Image.LANCZOS)
    return np.asarray(im).copy()


def resize_max(img, side):
    h, w = img.shape[:2]
    s = min(1.0, side / max(h, w))
    if s < 1:
        img = cv2.resize(img, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)
    return img, s


def blur_score(rgb):
    """Variance of the Laplacian on a ~1000px copy. Sharp photos are usually > 100."""
    small, _ = resize_max(rgb, 1000)
    return float(cv2.Laplacian(cv2.cvtColor(small, cv2.COLOR_RGB2GRAY), cv2.CV_64F).var())


def enhance_img(rgb):
    """Local contrast + mild sharpening. Used only as detector input; measurements
    still snap to edges of the original image (symmetric sharpening keeps edge positions)."""
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    lab[..., 0] = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(lab[..., 0])
    out = cv2.cvtColor(lab, cv2.COLOR_LAB2RGB).astype(np.float32)
    blur = cv2.GaussianBlur(out, (0, 0), 2.0)
    return np.clip(out * 1.7 - blur * 0.7, 0, 255).astype(np.uint8)


def looks_like_drawing(rgb):
    small, _ = resize_max(rgb, 400)
    gray = cv2.cvtColor(small, cv2.COLOR_RGB2GRAY)
    sat = cv2.cvtColor(small, cv2.COLOR_RGB2HSV)[..., 1]
    extreme = np.mean((gray > 200) | (gray < 80))
    return extreme > 0.9 and sat.mean() < 25


def offset_poly(pts, d):
    """Move every vertex of a closed polygon outward by d (negative = inward)."""
    if len(pts) < 3 or d == 0:
        return pts
    area2 = np.sum(pts[:, 0] * np.roll(pts[:, 1], -1) - np.roll(pts[:, 0], -1) * pts[:, 1])
    sign = 1.0 if area2 > 0 else -1.0

    def unit(v):
        n = np.linalg.norm(v, axis=1, keepdims=True)
        n[n == 0] = 1
        return v / n

    e1 = unit(pts - np.roll(pts, 1, 0))
    e2 = unit(np.roll(pts, -1, 0) - pts)
    n1 = np.stack([e1[:, 1], -e1[:, 0]], 1)
    n2 = np.stack([e2[:, 1], -e2[:, 0]], 1)
    return pts + unit(n1 + n2) * d * sign


def mask_iou_dedupe(masks, thresh=0.9):
    """Drop near-duplicate masks (SAM often returns an object twice)."""
    items = []
    for m in masks:
        ys, xs = np.nonzero(m)
        if len(xs) == 0:
            continue
        items.append((m, int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1, len(xs)))
    items.sort(key=lambda t: t[5])
    kept = []
    for it in items:
        m, x0, y0, x1, y1, a = it
        dup = False
        for k in kept:
            km, kx0, ky0, kx1, ky1, ka = k
            ix0, iy0, ix1, iy1 = max(x0, kx0), max(y0, ky0), min(x1, kx1), min(y1, ky1)
            if ix0 >= ix1 or iy0 >= iy1 or min(a, ka) / max(a, ka) < thresh:
                continue
            inter = np.count_nonzero(m[iy0:iy1, ix0:ix1] & km[iy0:iy1, ix0:ix1])
            if inter / (a + ka - inter) > thresh:
                dup = True
                break
        if not dup:
            kept.append(it)
    return kept


# --------------------------------------------------------------------------- region sources
def photo_regions_ai(small, detail):
    masks = SAM.masks(small, detail)
    if masks is None:
        return None
    H, W = small.shape[:2]
    total = H * W
    perim = 2 * (H + W)
    good = []
    for m in masks:
        a = int(m.sum())
        if a < total * 0.0003 or a > total * 0.9:
            continue
        border = int(m[0].sum() + m[-1].sum() + m[:, 0].sum() + m[:, -1].sum())
        if a > total * 0.2 and border > 0.15 * perim:  # table / background
            continue
        good.append(m)
    items = mask_iou_dedupe(good)
    masks = carve_holes(items, small)
    return [(m[it[2]:it[4], it[1]:it[3]], it[1], it[2]) for m, it in zip(masks, items)]


def _looks_like_hole(img, A, B, FA):
    """B lies inside A and A's mask covers it. Is B part of A, or a hole showing the
    background? Compare colours: B vs A's own material vs the background just outside A."""
    am, ax0, ay0, ax1, ay1, _ = A
    bm, bx0, by0, bx1, by1, _ = B
    H, W = am.shape
    pad = 12
    x0, y0, x1, y1 = max(0, ax0 - pad), max(0, ay0 - pad), min(W, ax1 + pad), min(H, ay1 + pad)
    lab = cv2.cvtColor(np.ascontiguousarray(img[y0:y1, x0:x1]), cv2.COLOR_RGB2LAB).astype(np.float32)
    fill = np.zeros((y1 - y0, x1 - x0), np.uint8)
    fill[ay0 - y0:ay1 - y0, ax0 - x0:ax1 - x0] = FA
    # background ring a few px away from A, so A's blurred rim doesn't tint it
    ring = cv2.dilate(fill, np.ones((2 * pad + 1, 2 * pad + 1), np.uint8)).astype(bool) & \
        ~cv2.dilate(fill, np.ones((9, 9), np.uint8)).astype(bool)
    b = bm[y0:y1, x0:x1]
    b_in = cv2.erode(b.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    mat = am[y0:y1, x0:x1] & ~cv2.dilate(b.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
    if ring.sum() < 20 or b_in.sum() < 10 or mat.sum() < 20:
        return False
    cb, cr, cm = lab[b_in].mean(0), lab[ring].mean(0), lab[mat].mean(0)
    d_bg, d_mat = np.linalg.norm(cb - cr), np.linalg.norm(cb - cm)
    # strict: printed details (a card's chip, labels) must not count as holes
    return d_bg < 9 and d_bg < 0.3 * d_mat and d_mat > 20


def carve_holes(items, img=None):
    """If a small mask B sits inside a bigger mask A but A doesn't really cover it
    (or A only partly bleeds into a hole there, or B shows the background colour),
    B is a hole of A: cut it out of A."""
    def filled(it):
        m, x0, y0, x1, y1, _ = it
        crop = m[y0:y1, x0:x1].astype(np.uint8)
        cnts, _ = cv2.findContours(crop, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        f = np.zeros(crop.shape, np.uint8)
        cv2.drawContours(f, cnts, -1, 1, cv2.FILLED)
        return f.astype(bool)

    masks = [it[0] for it in items]
    for ia, A in enumerate(items):
        _, ax0, ay0, ax1, ay1, aa = A
        FA = None
        for ib, B in enumerate(items):
            bm, bx0, by0, bx1, by1, ab = B
            if ib == ia or ab >= 0.5 * aa or bx0 < ax0 or by0 < ay0 or bx1 > ax1 or by1 > ay1:
                continue
            if FA is None:
                FA = filled(A)
            Bm = bm[by0:by1, bx0:bx1]
            fa = FA[by0 - ay0:by1 - ay0, bx0 - ax0:bx1 - ax0]
            if np.count_nonzero(Bm & fa) < 0.95 * ab:
                continue
            Am = masks[ia][by0:by1, bx0:bx1]
            inter = np.count_nonzero(Am & Bm)
            hole_ov = np.count_nonzero(fa & ~Am & Bm)
            if inter < 0.3 * ab or hole_ov > 0.15 * ab or (img is not None and _looks_like_hole(img, A, B, FA)):
                if masks[ia] is A[0]:
                    masks[ia] = masks[ia].copy()
                masks[ia][by0:by1, bx0:bx1] &= ~Bm
    return masks


def photo_regions_classic(small):
    """Fallback when the AI model is unavailable: edges -> filled outer contours."""
    gray = cv2.GaussianBlur(cv2.cvtColor(small, cv2.COLOR_RGB2GRAY), (5, 5), 0)
    edges = cv2.Canny(gray, 30, 100)
    edges = cv2.dilate(edges, np.ones((3, 3), np.uint8))
    cnts, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    H, W = gray.shape
    out = []
    for c in cnts:
        x, y, w, h = cv2.boundingRect(c)
        if w * h < H * W * 0.0005:
            continue
        crop = np.zeros((h, w), np.uint8)
        cv2.drawContours(crop, [c - [x, y]], -1, 1, cv2.FILLED)
        crop = cv2.erode(crop, np.ones((3, 3), np.uint8))  # undo the dilation
        out.append((crop.astype(bool), x, y))
    return out


def drawing_regions(rgb):
    """Line drawings: every area enclosed by lines is a shape, measured to line centres."""
    img, s = resize_max(rgb, DRAW_SIDE)
    gray = cv2.cvtColor(img, cv2.COLOR_RGB2GRAY)
    lines = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 35, 15)
    lines = cv2.morphologyEx(lines, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    dt = cv2.distanceTransform(lines, cv2.DIST_L2, 3)
    thick = 2 * float(np.percentile(dt[lines > 0], 95)) if np.any(lines) else 2.0
    r = max(1, int(round(thick / 2)))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
    free = (lines == 0).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(free, connectivity=4)
    H, W = gray.shape
    out = []
    for i in range(1, n):
        x, y, w, h, a = stats[i]
        if x == 0 or y == 0 or x + w == W or y + h == H or a < H * W * 0.0002:
            continue
        x0, y0 = max(0, x - r - 1), max(0, y - r - 1)
        x1, y1 = min(W, x + w + r + 1), min(H, y + h + r + 1)
        crop = (lab[y0:y1, x0:x1] == i).astype(np.uint8)
        crop = cv2.dilate(crop, kernel)  # grow to the centre of the bounding line
        out.append((crop.astype(bool), x0, y0))
    return out, s


# --------------------------------------------------------------------------- regions -> shapes
def edge_strength(rgb):
    g = cv2.GaussianBlur(cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32), (0, 0), 1.0)
    gx = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3) / 8
    gy = cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3) / 8
    return cv2.magnitude(gx, gy)


def snap_to_edges(pts, mag, R):
    """Move each boundary point along its normal to the strongest nearby image edge (sub-pixel)."""
    n = len(pts)
    if n < 12:
        return pts
    t = np.roll(pts, -3, 0) - np.roll(pts, 3, 0)
    t /= np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-9)
    nrm = np.stack([t[:, 1], -t[:, 0]], 1)
    offs = np.arange(-R, R + 1e-6, 0.25, dtype=np.float32)
    sx = (pts[:, :1] + nrm[:, :1] * offs - 0.5).astype(np.float32)
    sy = (pts[:, 1:] + nrm[:, 1:] * offs - 0.5).astype(np.float32)
    prof = cv2.remap(mag, sx, sy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    K = len(offs)
    j = prof.argmax(1)
    i = np.arange(n)
    peak = prof[i, j]
    valid = (peak > 6) & (peak > 1.6 * prof.min(1)) & (j > 0) & (j < K - 1)
    jj = np.clip(j, 1, K - 2)
    y0, y1, y2 = prof[i, jj - 1], prof[i, jj], prof[i, jj + 1]
    den = y0 - 2 * y1 + y2
    sub = np.where(den < 0, 0.5 * (y0 - y2) / np.where(den < 0, den, -1), 0).clip(-0.5, 0.5)
    disp = np.where(valid, offs[jj] + sub * 0.25, np.nan)
    win = np.stack([np.roll(disp, k) for k in range(-4, 5)])
    with np.errstate(all="ignore"):
        cnt = np.sum(~np.isnan(win), 0)
        med = np.where(cnt >= 3, np.nanmedian(np.where(cnt >= 3, win, 0), 0), 0)
    return pts + nrm * med[:, None]


def simplify(p):
    return cv2.approxPolyDP(p.astype(np.float32).reshape(-1, 1, 2), 0.5, True).reshape(-1, 2).astype(np.float64)


def ellipse_shape(e):
    """A shape that is just an ellipse (from circle hints / Hough circles)."""
    fit = fitting.ellipse_fit(e)
    pts = fit["pts"]
    a = abs(cv2.contourArea(pts.astype(np.float32)))
    return {"outer": pts, "holes": [], "_raw": pts, "_raw_holes": [], "_outer_area": a,
            "_area": a, "fit": fit, "hole_fits": []}


def add_fits(shapes, mag):
    for sh in shapes:
        if "fit" in sh:
            continue
        sh["fit"] = fitting.fit_contour(sh["_raw"], mag)
        sh["hole_fits"] = [fitting.fit_contour(h, mag) for h in sh["_raw_holes"]]
    return shapes


def dedupe_shapes(shapes):
    """After edge snapping, two masks of the same object end up with the same outline.
    Keep one (the one that knows about more holes)."""
    for sh in shapes:
        o = sh["outer"]
        sh["_bbox"] = np.r_[o.min(0), o.max(0)]
    shapes = sorted(shapes, key=lambda sh: (-len(sh["holes"]), -sh["_outer_area"]))
    kept = []
    for sh in shapes:
        size = max(sh["_bbox"][2] - sh["_bbox"][0], sh["_bbox"][3] - sh["_bbox"][1])
        if any(np.abs(sh["_bbox"] - k["_bbox"]).max() < max(2.0, 0.015 * size)
               and abs(sh["_outer_area"] - k["_outer_area"]) < 0.03 * k["_outer_area"] for k in kept):
            continue
        kept.append(sh)
    return kept


def regions_to_shapes(regions, s, mag=None, origin=(0, 0)):
    """regions: (bool crop, x offset, y offset) in a copy of the image scaled by s.
    origin: where that scaled copy starts in the working image (for zoomed crops)."""
    R = float(np.clip(1.5 / s, 2, 4))
    org = np.array(origin, np.float64)
    shapes = []
    for crop, ox, oy in regions:
        m = np.pad(crop.astype(np.uint8), 1)
        cnts, hier = cv2.findContours(m, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
        if not cnts:
            continue
        hier = hier[0]
        outer_i = max((i for i in range(len(cnts)) if hier[i][3] == -1),
                      key=lambda i: cv2.contourArea(cnts[i]), default=None)
        if outer_i is None:
            continue
        oa = cv2.contourArea(cnts[outer_i])
        if oa < 20:
            continue

        def dense(c, grow):
            p = offset_poly(c.reshape(-1, 2).astype(np.float64), grow)  # pixel centres -> pixel edges
            p = (p + np.array([ox - 1 + 0.5, oy - 1 + 0.5])) / s + org
            return snap_to_edges(p, mag, R) if mag is not None else p

        raw = dense(cnts[outer_i], 0.5)
        raw_holes = [dense(cnts[i], -0.5) for i in range(len(cnts))
                     if hier[i][3] == outer_i and cv2.contourArea(cnts[i]) > max(25 * s * s, oa * 0.004)]
        holes = [simplify(h) for h in raw_holes]
        hole_area = sum(abs(cv2.contourArea(h.astype(np.float32))) for h in holes)
        outer = simplify(raw)
        outer_area = abs(cv2.contourArea(outer.astype(np.float32)))
        shapes.append({
            "outer": outer,
            "holes": holes,
            "_raw": raw,
            "_raw_holes": raw_holes,
            "_outer_area": outer_area,
            "_area": outer_area - hole_area,
        })
    shapes = dedupe_shapes(shapes)
    shapes.sort(key=lambda sh: -sh["_area"])
    for i, sh in enumerate(shapes):
        sh["id"] = i
    return shapes


# --------------------------------------------------------------------------- credit card
def _intersect(l1, l2):
    vx1, vy1, x1, y1 = l1
    vx2, vy2, x2, y2 = l2
    A = np.array([[vx1, -vx2], [vy1, -vy2]])
    if abs(np.linalg.det(A)) < 1e-9:
        return None
    t = np.linalg.solve(A, np.array([x2 - x1, y2 - y1]))
    return np.array([x1 + vx1 * t[0], y1 + vy1 * t[0]])


def _quad(pts):
    hull = cv2.convexHull(pts.astype(np.float32))
    peri = cv2.arcLength(hull, True)
    for f in np.linspace(0.01, 0.08, 15):
        ap = cv2.approxPolyDP(hull, f * peri, True)
        if len(ap) == 4:
            return ap.reshape(4, 2).astype(np.float64)
        if len(ap) < 4:
            break
    return None


def _refine_quad(q, pts):
    """Fit a straight line to each side (ignoring rounded corners) and intersect them."""
    lines = []
    for i in range(4):
        a, b = q[i], q[(i + 1) % 4]
        L = np.linalg.norm(b - a)
        u = (b - a) / L
        n = np.array([-u[1], u[0]])
        rel = pts - a
        t = rel @ u / L
        dist = np.abs(rel @ n)
        sel = pts[(t > 0.15) & (t < 0.85) & (dist < max(3.0, 0.04 * L))]
        if len(sel) < 5:
            return q
        lines.append(cv2.fitLine(sel.astype(np.float32), cv2.DIST_HUBER, 0, 0.01, 0.01).ravel())
    corners = [_intersect(lines[i - 1], lines[i]) for i in range(4)]
    if any(c is None for c in corners):
        return q
    return np.array(corners)


def _rounded_corners(q, mag, long_px):
    """A card's corners are rounded (r = 3.18 mm), so the point where its straight sides
    would meet lies ~1.5% of the width outside the card, where there is no edge."""
    if long_px < 250:      # too small to tell; give it the benefit of the doubt
        return True
    H, W = mag.shape
    side_pts = np.concatenate([q[i] + (q[(i + 1) % 4] - q[i]) * t
                               for i in range(4) for t in (np.linspace(0.3, 0.7, 9)[:, None],)])
    sp = np.clip(np.round(side_pts - 0.5).astype(int), 0, [W - 1, H - 1])
    edge = np.median(mag[sp[:, 1], sp[:, 0]])
    sharp = 0
    for X in q:
        x, y = np.clip(np.round(X - 0.5).astype(int), 0, [W - 1, H - 1])
        win = mag[max(0, y - 1):y + 2, max(0, x - 1):x + 2]
        if win.size and win.max() > 0.4 * edge:
            sharp += 1
    return sharp <= 1


def find_card(shapes, mag=None):
    best = None
    for sh in shapes:
        pts, area = sh["_raw"], sh["_outer_area"]
        if area < 2500:
            continue
        harea = cv2.contourArea(cv2.convexHull(pts.astype(np.float32)))
        if harea <= 0 or area / harea < 0.96:
            continue
        q = _quad(pts)
        if q is None:
            continue
        q = _refine_quad(q, pts)
        qa = abs(cv2.contourArea(q.astype(np.float32)))
        if qa <= 0 or not 0.95 < area / qa < 1.03:
            continue
        sides = [np.linalg.norm(q[(i + 1) % 4] - q[i]) for i in range(4)]
        # a real card, even tilted, keeps opposite sides similar and corners roughly square
        if min(sides[0], sides[2]) / max(sides[0], sides[2]) < 0.7 or \
           min(sides[1], sides[3]) / max(sides[1], sides[3]) < 0.7:
            continue
        angs = []
        for i in range(4):
            u, v = q[i - 1] - q[i], q[(i + 1) % 4] - q[i]
            angs.append(np.degrees(np.arccos(np.clip(u @ v / (np.linalg.norm(u) * np.linalg.norm(v)), -1, 1))))
        if not all(60 < x < 120 for x in angs):
            continue
        a, b = (sides[0] + sides[2]) / 2, (sides[1] + sides[3]) / 2
        aspect = max(a, b) / min(a, b)
        err = abs(aspect - CARD_MM[0] / CARD_MM[1])
        if err > 0.16:
            continue
        if mag is not None and not _rounded_corners(q, mag, max(a, b)):
            continue  # cards have rounded corners; a sharp-cornered plate is not a card
        score = area * (1 - err / 0.2)
        if best is None or score > best[0]:
            best = (score, sh["id"], q, sides, aspect)
    if best is None:
        return None
    _, sid, q, sides, aspect = best
    # consistent winding, long side first
    area2 = np.sum(q[:, 0] * np.roll(q[:, 1], -1) - np.roll(q[:, 0], -1) * q[:, 1])
    if area2 < 0:
        q = q[::-1]
        sides = [np.linalg.norm(q[(i + 1) % 4] - q[i]) for i in range(4)]
    if sides[0] + sides[2] < sides[1] + sides[3]:
        q = np.roll(q, -1, 0)
    W, H = CARD_MM
    dst = np.array([[0, 0], [W, 0], [W, H], [0, H]], np.float32)
    Hm = cv2.getPerspectiveTransform(q.astype(np.float32), dst)
    return {"shape_id": sid, "corners": q.round(2).tolist(), "H": Hm.tolist(),
            "aspect": round(float(aspect), 3)}


# --------------------------------------------------------------------------- ruler
def _periodic_peaks(sig):
    """Find a regular train of peaks (ruler ticks) in a 1-D profile."""
    base = cv2.GaussianBlur(sig.reshape(1, -1).astype(np.float32), (0, 0), 10).ravel()
    d = sig - base
    thr = d.std() * 0.6
    if thr <= 0:
        return None
    i = np.arange(1, len(d) - 1)
    pk = i[(d[i] > d[i - 1]) & (d[i] >= d[i + 1]) & (d[i] > thr)]
    if len(pk) < 12:
        return None
    den = d[pk - 1] - 2 * d[pk] + d[pk + 1]
    off = np.where(np.abs(den) > 1e-9, 0.5 * (d[pk - 1] - d[pk + 1]) / np.where(den == 0, 1, den), 0)
    pos = pk + np.clip(off, -0.5, 0.5)
    diffs = np.diff(pos)
    med = float(np.median(diffs))
    if med < 2.5:
        return None
    reg = float(np.mean(np.abs(diffs - med) < 0.2 * med))
    if reg < 0.6:
        return None
    idx = np.round((pos - pos[0]) / med)
    keep = np.ones(len(pos), bool)
    for _ in range(3):
        A = np.vstack([idx[keep], np.ones(keep.sum())]).T
        (b, a0), *_ = np.linalg.lstsq(A, pos[keep], rcond=None)
        keep = np.abs(pos - (a0 + b * idx)) < 0.25 * med
        if keep.sum() < 10:
            return None
    return {"period": float(b), "a0": float(a0), "count": int(keep.sum()), "reg": reg,
            "kmin": int(idx[keep].min()), "kmax": int(idx[keep].max()), "pos": pos[keep]}


def _near(x, k, tol=0.06):
    return abs(x - k) < tol * k


def find_ruler(shapes, gray):
    """Find a ruler/tape and every regular row of ticks on it (a tape may have mm on one
    edge and 1/16 in on the other). Each row comes back with its tick positions so the
    browser can show the user exactly what was read."""
    best = None
    for sh in shapes:
        pts = sh["_raw"].astype(np.float32)
        (cx, cy), (w, h), ang = cv2.minAreaRect(pts)
        if w < h:
            w, h, ang = h, w, ang + 90
        if h < 10 or w < 150 or w / h < 3.5 or sh["_outer_area"] / (w * h) < 0.8:
            continue
        M = cv2.getRotationMatrix2D((cx, cy), ang, 1.0)
        M[0, 2] += w / 2 - cx
        M[1, 2] += h / 2 - cy
        Minv = cv2.invertAffineTransform(M)
        strip = cv2.warpAffine(gray, M, (int(w), int(h)), flags=cv2.INTER_LINEAR,
                               borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
        trim = int(w * 0.03)
        strip = strip[:, trim:len(strip[0]) - trim]
        rows = []
        for band in [r for r in np.array_split(np.arange(strip.shape[0]), 12) if len(r)]:
            prof = strip[band].mean(0)
            for sig in (-prof, prof):  # dark ticks on a light ruler, or the reverse
                r = _periodic_peaks(sig)
                if r and r["count"] >= 15:
                    r["yc"] = float(band.mean())
                    rows.append(r)
        if not rows:
            continue
        top = max(r["count"] for r in rows)
        rows = [r for r in rows if r["count"] >= 0.4 * top]  # drop weak/noisy rows
        groups = []  # one entry per distinct tick spacing; keep the band that read most ticks.
        # 6% tolerance: on a tilted tape the same row reads slightly differently per band
        for r in sorted(rows, key=lambda r: -r["count"] * r["reg"]):
            if not any(_near(r["period"], g["period"], 0.06) for g in groups):
                groups.append(r)
        groups.sort(key=lambda g: g["period"])
        base, coarse = [], []
        for g in groups:  # 5 mm / 1 cm rows etc. are whole multiples of a finer row
            if any(round(g["period"] / b["period"]) >= 2 and
                   _near(g["period"] / b["period"], round(g["period"] / b["period"]), 0.04) for b in base):
                coarse.append(g)
            else:
                base.append(g)

        def guess(b):
            for o in base:  # mm + inch tape: the two spacings differ by 1.5875
                if o is not b and _near(o["period"] / b["period"], 1.5875, 0.03):
                    return "1mm"
                if o is not b and _near(b["period"] / o["period"], 1.5875, 0.03):
                    return "1/16in"
            ratios = [c["period"] / b["period"] for c in coarse]
            if any(_near(x, 5) or _near(x, 10) for x in ratios):
                return "1mm"
            if any(_near(x, k) for x in ratios for k in (2, 4, 8, 16)):
                return "1/16in"
            return "1mm"

        def to_img(x, y):
            return Minv @ np.array([x + trim, y, 1.0])

        cands = []
        for b in base:
            p0 = to_img(b["a0"], b["yc"])
            step = Minv[:, :2] @ np.array([b["period"], 0.0])
            ticks = np.array([to_img(x, b["yc"]) for x in b["pos"][:600]])
            cands.append({"period_px": round(b["period"], 4), "ticks": b["count"],
                          "regularity": round(b["reg"], 2), "tick_guess": guess(b),
                          "p0": p0.round(2).tolist(), "step": step.round(4).tolist(),
                          "kmin": b["kmin"], "kmax": b["kmax"], "pts": ticks.round(1).tolist()})
        score = max(b["count"] * b["reg"] for b in base)
        if best is None or score > best["score"]:
            metric = [i for i, c in enumerate(cands) if c["tick_guess"] == "1mm"]
            box = cv2.boxPoints(((cx, cy), (w, h), ang))
            best = {"shape_id": sh["id"], "score": score, "box": box.round(1).tolist(),
                    "candidates": cands, "default": metric[0] if metric else 0}
    return best


# --------------------------------------------------------------------------- image cache
CACHE = OrderedDict()


def cache_put(entry):
    key = uuid.uuid4().hex[:12]
    CACHE[key] = entry
    while len(CACHE) > 4:
        CACHE.popitem(last=False)
    return key


def cache_get(key):
    if key not in CACHE:
        raise KeyError("Image expired (server restarted?). Re-detect the image first.")
    return CACHE[key]


def _r(a):
    return np.round(np.asarray(a, np.float64), 2).tolist()


def fit_json(f):
    if f is None:
        return None
    if f["kind"] == "ellipse":
        return {"kind": "ellipse", "e": _r(f["e"]), "pts": _r(f["pts"])}
    prims = []
    for p in f["prims"]:
        if p["t"] == "line":
            prims.append({"t": "line", "p": _r(p["p"])})
        else:
            prims.append({"t": "arc", "c": _r(p["c"]), "r": round(float(p["r"]), 2),
                          "pts": _r(p["pts"]), "draw": _r(p["draw"])})
    return {"kind": "prims", "prims": prims, "outline": _r(f["outline"])}


def shapes_json(shapes):
    return [{
        "id": sh["id"],
        "outer": _r(sh["outer"]),
        "holes": [_r(h) for h in sh["holes"]],
        "area_px": round(float(sh["_area"]), 1),
        "fit": fit_json(sh.get("fit")),
        "hole_fits": [fit_json(f) for f in sh.get("hole_fits", [])],
    } for sh in shapes]


# --------------------------------------------------------------------------- main entry
def model_label():
    return MODELS[SAM.key][2].split(" (")[0] if SAM.key in MODELS else "none"


def analyze(data, mode="auto", detail="normal", enhance="auto", model=None):
    t0 = time.time()
    rgb = load_image(data)
    H, W = rgb.shape[:2]
    used = mode if mode in ("photo", "drawing") else ("drawing" if looks_like_drawing(rgb) else "photo")
    blur = blur_score(rgb)
    enhanced = enhance == "on" or (enhance == "auto" and used == "photo" and blur < 60)
    mag = edge_strength(rgb)
    note = None
    if used == "photo":
        SAM.ensure(model)
        small, s = resize_max(rgb, SEG_SIDE)
        seg_in = enhance_img(small) if enhanced else small
        regions = photo_regions_ai(seg_in, detail)
        engine = f"AI {model_label()} ({'GPU' if SAM.device == 'cuda' else 'CPU'})"
        if regions is None:
            regions = photo_regions_classic(seg_in)
            engine = "classic"
            note = f"AI model unavailable ({SAM.error}); using basic edge detection."
    else:
        regions, s = drawing_regions(rgb)
        engine = "lines"
    shapes = regions_to_shapes(regions, s, mag if used == "photo" else None)
    add_fits(shapes, mag if used == "photo" else None)

    card = ruler = None
    if used == "photo":
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        card = find_card(shapes, mag)
        ruler = find_ruler(shapes, gray)

    key = cache_put({"rgb": rgb, "mag": mag, "mode": used, "enhanced": enhanced})
    ok, jpg = cv2.imencode(".jpg", cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 92])
    return {
        "image_id": key,
        "width": W, "height": H,
        "image": "data:image/jpeg;base64," + base64.b64encode(jpg.tobytes()).decode(),
        "shapes": shapes_json(shapes),
        "card": card, "ruler": ruler,
        "mode": used, "engine": engine, "note": note,
        "model": SAM.key if used == "photo" and engine != "classic" else None,
        "blur": round(blur, 1), "blurry": blur < 60, "enhanced": enhanced,
        "seconds": round(time.time() - t0, 2),
    }


def _box(e, box, pad=0):
    H, W = e["rgb"].shape[:2]
    if len(box) != 4 or not all(np.isfinite(v) for v in box):
        raise ValueError("Invalid box.")
    x0, y0, x1, y1 = box
    if max(x0, x1) <= 0 or max(y0, y1) <= 0 or min(x0, x1) >= W or min(y0, y1) >= H:
        raise ValueError("That box is outside the image.")
    x0, x1 = sorted((x0, x1))
    y0, y1 = sorted((y0, y1))
    x0, y0 = int(max(0, np.floor(x0 - pad))), int(max(0, np.floor(y0 - pad)))
    x1, y1 = int(min(W, np.ceil(x1 + pad))), int(min(H, np.ceil(y1 + pad)))
    if x1 - x0 < 8 or y1 - y0 < 8:
        raise ValueError("Box is too small.")
    return x0, y0, x1, y1


def _zoom(crop, side=1024):
    z = side / max(crop.shape[:2])
    interp = cv2.INTER_CUBIC if z > 1 else cv2.INTER_AREA
    return cv2.resize(crop, None, fx=z, fy=z, interpolation=interp), z


def detect_box(key, box, method="ai", detail="normal", model=None):
    """Re-detect only inside a box, zoomed in so small parts become big for the detector."""
    t0 = time.time()
    e = cache_get(key)
    rgb, mag = e["rgb"], e["mag"]
    x0, y0, x1, y1 = _box(e, box)
    crop = rgb[y0:y1, x0:x1]
    used_model = None
    if method == "ai":
        SAM.ensure(model)
        used_model = SAM.key
        cz, z = _zoom(crop)
        if e["enhanced"]:
            cz = enhance_img(cz)
        regions = photo_regions_ai(cz, detail)
        if regions is None:
            regions = photo_regions_classic(cz)
        shapes = regions_to_shapes(regions, z, mag, origin=(x0, y0))
    else:  # classic: closed edge loops + Hough circles
        cz, z = _zoom(crop, min(1600, max(crop.shape[:2]) * 2))
        g = cv2.cvtColor(enhance_img(cz), cv2.COLOR_RGB2GRAY)
        g = cv2.GaussianBlur(g, (3, 3), 0)
        v = float(np.median(g))
        edges = cv2.Canny(g, max(10, 0.66 * v), min(255, 1.33 * v + 20))
        edges = cv2.dilate(edges, np.ones((3, 3), np.uint8))
        free = (edges == 0).astype(np.uint8)
        n, lab, stats, _ = cv2.connectedComponentsWithStats(free, connectivity=4)
        Hc, Wc = g.shape
        regions = []
        for i in range(1, n):
            x, y, w, h, a = stats[i]
            if x == 0 or y == 0 or x + w == Wc or y + h == Hc or a < Hc * Wc * 0.0005:
                continue
            m = (lab[y:y + h, x:x + w] == i).astype(np.uint8)
            m = cv2.dilate(np.pad(m, 2), np.ones((3, 3), np.uint8)).astype(bool)
            regions.append((m, x - 2, y - 2))
        shapes = regions_to_shapes(regions, z, mag, origin=(x0, y0))
        circles = cv2.HoughCircles(g, cv2.HOUGH_GRADIENT_ALT, dp=1.5, minDist=8, param1=200,
                                   param2=0.8, minRadius=4, maxRadius=int(min(Hc, Wc) / 2))
        if circles is not None:
            for ccx, ccy, r in circles[0]:
                e0 = (ccx / z + x0, ccy / z + y0, r / z, r / z, 0.0)
                ell = fitting.refine_ellipse_edges(mag, e0, 0.2) or e0
                shapes.append(ellipse_shape(ell))
        shapes = dedupe_shapes(shapes)
    add_fits(shapes, mag)
    for i, sh in enumerate(shapes):
        sh["id"] = i
    return {"shapes": shapes_json(shapes), "seconds": round(time.time() - t0, 2), "model": used_model}


def detect_point(key, x, y, model=None):
    """Outline the one object under a click: coarse pass on the whole image, then a
    zoomed pass around what it found for a precise edge."""
    t0 = time.time()
    e = cache_get(key)
    rgb, mag = e["rgb"], e["mag"]
    H, W = rgb.shape[:2]
    if not (np.isfinite(x) and np.isfinite(y)) or not (0 <= x < W and 0 <= y < H):
        raise ValueError("Click inside the image.")
    SAM.ensure(model)
    small, s = resize_max(rgb, SEG_SIDE)
    masks, scores = SAM.prompt(small, point=(x * s, y * s), cache=e)
    if masks is None:
        raise RuntimeError("AI model unavailable.")
    order = np.argsort(-scores)
    m = next((masks[i] for i in order if masks[i].mean() < 0.6), None)  # skip "the whole background"
    if m is None:
        raise ValueError("That looks like background. Click on an object.")
    ys, xs = np.nonzero(m)
    if len(xs) == 0:
        raise ValueError("Nothing found there.")
    bx0, by0, bx1, by1 = xs.min() / s, ys.min() / s, (xs.max() + 1) / s, (ys.max() + 1) / s
    pad = max(16, 0.4 * max(bx1 - bx0, by1 - by0))
    cx0, cy0, cx1, cy1 = _box(e, (bx0, by0, bx1, by1), pad)
    crop = rgb[cy0:cy1, cx0:cx1]
    cz, z = _zoom(crop)
    masks2, _ = SAM.prompt(cz, point=((x - cx0) * z, (y - cy0) * z),
                           box=((bx0 - cx0) * z, (by0 - cy0) * z, (bx1 - cx0) * z, (by1 - cy0) * z))
    shapes = regions_to_shapes([(masks2[0], 0, 0)], z, mag, origin=(cx0, cy0))
    add_fits(shapes, mag)
    for i, sh in enumerate(shapes):
        sh["id"] = i
    return {"shapes": shapes_json(shapes), "seconds": round(time.time() - t0, 2), "model": SAM.key}


def snap_circle(key, cx, cy, r):
    """User drew a rough circle: find the real circular/elliptical edge near it."""
    e = cache_get(key)
    H, W = e["rgb"].shape[:2]
    if not all(np.isfinite(v) for v in (cx, cy, r)) or r < 2 or not (0 <= cx < W and 0 <= cy < H):
        raise ValueError("Draw the circle on the image, from the centre out to the edge.")
    ell = None
    for search in (0.2, 0.35):
        ell = fitting.refine_ellipse_edges(e["mag"], (cx, cy, r, r, 0.0), search, min_frac=0.35)
        if ell:
            break
    if ell is None:
        raise ValueError("No clear round edge found near your circle. Try drawing it closer to the edge.")
    sh = ellipse_shape(ell)
    sh["id"] = 0
    return {"shapes": shapes_json([sh])}
