'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const cv = $('#cv'), stage = $('#stage'), tip = $('#tip');
let ctx = cv.getContext('2d'); // swapped temporarily when rendering a download
let DPR = null;                 // label scale override while rendering a download
const dprNow = () => DPR || devicePixelRatio || 1;

const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const COL = { accent: '#51459a', sel: '#c94e8d', ref: '#2f9c93', red: '#e2475c', dim: '#221d3a', outline: 'rgba(62,132,192,.7)' };
const S = {
  file: null, data: null, img: null, imageId: null, serial: 0,
  shapes: [], byId: new Map(), order: [],
  scale: { kind: 'none', k: 1 }, unit: 'mm', manualRef: null, rulerIdx: 0,
  rect: { pts: [], W: null, H: null, Hm: null },
  tilt: { deg: 0, dir: 0 },
  view: { x: 0, y: 0, s: 1 }, autoFit: true,
  hover: null, hoverPrim: -1, sel: [], line: null, tool: 'select', drag: null, snap: null,
  outlines: true, fitOn: true, altDown: false,
  rot: 0, crop: null, pins: [], levelHover: null,
  cache: new Map(), pxCache: new Map(), pairCache: new Map(),
};
const HINTS = {
  select: 'Hover a shape to measure it · hover an <b>edge</b> for that edge alone · click to select · <kbd>Shift</kbd>+click a 2nd shape for the distance',
  line: 'Drag between two points. Snaps to corners, centres, edges and axes · hold <kbd>Alt</kbd> to place freely',
  point: 'Click one object (a bolt, a chain roller…) and I\'ll outline just that',
  circle: 'Drag from the centre of something round out to its edge; it snaps to the real edge',
  box: 'Drag a box around a messy area and I\'ll look at it again, zoomed in',
  rect: 'Click the 4 corners of a rectangle you know the size of (A4, card, tile). Lying in the same plane as what you measure',
  level: '<b>Click</b> a detected straight edge, or <b>drag</b> a line between two points (it snaps). The photo rotates so that line is level',
  crop: 'Drag a box around the part of the photo you want to keep',
};

/* ================================================================== geometry */
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const rad = (d) => (d * Math.PI) / 180, deg = (r) => (r * 180) / Math.PI;
function area(p) { let s = 0; for (let i = 0, n = p.length; i < n; i++) { const a = p[i], b = p[(i + 1) % n]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
function perim(p) { let s = 0; for (let i = 0; i < p.length; i++) s += dist(p[i], p[(i + 1) % p.length]); return s; }
function centroid(p) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, n = p.length; i < n; i++) {
    const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % n], c = x0 * y1 - x1 * y0;
    a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
  }
  if (Math.abs(a) < 1e-9) return p[0];
  return [cx / (3 * a), cy / (3 * a)];
}
function moments(p) { // ellipse-equivalent of a polygon: axes ratio + orientation
  let A = 0, cx = 0, cy = 0, xx = 0, yy = 0, xy = 0;
  for (let i = 0, n = p.length; i < n; i++) {
    const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % n], c = x0 * y1 - x1 * y0;
    A += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    xx += (x0 * x0 + x0 * x1 + x1 * x1) * c; yy += (y0 * y0 + y0 * y1 + y1 * y1) * c; xy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c;
  }
  A /= 2; cx /= 6 * A; cy /= 6 * A;
  const sxx = xx / 12 / A - cx * cx, syy = yy / 12 / A - cy * cy, sxy = xy / 24 / A - cx * cy;
  const tr = sxx + syy, dt = Math.sqrt(Math.max(0, ((sxx - syy) / 2) ** 2 + sxy * sxy));
  const l1 = tr / 2 + dt, l2 = tr / 2 - dt;
  const major = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { ratio: Math.sqrt(Math.max(l2, 0) / l1), major, a: 2 * Math.sqrt(l1), b: 2 * Math.sqrt(Math.max(l2, 0)), c: [cx, cy] };
}
function hull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length > 1 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function minRect(pts) { // corners c0..c3; c0->c1 along u (length w), c1->c2 along n (length h)
  const h = hull(pts); let best = null;
  for (let i = 0; i < h.length; i++) {
    const e = sub(h[(i + 1) % h.length], h[i]), L = Math.hypot(e[0], e[1]); if (!L) continue;
    const u = [e[0] / L, e[1] / L], n = [-u[1], u[0]];
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const q of h) { const a = q[0] * u[0] + q[1] * u[1], b = q[0] * n[0] + q[1] * n[1]; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
    const ar = (a1 - a0) * (b1 - b0);
    if (!best || ar < best.ar) {
      const P = (a, b) => [a * u[0] + b * n[0], a * u[1] + b * n[1]];
      best = { ar, w: a1 - a0, h: b1 - b0, u, corners: [P(a0, b0), P(a1, b0), P(a1, b1), P(a0, b1)] };
    }
  }
  return best || { w: 0, h: 0, u: [1, 0], corners: [] };
}
function resample(p, n) {
  const L = perim(p), step = L / n, out = [];
  let i = 0, t = 0;
  for (let k = 0; k < n; k++) {
    const target = k * step;
    while (i < p.length) {
      const a = p[i], b = p[(i + 1) % p.length], d = dist(a, b);
      if (t + d >= target) { const f = d ? (target - t) / d : 0; out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]); break; }
      t += d; i++;
    }
  }
  return out;
}
function fitCircle(p) { // Kasa least squares
  if (!p || p.length < 3) return null;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sz = 0, sxz = 0, syz = 0; const n = p.length;
  for (const [x, y] of p) { const z = x * x + y * y; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sz += z; sxz += x * z; syz += y * z; }
  const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], B = [-sxz, -syz, -sz];
  const det = (M) => M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  const D = det(A); if (Math.abs(D) < 1e-12) return null;
  const col = (j) => A.map((r, i) => r.map((v, k) => (k === j ? B[i] : v)));
  const [a, b, c] = [det(col(0)) / D, det(col(1)) / D, det(col(2)) / D];
  const cx = -a / 2, cy = -b / 2, r2 = cx * cx + cy * cy - c; if (r2 <= 0) return null;
  const r = Math.sqrt(r2); let e = 0;
  for (const q of p) { const d = dist(q, [cx, cy]) - r; e += d * d; }
  return { cx, cy, r, rms: Math.sqrt(e / n) };
}
function inPoly(pt, p) {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function segProj(p, a, b) {
  const ab = sub(b, a), L2 = ab[0] * ab[0] + ab[1] * ab[1];
  const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / L2)) : 0;
  const q = [a[0] + ab[0] * t, a[1] + ab[1] * t];
  return { t, q, d: dist(p, q) };
}
function polyProj(p, pts, closed) {
  let best = { d: Infinity };
  const n = pts.length, m = closed ? n : n - 1;
  for (let i = 0; i < m; i++) { const r = segProj(p, pts[i], pts[(i + 1) % n]); if (r.d < best.d) best = r; }
  return best;
}
function nearest(A, B, Apx, Bpx) {
  let best = { d: Infinity };
  const run = (P, Q, Ppx, Qpx, swap) => {
    for (let i = 0; i < P.length; i++) for (let j = 0; j < Q.length; j++) {
      const r = segProj(P[i], Q[j], Q[(j + 1) % Q.length]);
      if (r.d < best.d) {
        const a = Qpx[j], b = Qpx[(j + 1) % Q.length], q = [a[0] + (b[0] - a[0]) * r.t, a[1] + (b[1] - a[1]) * r.t];
        best = { d: r.d, p: swap ? q : Ppx[i], q: swap ? Ppx[i] : q };
      }
    }
  };
  run(A, B, Apx, Bpx, false); run(B, A, Bpx, Apx, true);
  return best;
}
function lineX(a0, a1, b0, b1) { // intersection of two infinite lines (null if ~parallel)
  const d1 = sub(a1, a0), d2 = sub(b1, b0), den = d1[0] * d2[1] - d1[1] * d2[0];
  if (Math.abs(den) < 1e-9 * Math.hypot(...d1) * Math.hypot(...d2)) return null;
  const t = ((b0[0] - a0[0]) * d2[1] - (b0[1] - a0[1]) * d2[0]) / den;
  return [a0[0] + t * d1[0], a0[1] + t * d1[1]];
}
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  return h && [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}
const applyH = (H) => (p) => { const w = H[2][0] * p[0] + H[2][1] * p[1] + H[2][2]; return [(H[0][0] * p[0] + H[0][1] * p[1] + H[0][2]) / w, (H[1][0] * p[0] + H[1][1] * p[1] + H[1][2]) / w]; };

/* ================================================================== raw image px  <->  "world" px
   World = the photo with tilt removed (stretched back along the squashed direction) and then
   rotated by the user (straighten / rotate). Everything is stored in raw px and shown/measured
   in world px; rotation never changes a measurement, it only turns the view. */
let T = [[1, 0], [0, 1]], Ti = [[1, 0], [0, 1]];
const W = (p) => [T[0][0] * p[0] + T[0][1] * p[1], T[1][0] * p[0] + T[1][1] * p[1]];
const Rw = (p) => [Ti[0][0] * p[0] + Ti[0][1] * p[1], Ti[1][0] * p[0] + Ti[1][1] * p[1]];
const tiltActive = () => !perspective() && S.tilt.deg > 0.05;
function computeT() {
  let A = [[1, 0], [0, 1]];
  if (tiltActive()) {
    const k = 1 / Math.cos(rad(S.tilt.deg)), c = Math.cos(rad(S.tilt.dir)), s = Math.sin(rad(S.tilt.dir));
    A = [[c * c * k + s * s, c * s * (k - 1)], [c * s * (k - 1), s * s * k + c * c]];
  }
  const c = Math.cos(rad(S.rot || 0)), s = Math.sin(rad(S.rot || 0));
  T = [[c * A[0][0] - s * A[1][0], c * A[0][1] - s * A[1][1]], [s * A[0][0] + c * A[1][0], s * A[0][1] + c * A[1][1]]];
  const d = T[0][0] * T[1][1] - T[0][1] * T[1][0];
  Ti = [[T[1][1] / d, -T[0][1] / d], [-T[1][0] / d, T[0][0] / d]];
}

/* ================================================================== scale & units */
const card = () => S.data && S.data.card;
const ruler = () => S.data && S.data.ruler;
const rulerRow = () => ruler() && ruler().candidates[S.rulerIdx];
const perspective = () => S.scale.kind === 'card' || S.scale.kind === 'rect';
function mapper() {
  const sc = S.scale;
  // card / rectangle homographies are defined on raw px: undo the view rotation first
  if (sc.kind === 'card') { const H = applyH(card().H); return (p) => H(Rw(p)); }
  if (sc.kind === 'rect') { const H = applyH(S.rect.Hm); return (p) => H(Rw(p)); }
  if (sc.kind === 'ruler' || sc.kind === 'manual') { const k = sc.k; return (p) => [p[0] * k, p[1] * k]; }
  return (p) => p;
}
const scaled = () => S.scale.kind !== 'none';
function fmtLen(mm) {
  if (mm == null || !isFinite(mm)) return '–';
  if (!scaled()) return mm.toFixed(1) + ' px';
  const u = S.unit, v = u === 'mm' ? mm : u === 'cm' ? mm / 10 : mm / 25.4;
  return v.toFixed(u === 'mm' ? 2 : 3) + ' ' + u;
}
function fmtArea(a) {
  if (!scaled()) return Math.round(a).toLocaleString() + ' px²';
  const u = S.unit, v = u === 'mm' ? a : u === 'cm' ? a / 100 : a / 645.16;
  return v.toLocaleString(undefined, { maximumFractionDigits: u === 'mm' ? 1 : 3 }) + ' ' + u + '²';
}
const toMM = (v) => (S.unit === 'mm' ? v : S.unit === 'cm' ? v * 10 : v * 25.4);
const TICKS = { '1': ['1 mm', 10, '1 cm'], '0.5': ['0.5 mm', 20, '1 cm'], '1.5875': ['1/16 in', 16, '1 in'], '0.79375': ['1/32 in', 32, '1 in'], '3.175': ['1/8 in', 8, '1 in'] };

