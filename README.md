<p align="center">
  <img src="static/logo.jpg" alt="Snapesure logo" width="140">
</p>

<h1 align="center">Snapesure</h1>

<p align="center">
  <b>Snap a photo, hover, get the measurement.</b><br>
  A local web app that finds the parts in a photo with AI, turns them into clean lines, arcs and circles,
  and measures them in mm, cm or inches when you hover over them.
</p>

<p align="center">
  <a href="https://sahib2008bhatia.github.io/snapesure/"><b>▶ Try the online demo</b></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#getting-accurate-measurements">Accuracy guide</a> ·
  <a href="#limitations">Limitations</a>
</p>

<p align="center">
  <img src="docs/screenshot.png" alt="Snapesure measuring a washer, a block and a plate with holes" width="900">
</p>

---

## What it does

- **Finds every part automatically.** Meta's Segment Anything AI outlines each object, and the outlines are then snapped to the real edges in the photo with sub-pixel precision.
- **Basic shapes, not blobs.** Outlines become straight edges, arcs and circles, e.g. a filleted triangle becomes 3 edges + 3 arcs. Hover a single edge to measure just that edge.
- **Finds the scale automatically** from a **credit/ID card** or a **ruler/tape** in the photo (it reads the tick marks and shows you which ones it read). You can also use anything of known size, or the **4 corners of a known rectangle**.
- **Corrects angled photos.** A card or rectangle gives full perspective correction. **"It's a circle"** works the tilt out from any oval that is really a circle.
- **Dimensions you can read.** Ø for circles; length × breadth along a part's own axis (and width × height when it's slanted); areas; holes; the distance and gap between two parts. All are drawn as labelled dimension arrows.
- **Tools:**
  - **Line**, which snaps to corners, centres, axes and edges, with a snap step
  - **Pick object**
  - **Circle snap**
  - **Re-detect area**, zoomed in, for small parts
  - **Straighten**: click an edge and the photo rotates so it's level
  - **Crop** and **rotate**
  - **Real size**: shows the part 1:1 on your calibrated screen
- **Download** the straightened/cropped photo, or the same photo **with your dimensions drawn on it**.
- **Private:** everything runs on your own computer. Photos never leave it.

<p align="center">
  <img src="docs/example-dimensions.jpg" alt="Example download with dimensions" width="700"><br>
  <sub>A "Download with dimensions" export</sub>
</p>

## Quick start

