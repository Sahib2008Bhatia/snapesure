// In-page UI test harness. Returns {pass, fail, failures[]}.
const R = []; const errs = [];
window.addEventListener('error', (e) => errs.push('onerror: ' + e.message));
window.addEventListener('unhandledrejection', (e) => errs.push('rejection: ' + (e.reason && e.reason.message || e.reason)));
const ok = (name, cond, info = '') => R.push({ name, pass: !!cond, info: String(info).slice(0, 200) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = (t, p, o = {}) => cv.dispatchEvent(new PointerEvent(t, { clientX: p[0], clientY: p[1], bubbles: true, pointerId: 1, button: 0, ...o }));
const key = (k, o = {}) => dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o }));
const bad = (s) => /NaN|undefined|Infinity|null/.test(s);
async function loadSample(n) {
  const b = await (await fetch('/samples/' + n, { cache: 'reload' })).blob();
  await analyze(new File([b], n, { type: b.type })); resize(); fit(); render();
}
const tryRender = (name) => { try { render(); return true; } catch (e) { ok(name + ' render', false, e.message); return false; } };
function sweepShapes(tag) { // hover centre + an edge of every shape, describe each, check text
  let n = 0, badTxt = [];
  for (const s of S.shapes) {
    const c = pxGeom(s).c;
    ev('pointermove', toScr(c)); render();
    const t1 = tip.hidden ? '' : tip.innerText;
    const e0 = s.outer[0]; ev('pointermove', toScr(e0)); render();
    const t2 = tip.hidden ? '' : tip.innerText;
    let d = ''; try { d = describe(s); } catch (e) { badTxt.push(s.id + ' describe threw ' + e.message); }
    for (const t of [t1, t2, d]) if (bad(t)) badTxt.push(s.id + ': ' + t.replace(/\n/g, ' | ').slice(0, 120));
    n++;
  }
  ok(`${tag}: ${n} shapes hover/describe clean`, badTxt.length === 0, badTxt.join(' || '));
}
const mm = (s) => metrics(s);
const findCircle = (d, tol = 0.8) => S.shapes.find((s) => s.kind === 'shape' && mm(s).isCircle && Math.abs(mm(s).d - d) < tol);

// ---------------------------------------------------------------- A. every sample, every scale, fit on/off
for (const n of ['topdown.jpg', 'angled.jpg', 'tilted.jpg', 'drawing.png']) {
  await loadSample(n);
  ok(`${n}: loaded with shapes`, S.shapes.length > 0, S.shapes.length);
  const expect = { 'topdown.jpg': 'card', 'angled.jpg': 'card', 'tilted.jpg': 'ruler', 'drawing.png': 'none' }[n];
  ok(`${n}: default scale ${expect}`, S.scale.kind === expect, S.scale.kind);
  const kinds = [...$('#scale').options].map((o) => o.value);
  for (const k of kinds) {
    setScale(k); tryRender(`${n} scale ${k}`);
    sweepShapes(`${n} scale=${k}`);
  }
  $('#fitOn').click(); tryRender(n + ' fit off'); sweepShapes(`${n} raw outlines`); $('#fitOn').click();
  $('#outlines').click(); tryRender(n + ' outlines off'); $('#outlines').click();
}

// ---------------------------------------------------------------- B. units + numbers on the top-down sample
await loadSample('topdown.jpg');
const washer = findCircle(30.1);
ok('topdown washer found ~30.1', !!washer, washer && mm(washer).d);
const d_mm = mm(washer).d;
for (const [u, f] of [['cm', 10], ['in', 25.4], ['mm', 1]]) {
  $(`#units button[data-u=${u}]`).click();
  const txt = sizeText(mm(washer));
  ok(`units ${u}: washer text "${txt}"`, txt.includes(u) && Math.abs(parseFloat(txt.replace('Ø ', '')) - d_mm / f) < 0.01, txt);
}
// pair distance washer -> disc should be ~60 mm
const disc = findCircle(25.1);
S.sel = [washer.id, disc.id]; renderPanel(); tryRender('pair');
ok('pair centre distance ~60', Math.abs(pair(washer, disc).cc - 60) < 0.6, pair(washer, disc).cc);
ok('pair panel clean', !bad($('#info').innerText), $('#info').innerText);
// every pair of shapes: distances finite
let pairBad = 0; for (const a of S.shapes) for (const b of S.shapes) if (a !== b) { const p = pair(a, b); if (!isFinite(p.cc) || !isFinite(p.edge)) pairBad++; }
ok('all pairs finite', pairBad === 0, pairBad);
// shift-click same shape twice / click empty clears
setTool('select'); S.sel = [];
ev('pointerdown', toScr(pxGeom(washer).c)); ev('pointerup', toScr(pxGeom(washer).c));
ev('pointerdown', toScr(pxGeom(washer).c), { shiftKey: true }); ev('pointerup', toScr(pxGeom(washer).c), { shiftKey: true });
ok('shift-click same shape keeps a valid selection', S.sel.length >= 0 && S.sel.every((id) => S.byId.has(id)), JSON.stringify(S.sel));
tryRender('shift same');