function refPx(ref) { // current world-px size of the manual reference
  if (!ref) return NaN;
  if (ref.kind === 'line') return dist(W(ref.a), W(ref.b));
  const s = S.byId.get(ref.id); if (!s) return ref.lastPx;
  const g = pxGeom(s);
  if (ref.dim === 'd') return g.circle ? 2 * g.circle.r : NaN;
  if (ref.dim === 'L') return Math.max(g.rect.w, g.rect.h);
  if (ref.dim === 'B') return Math.min(g.rect.w, g.rect.h);
  const p = s.prims && s.prims[ref.idx]; if (!p) return ref.lastPx;
  return p.t === 'line' ? dist(p.p[0], p.p[1]) : 2 * (fitCircle(p.pts) || { r: NaN }).r;
}
function setScale(kind) {
  const prevPersp = perspective();
  S.scale = { kind, k: 1 };
  if (perspective() !== prevPersp) rebuildWorld();
  updateK();
  clearMeasureCache(); buildScaleSelect(); updateTiltUI(); renderPanel(); draw();
  if (S.realSize) realSize(true);
}
function updateK() {
  if (S.scale.kind === 'ruler') { const c = rulerRow(); S.scale.k = +$('#tick').value / Math.hypot(...W(c.step)); }
  if (S.scale.kind === 'manual') { const px = refPx(S.manualRef); if (px > 0) S.manualRef.lastPx = px; S.scale.k = S.manualRef.mm / S.manualRef.lastPx; }
}
function clearMeasureCache() { S.cache.clear(); S.pairCache.clear(); }
function bestScale() { return card() ? 'card' : S.rect.Hm ? 'rect' : ruler() ? 'ruler' : S.manualRef ? 'manual' : 'none'; }
function buildScaleSelect() {
  const sel = $('#scale'), opts = [];
  if (card()) opts.push(['card', 'Credit card (fixes tilt too)']);
  if (S.rect.Hm) opts.push(['rect', 'Your rectangle (fixes tilt too)']);
  if (ruler()) opts.push(['ruler', 'Ruler / tape (auto-read)']);
  if (S.manualRef) opts.push(['manual', 'Your reference']);
  opts.push(['none', 'None yet (pixels)']);
  sel.innerHTML = opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  sel.value = S.scale.kind;
  const r = ruler(), isR = S.scale.kind === 'ruler';
  $('#tickRow').hidden = !isR;
  $('#rowRow').hidden = !isR || r.candidates.length < 2;
  if (r) {
    $('#row').innerHTML = r.candidates.map((c, i) => `<option value="${i}">Row ${i + 1}: ${c.period_px.toFixed(2)} px/tick, ${c.ticks} ticks (looks like ${c.tick_guess === '1mm' ? 'mm' : 'inch'})</option>`).join('');
    $('#row').value = S.rulerIdx;
  }
  const info = $('#scaleInfo');
  if (S.scale.kind === 'card') {
    const c = card().corners, L = (dist(c[0], c[1]) + dist(c[2], c[3])) / 2;
    info.textContent = `Found a card, nice. Measure things lying flat in the same plane as it. ≈ ${(85.6 / L).toFixed(4)} mm/px near the card.`;
  } else if (S.scale.kind === 'rect') {
    info.textContent = `Straightened using your ${fmtLen(S.rect.W)} × ${fmtLen(S.rect.H)} rectangle. Valid for things in its plane.`;
  } else if (isR) {
    const c = rulerRow(), [one, , big] = TICKS[$('#tick').value];
    info.innerHTML = `${c.ticks} ticks read → ${S.scale.k.toFixed(4)} mm/px. <b>Quick check:</b> on the image the red bar should span exactly ${one} and the blue bar ${big}.`;
  } else if (S.scale.kind === 'manual') {
    info.textContent = `${S.scale.k.toFixed(4)} mm/px from your reference.`;
  } else {
    info.textContent = S.data ? 'No reference yet. Select something of known size (or draw a line) and use it as reference, or use Rectangle ref for angled photos.' : '';
  }
}

/* ================================================================== shapes */
function fitOuter(raw, fit) {
  if (!fit) return raw;
  const p = fit.kind === 'ellipse' ? fit.pts : fit.outline;
  return p && p.length >= 3 ? p : raw;
}
function applyGeom(s) {
  const base = S.fitOn ? s.clean : s.raw, bh = S.fitOn ? s.cleanHoles : s.rawHoles;
  s.outer = base.map(W); s.holes = bh.map((h) => h.map(W));
  s.prims = S.fitOn && s.fit && s.fit.kind === 'prims'
    ? s.fit.prims.map((p) => (p.t === 'line' ? { t: 'line', p: p.p.map(W) } : { t: 'arc', pts: p.pts.map(W), draw: p.draw.map(W) }))
    : null;
  s.round = !!(S.fitOn && s.fit && s.fit.kind === 'ellipse');
  const xs = s.outer.map((p) => p[0]), ys = s.outer.map((p) => p[1]);
  s.bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  s.areaPx = Math.abs(area(s.outer));
}
function addShape(s) { applyGeom(s); S.shapes.push(s); S.byId.set(s.id, s); }
function ingest(sh) {
  const id = 's' + (++S.serial), num = S.serial, hf = sh.hole_fits || [];
  const s = { id, num, kind: 'shape', raw: sh.outer, rawHoles: sh.holes, fit: sh.fit,
    clean: fitOuter(sh.outer, sh.fit), cleanHoles: sh.holes.map((h, i) => fitOuter(h, hf[i])) };
  addShape(s);
  sh.holes.forEach((h, i) => addShape({ id: `${id}h${i}`, num, kind: 'hole', parent: id, raw: h, rawHoles: [], fit: hf[i], clean: fitOuter(h, hf[i]), cleanHoles: [] }));
  return s;
}
function refreshOrder() {
  S.order = S.shapes.slice().sort((a, b) => a.areaPx - b.areaPx);
  S.pxCache.clear(); clearMeasureCache();
}
function rebuildWorld() {
  S.crop = null; // the crop was drawn in the old view; it no longer lines up
  computeT();
  S.shapes.forEach(applyGeom); refreshOrder();
  if (S.autoFit) fit();
}
function removeShapes(pred) {
  const gone = new Set(S.shapes.filter(pred).map((s) => s.id));
  S.shapes.filter((s) => s.parent && gone.has(s.parent)).forEach((s) => gone.add(s.id));
  S.shapes = S.shapes.filter((s) => !gone.has(s.id));
  gone.forEach((id) => S.byId.delete(id));
  S.sel = S.sel.filter((id) => !gone.has(id));
  S.pins = S.pins.filter((p) => !gone.has(p.id) && !gone.has(p.a) && !gone.has(p.b));
  if (gone.has(S.hover)) S.hover = null;
}

/* ================================================================== measurements (mm) */
function pxGeom(sh) { // world-px geometry for drawing / snapping
  let g = S.pxCache.get(sh.id); if (g) return g;
  const c = fitCircle(resample(sh.outer, 200)), r = minRect(sh.outer);
  const a = Math.abs(area(sh.outer)), pr = perim(sh.outer);
  const long = r.w >= r.h, cs = r.corners;
  const axis = cs.length ? (long ? [mid(cs[0], cs[3]), mid(cs[1], cs[2])] : [mid(cs[0], cs[1]), mid(cs[3], cs[2])]) : null;
  g = { circle: c, rect: r, axis, isCircle: !!c && c.rms / c.r < 0.03 && (4 * Math.PI * a) / (pr * pr) > 0.85, c: centroid(sh.outer) };
  S.pxCache.set(sh.id, g); return g;
}
function dims(poly, fit, f) {
  const aO = Math.abs(area(poly)), pr = perim(poly), r = minRect(poly), c = fitCircle(resample(poly, 200));
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const d = { aO, pr, L: Math.max(r.w, r.h), B: Math.min(r.w, r.h),
    X: Math.max(...xs) - Math.min(...xs), Y: Math.max(...ys) - Math.min(...ys),
    isCircle: !!c && c.rms / c.r < 0.03 && (4 * Math.PI * aO) / (pr * pr) > 0.85, d: c ? 2 * c.r : null,
    prims: null, ellipse: null };
  const u = r.w >= r.h ? r.u : [-r.u[1], r.u[0]];
  d.axisDeg = ((deg(Math.atan2(u[1], u[0])) % 180) + 180) % 180; // 0 = horizontal
  d.tilted = Math.min(d.axisDeg, 180 - d.axisDeg, Math.abs(90 - d.axisDeg)) > 3;
  if (!S.fitOn || !fit) return d;
  if (fit.kind === 'ellipse') {
    if (d.B / d.L > 0.97 && c) { d.isCircle = true; d.d = 2 * c.r; } else { d.isCircle = false; d.ellipse = { L: d.L, B: d.B, avg: (d.L + d.B) / 2 }; }
  } else if (f) {
    d.isCircle = false;
    d.prims = fit.prims.map((p) => p.t === 'line' ? { t: 'line', len: dist(f(p.p[0]), f(p.p[1])) } : { t: 'arc', r: (fitCircle(p.pts.map(f)) || { r: NaN }).r });
  }
  return d;
}
function metrics(sh) {
  let m = S.cache.get(sh.id); if (m) return m;
  const f = mapper(), o = sh.outer.map(f), hs = sh.holes.map((h) => h.map(f));
  const fw = (p) => f(W(p)); // raw -> world -> mm (for primitives stored raw)
  const d = dims(o, sh.fit, fw);
  const holeShapes = S.shapes.filter((s) => s.parent === sh.id);
  m = { ...d, mapped: o, centroid: centroid(o),
    area: d.aO - hs.reduce((t, h) => t + Math.abs(area(h)), 0),
    holes: holeShapes.length ? holeShapes.map((h) => metrics(h)) : hs.map((h) => dims(h)) };
  S.cache.set(sh.id, m); return m;
}
function pair(a, b) {
  const key = a.id + '|' + b.id; let p = S.pairCache.get(key); if (p) return p;
  const ma = metrics(a), mb = metrics(b);
  const n = nearest(ma.mapped, mb.mapped, a.outer, b.outer);
  p = { cc: dist(ma.centroid, mb.centroid), edge: n.d, p: n.p, q: n.q };
  S.pairCache.set(key, p); return p;
}
const lineLen = (l) => { const f = mapper(); return dist(f(W(l.a)), f(W(l.b))); };
function sizeText(m) {
  if (m.isCircle) return 'Ø ' + fmtLen(m.d);
  if (m.ellipse) return `Oval ${fmtLen(m.ellipse.L)} × ${fmtLen(m.ellipse.B)}`;
  return `L ${fmtLen(m.L)} × B ${fmtLen(m.B)}`;
}
function primText(p) { return p.t === 'line' ? 'Edge ' + fmtLen(p.len) : 'Arc R ' + fmtLen(p.r); }