You need **Python 3.10+** ([python.org](https://www.python.org/downloads/); on Windows tick *"Add python.exe to PATH"*) and about **3–6 GB of free disk space**.

**Windows**

1. [Download the ZIP](https://github.com/Sahib2008Bhatia/snapesure/archive/refs/heads/main.zip) (or `git clone https://github.com/Sahib2008Bhatia/snapesure`) and unzip it.
2. Double-click **`run.bat`**. The first run sets everything up (a few minutes), then opens the app in your browser.
3. Next time, use the **Snapesure** shortcut that the first run created in the folder (copy it to your desktop). It starts the app in the background and opens your browser. **Stop Snapesure** shuts it down and frees the GPU. The app also stops itself after 2 hours unused.

**macOS / Linux**

```bash
git clone https://github.com/Sahib2008Bhatia/snapesure
cd snapesure
chmod +x run.sh && ./run.sh
```

Then open <http://127.0.0.1:8765> (it opens automatically).

**What the first run downloads**

| | NVIDIA GPU | No NVIDIA GPU / Mac |
|---|---|---|
| PyTorch | ~2.5 GB (CUDA build; picked automatically for your card's generation) | ~200 MB (CPU build) |
| Other packages | ~150 MB | ~150 MB |
| AI model | 0.4–2.6 GB, downloaded from Meta the first time you use a model | same |

## How fast is it, and on what hardware

Measured on an RTX 4060 (8 GB) and an i5-12400F, for one 2080×1520 photo:

| AI model (pick under *Detection settings*) | Download | GPU memory | Per photo (GPU) | Per photo (CPU only) |
|---|---|---|---|---|
| Fast (ViT-B) | 0.4 GB | ~3 GB | ~5.5 s | ~50 s |
| Quality (ViT-L) | 1.25 GB | ~4.6 GB | ~6.5 s | ~55 s |
| **Best (ViT-H)**, the default | 2.6 GB | ~6 GB | ~7.5 s | ~60 s |

- **NVIDIA GPUs** are used automatically. On a **4 GB card** (e.g. GTX 1050 Ti) only *Fast* fits; use *Quality*/*Best* on the CPU instead.
- **AMD / Intel graphics and Macs** run on the CPU. That works, but plan on about a minute per photo and use the *Fast* model.
- Everything except the AI step (edge snapping, fitting, measuring, all the tools) is instant.
- **The bigger models give noticeably cleaner outlines on cluttered photos.** On a real motorbike photo, Best produced about 3× as many clean outlines as Fast.

## Getting accurate measurements

A photo can be measured exactly on **one flat surface**, provided there is a **reference of known size lying on that same surface**. Most errors come from breaking that rule, so:

1. **Best: shoot flat, from straight above.** Lay the part on a table with a bank card next to it and hold the phone parallel to the table. This gives about **0.1–0.3 mm** on the samples.
2. **Step back and zoom 2–3×** rather than shooting close with the wide lens. This flattens perspective a lot.
3. **If you can't shoot straight on,** put the card (or anything rectangular of known size) **flat on the surface you're measuring**. Then use the card, or **Rectangle ref**, which corrects full perspective for that surface.
4. **A ruler** gives a correct scale only along its own line and at its own distance from the camera. Use it for photos taken square-on. The app shows every tick it read (red dots plus 1 mm / 1 cm check bars) so you can confirm the scale by eye.
5. **Tilt correction** (manual, or *"It's a circle"*) assumes the camera isn't very close. On a wide-angle close-up, prefer a card or rectangle on the surface.

**Why angled photos are hard:** closer things look bigger. If part of an object is nearer the camera than the reference, it's scaled differently. The error is roughly *(depth difference ÷ camera distance)*: a part 5 cm deep shot from 30 cm away varies by ~15%; from 1 m with zoom, ~5%. Focus doesn't matter; distance does.

## Limitations

- **One plane per photo.** Things at different depths or angles than the reference are measured with the wrong scale. True 3D measurement would need several photos (photogrammetry) or a depth sensor, and isn't implemented.
- **Thick objects** photographed at an angle measure larger (you see their side as well as their top).
- **Lens distortion** of wide phone lenses isn't corrected. Keep the part near the middle of the frame.
- **AI outlines can be imperfect** on cluttered or blurry photos. Use *Re-detect area*, *Pick object* or *Circle* to fix individual parts, or pick a bigger model.
- **Auto-detection** looks for one credit/ID-size card and straight rulers/tapes with regular ticks. Other references need to be set by hand (one click and a number).
- **The online demo** only works with the bundled sample photos, because the AI can't run on a static website. Install the app to use your own photos.
- **Windows** has the one-click shortcuts. **macOS/Linux** use `./run.sh` (no background launcher).

## Using it

| Tool | Key | What it does |
|---|---|---|
| Select | V | Hover a part for its size; hover an **edge** for that edge alone. Click to select; Shift+click a second part for centre distance and gap. |
| Line | L | Drag between two points. Snaps to corners, centres, arc centres, midpoints, axis ends, edges and axes. Hold **Alt** to place freely. *Snap step* rounds the length. |
| Pick object | P | Click one object to outline just that object. |
| Circle | C | Drag from a round feature's centre to its edge; it snaps to the real edge. |
| Re-detect area | B | Drag a box around a messy area to look at it again, zoomed in. |
| Rectangle ref | R | Click the 4 corners of a known rectangle and type W × H. Gives full perspective correction. |
| Straighten | H | Click a detected straight edge (or drag a snapped line); the photo rotates so it's level. |
| Crop | X | Drag a box; the view and downloads use that area. |
| Real size | 1 | Shows the photo 1:1 on your screen after a one-time screen calibration (bank card or screen diagonal). |
| Keep on image | K | Keeps the selected measurement drawn on the photo, and in the dimensioned download. |

Also: scroll to zoom, drag to pan, **F** to fit, **Esc** to cancel. **Basic shapes** toggles between fitted geometry and the raw AI outline. **Detail → High** finds small parts (slower). **Sharpen → Auto** helps with blurry photos.

**Photos it accepts:** JPG, PNG, WebP, HEIC (iPhone), BMP, TIFF and GIF, including EXIF-rotated, grayscale, CMYK and 16-bit files.

## Project layout

```
app.py            FastAPI server (local only, 127.0.0.1)
detect.py         AI segmentation, edge snapping, card and ruler detection, region/point/circle tools
fitting.py        outline -> lines, arcs, circles/ellipses
static/           the web app (index.html, app.js, style.css)
samples/          synthetic test photos with known sizes (make_samples.py)
demo/             pre-computed results for the online demo (tools/build_demo.py)
launch.pyw        Windows background launcher used by the shortcuts
run.bat / run.sh  one-command setup and start
tests/            backend stress test and in-browser UI test suite
```

## Tests

- **Backend:** `python tests/backend_stress.py` runs 56 cases (odd and corrupt files, HEIC, EXIF, huge images, bad inputs, concurrency, model switching). Stop the app first, since they share the GPU.
- **UI:** `tests/ui_tests.js` runs 101 in-page checks (every sample, scale, tool, tilt, rotation, crop, downloads, races). Paste it into the browser console on the running app, wrapped in `(async () => { … })()`.

## Accuracy on the test images

The samples are synthetic photos with known sizes. On them:
- results are within about **0.1–0.3 mm** at 8 px/mm
- an image photographed 35° off-axis comes back to **within 0.05 mm** after *"It's a circle"*
- a credit card in an angled photo corrects perspective to the same precision

## Licence

- **Code:** [GNU GPL v3.0](LICENSE). You may use, study, change and share it. If you distribute a modified version, it must also be under the GPL with its source.
- **Logo and name branding** (`static/logo.jpg`, `logo.ico`): © .2 Designs, all rights reserved. **Not** covered by the GPL. Forks should use their own logo.
- **AI model:** [Segment Anything](https://github.com/facebookresearch/segment-anything) by Meta AI (Apache-2.0). The weights are downloaded from Meta at first use and are not part of this repository.