// ---------------------------------------------------------------- C. line tool + manual reference edge cases
setTool('line');
const p0 = toScr([300, 1000]);
ev('pointerdown', p0); ev('pointerup', p0);
ok('zero-length click makes no line', !S.line, JSON.stringify(S.line));
ev('pointerdown', toScr([300, 1000])); ev('pointermove', toScr([700, 1000])); ev('pointerup', toScr([700, 1000]));
ok('line created', !!S.line);
renderPanel();
for (const v of ['', '0', '-5', 'abc']) {
  const before = JSON.stringify(S.scale);
  $('#refVal').value = v; $('#refSet').click();
  ok(`reference value "${v}" rejected`, JSON.stringify(S.scale) === before, JSON.stringify(S.scale));
}
$('#refVal').value = '50'; $('#refSet').click();
ok('manual ref from line', S.scale.kind === 'manual' && Math.abs(lineLen(S.line) - 50) < 1e-6, lineLen(S.line));
$('#refVal').value = '1e9'; $('#refSet').click();
ok('huge ref value handled', isFinite(S.scale.k) && !bad($('#scaleInfo').textContent), S.scale.k);
$('#refVal').value = '50'; $('#refSet').click();
// re-detect same photo keeps the manual scale
const kBefore = S.scale.k;
await analyze(S.file); resize();
ok('re-detect keeps manual scale', S.scale.kind === 'manual' && Math.abs(S.scale.k - kBefore) < 1e-9, `${S.scale.kind} ${S.scale.k} vs ${kBefore}`);
sweepShapes('after re-detect manual');
// manual ref from a shape, then toggle basic shapes off/on
setTool('select'); const w2 = findCircle(30.1, 5) || S.shapes[0];
S.sel = [w2.id]; renderPanel();
$('#refDim').value = 'd'; $('#refVal').value = '30'; $('#refSet').click();
ok('manual ref from diameter', S.scale.kind === 'manual' && Math.abs(mm(w2).d - 30) < 0.05, mm(w2).d);
$('#fitOn').click(); ok('ref survives fit toggle', isFinite(S.scale.k) && S.scale.k > 0, S.scale.k); $('#fitOn').click();
// reference an edge primitive
const primShape = S.shapes.find((s) => s.prims && s.prims.length);
if (primShape) { S.sel = [primShape.id]; renderPanel(); $('#refDim').value = 'p0'; $('#refVal').value = '10'; $('#refSet').click(); ok('ref from edge primitive', isFinite(S.scale.k) && S.scale.k > 0, S.scale.k); }

// ---------------------------------------------------------------- D. snap step
await loadSample('tilted.jpg');
setTool('line'); $('#snapStep').value = '1';
ev('pointerdown', toScr([200, 1300])); ev('pointermove', toScr([537, 1301])); ev('pointerup', toScr([537, 1301]));
const L1 = lineLen(S.line);
ok('snap step 1 mm -> integer length', Math.abs(L1 - Math.round(L1)) < 1e-6, L1);
setScale('none');
ev('pointerdown', toScr([200, 1300])); ev('pointermove', toScr([537, 1301])); ev('pointerup', toScr([537, 1301]));
ok('snap step ignored without scale (px)', isFinite(lineLen(S.line)), lineLen(S.line));
$('#snapStep').value = '0'; setScale('ruler');
// alt disables snapping
const wT = S.shapes.find((s) => s.kind === 'shape' && mm(s).holes.length === 1);
const cW = pxGeom(wT).c, nearC = [cW[0] + 5 / S.view.s, cW[1] + 5 / S.view.s];
S.altDown = false; ok('snaps near a centre', snapAt(nearC).kind === 'centre', snapAt(nearC).kind);
S.altDown = true; ok('Alt disables snap', !snapAt(nearC).kind); S.altDown = false;