/* ================================================================== snapping (world px) */
function snapAt(pt) {
  if (S.altDown || !S.data) return { p: pt };
  const rP = 11 / S.view.s, rE = 7 / S.view.s;
  let best = null;
  const W8 = { corner: 0.8, centre: 1, 'arc centre': 1.1, 'axis end': 1.1, 'arc end': 1.4, midpoint: 1.5 };
  const tryPt = (q, kind) => { // weighted: corners win over midpoints / arc ends at similar distance
    const d = dist(q, pt), w = d * (W8[kind] || 1);
    if (d < rP && (!best || w < best.w)) best = { p: q, kind, d, w };
  };
  const near = S.shapes.filter((s) => pt[0] > s.bbox[0] - rP && pt[0] < s.bbox[2] + rP && pt[1] > s.bbox[1] - rP && pt[1] < s.bbox[3] + rP);
  for (const s of near) {
    const g = pxGeom(s);
    tryPt(s.round || g.isCircle ? (g.circle ? [g.circle.cx, g.circle.cy] : g.c) : g.c, 'centre');
    if (g.axis && !s.round && !g.isCircle) { tryPt(g.axis[0], 'axis end'); tryPt(g.axis[1], 'axis end'); }
    const ps = s.prims || [], size = Math.max(s.bbox[2] - s.bbox[0], s.bbox[3] - s.bbox[1]);
    ps.forEach((p, i) => {
      const a = ps[(i - 1 + ps.length) % ps.length], b = ps[(i + 1) % ps.length];
      const between = a.t === 'line' && b.t === 'line' && a !== b && p !== a;
      if (p.t === 'line') {
        const L = dist(p.p[0], p.p[1]);
        tryPt(p.p[0], 'corner'); tryPt(p.p[1], 'corner');
        if (L > 0.15 * size) tryPt(mid(p.p[0], p.p[1]), 'midpoint');
        // short chamfer-like stub between two edges: offer the point where the edges would meet
        if (L < 0.1 * size && between) { const X = lineX(a.p[0], a.p[1], b.p[0], b.p[1]); if (X && dist(X, mid(p.p[0], p.p[1])) < size * 0.1) tryPt(X, 'corner'); }
        return;
      }
      tryPt(p.draw[0], 'arc end'); tryPt(p.draw[p.draw.length - 1], 'arc end');
      const c = fitCircle(p.pts); if (c) tryPt([c.cx, c.cy], 'arc centre');
      // rounded corner between two straight edges: offer the point where the edges would meet
      if (between) { const X = lineX(a.p[0], a.p[1], b.p[0], b.p[1]); if (X) tryPt(X, 'corner'); }
    });
  }
  if (best) return best;
  for (const s of near) {
    for (const poly of [s.outer, ...s.holes]) { const r = polyProj(pt, poly, true); if (r.d < rE && (!best || r.d < best.d)) best = { p: r.q, kind: 'edge', d: r.d }; }
    const g = pxGeom(s);
    if (g.axis && !s.round && !g.isCircle) { const r = segProj(pt, g.axis[0], g.axis[1]); if (r.d < rE && (!best || r.d < best.d)) best = { p: r.q, kind: 'axis', d: r.d }; }
  }
  return best || { p: pt };
}
function stepLine(a, b) { // keep b on the line a->b but make its length a multiple of the snap step
  const step = toMM(+$('#snapStep').value);
  if (!(step > 0) || !scaled()) return b;
  const f = mapper(), L = dist(f(a), f(b)); if (!(L > 0)) return b;
  const Lq = Math.max(step, Math.round(L / step) * step);
  return [a[0] + (b[0] - a[0]) * (Lq / L), a[1] + (b[1] - a[1]) * (Lq / L)];
}

/* ================================================================== API */
function busy(text) { $('#busy').hidden = !text; if (text) $('#busy').textContent = text; }
let msgTimer = 0;
function flash(text, err) {
  const m = $('#msg'); m.innerHTML = text; m.hidden = !text; m.classList.toggle('err', !!err);
  clearTimeout(msgTimer); if (text && err) msgTimer = setTimeout(() => (m.hidden = true), 8000);
}
async function readJSON(res) {
  let d;
  try { d = await res.json(); } catch { throw new Error(`The server sent an unexpected reply (${res.status}).`); }
  if (d && d.error) throw new Error(d.error);
  if (!res.ok) throw new Error(`The server said no (${res.status}).`);
  return d;
}
const netMsg = (e) => (e instanceof TypeError ? "Can't reach the measuring server. It may have stopped: open the Snapesure shortcut again, then press Re-detect." : e.message);
const LOADING = ['Looking for shapes…', 'Squinting at pixels…', 'Finding edges…', 'Measuring twice…'];

// ---------------------------------------------------------------- online demo (GitHub Pages)
// No Python / AI on a static website: the sample photos come with pre-computed detection
// results (demo/*.json, made by tools/build_demo.py) and every measuring tool runs in the
// browser. Anything that needs the AI explains how to install the app instead.
const REPO = 'https://github.com/Sahib2008Bhatia/snapesure';
const DEMO = new URLSearchParams(location.search).has('demo') || location.protocol === 'file:' ||
  !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
const DEMO_FILES = ['topdown', 'angled', 'tilted', 'drawing'];
const demoName = (f) => f && DEMO_FILES.find((n) => (f.name || '').startsWith(n));
const installLink = `<a href="${REPO}#quick-start" target="_blank" rel="noopener">install Snapesure</a>`;
function demoOnly(what) {
  flash(`${what} needs the AI, which runs on your own computer. This online demo only has the sample photos. ` +
    `To use your own photos, ${installLink} (free, a few minutes).`, true);
}
async function analyzeDemo(file) {
  const n = demoName(file);
  if (!n) { demoOnly('Measuring your own photo'); return; }
  const token = ++analyzeToken;
  $('#drop').hidden = true; busy('Loading sample…'); flash('');
  try {
    const data = await readJSON(await fetch(`demo/${n}.json`));
    if (token !== analyzeToken) return;
    const prev = S.file; S.file = file;
    try { await load(data); } catch (e) { S.file = prev; throw e; }
    $('#rerun').disabled = false;
    $('#status').textContent = `Demo · ${data.shapes.length} shapes, pre-detected` + (data.model ? ` with the ${modelName(data.model)} model` : '');
    toast(`Sample loaded: ${data.shapes.length} shapes, pre-detected by the <b>${data.model ? modelName(data.model) || data.model : 'drawing'}</b> ${data.model ? 'model' : 'detector'}. Hover to measure.`, 6000);
  } catch (e) {
    flash('Could not load the sample: ' + netMsg(e), true);
    if (!S.data) $('#drop').hidden = false;
  } finally { if (token === analyzeToken) busy(null); }
}
let analyzeToken = 0;
function isImageFile(f) { return f && (f.type.startsWith('image/') || /\.(heic|heif|jpe?g|png|webp|bmp|tiff?|gif)$/i.test(f.name || '')); }
async function analyze(file) {
  if (DEMO) return analyzeDemo(file);
  if (!isImageFile(file)) { flash("That doesn't look like an image file. Use JPG, PNG, WebP, HEIC…", true); return; }
  const token = ++analyzeToken;
  $('#rerun').disabled = false;
  $('#drop').hidden = true; busy(LOADING[token % LOADING.length]); tip.hidden = true; flash('');
  const fd = new FormData();
  fd.append('file', file); fd.append('mode', $('#mode').value); fd.append('detail', $('#detail').value); fd.append('enhance', $('#enhance').value);
  try {
    if ($('#mode').value !== 'drawing' && S.model) { await ensureModel(); busy(LOADING[token % LOADING.length]); }
    fd.append('model', S.model || '');
    const data = await readJSON(await fetch('/api/analyze', { method: 'POST', body: fd }));
    if (token !== analyzeToken) return; // a newer photo was dropped meanwhile
    const prevFile = S.file;
    S.file = file;
    try { await load(data); } catch (e) { S.file = prevFile; throw e; }
    toast(data.model ? `Detected with <b>${modelName(data.model)}</b> model: ${data.shapes.length} shapes in ${data.seconds}s`
      : `${data.mode === 'drawing' ? 'Drawing mode' : 'Basic detection'}: ${data.shapes.length} shapes in ${data.seconds}s`);
    refreshModels(false);
  } catch (e) {
    if (token !== analyzeToken) return;
    flash('Hmm, that didn\'t work: ' + netMsg(e), true);
    if (!S.data) $('#drop').hidden = false;
  } finally { if (token === analyzeToken) busy(null); }
}
function load(data) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('The processed image could not be displayed.'));
    img.onload = () => {
      const sameImage = S.data && S.file === S.lastFile;
      S.lastFile = S.file;
      S.data = data; S.img = img; S.imageId = data.image_id; S.hover = null; S.sel = []; S.line = null;
      if (!sameImage) { S.manualRef = null; S.rect = { pts: [], W: null, H: null, Hm: null }; S.tilt = { deg: 0, dir: 0 }; S.rot = 0; S.crop = null; S.pins = []; }
      else S.pins = S.pins.filter((p) => p.kind === 'line'); // shapes were re-detected: their ids changed
      S.shapes = []; S.byId.clear(); S.serial = 0;
      if (data.ruler) {
        S.rulerIdx = data.ruler.default;
        $('#tick').value = data.ruler.candidates[S.rulerIdx].tick_guess === '1/16in' ? '1.5875' : '1';
      }
      const kind = sameImage && (S.scale.kind === 'rect' || S.scale.kind === 'manual') ? S.scale.kind : bestScale();
      S.scale = { kind, k: 1 }; computeT();
      const ids = data.shapes.map((sh) => ingest(sh).id);
      if (data.card) S.byId.get(ids[data.card.shape_id]).kind = 'card';
      if (data.ruler) S.byId.get(ids[data.ruler.shape_id]).kind = 'ruler';
      if (S.manualRef && S.manualRef.kind !== 'line') S.manualRef.id = null; // shape ids changed
      refreshOrder();
      $('#status').textContent = `${data.shapes.length} shapes in ${data.seconds}s · ${data.mode} · ${data.engine}`;
      if (data.note) flash(data.note);
      else if (data.blurry) flash(`This photo is a little blurry (sharpness ${data.blur}). ${data.enhanced ? 'I sharpened it for detection, but ' : ''}edges are less certain. A steadier, brighter shot measures better.`);
      $('#toolbar').hidden = false; $('#hintbar').hidden = false;
      S.autoFit = true; fit();
      setScale(kind); updateImageUI();
      $('#rectForm').hidden = S.rect.pts.length !== 4;
      resolve();
    };
    img.src = data.image;
  });
}
async function api(path, body, text) {
  if (DEMO) { demoOnly({ '/api/region': 'Re-detecting an area', '/api/point': 'Picking an object', '/api/circle': 'Snapping a circle' }[path] || 'This'); return null; }
  busy(text); flash('');
  try {
    return await readJSON(await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image_id: S.imageId, ...body }) }));
  } catch (e) { flash(netMsg(e), true); return null; } finally { busy(null); }
}
async function runBox(b) { // b in world px; the server wants raw px
  const cs = [b.a, [b.b[0], b.a[1]], b.b, [b.a[0], b.b[1]]].map(Rw);
  const box = [Math.min(...cs.map((p) => p[0])), Math.min(...cs.map((p) => p[1])), Math.max(...cs.map((p) => p[0])), Math.max(...cs.map((p) => p[1]))];
  const method = $('#boxMethod').value;
  if (method === 'ai' && !(await modelReady())) return;
  const d = await api('/api/region', { box, method, detail: $('#detail').value, model: S.model }, 'Taking a closer look…');
  if (!d) return;
  const wb = [Math.min(b.a[0], b.b[0]), Math.min(b.a[1], b.b[1]), Math.max(b.a[0], b.b[0]), Math.max(b.a[1], b.b[1])];
  const inside = (s) => s.bbox[0] >= wb[0] && s.bbox[1] >= wb[1] && s.bbox[2] <= wb[2] && s.bbox[3] <= wb[3];
  removeShapes((s) => (s.kind === 'shape' || s.kind === 'hole') && inside(s));
  d.shapes.forEach(ingest); refreshOrder();
  toast(`Found ${d.shapes.length} shapes in that area` + (d.model ? ` with <b>${modelName(d.model)}</b>` : ' (edges + circles)') + ` · ${d.seconds}s`);
  renderPanel(); draw();
}
async function modelReady() {
  try { await ensureModel(); return true; } catch (e) { flash(netMsg(e), true); return false; } finally { busy(null); }
}
async function runPoint(pt) {
  const r = Rw(pt);
  if (!(await modelReady())) return;
  const d = await api('/api/point', { x: r[0], y: r[1], model: S.model }, 'Outlining that object…');
  if (!d || !d.shapes.length) return;
  toast(`Outlined with <b>${modelName(d.model)}</b> · ${d.seconds}s`, 2500);
  const s = ingest(d.shapes[0]); refreshOrder();
  S.sel = [s.id]; renderPanel(); draw();
}
async function runCircle(c) {
  const rc = Rw(c.c), rr = [[c.r, 0], [0, c.r], [-c.r, 0], [0, -c.r]].reduce((t, o) => t + dist(Rw([c.c[0] + o[0], c.c[1] + o[1]]), rc), 0) / 4;
  const d = await api('/api/circle', { cx: rc[0], cy: rc[1], r: rr }, 'Snapping to the edge…');
  if (!d) return;
  const s = ingest(d.shapes[0]); refreshOrder();
  S.sel = [s.id]; renderPanel(); draw();
}

