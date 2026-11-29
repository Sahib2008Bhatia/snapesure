"""Generate synthetic test images with known true sizes (in samples/)."""
import os

import cv2
import numpy as np

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "samples")
os.makedirs(OUT, exist_ok=True)
PPM = 8.0  # pixels per mm in the flat scene
rng = np.random.default_rng(1)


def P(mm):
    return int(round(mm * PPM))


def rounded_rect(img, x, y, w, h, r, color):
    x, y, w, h, r = map(P, (x, y, w, h, r))
    cv2.rectangle(img, (x + r, y), (x + w - r, y + h), color, -1, cv2.LINE_AA)
    cv2.rectangle(img, (x, y + r), (x + w, y + h - r), color, -1, cv2.LINE_AA)
    for cx, cy in ((x + r, y + r), (x + w - r, y + r), (x + r, y + h - r), (x + w - r, y + h - r)):
        cv2.circle(img, (cx, cy), r, color, -1, cv2.LINE_AA)


def scene():
    W, H = P(260), P(190)
    img = np.full((H, W, 3), (200, 196, 190), np.uint8)
    img = (img + rng.normal(0, 4, img.shape)).clip(0, 255).astype(np.uint8)
    # credit card 85.6 x 53.98 at (15, 15)
    rounded_rect(img, 15, 15, 85.6, 53.98, 3.18, (150, 70, 30))
    cv2.rectangle(img, (P(22), P(35)), (P(34), P(45)), (60, 180, 220), -1)
    cv2.putText(img, "1234 5678 9012", (P(22), P(58)), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (230, 230, 230), 3)
    # washer OD 30 ID 12 centred (150, 45)
    cv2.circle(img, (P(150), P(45)), P(15), (90, 90, 95), -1, cv2.LINE_AA)
    cv2.circle(img, (P(150), P(45)), P(6), (200, 196, 190), -1, cv2.LINE_AA)
    # coin-like disc 25 mm at (210, 45)
    cv2.circle(img, (P(210), P(45)), P(12.5), (60, 160, 200), -1, cv2.LINE_AA)
    # block 40 x 25 at (130, 85)
    cv2.rectangle(img, (P(130), P(85)), (P(170), P(110)), (40, 120, 60), -1)
    # plate 70 x 40 with two 10 mm holes at (180, 80)
    cv2.rectangle(img, (P(180), P(80)), (P(250), P(120)), (110, 110, 160), -1)
    for hx in (195, 235):
        cv2.circle(img, (P(hx), P(100)), P(5), (200, 196, 190), -1, cv2.LINE_AA)
    # ruler 150 x 25 with mm ticks at (15, 140)
    x0, y0 = P(15), P(140)
    cv2.rectangle(img, (x0, y0), (x0 + P(160), y0 + P(25)), (235, 235, 232), -1)
    for mm in range(0, 151):
        x = x0 + P(5) + int(round(mm * PPM))
        L = 9 if mm % 10 == 0 else 6 if mm % 5 == 0 else 3.5
        cv2.line(img, (x, y0), (x, y0 + P(L)), (20, 20, 20), 2)
        if mm % 10 == 0:
            cv2.putText(img, str(mm // 10), (x - 8, y0 + P(16)), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (20, 20, 20), 2)
    return img


flat = scene()
cv2.imwrite(os.path.join(OUT, "topdown.jpg"), cv2.GaussianBlur(flat, (3, 3), 0), [cv2.IMWRITE_JPEG_QUALITY, 92])

# same scene photographed at an angle
h, w = flat.shape[:2]
src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
dst = np.float32([[w * 0.10, h * 0.08], [w * 0.92, 0], [w, h], [0, h * 0.93]])
M = cv2.getPerspectiveTransform(src, dst)
tilt = cv2.warpPerspective(flat, M, (w, h), borderValue=(200, 196, 190))
cv2.imwrite(os.path.join(OUT, "angled.jpg"), cv2.GaussianBlur(tilt, (3, 3), 0), [cv2.IMWRITE_JPEG_QUALITY, 92])

# same scene shot ~35 deg off-axis (squashed along 30 deg), no card: fix it with "It's a circle"
th, ph = np.radians(35), np.radians(30)
R = np.array([[np.cos(ph), -np.sin(ph)], [np.sin(ph), np.cos(ph)]])
A = R @ np.diag([np.cos(th), 1.0]) @ R.T
noc = flat.copy()
cv2.rectangle(noc, (P(13), P(13)), (P(103), P(71)), (200, 196, 190), -1)  # remove the card
c = np.array([w / 2, h / 2])
Maff = np.hstack([A, (c - A @ c).reshape(2, 1)])
tilted = cv2.warpAffine(noc, Maff, (w, h), flags=cv2.INTER_CUBIC, borderValue=(200, 196, 190))
cv2.imwrite(os.path.join(OUT, "tilted.jpg"), cv2.GaussianBlur(tilted, (3, 3), 0), [cv2.IMWRITE_JPEG_QUALITY, 92])

# line drawing: 100 x 60 plate with 2 x Ø20 holes and one 30 x 15 slot (8 px/mm)
d = np.full((P(90), P(140), 3), 255, np.uint8)
cv2.rectangle(d, (P(20), P(15)), (P(120), P(75)), (0, 0, 0), 3)
cv2.circle(d, (P(45), P(45)), P(10), (0, 0, 0), 3, cv2.LINE_AA)
cv2.circle(d, (P(95), P(45)), P(10), (0, 0, 0), 3, cv2.LINE_AA)
cv2.rectangle(d, (P(55), P(22)), (P(85), P(37)), (0, 0, 0), 3)
cv2.imwrite(os.path.join(OUT, "drawing.png"), d)
print("samples written to", OUT)