// ---------------------------------------------------------------- E. tilt
S.sel = [wT.id]; renderPanel();
ok('circle form shown for oval', !$('#circleForm').hidden);
$('#circleD').value = ''; $('#circleSet').click();
ok('tilt ~35° @30°', Math.abs(S.tilt.deg - 35) < 1 && Math.abs(S.tilt.dir - 30) < 2, `${S.tilt.deg} ${S.tilt.dir}`);
ok('washer now round ~30.1', Math.abs(mm(S.byId.get(wT.id)).d - 30.12) < 0.3, sizeText(mm(S.byId.get(wT.id))));
$('#circleSet').click();
ok('second "fix tilt" is idempotent', Math.abs(S.tilt.deg - 35) < 1, S.tilt.deg);
sweepShapes('tilted after fix');
// known diameter path
$('#circleD').value = '30'; $('#circleSet').click();
ok('known Ø sets manual scale', S.scale.kind === 'manual' && Math.abs(mm(S.byId.get(wT.id)).d - 30) < 0.05, mm(S.byId.get(wT.id)).d);
// sliders at extremes
for (const [dg, dr] of [[0, 0], [75, 179], [0.04, 90], [74.9, 0]]) { setTilt(dg, dr); if (!tryRender(`tilt ${dg}/${dr}`)) break; }
sweepShapes('tilt 74.9');
setTilt(0, 0);
ok('manual scale survives tilt reset', isFinite(S.scale.k), S.scale.k);
// box + point tools while tilted
setTilt(35, 30);
setTool('box'); const n0 = S.shapes.length;
const bx = pxGeom(wT).c;
ev('pointerdown', toScr([bx[0] - 200, bx[1] - 200])); ev('pointermove', toScr([bx[0] + 200, bx[1] + 200])); ev('pointerup', toScr([bx[0] + 200, bx[1] + 200]));
await sleep(6000);
ok('box re-detect under tilt adds shapes', S.shapes.length > 0 && !$('#msg').classList.contains('err'), `${n0} -> ${S.shapes.length} ${$('#msg').textContent}`);
const wAfter = findCircle(30, 0.6);
ok('washer still ~30 after box under tilt', !!wAfter, S.shapes.map((s) => sizeText(mm(s))).join('; '));
ok('washer keeps its hole after box under tilt', wAfter && mm(wAfter).holes.length === 1, wAfter && mm(wAfter).holes.length);
setTool('point'); const pc = pxGeom(wAfter || wT).c;
ev('pointerdown', toScr([pc[0] + 60, pc[1]])); ev('pointerup', toScr([pc[0] + 60, pc[1]]));
await sleep(3000);
ok('pick object under tilt', S.sel.length === 1 && !$('#msg').classList.contains('err'), $('#msg').textContent);
setTool('circle');
const hole = findCircle(12.1, 0.6); const hc = pxGeom(hole).circle;
ev('pointerdown', toScr([hc.cx, hc.cy])); ev('pointermove', toScr([hc.cx + hc.r * 1.15, hc.cy])); ev('pointerup', toScr([hc.cx + hc.r * 1.15, hc.cy]));
await sleep(1500);
ok('circle tool under tilt snaps to ~12.1 hole', !$('#msg').classList.contains('err') && S.sel.length === 1 && Math.abs(mm(S.byId.get(S.sel[0])).d - 12.12) < 0.3, $('#msg').textContent + ' ' + (S.sel[0] && sizeText(mm(S.byId.get(S.sel[0])))));
setTool('select'); setTilt(0, 0);