/* ================================================================== rectangle reference (stored raw) */
function orderCorners(pts) {
  const c = [pts.reduce((t, p) => t + p[0], 0) / 4, pts.reduce((t, p) => t + p[1], 0) / 4];
  const ang = (p) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  const sorted = pts.slice().sort((a, b) => ang(a) - ang(b));
  const i0 = sorted.indexOf(pts[0]);
  const rot = sorted.slice(i0).concat(sorted.slice(0, i0));
  S.rect.diag = rot[2] === pts[1]; // 2nd click was the opposite corner: which edge is W is ambiguous
  return rot[1] === pts[1] || rot[3] !== pts[1] ? rot : [rot[0], rot[3], rot[2], rot[1]];
}
function updateRectH() {
  const R = S.rect; if (!(R.W > 0 && R.H > 0) || R.pts.length !== 4) return;
  if (R.diag) { // put W on the edge pair that looks longer when W > H (and vice versa)
    const P = R.pts, a = dist(P[0], P[1]) + dist(P[2], P[3]), b = dist(P[1], P[2]) + dist(P[3], P[0]);
    if ((R.W > R.H) !== (a > b) && R.W !== R.H) R.pts = [P[1], P[2], P[3], P[0]];
    R.diag = false;
  }
  R.Hm = homography(R.pts, [[0, 0], [R.W, 0], [R.W, R.H], [0, R.H]]);
  if (S.scale.kind === 'rect') { clearMeasureCache(); renderPanel(); }
}

/* ================================================================== tilt UI */
function updateTiltUI() {
  const on = !perspective();
  $('#tiltDeg').disabled = $('#tiltDir').disabled = $('#tiltReset').disabled = !on;
  $('#tiltDeg').value = S.tilt.deg; $('#tiltDir').value = S.tilt.dir;
  $('#tiltDegOut').textContent = S.tilt.deg.toFixed(1) + '°';
  $('#tiltDirOut').textContent = Math.round(S.tilt.dir) + '°';
  $('#tiltBadge').hidden = !tiltActive(); $('#tiltBadge').textContent = S.tilt.deg.toFixed(1) + '°';
  $('#tiltNote').innerHTML = on
    ? 'Photo taken at an angle? Select a round hole and press <b>Fix tilt from this circle</b>, or dial it in here until round things look round.'
    : 'The card / rectangle already corrects the tilt for you.';
}
function setTilt(degV, dirV) {
  S.tilt = { deg: Math.max(0, Math.min(75, degV)), dir: ((dirV % 180) + 180) % 180 };
  rebuildWorld(); updateK(); clearMeasureCache(); updateTiltUI(); buildScaleSelect(); renderPanel(); draw();
  if (S.realSize) realSize(true);
}
function circleFix(s, knownD) {
  if (perspective()) { flash('The card / rectangle already corrects tilt. Switch Scale to the ruler or your own reference to use this.', true); return; }
  const raw = s.fit && s.fit.kind === 'ellipse' ? s.fit.pts : S.fitOn ? s.clean : s.raw;
  const m = moments(raw);
  if (m.ratio > 0.995) { flash('That one is already round. No tilt needed.'); return; }
  const minorDir = deg(m.major) + 90;
  setTilt(deg(Math.acos(m.ratio)), minorDir);
  $('#tiltBox').open = true;
  if (knownD > 0) {
    S.manualRef = { kind: 'shape', id: s.id, dim: 'd', mm: toMM(knownD) };
    setScale('manual');
  }
  flash(`Tilt ${S.tilt.deg.toFixed(1)}° worked out from that circle. Everything in the same plane is now straightened.` +
    (S.tilt.deg > 45 ? ' <b>That\'s a steep angle.</b> Make sure the shape really is a circle (not a slot or oval part), or press Reset tilt.' : ''));
}

/* ================================================================== view */
function resize() {
  const r = stage.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  stage.classList.toggle('compact', r.width < 760); // icon-only toolbar, smaller hint
  if (S.autoFit) fit(); else draw();
}
function fit() {
  leaveReal();
  if (!S.img) return;
  S.autoFit = true;
  const r = stage.getBoundingClientRect(), pad = 24, left = $('#toolbar').hidden ? 0 : $('#toolbar').offsetWidth + 12;
  const [x0, y0, x1, y1] = viewBounds();
  const s = Math.min((r.width - left - 2 * pad) / (x1 - x0), (r.height - 2 * pad - 40) / (y1 - y0));
  if (s > 0) S.view = { s, x: left + (r.width - left - (x1 - x0) * s) / 2 - x0 * s, y: pad + (r.height - 40 - 2 * pad - (y1 - y0) * s) / 2 - y0 * s };
  draw();
}
function imageBounds() { // world-space bounding box of the (rotated / tilt-corrected) photo
  const cs = [[0, 0], [S.data.width, 0], [S.data.width, S.data.height], [0, S.data.height]].map(W);
  return [Math.min(...cs.map((p) => p[0])), Math.min(...cs.map((p) => p[1])), Math.max(...cs.map((p) => p[0])), Math.max(...cs.map((p) => p[1]))];
}
const viewBounds = () => S.crop || imageBounds();
const inCrop = (s) => !S.crop || (s.bbox[2] > S.crop[0] && s.bbox[0] < S.crop[2] && s.bbox[3] > S.crop[1] && s.bbox[1] < S.crop[3]);
const toImg = (sx, sy) => [(sx - S.view.x) / S.view.s, (sy - S.view.y) / S.view.s]; // screen -> world
const toScr = (p) => [p[0] * S.view.s + S.view.x, p[1] * S.view.s + S.view.y];

function hit(pt) {
  if (S.crop && (pt[0] < S.crop[0] || pt[0] > S.crop[2] || pt[1] < S.crop[1] || pt[1] > S.crop[3])) return null;
  for (const s of S.order) {
    const b = s.bbox;
    if (pt[0] < b[0] || pt[0] > b[2] || pt[1] < b[1] || pt[1] > b[3]) continue;
    if (inPoly(pt, s.outer) && !s.holes.some((h) => inPoly(pt, h))) return s;
  }
  return null;
}
const primDist = (p, pt) => (p.t === 'line' ? segProj(pt, p.p[0], p.p[1]).d : polyProj(pt, p.draw, false).d);
function primAt(s, pt, tol) {
  if (!s || !s.prims) return -1;
  let best = -1, bd = tol;
  s.prims.forEach((p, i) => { const d = primDist(p, pt); if (d < bd) { bd = d; best = i; } });
  return best;
}
function edgeHit(pt, tol) {
  let best = null, bd = tol;
  for (const s of S.order) {
    const b = s.bbox; if (!s.prims || !inCrop(s) || pt[0] < b[0] - tol || pt[0] > b[2] + tol || pt[1] < b[1] - tol || pt[1] > b[3] + tol) continue;
    const i = primAt(s, pt, bd); if (i < 0) continue;
    bd = primDist(s.prims[i], pt); best = { s, i };
  }
  return best;
}
function handleAt(pt) {
  const R = S.rect, tol = 9 / S.view.s;
  if (R.pts.length !== 4) return -1;
  return R.pts.findIndex((p) => dist(W(p), pt) < tol);
}

