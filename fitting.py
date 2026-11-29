"""Turn noisy outlines into basic shapes: ellipses/circles, or chains of lines + arcs.

All coordinates are working-image pixels. Measurements in mm are done in the browser
(after perspective / scale mapping), so this only decides *what* the primitives are.
"""
import cv2
import numpy as np


# --------------------------------------------------------------------------- helpers
def resample(p, step):
    """Uniformly resample a closed polygon."""
    q = np.vstack([p, p[:1]])
    seg = np.linalg.norm(np.diff(q, axis=0), axis=1)
    cum = np.r_[0, np.cumsum(seg)]
    L = cum[-1]
    if L <= 0:
        return p
    n = max(8, int(L / step))
    t = np.linspace(0, L, n, endpoint=False)
    return np.c_[np.interp(t, cum, q[:, 0]), np.interp(t, cum, q[:, 1])]


def dp_indices(pts, tol):
    """Douglas-Peucker on a closed contour, returning vertex indices."""
    n = len(pts)
    far = int(np.argmax(np.linalg.norm(pts - pts[0], axis=1)))
    keep = {0, far}
    stack = [(0, far), (far, n)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        A, B = pts[a], pts[b % n]
        seg = pts[a + 1:b]
        d = B - A
        L = np.hypot(*d)
        if L < 1e-9:
            dist = np.linalg.norm(seg - A, axis=1)
        else:
            dist = np.abs(d[0] * (seg[:, 1] - A[1]) - d[1] * (seg[:, 0] - A[0])) / L
        i = int(np.argmax(dist))
        if dist[i] > tol:
            m = a + 1 + i
            keep.add(m)
            stack += [(a, m), (m, b)]
    return sorted(keep)


def fit_circle(p):
    """Algebraic circle fit -> (cx, cy, r, max_abs_residual)."""
    x, y = p[:, 0], p[:, 1]
    A = np.c_[x, y, np.ones_like(x)]
    try:
        D, E, F = np.linalg.lstsq(A, -(x * x + y * y), rcond=None)[0]
    except np.linalg.LinAlgError:
        return None
    cx, cy = -D / 2, -E / 2
    r2 = cx * cx + cy * cy - F
    if r2 <= 0:
        return None
    r = np.sqrt(r2)
    res = np.abs(np.hypot(x - cx, y - cy) - r)
    return cx, cy, r, float(res.max())


def fit_ellipse(pts):
    (cx, cy), (w, h), ang = cv2.fitEllipse(pts.astype(np.float32))
    return float(cx), float(cy), w / 2.0, h / 2.0, float(ang)


def ellipse_err(pts, e):
    """Approximate geometric distance of points from ellipse e."""
    cx, cy, a, b, ang = e
    t = np.deg2rad(ang)
    c, s = np.cos(t), np.sin(t)
    dx, dy = pts[:, 0] - cx, pts[:, 1] - cy
    xr, yr = dx * c + dy * s, -dx * s + dy * c
    rho = np.sqrt((xr / a) ** 2 + (yr / b) ** 2)
    r = np.hypot(xr, yr)
    return np.abs(rho - 1) * r / np.maximum(rho, 1e-9)


def ellipse_poly(e, n=96):
    cx, cy, a, b, ang = e
    t = np.linspace(0, 2 * np.pi, n, endpoint=False)
    th = np.deg2rad(ang)
    x, y = a * np.cos(t), b * np.sin(t)
    return np.c_[cx + x * np.cos(th) - y * np.sin(th), cy + x * np.sin(th) + y * np.cos(th)]


# --------------------------------------------------------------------------- ellipse from image edges
def refine_ellipse_edges(mag, e0, search=0.25, min_frac=0.45):
    """Search along rays from the centre for the strongest edge near ellipse e0,
    then RANSAC-fit an ellipse to those edge points. Returns ellipse or None."""
    cx, cy, a, b, ang = e0
    rm = (a + b) / 2
    if rm < 2:
        return None
    N = int(np.clip(2 * np.pi * rm / 2, 48, 360))
    ring = ellipse_poly(e0, N)
    d = ring - [cx, cy]
    rl = np.maximum(np.linalg.norm(d, axis=1), 1e-6)
    u = d / rl[:, None]
    K = int(np.clip(2 * search * rm / 0.3, 16, 160))
    f = np.linspace(1 - search, 1 + search, K)
    rr = rl[:, None] * f
    sx = (cx + u[:, :1] * rr - 0.5).astype(np.float32)
    sy = (cy + u[:, 1:] * rr - 0.5).astype(np.float32)
    prof = cv2.remap(mag, sx, sy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    i = np.arange(N)
    j = prof.argmax(1)
    peak = prof[i, j]
    valid = (peak > 5) & (peak > 1.5 * np.median(prof, 1)) & (j > 0) & (j < K - 1)
    jj = np.clip(j, 1, K - 2)
    y0, y1, y2 = prof[i, jj - 1], prof[i, jj], prof[i, jj + 1]
    den = y0 - 2 * y1 + y2
    sub = np.where(den < 0, 0.5 * (y0 - y2) / np.where(den < 0, den, -1), 0).clip(-0.5, 0.5)
    r_edge = rl * (f[jj] + sub * (f[1] - f[0]))
    pts = np.c_[cx + u[:, 0] * r_edge, cy + u[:, 1] * r_edge][valid]
    if len(pts) < max(10, min_frac * N):
        return None

    tol = max(0.8, 0.015 * rm)
    rng = np.random.default_rng(0)
    best_n, best_inl = 0, None
    for _ in range(150):
        idx = rng.choice(len(pts), 6, replace=False)
        try:
            e = fit_ellipse(pts[idx])
        except cv2.error:
            continue
        if not np.all(np.isfinite(e)) or min(e[2], e[3]) < 1 or max(e[2], e[3]) > 3 * rm:
            continue
        inl = ellipse_err(pts, e) < tol
        n = int(inl.sum())
        if n > best_n:
            best_n, best_inl = n, inl
    if best_inl is None or best_n < max(10, min_frac * N):
        return None
    e = fit_ellipse(pts[best_inl])
    inl = ellipse_err(pts, e) < tol
    if inl.sum() >= 6:
        e = fit_ellipse(pts[inl])
    # sanity: must stay close to the starting guess
    if np.hypot(e[0] - cx, e[1] - cy) > 0.4 * rm or not 0.6 < (e[2] + e[3]) / 2 / rm < 1.6:
        return None
    return e


# --------------------------------------------------------------------------- lines + arcs
def _true_corners(prims, mag):
    """An arc between two lines may be a real fillet or just the mask rounding a sharp
    corner. Look at the image: if the two edges continue all the way to where the lines
    meet, the corner is sharp, so drop the arc."""
    if mag is None:
        return prims
    H, W = mag.shape

    def samp(P):
        q = np.clip(np.round(P - 0.5).astype(int), 0, [W - 1, H - 1])
        return mag[q[:, 1], q[:, 0]]

    def seg(a, b):
        n = max(2, int(np.linalg.norm(b - a)))
        return a + (b - a) * np.linspace(0, 1, n)[:, None]

    i = 0
    while i < len(prims) and len(prims) > 3:
        p, n = prims[i], len(prims)
        a, b = prims[i - 1], prims[(i + 1) % n]
        if p["t"] == "arc" and a["t"] == "line" and b["t"] == "line" and _angle(a, b) > 20:
            X = _line_x(a["P"][0], a["P"][-1], b["P"][0], b["P"][-1])
            if X is not None and np.linalg.norm(X - p["P"][len(p["P"]) // 2]) < 2 * p["c"][2]:
                ext = np.vstack([seg(a["P"][-1], X), seg(X, b["P"][0])])
                edge = np.median(np.r_[samp(a["P"]), samp(b["P"])])
                if edge > 0 and samp(ext).mean() > 0.5 * edge:
                    a["P"] = np.vstack([a["P"], X])
                    b["P"] = np.vstack([X, b["P"]])
                    del prims[i]
                    continue
        i += 1
    return prims


def decompose(pts, size, mag=None):
    """Split a closed contour into straight lines and circular arcs."""
    tol = max(1.2, 0.005 * size)
    n = len(pts)
    idx = dp_indices(pts, tol)
    m = len(idx)
    if m < 3:
        return None
    lens = [np.linalg.norm(pts[idx[(k + 1) % m]] - pts[idx[k]]) for k in range(m)]
    start = int(np.argmax(lens))
    idx = idx[start:] + idx[:start]

    def span(a, b):  # contour points covering edges a..b (inclusive), wrapping around
        s0 = idx[a]
        L = (idx[(b + 1) % m] - s0) % n or n
        return pts[(s0 + np.arange(L + 1)) % n]

    prims, k = [], 0
    while k < m:
        best = None
        j = k + 1
        while j < m:
            P = span(k, j)
            c = fit_circle(P)
            if c is None or c[3] > tol or c[2] > 3 * size:
                break
            sweep = _sweep(P, c)
            if sweep < np.deg2rad(20):
                j += 1
                continue
            best = (j, P, c)
            j += 1
        if best:
            j, P, c = best
            prims.append({"t": "arc", "P": P, "c": c})
            k = j + 1
        else:
            P = span(k, k)
            prims.append({"t": "line", "P": P})
            k += 1

    # merge nearly collinear neighbouring lines
    merged = []
    for p in prims:
        if merged and p["t"] == "line" and merged[-1]["t"] == "line":
            q = merged[-1]
            d1 = q["P"][-1] - q["P"][0]
            d2 = p["P"][-1] - p["P"][0]
            cosang = np.dot(d1, d2) / max(np.linalg.norm(d1) * np.linalg.norm(d2), 1e-9)
            if cosang > np.cos(np.deg2rad(4)):
                q["P"] = np.vstack([q["P"], p["P"][1:]])
                continue
        merged.append(p)
    merged = _sharpen_corners(merged, max(4 * tol, 0.04 * size))
    merged = _true_corners(merged, mag)

    out, outline = [], []
    for p in merged:
        P = p["P"]
        if p["t"] == "line":
            out.append({"t": "line", "p": [P[0], P[-1]]})
            outline.append(P[0])
        else:
            cx, cy, r, _ = p["c"]
            draw = _arc_points(P, (cx, cy, r))
            sub = P[np.linspace(0, len(P) - 1, min(len(P), 48)).astype(int)]
            out.append({"t": "arc", "c": [cx, cy], "r": r, "pts": sub, "draw": draw})
            outline.extend(draw[:-1])
    return {"kind": "prims", "prims": out, "outline": np.array(outline)}


def _line_x(a0, a1, b0, b1):
    d1, d2 = a1 - a0, b1 - b0
    den = d1[0] * d2[1] - d1[1] * d2[0]
    if abs(den) < 1e-9:
        return None
    t = ((b0[0] - a0[0]) * d2[1] - (b0[1] - a0[1]) * d2[0]) / den
    return a0 + t * d1


def _angle(a, b):
    d1, d2 = a["P"][-1] - a["P"][0], b["P"][-1] - b["P"][0]
    c = d1 @ d2 / max(np.linalg.norm(d1) * np.linalg.norm(d2), 1e-9)
    return np.degrees(np.arccos(np.clip(c, -1, 1)))


def _sharpen_corners(prims, tiny):
    """A short stub (tiny line or tiny arc) between two straight lines is mask noise at a
    corner: drop it. If the two lines are nearly in line, join them into one line;
    otherwise meet them at their intersection (a sharp corner)."""
    changed = True
    while changed and len(prims) > 3:
        changed = False
        n = len(prims)
        for i, p in enumerate(prims):
            if np.linalg.norm(p["P"][-1] - p["P"][0]) >= tiny:
                continue
            ia, ib = (i - 1) % n, (i + 1) % n
            a, b = prims[ia], prims[ib]
            if a["t"] != "line" or b["t"] != "line" or ia == ib:
                continue
            if _angle(a, b) < 8:
                a["P"] = np.vstack([a["P"], p["P"][1:], b["P"][1:]])
                for k in sorted({i, ib}, reverse=True):
                    del prims[k]
            else:
                X = _line_x(a["P"][0], a["P"][-1], b["P"][0], b["P"][-1])
                if X is None or np.linalg.norm(X - p["P"][0]) > 3 * tiny:
                    continue
                a["P"] = np.vstack([a["P"], X])
                b["P"] = np.vstack([X, b["P"]])
                del prims[i]
            changed = True
            break
    # final pass: neighbouring lines that are nearly in line become one line
    k = 0
    while len(prims) > 3 and k < len(prims):
        a, b = prims[k], prims[(k + 1) % len(prims)]
        if a is not b and a["t"] == "line" and b["t"] == "line" and _angle(a, b) < 6:
            a["P"] = np.vstack([a["P"], b["P"][1:]])
            del prims[(k + 1) % len(prims)]
            k = max(0, k - 1)
        else:
            k += 1
    return prims


def _sweep(P, c):
    ang = np.unwrap(np.arctan2(P[:, 1] - c[1], P[:, 0] - c[0]))
    return abs(ang[-1] - ang[0])


def _arc_points(P, c, n=24):
    cx, cy, r = c
    ang = np.unwrap(np.arctan2(P[:, 1] - cy, P[:, 0] - cx))
    t = np.linspace(ang[0], ang[-1], n)
    return np.c_[cx + r * np.cos(t), cy + r * np.sin(t)]


# --------------------------------------------------------------------------- entry
def fit_contour(raw, mag):
    """raw: dense boundary (Nx2). Returns a fit dict or None."""
    if len(raw) < 12:
        return None
    per = cv2.arcLength(raw.astype(np.float32).reshape(-1, 1, 2), True)
    pts = resample(raw, max(1.0, per / 600))
    if len(pts) < 12:
        return None
    size = float(np.max(pts.max(0) - pts.min(0)))
    area = abs(cv2.contourArea(pts.astype(np.float32)))
    hull = abs(cv2.contourArea(cv2.convexHull(pts.astype(np.float32))))
    solidity = area / hull if hull > 0 else 0
    try:
        e0 = fit_ellipse(pts)
    except cv2.error:
        e0 = None
    if e0 and np.all(np.isfinite(e0)) and min(e0[2], e0[3]) > 1 and solidity > 0.85:
        rm = (e0[2] + e0[3]) / 2
        err = ellipse_err(pts, e0) / rm
        if np.median(err) < 0.12 and min(e0[2], e0[3]) / max(e0[2], e0[3]) > 0.3:
            e = refine_ellipse_edges(mag, e0) if mag is not None else None
            if e is None and np.percentile(err, 90) < 0.04:
                e = e0
            if e is not None:
                return ellipse_fit(e)
    return decompose(pts, size, mag)


def ellipse_fit(e):
    return {"kind": "ellipse", "e": list(e), "pts": ellipse_poly(e, 96)}