// ---------------------------------------------------------------- F. rectangle reference
await loadSample('angled.jpg');
const cc = card().corners;
setTool('rect');
for (const p of [[100, 100], [200, 100], [300, 100], [400, 100]]) { ev('pointerdown', toScr(p)); ev('pointerup', toScr(p)); }
$('#rectW').value = '10'; $('#rectH').value = '10'; $('#rectSet').click();
ok('collinear corners rejected', S.scale.kind !== 'rect', S.scale.kind + ' ' + $('#msg').textContent);
for (const p of [cc[1], cc[3], cc[0], cc[2]]) { ev('pointerdown', toScr(p)); ev('pointerup', toScr(p)); }
$('#rectW').value = ''; $('#rectSet').click();
ok('empty W rejected', S.scale.kind !== 'rect');
$('#rectW').value = '85.6'; $('#rectH').value = '53.98'; $('#rectSet').click();
ok('rect ref set (corners clicked crosswise)', S.scale.kind === 'rect', S.scale.kind);
ok('rect corners snapped onto the card corners (not arc ends)', S.rect.pts.every((p) => Math.min(...cc.map((q) => dist(p, q))) < 4), S.rect.pts.map((p) => Math.min(...cc.map((q) => dist(p, q))).toFixed(1)).join(','));
ok('W landed on the long edge', dist(W(S.rect.pts[0]), W(S.rect.pts[1])) > dist(W(S.rect.pts[1]), W(S.rect.pts[2])));
const wA = findCircle(30.1, 1);
ok('rect ref: washer ~30.1', !!wA, wA && mm(wA).d);
ok('tilt sliders disabled with rect', $('#tiltDeg').disabled);
// drag a corner handle a bit and back
const h0 = W(S.rect.pts[0]);
ev('pointerdown', toScr(h0)); ev('pointermove', toScr([h0[0] + 30, h0[1]])); ev('pointerup', toScr([h0[0] + 30, h0[1]]));
ok('handle drag moved corner', dist(W(S.rect.pts[0]), h0) > 5 || snapAt([h0[0] + 30, h0[1]]).kind, dist(W(S.rect.pts[0]), h0));
tryRender('rect drag');
$('#rectClear').click();
ok('remove rect falls back to card', S.scale.kind === 'card', S.scale.kind);
// new image resets rect + manual + tilt
await loadSample('topdown.jpg');
ok('new photo resets rect/tilt/manual', !S.rect.pts.length && S.tilt.deg === 0 && !S.manualRef, JSON.stringify([S.rect.pts.length, S.tilt, S.manualRef]));

// ---------------------------------------------------------------- G. ruler controls
const rk = S.scale; setScale('ruler');
for (const t of ['0.5', '1.5875', '0.79375', '3.175', '1']) { $('#tick').value = t; $('#tick').dispatchEvent(new Event('change')); if (!tryRender('tick ' + t)) break; ok(`tick ${t} info clean`, !bad($('#scaleInfo').innerText), $('#scaleInfo').innerText); }

// ---------------------------------------------------------------- H. keyboard + gestures
$('#refVal').focus(); $('#refVal').dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
ok('typing "l" in an input does not switch tool', S.tool !== 'line', S.tool);
$('#refVal').blur();
key('l'); ok('L key -> line', S.tool === 'line'); key('Escape'); ok('Esc -> select', S.tool === 'select');
setTool('box'); ev('pointerdown', toScr([100, 100])); ev('pointermove', toScr([300, 300])); key('Escape');
ok('Esc mid-drag clears the box', !S.drag, JSON.stringify(S.drag));
ev('pointerup', toScr([300, 300])); await sleep(300); tryRender('after esc');
setTool('select');