/* ================================================================== drawing */
let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; render(); }); }
function path(poly) { poly.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); }
function shapePath(s) { ctx.beginPath(); path(s.outer); s.holes.forEach(path); }
function label(p, text, color = COL.dim, dy = 0) {
  const [x, y] = toScr(p);
  ctx.save(); ctx.setTransform(dprNow(), 0, 0, dprNow(), 0, 0);
  ctx.font = '600 12px system-ui, sans-serif';
  const w = ctx.measureText(text).width + 10;
  ctx.fillStyle = color; ctx.beginPath(); ctx.roundRect(x - w / 2, y - 10 + dy, w, 20, 5); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 0.5 + dy);
  ctx.restore();
}
function segLine(a, b, color, dash, width = 1.5) {
  ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
  ctx.strokeStyle = color; ctx.lineWidth = width / S.view.s; ctx.setLineDash(dash ? [5 / S.view.s, 4 / S.view.s] : []); ctx.stroke(); ctx.setLineDash([]);
}
function dot(p, r, color) { ctx.beginPath(); ctx.arc(p[0], p[1], r / S.view.s, 0, 2 * Math.PI); ctx.fillStyle = color; ctx.fill(); }
function drawPrim(p, color, width) {
  ctx.beginPath();
  if (p.t === 'line') { ctx.moveTo(...p.p[0]); ctx.lineTo(...p.p[1]); } else p.draw.forEach((q, i) => (i ? ctx.lineTo(...q) : ctx.moveTo(...q)));
  ctx.strokeStyle = color; ctx.lineWidth = width / S.view.s; ctx.stroke();
}
function arrow(a, b, color) { // line with arrowheads at both ends
  segLine(a, b, color, false, 1.5);
  const L = dist(a, b) || 1, u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [-u[1], u[0]], h = 7 / S.view.s, w = 3 / S.view.s;
  for (const [p, s] of [[a, 1], [b, -1]]) {
    ctx.beginPath(); ctx.moveTo(...p);
    ctx.lineTo(p[0] + s * u[0] * h + n[0] * w, p[1] + s * u[1] * h + n[1] * w);
    ctx.lineTo(p[0] + s * u[0] * h - n[0] * w, p[1] + s * u[1] * h - n[1] * w);
    ctx.closePath(); ctx.fillStyle = color; ctx.fill();
  }
}
function dimLine(a, b, out, text, color) { // CAD-style dimension, offset outward by 16 screen px
  const o = 16 / S.view.s, A = [a[0] + out[0] * o, a[1] + out[1] * o], B = [b[0] + out[0] * o, b[1] + out[1] * o];
  segLine(a, [A[0] + out[0] * 4 / S.view.s, A[1] + out[1] * 4 / S.view.s], color, false, 0.8);
  segLine(b, [B[0] + out[0] * 4 / S.view.s, B[1] + out[1] * 4 / S.view.s], color, false, 0.8);
  arrow(A, B, color);
  const m = mid(A, B), lo = 13 / S.view.s;
  label([m[0] + out[0] * lo, m[1] + out[1] * lo], text, color);
}
function drawDims(s, full) {
  const g = pxGeom(s), m = metrics(s);
  if (m.isCircle && g.circle) {
    const c = g.circle; arrow([c.cx - c.r, c.cy], [c.cx + c.r, c.cy], COL.dim);
    label([c.cx, c.cy - c.r], 'Ø ' + fmtLen(m.d), COL.dim, -14);
    return;
  }
  const cs = g.rect.corners; if (cs.length !== 4) return;
  const ctr = mid(cs[0], cs[2]);
  const outOf = (a, b) => { const q = mid(a, b), L = dist(q, ctr) || 1; return [(q[0] - ctr[0]) / L, (q[1] - ctr[1]) / L]; };
  const long = g.rect.w >= g.rect.h;
  const [la, lb] = long ? [cs[0], cs[1]] : [cs[1], cs[2]];
  const [ba, bb] = long ? [cs[1], cs[2]] : [cs[0], cs[1]];
  const nameL = m.ellipse ? 'a' : 'L', nameB = m.ellipse ? 'b' : 'B';
  dimLine(la, lb, outOf(la, lb), `${nameL} ${fmtLen(m.ellipse ? m.ellipse.L : m.L)}`, COL.dim);
  dimLine(ba, bb, outOf(ba, bb), `${nameB} ${fmtLen(m.ellipse ? m.ellipse.B : m.B)}`, COL.dim);
  if (full && m.tilted) { // horizontal / vertical extents too
    const [x0, y0, x1, y1] = s.bbox, gray = '#71717a';
    dimLine([x0, y1], [x1, y1], [0, 1], 'W ' + fmtLen(m.X), gray);
    dimLine([x1, y0], [x1, y1], [1, 0], 'H ' + fmtLen(m.Y), gray);
  }
}
function drawRuler() {
  const r = ruler(); if (!r || S.scale.kind !== 'ruler') return;
  const c = rulerRow(), [one, n, big] = TICKS[$('#tick').value];
  for (const p of c.pts) dot(W(p), 2.2, COL.red);
  const step = W(c.step), p0 = W(c.p0);
  const P = (k) => [p0[0] + k * step[0], p0[1] + k * step[1]];
  const L = Math.hypot(...step); let nv = [-step[1] / L, step[0] / L];
  const ctr = r.box.map(W).reduce((t, p) => [t[0] + p[0] / 4, t[1] + p[1] / 4], [0, 0]);
  const k0 = Math.max(c.kmin, Math.round((c.kmin + c.kmax) / 2 - n / 2)), k1 = Math.min(k0 + n, c.kmax);
  if ((P(k0)[0] - ctr[0]) * nv[0] + (P(k0)[1] - ctr[1]) * nv[1] < 0) nv = [-nv[0], -nv[1]];
  const bar = (a, b, off, color, text) => {
    const o = off / S.view.s, A = [a[0] + nv[0] * o, a[1] + nv[1] * o], B = [b[0] + nv[0] * o, b[1] + nv[1] * o];
    segLine(a, A, color, true, 1); segLine(b, B, color, true, 1);
    segLine(A, B, color, false, 3.5);
    const lo = 16 / S.view.s;
    label([(A[0] + B[0]) / 2 + nv[0] * lo, (A[1] + B[1]) / 2 + nv[1] * lo], text, color);
  };
  bar(P(k1 - 1), P(k1), 12, COL.red, one);
  bar(P(k0), P(k1), 44, COL.accent, k1 - k0 === n ? big : `${k1 - k0} ticks`);
}
function drawSnap() {
  const sn = S.snap; if (!sn || !sn.kind) return;
  const r = 6 / S.view.s;
  ctx.beginPath();
  if (sn.kind === 'corner' || sn.kind === 'axis end' || sn.kind === 'arc end') ctx.rect(sn.p[0] - r, sn.p[1] - r, 2 * r, 2 * r);
  else ctx.arc(sn.p[0], sn.p[1], r, 0, 2 * Math.PI);
  ctx.strokeStyle = COL.sel; ctx.lineWidth = 2 / S.view.s; ctx.stroke();
  label([sn.p[0], sn.p[1]], sn.kind, COL.sel, -20);
}
function render() {
  const dpr = devicePixelRatio || 1, v = S.view;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
  if (!S.img) return;
  ctx.setTransform(dpr * v.s, 0, 0, dpr * v.s, dpr * v.x, dpr * v.y);
  ctx.save(); ctx.transform(T[0][0], T[1][0], T[0][1], T[1][1], 0, 0);
  ctx.imageSmoothingEnabled = v.s < 2;
  ctx.drawImage(S.img, 0, 0);
  ctx.restore();
  const px = 1 / v.s;

  if (S.outlines) {
    ctx.lineWidth = px; ctx.strokeStyle = COL.outline;
    for (const s of S.shapes) if (s.kind === 'shape' || s.kind === 'hole') { shapePath(s); ctx.stroke(); }
  }
  for (const s of S.shapes) {
    if (s.kind !== 'card' && s.kind !== 'ruler') continue;
    const active = (s.kind === 'card' && S.scale.kind === 'card') || (s.kind === 'ruler' && S.scale.kind === 'ruler');
    shapePath(s); ctx.lineWidth = 2 * px; ctx.strokeStyle = active ? COL.ref : 'rgba(47,156,147,.5)';
    ctx.setLineDash([6 * px, 4 * px]); ctx.stroke(); ctx.setLineDash([]);
    label([s.bbox[0] + 22 * px, s.bbox[3]], s.kind, active ? COL.ref : '#8fc9c3', 14);
  }
  drawRuler();
  const R = S.rect;
  if (R.pts.length) {
    const P = R.pts.map(W);
    ctx.beginPath(); P.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p)));
    if (P.length === 4) ctx.closePath();
    ctx.strokeStyle = COL.ref; ctx.lineWidth = 2 * px; ctx.setLineDash(R.Hm ? [] : [6 * px, 4 * px]); ctx.stroke(); ctx.setLineDash([]);
    P.forEach((p, i) => { dot(p, 6, '#fff'); dot(p, 4, COL.ref); label([p[0], p[1]], String(i + 1), COL.ref, -18); });
    if (P.length === 4) {
      label(mid(P[0], P[1]), R.W ? 'W ' + fmtLen(R.W) : 'W', COL.ref);
      label(mid(P[1], P[2]), R.H ? 'H ' + fmtLen(R.H) : 'H', COL.ref);
    }
  }
  for (const id of S.sel) {
    const s = S.byId.get(id); if (!s) continue;
    shapePath(s); ctx.fillStyle = 'rgba(201,78,141,.16)'; ctx.fill('evenodd');
    ctx.lineWidth = 2 * px; ctx.strokeStyle = COL.sel; ctx.stroke();
  }
  S.pins.forEach(drawPin);
  if (S.sel.length === 1 && S.tool === 'select') drawDims(S.byId.get(S.sel[0]), true);
  const h = S.hover && S.byId.get(S.hover);
  if (h && S.tool === 'select') {
    shapePath(h); ctx.fillStyle = 'rgba(81,69,154,.14)'; ctx.fill('evenodd');
    ctx.lineWidth = 2 * px; ctx.strokeStyle = COL.accent; ctx.stroke();
    if (h.prims) {
      h.prims.forEach((p) => dot(p.t === 'line' ? p.p[0] : p.draw[0], 2.5, COL.accent));
      if (S.hoverPrim >= 0) drawPrim(h.prims[S.hoverPrim], COL.red, 4);
    }
    if (S.hoverPrim < 0 && !S.sel.includes(h.id)) drawDims(h, false);
  }
  if (S.sel.length === 2) {
    const [a, b] = S.sel.map((id) => S.byId.get(id)), p = pair(a, b), ga = pxGeom(a), gb = pxGeom(b);
    segLine(ga.c, gb.c, COL.sel, true);
    if (p.p && p.edge > 0) segLine(p.p, p.q, COL.dim);
    label(mid(ga.c, gb.c), '↔ ' + fmtLen(p.cc), COL.sel, -14);
    if (p.p && p.edge > 0) label(mid(p.p, p.q), 'gap ' + fmtLen(p.edge), COL.dim, 14);
  }
  if (S.line) drawLineMeasure(S.line, COL.sel);
  const d = S.drag;
  if (d && (d.kind === 'box' || d.kind === 'crop')) { ctx.beginPath(); ctx.rect(d.a[0], d.a[1], d.b[0] - d.a[0], d.b[1] - d.a[1]); ctx.strokeStyle = COL.accent; ctx.lineWidth = 1.5 * px; ctx.setLineDash([6 * px, 4 * px]); ctx.stroke(); ctx.setLineDash([]); }
  if (d && d.kind === 'circle') { ctx.beginPath(); ctx.arc(d.c[0], d.c[1], d.r, 0, 2 * Math.PI); ctx.strokeStyle = COL.accent; ctx.lineWidth = 1.5 * px; ctx.setLineDash([6 * px, 4 * px]); ctx.stroke(); ctx.setLineDash([]); dot(d.c, 3, COL.accent); }
  drawCropMask();
  if (S.tool === 'level') {
    const L = d && d.kind === 'level' && dist(d.a, d.b) * S.view.s > 4 ? d : !d ? S.levelHover : null;
    if (L) {
      segLine(L.a, L.b, COL.red, false, 4);
      const ang = levelAngle(L.a, L.b);
      label(mid(L.a, L.b), d ? `${Math.abs(ang.delta).toFixed(1)}° → ${ang.target}` : `click to make this ${ang.target}`, COL.red, -18);
    }
  }
  drawSnap();
}
function drawLineMeasure(l, color) {
  const px = 1 / S.view.s, a = W(l.a), b = W(l.b);
  segLine(a, b, color, false, 2);
  const n = sub(b, a), L = Math.hypot(n[0], n[1]) || 1, t = [(-n[1] / L) * 6 * px, (n[0] / L) * 6 * px];
  for (const e of [a, b]) segLine([e[0] - t[0], e[1] - t[1]], [e[0] + t[0], e[1] + t[1]], color, false, 2);
  label(mid(a, b), fmtLen(lineLen(l)), color, -16);
}
function drawPin(p) { // a measurement the user chose to keep on the image (and in the download)
  if (p.kind === 'line') { drawLineMeasure(p, COL.sel); return; }
  if (p.kind === 'shape') {
    const s = S.byId.get(p.id); if (!s) return;
    shapePath(s); ctx.lineWidth = 2 / S.view.s; ctx.strokeStyle = COL.accent; ctx.stroke();
    drawDims(s, true); return;
  }
  const a = S.byId.get(p.a), b = S.byId.get(p.b); if (!a || !b) return;
  const pr = pair(a, b), ga = pxGeom(a), gb = pxGeom(b);
  segLine(ga.c, gb.c, COL.sel, true, 2);
  if (pr.p && pr.edge > 0) segLine(pr.p, pr.q, COL.dim); // lines first, labels on top
  label(mid(ga.c, gb.c), '↔ ' + fmtLen(pr.cc), COL.sel, -14);
  if (pr.p && pr.edge > 0) label(mid(pr.p, pr.q), 'gap ' + fmtLen(pr.edge), COL.dim, 14);
}
function drawCropMask() {
  if (!S.crop) return;
  const [x0, y0, x1, y1] = S.crop, B = 1e7;
  ctx.beginPath(); ctx.rect(-B, -B, 2 * B, 2 * B); ctx.rect(x0, y0, x1 - x0, y1 - y0);
  ctx.fillStyle = 'rgba(246,245,250,.9)'; ctx.fill('evenodd');
  ctx.strokeStyle = COL.accent; ctx.lineWidth = 1.5 / S.view.s; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
}

/* ================================================================== panels */
const kv = (k, v) => `<div class="kv"><span>${k}</span><b>${v}</b></div>`;
const sub_ = (t) => `<div class="sub">${t}</div>`;
function typeName(s, m) {
  return s.kind === 'hole' ? 'Hole' : s.kind === 'card' ? 'Credit card' : s.kind === 'ruler' ? 'Ruler' : m.isCircle ? 'Circle' : m.ellipse ? 'Oval' : 'Shape';
}
function describe(s) {
  const m = metrics(s), rows = [kv('Type', `${typeName(s, m)} #${s.num}`)];
  if (m.isCircle) rows.push(kv('Diameter', fmtLen(m.d)));
  if (m.ellipse) {
    rows.push(kv('Long × short axis', `${fmtLen(m.ellipse.L)} × ${fmtLen(m.ellipse.B)}`));
    rows.push(kv('Average of axes', fmtLen(m.ellipse.avg)));
    if (!perspective()) rows.push(`<div class="muted small">A tilted circle? Its real Ø ≈ the long axis (${fmtLen(m.ellipse.L)}). Fix the tilt below for an exact value.</div>`);
  }
  if (!m.isCircle) {
    rows.push(sub_(m.tilted ? `Along its own axis (${Math.round(m.axisDeg)}°)` : 'Size'));
    rows.push(kv('Length L', fmtLen(m.L)), kv('Breadth B', fmtLen(m.B)));
    if (m.tilted) rows.push(sub_('Horizontal × vertical'), kv('Width W', fmtLen(m.X)), kv('Height H', fmtLen(m.Y)));
  } else rows.push(kv('Width × height', `${fmtLen(m.X)} × ${fmtLen(m.Y)}`));
  rows.push(sub_('Other'), kv('Area', fmtArea(m.area)), kv('Perimeter', fmtLen(m.pr)));
  if (m.prims) {
    const lines = m.prims.filter((p) => p.t === 'line'), arcs = m.prims.filter((p) => p.t === 'arc');
    if (lines.length) rows.push(kv(`Edges (${lines.length})`, lines.slice(0, 10).map((p) => fmtLen(p.len)).join('<br>')));
    if (arcs.length) rows.push(kv(`Arcs (${arcs.length})`, arcs.slice(0, 10).map((p) => 'R ' + fmtLen(p.r)).join('<br>')));
  }
  if (m.holes.length) rows.push(kv(`Holes (${m.holes.length})`, m.holes.slice(0, 8).map(sizeText).join('<br>')));
  return rows.join('');
}
function tipFor(s) {
  const m = metrics(s), lines = [];
  if (S.hoverPrim >= 0 && m.prims) return '<b>' + primText(m.prims[S.hoverPrim]) + '</b><br><span class="dim">' + sizeText(m) + '</span>';
  if (m.isCircle) lines.push('<b>Ø ' + fmtLen(m.d) + '</b>');
  else if (m.ellipse) lines.push(`<b>Oval ${fmtLen(m.ellipse.L)} × ${fmtLen(m.ellipse.B)}</b>`, `average ${fmtLen(m.ellipse.avg)}`);
  else {
    lines.push(`<b>L ${fmtLen(m.L)} × B ${fmtLen(m.B)}</b>${m.tilted ? ' <span class="dim">along its axis</span>' : ''}`);
    if (m.tilted) lines.push(`W ${fmtLen(m.X)} × H ${fmtLen(m.Y)} <span class="dim">horizontal × vertical</span>`);
  }
  lines.push('<span class="dim">Area ' + fmtArea(m.area) + '</span>');
  if (m.holes.length) lines.push(m.holes.length + ' hole' + (m.holes.length > 1 ? 's' : '') + ': ' + m.holes.slice(0, 3).map(sizeText).join(', '));
  if (m.prims) lines.push('<span class="dim">hover an edge to measure just that edge</span>');
  if (!scaled()) lines.push('<span class="dim">no scale yet: sizes in pixels</span>');
  return lines.join('<br>');
}
function renderPanel() {
  const info = $('#info'), form = $('#refForm'), dim = $('#refDim');
  $$('.unitLbl').forEach((e) => (e.textContent = S.unit));
  $('#snapLbl').textContent = `Snap step (${S.unit})`;
  let html = '', opts = [], roundSel = null;
  if (S.line && !S.sel.length) {
    html = kv('Line', fmtLen(lineLen(S.line)));
    opts = [['line', 'Line length', dist(W(S.line.a), W(S.line.b))]];
  } else if (S.sel.length === 1) {
    const s = S.byId.get(S.sel[0]); html = describe(s);
    const g = pxGeom(s), m = metrics(s);
    if (m.isCircle || m.ellipse) roundSel = s;
    if (g.circle && (m.isCircle || m.ellipse)) opts.push(['d', m.ellipse ? 'Average Ø (oval)' : 'Diameter', 2 * g.circle.r]);
    opts.push(['L', 'Length L', Math.max(g.rect.w, g.rect.h)], ['B', 'Breadth B', Math.min(g.rect.w, g.rect.h)]);
    (s.prims || []).slice(0, 12).forEach((p, i) => opts.push(p.t === 'line' ? [`p${i}`, `Edge ${i + 1}`, dist(p.p[0], p.p[1])] : [`p${i}`, `Arc ${i + 1} (Ø)`, 2 * (fitCircle(p.pts) || { r: NaN }).r]));
  } else if (S.sel.length === 2) {
    const [a, b] = S.sel.map((id) => S.byId.get(id)), p = pair(a, b);
    html = kv('Centre to centre', fmtLen(p.cc)) + kv('Nearest edges (gap)', fmtLen(p.edge)) + sub_('Shape A') + describe(a) + sub_('Shape B') + describe(b);
  } else {
    html = S.data ? 'Hover a shape to see its size. Click it for the full breakdown.' : 'Load a photo to get started.';
  }
  info.innerHTML = html; info.classList.toggle('muted', !S.sel.length && !S.line);
  $('#keepBtn').hidden = !(S.sel.length || S.line);
  $('#circleForm').hidden = !roundSel;
  form.hidden = !opts.length;
  if (opts.length) {
    const prev = dim.value;
    dim.innerHTML = opts.map(([k, t, px]) => `<option value="${k}" data-px="${px}">${t} (${px.toFixed(1)} px)</option>`).join('');
    if (opts.some((o) => o[0] === prev)) dim.value = prev;
  }
}