// ---------------------------------------------------------------- I. bad uploads + races
await analyze(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
ok('text file rejected with message, old photo kept', !$('#msg').hidden && S.data && S.shapes.length > 0, $('#msg').textContent);
await analyze(new File([new Uint8Array([1, 2, 3])], 'broken.jpg', { type: 'image/jpeg' }));
ok('broken jpg shows message', $('#msg').classList.contains('err'), $('#msg').textContent);
ok('re-detect still uses the good photo', S.file && S.file.name === 'topdown.jpg', S.file && S.file.name);
const b1 = await (await fetch('/samples/drawing.png')).blob(), b2 = await (await fetch('/samples/tilted.jpg')).blob();
await Promise.all([analyze(new File([b2], 'tilted.jpg', { type: b2.type })), analyze(new File([b1], 'drawing.png', { type: b1.type }))]);
ok('two quick drops: the last one wins', S.data.mode === 'drawing' && S.file.name === 'drawing.png', S.file.name + ' ' + S.data.mode);
ok('busy pill cleared', $('#busy').hidden);
const savedId = S.imageId; S.imageId = 'expired123';
setTool('point'); ev('pointerdown', toScr([400, 400])); ev('pointerup', toScr([400, 400])); await sleep(500);
ok('expired image id -> friendly error', /expired/i.test($('#msg').textContent), $('#msg').textContent);
S.imageId = savedId; setTool('select');

// ---------------------------------------------------------------- J. window sizes
for (const [w, h] of [[375, 812], [768, 1024], [1920, 1080]]) {
  document.body.style.width = w + 'px'; resize(); fit();
  ok(`layout ${w}px: view scale positive`, S.view.s > 0 && isFinite(S.view.x), JSON.stringify(S.view));
  tryRender('size ' + w);
}
document.body.style.width = ''; resize(); fit();

// ---------------------------------------------------------------- K. real size (1:1) view
await loadSample('topdown.jpg');
storePxPerMm(96 / 25.4);
$('#realBtn').click();
const wR = findCircle(30.1, 1), cR = pxGeom(wR).circle;
ok('real size: washer spans its true size on screen', Math.abs((2 * cR.r * S.view.s) / cssPxPerMm() - mm(wR).d) < 0.05, S.view.s);
ok('real size: 1 cm bar shown', !$('#realBar').hidden);
cv.dispatchEvent(new WheelEvent('wheel', { clientX: 300, clientY: 300, deltaY: -100, bubbles: true, cancelable: true }));
ok('zooming leaves real size', !S.realSize && $('#realBar').hidden);
setTool('line'); ok('tool switch keeps real-size button usable', !!$('#realBtn').onclick); setTool('select');

// ---------------------------------------------------------------- L. rotate / straighten / crop / keep / download
await loadSample('topdown.jpg');
const base = mm(findCircle(30.1)).d;
for (const r of [90, 37.5, -123.4]) { setRotation(r); ok(`rotate ${r}°: washer unchanged`, Math.abs(mm(findCircle(30.1)).d - base) < 1e-6); }
setRotation(12); setTool('level');
const blk = S.shapes.find((s) => s.prims && Math.abs(mm(s).L - 40) < 1.5 && Math.abs(mm(s).B - 25) < 1.5);
const edge = blk.prims.filter((p) => p.t === 'line').sort((x, y) => dist(y.p[0], y.p[1]) - dist(x.p[0], x.p[1]))[0];
ev('pointermove', toScr(mid(edge.p[0], edge.p[1]))); ev('pointerdown', toScr(mid(edge.p[0], edge.p[1]))); ev('pointerup', toScr(mid(edge.p[0], edge.p[1])));
ok('straighten by clicking an edge -> level', Math.abs(S.rot) < 0.2, S.rot);
const saved = []; const origSave = window.saveBlob; window.saveBlob = (b, n) => saved.push({ b, n });
exportImage(true); ok('download with nothing kept -> message, no file', saved.length === 0 && $('#msg').classList.contains('err'));
S.sel = [findCircle(30.1).id]; renderPanel(); keepCurrent();
setTool('crop'); const cw = pxGeom(findCircle(30.1)).c;
ev('pointerdown', toScr([cw[0] - 300, cw[1] - 200])); ev('pointermove', toScr([cw[0] + 300, cw[1] + 200])); ev('pointerup', toScr([cw[0] + 300, cw[1] + 200]));
ok('crop set', !!S.crop);
exportImage(false); exportImage(true);
for (let i = 0; i < 75 && saved.length < 2; i++) await sleep(200); // JPEG encoding takes a few seconds
ok('two files downloaded', saved.length === 2, saved.map((f) => f.n).join(','));
const bm = saved.length ? await createImageBitmap(saved[0].b) : null;
ok('photo download = crop size', bm && Math.abs(bm.width - (S.crop[2] - S.crop[0])) <= 1, bm && bm.width);
window.saveBlob = origSave;
setRotation(0); ok('rotating clears the crop', !S.crop);

ok('no uncaught errors', errs.length === 0, errs.join(' || '));
const fails = R.filter((r) => !r.pass);
({ total: R.length, pass: R.length - fails.length, fail: fails.length, failures: fails.map((f) => `${f.name} :: ${f.info}`) });