/* ================================================================== input */
let down = null, spaceDown = false;
function setTool(t) {
  S.tool = t; S.drag = null; S.snap = null; S.levelHover = null;
  $$('#toolbar button[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
  $('#hintbar').innerHTML = HINTS[t];
  cv.style.cursor = t === 'select' ? 'default' : 'crosshair';
  S.hover = null; tip.hidden = true; draw();
}
const usesSnap = () => S.tool === 'line' || S.tool === 'rect';
cv.addEventListener('pointerdown', (e) => {
  if (!S.img) return;
  cv.setPointerCapture(e.pointerId);
  const pt = toImg(e.offsetX, e.offsetY);
  down = { x: e.offsetX, y: e.offsetY, vx: S.view.x, vy: S.view.y, moved: false, shift: e.shiftKey,
    pan: e.button === 1 || e.button === 2 || spaceDown };
  if (down.pan) return;
  const hi = handleAt(pt);
  if (hi >= 0) { down.handle = hi; return; }
  if (S.tool === 'line') { const a = snapAt(pt).p; S.line = { a: Rw(a), b: Rw(a) }; S.sel = []; down.act = 'line'; }
  else if (S.tool === 'level') { const a = snapAt(pt).p; S.drag = { kind: 'level', a, b: a }; down.act = 'level'; }
  else if (S.tool === 'crop') { S.drag = { kind: 'crop', a: pt, b: pt }; down.act = 'crop'; }
  else if (S.tool === 'box') { S.drag = { kind: 'box', a: pt, b: pt }; down.act = 'box'; }
  else if (S.tool === 'circle') { S.drag = { kind: 'circle', c: pt, r: 0 }; down.act = 'circle'; }
});
cv.addEventListener('pointermove', (e) => {
  if (!S.img) return;
  S.altDown = e.altKey;
  const pt = toImg(e.offsetX, e.offsetY);
  if (down) {
    if (Math.hypot(e.offsetX - down.x, e.offsetY - down.y) > 4) down.moved = true;
    if (down.handle != null) { S.snap = snapAt(pt); S.rect.pts[down.handle] = Rw(S.snap.p); updateRectH(); draw(); return; }
    if (down.act === 'line') {
      S.snap = snapAt(pt);
      const a = W(S.line.a), b = S.snap.kind && S.snap.kind !== 'edge' && S.snap.kind !== 'axis' ? S.snap.p : stepLine(a, S.snap.p);
      S.line.b = Rw(b); renderPanel(); draw(); return;
    }
    if (down.act === 'level') { S.snap = snapAt(pt); S.drag.b = S.snap.p; draw(); return; }
    if (down.act === 'box' || down.act === 'crop') { S.drag.b = pt; draw(); return; }
    if (down.act === 'circle') { S.drag.r = dist(S.drag.c, pt); draw(); return; }
    if (down.moved && (down.pan || S.tool === 'select' || S.tool === 'point' || S.tool === 'rect')) {
      down.panned = true; S.autoFit = false;
      S.view.x = down.vx + e.offsetX - down.x; S.view.y = down.vy + e.offsetY - down.y; tip.hidden = true; draw(); return;
    }
  }
  if (usesSnap()) { S.snap = snapAt(pt); draw(); }
  if (S.tool === 'level') { const L = levelEdgeAt(pt); if (JSON.stringify(L) !== JSON.stringify(S.levelHover)) { S.levelHover = L; draw(); } }
  cv.style.cursor = handleAt(pt) >= 0 ? 'move' : S.tool === 'select' ? 'default' : 'crosshair';
  if (S.tool !== 'select') return;
  let s = hit(pt), pi = -1;
  const tol = 7 / S.view.s;
  if (s) pi = primAt(s, pt, tol);
  if (pi < 0) { const eh = edgeHit(pt, tol); if (eh) { s = eh.s; pi = eh.i; } }
  const id = s ? s.id : null;
  if (id !== S.hover || pi !== S.hoverPrim) { S.hover = id; S.hoverPrim = pi; draw(); }
  if (s) {
    tip.innerHTML = tipFor(s); tip.hidden = false;
    const r = stage.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = Math.min(e.offsetX + 18, r.width - tw - 8) + 'px';
    tip.style.top = Math.min(e.offsetY + 18, r.height - th - 8) + 'px';
  } else tip.hidden = true;
});
cv.addEventListener('pointerup', (e) => {
  if (!down) return;
  const d = down; down = null;
  const pt = toImg(e.offsetX, e.offsetY);
  if (d.handle != null) { S.snap = null; updateRectH(); renderPanel(); draw(); return; }
  if (d.act === 'line') { if (S.line && dist(S.line.a, S.line.b) < 2) S.line = null; renderPanel(); draw(); return; }
  if (d.act === 'level') {
    const L = S.drag; S.drag = null; S.snap = null;
    if (L && dist(L.a, L.b) * S.view.s > 6) applyLevel(L.a, L.b);
    else if (S.levelHover) applyLevel(S.levelHover.a, S.levelHover.b);
    else { flash('No straight edge there. Drag a line along the edge you want level instead.'); draw(); }
    return;
  }
  if (d.act === 'crop') { const b = S.drag; S.drag = null; draw(); if (b) applyCrop(b.a, b.b); return; }
  if (d.act === 'box') { const b = S.drag; S.drag = null; draw(); if (b && Math.abs(b.a[0] - b.b[0]) > 8 && Math.abs(b.a[1] - b.b[1]) > 8) runBox(b); return; }
  if (d.act === 'circle') { const c = S.drag; S.drag = null; draw(); if (c && c.r > 3) runCircle(c); return; }
  if (d.panned || d.pan) return;
  if (S.tool === 'point') { runPoint(pt); return; }
  if (S.tool === 'rect') {
    if (S.rect.pts.length >= 4) {
      S.rect = { pts: [], W: null, H: null, Hm: null }; $('#rectForm').hidden = true;
      if (S.scale.kind === 'rect') setScale(bestScale());
    }
    S.rect.pts.push(Rw(snapAt(pt).p));
    if (S.rect.pts.length === 4) { S.rect.pts = orderCorners(S.rect.pts); $('#rectForm').hidden = false; $('#rectW').focus(); }
    draw(); return;
  }
  if (S.tool !== 'select') return;
  const s = S.hover ? S.byId.get(S.hover) : hit(pt);
  if (!s) S.sel = [];
  else if (d.shift && S.sel.length && !S.sel.includes(s.id)) S.sel = [S.sel[S.sel.length - 1], s.id];
  else S.sel = S.sel.length === 1 && S.sel[0] === s.id ? [] : [s.id];
  S.line = null; renderPanel(); draw();
});
cv.addEventListener('pointerleave', () => { tip.hidden = true; S.snap = null; if (S.hover) S.hover = null; draw(); });
cv.addEventListener('contextmenu', (e) => e.preventDefault());
cv.addEventListener('wheel', (e) => {
  if (!S.img) return; e.preventDefault(); S.autoFit = false; leaveReal();
  const f = Math.exp(-e.deltaY * 0.0015), s = Math.min(60, Math.max(0.02, S.view.s * f)), k = s / S.view.s;
  S.view.x = e.offsetX - (e.offsetX - S.view.x) * k; S.view.y = e.offsetY - (e.offsetY - S.view.y) * k; S.view.s = s;
  tip.hidden = true; draw();
}, { passive: false });
cv.addEventListener('dblclick', fit);

$$('#toolbar button[data-t]').forEach((b) => {
  b.title = HINTS[b.dataset.t].replace(/<[^>]+>/g, '');
  b.onclick = () => setTool(b.dataset.t);
});
const KEYS = { v: 'select', l: 'line', b: 'box', p: 'point', c: 'circle', r: 'rect', h: 'level', x: 'crop' };
addEventListener('keydown', (e) => {
  if (e.key === 'Alt') { S.altDown = true; e.preventDefault(); }
  const t = e.target;
  if ((t && t.matches && t.matches('input, select, textarea')) || e.ctrlKey || e.metaKey || !e.key) return;
  const k = e.key.toLowerCase();
  if (e.key === ' ') { spaceDown = true; e.preventDefault(); }
  else if (e.key === 'Escape' && !$('#calib').hidden) $('#calib').hidden = true;
  else if (e.key === 'Escape') { down = null; S.sel = []; S.line = null; setTool('select'); renderPanel(); }
  else if (KEYS[k]) setTool(KEYS[k]);
  else if (k === 'f') fit();
  else if (k === '1') $('#realBtn').click();
  else if (k === 'k' && S.img) keepCurrent();
  else if (k === 'o') { $('#outlines').checked = S.outlines = !S.outlines; draw(); }
});
addEventListener('keyup', (e) => { if (e.key === ' ') spaceDown = false; if (e.key === 'Alt') S.altDown = false; });

$('#choose').onclick = () => $('#file').click();
$('#file').onchange = (e) => e.target.files[0] && analyze(e.target.files[0]);
$('#rerun').onclick = () => S.file && analyze(S.file);
$$('#samples a').forEach((a) => (a.onclick = async (e) => {
  e.preventDefault();
  if (DEMO) { analyze(new File([], a.dataset.s)); return; }
  const blob = await (await fetch('samples/' + a.dataset.s)).blob();
  analyze(new File([blob], a.dataset.s, { type: blob.type }));
}));
$('#outlines').onchange = (e) => { S.outlines = e.target.checked; draw(); };
$('#fitOn').onchange = (e) => { S.fitOn = e.target.checked; S.shapes.forEach(applyGeom); refreshOrder(); if (S.scale.kind === 'manual') updateK(); renderPanel(); draw(); };
$('#scale').onchange = (e) => setScale(e.target.value);
$('#tick').onchange = () => setScale('ruler');
$('#row').onchange = (e) => {
  S.rulerIdx = +e.target.value;
  $('#tick').value = rulerRow().tick_guess === '1/16in' ? '1.5875' : '1';
  setScale('ruler');
};
$$('#units button').forEach((b) => (b.onclick = () => {
  S.unit = b.dataset.u; $$('#units button').forEach((x) => x.classList.toggle('on', x === b));
  buildScaleSelect(); renderPanel(); draw();
}));
$('#refSet').onclick = () => {
  const key = $('#refDim').value, val = parseFloat($('#refVal').value);
  if (!(val > 0)) { $('#refVal').focus(); return; }
  S.manualRef = key === 'line' ? { kind: 'line', a: S.line.a, b: S.line.b, mm: toMM(val) }
    : { kind: 'shape', id: S.sel[0], dim: key[0] === 'p' ? 'prim' : key, idx: key[0] === 'p' ? +key.slice(1) : null, mm: toMM(val) };
  setScale('manual');
  flash('Scale set. Everything is in real units now.');
};
$('#refVal').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#refSet').click(); });
$('#circleSet').onclick = () => { const s = S.byId.get(S.sel[0]); if (s) circleFix(s, parseFloat($('#circleD').value)); };
$('#rectSet').onclick = () => {
  const Wv = parseFloat($('#rectW').value), Hv = parseFloat($('#rectH').value);
  if (!(Wv > 0) || !(Hv > 0)) { (Wv > 0 ? $('#rectH') : $('#rectW')).focus(); return; }
  S.rect.W = toMM(Wv); S.rect.H = toMM(Hv); updateRectH();
  if (!S.rect.Hm) { flash('Those 4 corners don\'t make a usable rectangle. Try again?', true); return; }
  setScale('rect'); setTool('select');
};
['#rectW', '#rectH'].forEach((s) => $(s).addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#rectSet').click(); }));
$('#rectClear').onclick = () => { S.rect = { pts: [], W: null, H: null, Hm: null }; $('#rectForm').hidden = true; setScale(S.scale.kind === 'rect' ? bestScale() : S.scale.kind); };
$('#tiltDeg').oninput = (e) => setTilt(+e.target.value, S.tilt.dir);
$('#tiltDir').oninput = (e) => setTilt(S.tilt.deg, +e.target.value);
$('#tiltReset').onclick = () => setTilt(0, 0);

// ---------------------------------------------------------------- rotate / straighten / crop / keep / download
const normAng = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
function levelAngle(a, b) { // turn needed so a->b becomes level or upright, whichever is nearer
  const ang = deg(Math.atan2(b[1] - a[1], b[0] - a[0]));
  let h = normAng(-ang); if (Math.abs(h) > 90) h = normAng(h + 180);
  let v = normAng(90 - ang); if (Math.abs(v) > 90) v = normAng(v + 180);
  return Math.abs(h) <= Math.abs(v) ? { delta: h, target: 'level' } : { delta: v, target: 'upright' };
}
function setRotation(r) {
  S.rot = Math.abs(normAng(r)) < 1e-9 ? 0 : normAng(r);
  S.autoFit = true;
  rebuildWorld(); updateK(); clearMeasureCache(); buildScaleSelect(); renderPanel(); updateImageUI(); draw();
}
function levelEdgeAt(pt) { // the detected straight edge (or a long part's axis) under the pointer
  const tol = 10 / S.view.s; let best = null, bd = tol;
  for (const s of S.order) {
    if (!inCrop(s)) continue;
    const b = s.bbox; if (pt[0] < b[0] - tol || pt[0] > b[2] + tol || pt[1] < b[1] - tol || pt[1] > b[3] + tol) continue;
    for (const p of s.prims || []) {
      if (p.t !== 'line' || dist(p.p[0], p.p[1]) * S.view.s < 25) continue;
      const d = segProj(pt, p.p[0], p.p[1]).d; if (d < bd) { bd = d; best = { a: p.p[0], b: p.p[1] }; }
    }
  }
  if (best) return best;
  const s = hit(pt); // inside a long part (rod, ruler, bar): use its own axis
  if (s && !s.round) {
    const g = pxGeom(s), lo = Math.min(g.rect.w, g.rect.h);
    if (g.axis && lo > 0 && Math.max(g.rect.w, g.rect.h) / lo > 1.5) return { a: g.axis[0], b: g.axis[1] };
  }
  return null;
}
function applyLevel(a, b) {
  if (dist(a, b) * S.view.s < 4) return;
  const { delta, target } = levelAngle(a, b), prev = S.rot;
  setRotation(S.rot + delta); S.levelHover = null; setTool('select');
  toast(`Rotated ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}° so that line is ${target}. <a href="#" id="undoRot">Undo</a>`, 9000);
  $('#undoRot').onclick = (e) => { e.preventDefault(); setRotation(prev); $('#toast').hidden = true; };
}
function applyCrop(a, b) {
  const [ix0, iy0, ix1, iy1] = imageBounds();
  const x0 = Math.max(ix0, Math.min(a[0], b[0])), x1 = Math.min(ix1, Math.max(a[0], b[0]));
  const y0 = Math.max(iy0, Math.min(a[1], b[1])), y1 = Math.min(iy1, Math.max(a[1], b[1]));
  if ((x1 - x0) * S.view.s < 10 || (y1 - y0) * S.view.s < 10) return;
  const prev = S.crop;
  S.crop = [x0, y0, x1, y1]; S.autoFit = true; fit(); setTool('select'); updateImageUI();
  toast('Cropped. The downloads use this area. <a href="#" id="undoCrop">Undo</a>', 8000);
  $('#undoCrop').onclick = (e) => { e.preventDefault(); S.crop = prev; S.autoFit = true; fit(); updateImageUI(); $('#toast').hidden = true; };
}
function keepCurrent() {
  let pin = null;
  if (S.sel.length === 2) pin = { kind: 'pair', a: S.sel[0], b: S.sel[1] };
  else if (S.sel.length === 1) pin = { kind: 'shape', id: S.sel[0] };
  else if (S.line) pin = { kind: 'line', a: S.line.a, b: S.line.b };
  if (!pin) { flash('Select a shape (or draw a line) first, then press <b>Keep on image</b>.', true); return; }
  if (S.pins.some((p) => JSON.stringify(p) === JSON.stringify(pin))) { toast('That one is already kept.'); return; }
  S.pins.push(pin); S.sel = []; S.line = null; renderPanel(); updateImageUI(); draw();
  toast(`Kept on the image (${S.pins.length} so far). It will be in <b>Download with dimensions</b>.`);
}
function updateImageUI() {
  const has = !!S.img;
  $$('#editSec button').forEach((b) => (b.disabled = !has));
  $('#rot').disabled = !has;
  $('#rot').value = S.rot; $('#rotOut').textContent = `${S.rot.toFixed(1)}°`;
  $('#cropReset').disabled = !S.crop;
  $('#pinCount').textContent = S.pins.length ? `${S.pins.length} measurement${S.pins.length > 1 ? 's' : ''} kept on the image` : 'Nothing kept on the image yet';
  $('#pinClear').disabled = !S.pins.length;
}
function footerText() {
  const sc = $('#scale').selectedOptions[0];
  const parts = [`Scale: ${sc ? sc.text : 'none'}`];
  if (tiltActive()) parts.push(`tilt corrected ${S.tilt.deg.toFixed(1)}°`);
  if (S.rot) parts.push(`rotated ${S.rot.toFixed(1)}°`);
  parts.push(new Date().toLocaleDateString(), 'Measured with Snapesure');
  return parts.join('  ·  ');
}
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const baseName = () => ((S.file && S.file.name) || 'photo').replace(/\.[^.]+$/, '');
function renderExport(withDims) { // -> canvas of the straightened / cropped photo (+ dimensions)
  const [x0, y0, x1, y1] = viewBounds();
  const w = x1 - x0, h = y1 - y0, f = Math.min(1, 6000 / Math.max(w, h));
  const Wo = Math.max(1, Math.round(w * f)), Ho = Math.max(1, Math.round(h * f));
  const pins = S.pins.slice();
  if (withDims) {
    if (S.sel.length === 2) pins.push({ kind: 'pair', a: S.sel[0], b: S.sel[1] });
    else if (S.sel.length === 1) pins.push({ kind: 'shape', id: S.sel[0] });
    if (S.line) pins.push({ kind: 'line', a: S.line.a, b: S.line.b });
    if (!pins.length) return null;
  }
  const u = withDims ? Math.max(1, Wo / 1100) : 1; // label / line scale for this output size
  const band = withDims ? Math.round(30 * u) : 0;
  const c = document.createElement('canvas'); c.width = Wo; c.height = Ho + band;
  const saved = { ctx, view: S.view, DPR };
  try {
    ctx = c.getContext('2d'); DPR = u;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    S.view = { s: f / u, x: (-x0 * f) / u, y: (-y0 * f) / u };
    ctx.setTransform(f, 0, 0, f, -x0 * f, -y0 * f);
    ctx.save(); ctx.transform(T[0][0], T[1][0], T[0][1], T[1][1], 0, 0); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(S.img, 0, 0); ctx.restore();
    if (withDims) {
      pins.forEach(drawPin);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#221d3a'; ctx.fillRect(0, Ho, Wo, band);
      ctx.fillStyle = '#fff'; ctx.font = `500 ${Math.round(13 * u)}px system-ui, sans-serif`; ctx.textBaseline = 'middle';
      ctx.fillText(footerText(), 12 * u, Ho + band / 2);
    }
  } finally { ctx = saved.ctx; S.view = saved.view; DPR = saved.DPR; }
  return c;
}
function exportImage(withDims) {
  if (!S.img) return;
  const c = renderExport(withDims);
  if (!c) { flash('Nothing to draw yet: select a shape (or draw a line), press <b>Keep on image</b> (K), then download.', true); return; }
  const name = `${baseName()}_${withDims ? 'dimensions' : 'edited'}.jpg`;
  c.toBlob((blob) => {
    if (!blob) { flash('Could not create the image file.', true); return; }
    saveBlob(blob, name);
    toast(`Saved <b>${name}</b> (${c.width}×${c.height}) to your Downloads folder.`);
  }, 'image/jpeg', 0.93);
}
$('#rotL').onclick = () => setRotation(S.rot - 90);
$('#rotR').onclick = () => setRotation(S.rot + 90);
$('#rot').oninput = (e) => setRotation(+e.target.value);
$('#rotReset').onclick = () => setRotation(0);
$('#levelBtn').onclick = () => setTool('level');
$('#cropBtn').onclick = () => setTool('crop');
$('#cropReset').onclick = () => { S.crop = null; S.autoFit = true; fit(); updateImageUI(); };
$('#keepBtn').onclick = keepCurrent;
$('#pinClear').onclick = () => { S.pins = []; updateImageUI(); draw(); };
$('#dlPhoto').onclick = () => exportImage(false);
$('#dlDims').onclick = () => exportImage(true);
updateImageUI();

// ---------------------------------------------------------------- AI model picker
// The dropdown is the source of truth: every AI detection asks the server for exactly
// that model and waits (with progress shown) until it is loaded.
S.model = null; S.models = {};
const modelName = (k) => ((S.models[k] && S.models[k].label) || k || '').split(' (')[0];
let toastTimer = 0;
function toast(html, ms = 4000) {
  const t = $('#toast'); t.innerHTML = html; t.hidden = false;
  clearTimeout(toastTimer); if (ms) toastTimer = setTimeout(() => (t.hidden = true), ms);
}
async function getStatus() { return (await fetch('/api/status')).json(); }
function loadingText(st, key) {
  return st.state === 'downloading' ? `Downloading ${modelName(key)} model… ${Math.round(st.progress * 100)}% (first time only)`
    : `Loading ${modelName(key)} model…`;
}
async function ensureModel() { // resolves once the selected model is the one loaded on the server
  if (DEMO) return true;
  let st = await getStatus(), asked = false;
  for (let i = 0; i < 3600; i++) {
    if (st.ready && st.model === S.model && st.ai) return true;
    if (st.ready && st.state === 'error' && asked) throw new Error(`The ${modelName(S.model)} model could not be loaded: ${st.error}`);
    if (!asked && (st.ready || st.loading_model !== S.model)) {
      await fetch('/api/model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: S.model }) });
      asked = true;
    }
    busy(loadingText(st, S.model));
    await new Promise((r) => setTimeout(r, 700));
    st = await getStatus();
  }
  throw new Error('Timed out waiting for the AI model.');
}
async function refreshModels(poll) {
  if (DEMO) {
    S.models = { best: { label: 'Best (ViT-H, 2.5 GB)' }, fast: { label: 'Fast (ViT-B)' } };
    $('#model').innerHTML = '<option>AI runs on your PC (install to use)</option>'; $('#model').disabled = true;
    if (!S.data) $('#status').innerHTML = 'Online demo: try a sample photo below.';
    return;
  }
  try {
    const st = await getStatus();
    const sel = $('#model');
    S.models = st.models;
    if (!sel.options.length) sel.innerHTML = Object.entries(st.models).map(([k, v]) => `<option value="${k}">${v.label}${v.downloaded ? '' : ' · downloads on first use'}</option>`).join('');
    if (!S.model) { S.model = st.model || st.loading_model || sel.value; sel.value = S.model; } // first time only
    const txt = !st.ready ? loadingText(st, st.loading_model || S.model) : st.state === 'error' ? 'AI model unavailable: ' + st.error : null;
    if (!S.data || txt) $('#status').textContent = txt || `Ready, ${modelName(st.model)} model on ${st.device === 'cuda' ? 'GPU' : 'CPU'}. Drop a photo in!`;
    if (!st.ready && poll !== false) setTimeout(refreshModels, 1000);
  } catch { setTimeout(refreshModels, 3000); }
}
$('#model').onchange = async (e) => {
  S.model = e.target.value;
  try {
    await ensureModel();
    busy(null);
    toast(`<b>${modelName(S.model)}</b> model ready.` + (S.file ? ' <a href="#" id="toastRedetect">Re-detect now</a>' : ''), 8000);
    const a = $('#toastRedetect'); if (a) a.onclick = (ev) => { ev.preventDefault(); $('#toast').hidden = true; analyze(S.file); };
  } catch (err) { busy(null); flash(netMsg(err), true); }
};

// ---------------------------------------------------------------- real size (1:1) + screen calibration
// Browsers report pixels, not millimetres, so each monitor is calibrated once (card or diagonal)
// and remembered per physical resolution. Stored as *physical* px per mm, so browser zoom
// (which changes devicePixelRatio) doesn't break it.
const physRes = () => [Math.round(screen.width * devicePixelRatio), Math.round(screen.height * devicePixelRatio)];
const calKey = () => 'measure.pxPerMm.' + physRes().join('x');
function storedPxPerMm() { try { const v = parseFloat(localStorage.getItem(calKey())); return v > 0 ? v : null; } catch { return null; } }
function storePxPerMm(v) { try { localStorage.setItem(calKey(), String(v)); } catch { /* private mode: works for this visit only */ } S.sessionPxPerMm = v; }
const physPxPerMm = () => storedPxPerMm() || S.sessionPxPerMm || null;
const cssPxPerMm = (phys = physPxPerMm()) => (phys || (96 * devicePixelRatio) / 25.4) / devicePixelRatio;
function mmPerWorldPx(p) { // local scale (varies across the photo for card / rectangle perspective)
  const f = mapper(), a = f(p), b = f([p[0] + 1, p[1]]), c = f([p[0], p[1] + 1]);
  return (dist(a, b) + dist(a, c)) / 2;
}
function realSize(silent) {
  if (!S.img) return;
  if (!scaled()) { flash('Set a scale first (card, ruler, rectangle or your own reference). Then I can show the photo at real size.', true); return; }
  if (!physPxPerMm()) { openCalib(true); return; }
  const r = stage.getBoundingClientRect();
  const focus = S.sel.length && S.byId.get(S.sel[0]) ? pxGeom(S.byId.get(S.sel[0])).c : toImg(r.width / 2, r.height / 2);
  const s = mmPerWorldPx(focus) * cssPxPerMm();
  if (!(s > 0) || !isFinite(s)) return;
  S.autoFit = false; S.realSize = true;
  S.view = { s, x: r.width / 2 - focus[0] * s, y: r.height / 2 - focus[1] * s };
  updateReal(); draw();
  if (!silent) toast('<b>Real size:</b> 1 mm on screen = 1 mm in real life. Hold the part against the screen to compare.' +
    (perspective() ? ' Exact around the centre; perspective varies across the photo.' : '') + ' <a href="#" class="calLink">Recalibrate</a>', 7000);
}
function updateReal() {
  $('#realBtn').classList.toggle('on', !!S.realSize);
  $('#realBar').hidden = !S.realSize;
  $('#realBar div').style.width = 10 * cssPxPerMm() + 'px';
  const p = physPxPerMm();
  $('#calState').textContent = p ? `(done: ${(p * 25.4).toFixed(0)} px/inch)` : '(not done yet)';
}
const leaveReal = () => { if (S.realSize) { S.realSize = false; updateReal(); } };
let calPending = false;
function openCalib(thenReal) {
  calPending = !!thenReal;
  const v = physPxPerMm() || (96 * devicePixelRatio) / 25.4;
  $('#calSlider').value = v; calPreview(v);
  const [w, h] = physRes();
  $('#calRes').textContent = `Detected resolution: ${w} × ${h} px (Windows scaling ${Math.round(devicePixelRatio * 100)}%).`;
  $('#calDiag').value = '';
  $('#calib').hidden = false;
}
function calPreview(phys) {
  const k = cssPxPerMm(phys);
  Object.assign($('#calCard').style, { width: 85.6 * k + 'px', height: 53.98 * k + 'px', borderRadius: 3.18 * k + 'px' });
  $('#calBar').style.width = 50 * k + 'px';
  $('#calVal').textContent = `${(phys * 25.4).toFixed(1)} px per inch`;
  $('#calSlider').value = phys;
}
$('#calSlider').oninput = (e) => calPreview(+e.target.value);
$('#calMinus').onclick = () => calPreview(+$('#calSlider').value * 0.998);
$('#calPlus').onclick = () => calPreview(+$('#calSlider').value * 1.002);
$('#calDiag').oninput = (e) => {
  const d = parseFloat(e.target.value); if (!(d >= 5)) return;
  const [w, h] = physRes(); calPreview(Math.hypot(w, h) / (d * 25.4));
};
$$('#calTabs button').forEach((b) => (b.onclick = () => {
  $$('#calTabs button').forEach((x) => x.classList.toggle('on', x === b));
  $('#calCardPane').hidden = b.dataset.p !== 'card'; $('#calSizePane').hidden = b.dataset.p !== 'size';
}));
$('#calSave').onclick = () => {
  storePxPerMm(+$('#calSlider').value); $('#calib').hidden = true; updateReal();
  if (calPending || S.realSize) realSize(); else toast('Screen calibrated. Press <b>Real size</b> (key 1) any time.');
};
$('#calCancel').onclick = () => { $('#calib').hidden = true; };
$('#calib').addEventListener('pointerdown', (e) => { if (e.target.id === 'calib') $('#calib').hidden = true; });
document.addEventListener('click', (e) => { if (e.target.matches && e.target.matches('#calLink, .calLink')) { e.preventDefault(); openCalib(!!S.realSize); } });
$('#realBtn').onclick = () => (S.realSize ? fit() : realSize());
updateReal();

['dragenter', 'dragover'].forEach((t) => stage.addEventListener(t, (e) => { e.preventDefault(); $('#drop').classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => stage.addEventListener(t, (e) => { e.preventDefault(); $('#drop').classList.remove('over'); }));
stage.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) analyze(f); });
addEventListener('paste', (e) => {
  if (e.target.matches && e.target.matches('input')) return;
  const it = [...e.clipboardData.items].find((i) => i.type.startsWith('image/'));
  if (it) analyze(it.getAsFile());
});

new ResizeObserver(resize).observe(stage);
refreshModels();
setTool('select');
updateTiltUI();
renderPanel();
if (DEMO) {
  document.body.classList.add('demo');
  $('#demoBar').hidden = false;
  $('#demoBar').innerHTML = `<b>Online demo</b> with sample photos: every measuring tool works here. ` +
    `For your own photos, <a href="${REPO}#quick-start" target="_blank" rel="noopener">install Snapesure</a> (runs on your PC, free).`;
  $('#drop .big').innerHTML = 'Pick a sample to <em>try it live</em>';
  $('#drop span:last-child').innerHTML = 'This online demo uses sample photos with pre-computed AI results. ' +
    `<br>To measure your own photos, ${installLink}.`;
}
(async () => { // ?sample=topdown opens a sample straight away; &scene adds a few example measurements
  const q = new URLSearchParams(location.search), s = q.get('sample');
  const a = s && $(`#samples a[data-s^="${s.replace(/[^a-z]/g, '')}"]`);
  if (!a) return;
  if (!DEMO) { a.click(); return; }
  await analyze(new File([], a.dataset.s));
  if (!q.has('scene') || !S.data) return;
  const round = S.shapes.filter((x) => x.kind === 'shape' && metrics(x).isCircle).sort((x, y) => y.areaPx - x.areaPx);
  const ring = round.find((x) => metrics(x).holes.length), disc = round.find((x) => !metrics(x).holes.length);
  if (ring && disc) S.pins.push({ kind: 'pair', a: ring.id, b: disc.id });
  const plate = S.shapes.filter((x) => x.kind === 'shape' && x.prims && metrics(x).holes.length >= 2)[0];
  if (plate) S.pins.push({ kind: 'shape', id: plate.id });
  if (ring) S.sel = [ring.id];
  $('#toast').hidden = true;
  renderPanel(); updateImageUI(); draw();
  if (q.get('preview') === 'dims') { // shows the "Download with dimensions" image itself (used for the README)
    const bb = S.pins.flatMap((p) => (p.kind === 'pair' ? [p.a, p.b] : [p.id])).concat(S.sel).map((id) => S.byId.get(id).bbox);
    const m = 120;
    S.crop = [Math.min(...bb.map((b) => b[0])) - m, Math.min(...bb.map((b) => b[1])) - m, Math.max(...bb.map((b) => b[2])) + m, Math.max(...bb.map((b) => b[3])) + m];
    const c = renderExport(true);
    document.body.innerHTML = ''; document.body.style.cssText = 'margin:0;display:block;background:#fff';
    c.style.cssText = 'width:100%;display:block'; document.body.appendChild(c);
  }
})();
