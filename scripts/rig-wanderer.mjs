#!/usr/bin/env node
// Cuts the hooded wanderer turnaround into a puppet for the fight section, with no image library:
// ffmpeg decodes to raw RGBA, this file edits the bytes, ffmpeg encodes the atlas. Same approach
// and same reasons as scripts/cutout.mjs.
//
// What comes out (one image, so the fight costs one request):
//   front      -- the front view with both arms lifted off. The arms hang away from the robe in
//                 an A-pose, so lifting them leaves almost nothing behind to repair.
//   armL/armR  -- the two front arms, sleeve and glove. Each is extended upward under the
//                 capelet, so when the arm swings the top of the sleeve never shows a cut edge:
//                 the extension is hidden by the capelet, which is drawn over it.
//   side       -- the profile view with its near arm lifted off and the robe behind the arm
//                 inpainted from the robe round it (the drawing never painted what is behind).
//   sideArm    -- that near arm, extended upward the same way.
//   sideCape   -- the profile capelet, drawn again over the near arm so the arm comes out from
//                 UNDER it, as a real sleeve would.
//   back       -- the back view, whole.
// Plus web/src/rig.gen.ts: where each piece sits in the atlas and on the original sheet, the
// joint each arm turns on, and where its hand is at rest.
//
// Every coordinate below was measured off gridded 2x / 4x crops of the sheet, in sheet pixels.
//
// Run from the repo root:  node scripts/rig-wanderer.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const SRC = "howl images/Hooded Wanderer Character Turnaround.png";
const OUT_DIR = "web/public/art/fight";
const OUT_IMG = `${OUT_DIR}/wanderer-rig.webp`;
const OUT_TS = "web/src/rig.gen.ts";
const W = 1536, H = 1024, N = W * H;

const px = execFileSync("ffmpeg", ["-v", "error", "-i", SRC, "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
  { maxBuffer: 1 << 28 });
if (px.length !== N * 4) throw new Error(`expected ${W}x${H}, got ${px.length / 4} px`);

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// --- 1. background ----------------------------------------------------------------------------
// Flat studio grey, 102,102,102 everywhere it was sampled (corners, between the figures, under
// the boots). Flood filled from the border, so grey-ish highlights inside the robe stay.
const BG = [102, 102, 102];
const HARD = 13;
const dist = new Float32Array(N);
for (let i = 0; i < N; i++) {
  const r = px[i * 4] - BG[0], g = px[i * 4 + 1] - BG[1], b = px[i * 4 + 2] - BG[2];
  dist[i] = Math.sqrt(r * r + g * g + b * b);
}
const bg = new Uint8Array(N);
{
  const stack = [];
  for (let x = 0; x < W; x++) stack.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) stack.push(y * W, y * W + W - 1);
  while (stack.length) {
    const i = stack.pop();
    if (bg[i] || dist[i] >= HARD) continue;
    bg[i] = 1;
    const x = i % W, y = (i / W) | 0;
    if (x > 0) stack.push(i - 1);
    if (x < W - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - W);
    if (y < H - 1) stack.push(i + W);
  }
}

// Alpha with a soft edge, and the grey un-mixed out of edge colours (see cutout.mjs).
const rgba = Buffer.from(px);
for (let i = 0; i < N; i++) {
  if (bg[i]) { rgba[i * 4 + 3] = 0; continue; }
  const x = i % W, y = (i / W) | 0;
  const touches = (x > 0 && bg[i - 1]) || (x < W - 1 && bg[i + 1]) || (y > 0 && bg[i - W]) || (y < H - 1 && bg[i + W]);
  const a = touches ? smooth(HARD, HARD + 30, dist[i]) * 0.8 + 0.2 : 1;
  if (a < 1) {
    for (let c = 0; c < 3; c++) {
      const v = (px[i * 4 + c] - (1 - a) * BG[c]) / Math.max(a, 0.25);
      rgba[i * 4 + c] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }
  rgba[i * 4 + 3] = Math.round(a * 255);
}

// --- 2. polygons --------------------------------------------------------------------------------
const inPoly = (poly, x, y) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const polyMask = (poly) => {
  const m = new Uint8Array(N);
  let x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  for (let y = Math.floor(y0); y <= Math.ceil(y1); y++)
    for (let x = Math.floor(x0); x <= Math.ceil(x1); x++)
      if (inPoly(poly, x + 0.5, y + 0.5)) m[y * W + x] = 1;
  return m;
};

// The screen-left arm (the character's right). Top edge follows the underside of the capelet
// from its tip inward to the armpit; then down through the grey gap between the sleeve and the
// lantern; then a generous loop round the outside of the sleeve and glove, which is background.
const ARM_L = [
  [150, 280], [177, 288], [190, 295], [210, 305], [230, 313], [243, 319], [248, 330],
  [246, 345], [238, 372], [227, 418], [216, 466], [208, 498], [200, 520], [152, 625],
  [55, 625], [55, 380], [120, 300],
];
// The screen-right arm. Same idea, mirrored: capelet tip, underside inward, then down the gap
// between the robe (and its pouch) and the sleeve.
const ARM_R = [
  [482, 280], [466, 288], [455, 295], [442, 299], [430, 302], [420, 305], [410, 310],
  [401, 316], [398, 330], [403, 350], [414, 390], [427, 430], [439, 470], [449, 498],
  [458, 525], [478, 625], [605, 625], [605, 380], [520, 300],
];
// The profile's near arm: the whole sleeve, from under the capelet down to its bell (the bell's
// dark opening round the wrist included), and the glove. On the back side the sleeve IS the
// silhouette between the capelet curl and the bell, so the polygon runs out to it.
const SIDE_ARM = [
  [779, 292], [790, 288], [800, 286], [810, 285], [820, 286], [830, 288], [840, 292], [846, 296],
  [851, 320], [856, 340], [860, 362], [862, 390], [865, 412], [869, 432], [872, 452], [872, 472],
  [868, 486], [856, 490], [850, 500], [849, 530], [844, 560], [789, 560], [785, 510], [784, 488],
  [780, 456], [779, 416], [779, 362], [779, 322],
];
// The profile capelet: everything above its lower edge, plus the curl at the back with its black
// underside, so the arm comes out from under all of it.
const SIDE_CAPE = [
  [752, 220], [892, 220], [892, 312], [888, 320], [880, 332], [870, 343], [858, 346], [856, 340],
  [851, 320], [846, 296], [840, 292], [830, 288.5], [820, 286], [810, 285.5], [800, 286],
  [790, 288], [780, 291], [770, 297], [760, 307], [752, 312],
];

const mArmL = polyMask(ARM_L), mArmR = polyMask(ARM_R);
const mSideArm = polyMask(SIDE_ARM), mSideCape = polyMask(SIDE_CAPE);

// --- 3. pieces ----------------------------------------------------------------------------------
// A piece is a full-sheet RGBA layer; it is cropped to its own bounding box when packed.
const blank = () => Buffer.alloc(N * 4);
const copyWhere = (dst, mask) => { for (let i = 0; i < N; i++) if (mask(i)) rgba.copy(dst, i * 4, i * 4, i * 4 + 4); };

const VIEW = (i) => { const x = i % W; return x < 620 ? "front" : x < 960 ? "side" : "back"; };

const front = blank(), armL = blank(), armR = blank();
copyWhere(front, (i) => VIEW(i) === "front" && !mArmL[i] && !mArmR[i]);
copyWhere(armL, (i) => mArmL[i] === 1);
copyWhere(armR, (i) => mArmR[i] === 1);

const side = blank(), sideArm = blank(), sideCape = blank(), back = blank();
copyWhere(side, (i) => VIEW(i) === "side");
copyWhere(sideArm, (i) => mSideArm[i] === 1);
copyWhere(sideCape, (i) => mSideCape[i] === 1 && VIEW(i) === "side");
copyWhere(back, (i) => VIEW(i) === "back");

// Extend an arm upward under its capelet. For each column, find the top of the arm where the top
// is the polygon's cut (not the sleeve's own outer edge), and smear the colour a few pixels below
// it upward, darkening as it goes -- it is the inside of a shoulder in the capelet's shadow.
function extendUp(piece, mask, x0, x1, reach) {
  for (let x = x0; x <= x1; x++) {
    let top = -1;
    for (let y = 200; y < 420; y++) {
      const i = y * W + x;
      if (mask[i] && piece[i * 4 + 3] > 200) { top = y; break; }
    }
    if (top < 0) continue;
    // Only where the pixel above the top was foreground in the drawing: that is a cut, not an edge.
    if (rgba[((top - 1) * W + x) * 4 + 3] < 200) continue;
    const src = ((top + 4) * W + x) * 4;
    for (let k = 1; k <= reach; k++) {
      const d = ((top - k) * W + x) * 4;
      const shade = 0.82 - 0.3 * (k / reach);
      for (let c = 0; c < 3; c++) piece[d + c] = Math.round(piece[src + c] * shade);
      piece[d + 3] = 255;
    }
  }
}
extendUp(armL, mArmL, 176, 250, 42);
extendUp(armR, mArmR, 396, 468, 42);
extendUp(sideArm, mSideArm, 778, 875, 34);

// Rebuild the robe behind the profile arm, which the drawing never painted. Inpainted in two
// layers, the way a retoucher would:
//   tone  -- a smooth fill diffused in from the cloth all round the hole (Laplace, solved by SOR),
//            from a 9x9 local mean of each edge pixel so it meets the cloth's tone and not one
//            pixel's grain. It meets every edge, so there is no seam anywhere.
//   grain -- the cloth's fine texture (pixel minus its blur) from a clean patch of the same robe
//            below the hand, mirror-tiled, added on top. Without it the fill reads as paint.
// The capelet and the background are neither source nor hole: the fill just stops at them. Then
// the robe is shaded down into the capelet's shadow, measured from the capelet edge per column.
// A swinging arm uncovers a body, not a hole.
{
  const X0 = 755, X1 = 905, Y0 = 280, Y1 = 568, bw = X1 - X0, bh = Y1 - Y0, n = bw * bh;
  const at = (x, y) => (y + Y0) * W + (x + X0);
  const isArm = (x, y) => { const i = at(x, y); return mSideArm[i] === 1 && rgba[i * 4 + 3] > 0; };
  const st = new Uint8Array(n);                 // 0 neither, 1 known cloth, 2 hole
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const i = at(x, y), a = rgba[i * 4 + 3];
    if (!a || mSideCape[i]) continue;
    let near = false;                             // 2px collar: the drawing darkens cloth at the sleeve edge
    for (let dy = -2; dy <= 2 && !near; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < bw && yy < bh && isArm(xx, yy)) { near = true; break; }
    }
    st[y * bw + x] = near ? 2 : a === 255 ? 1 : 0;
  }
  const v = new Float32Array(n * 3);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (st[y * bw + x] !== 1) continue;
    let r = 0, g = 0, b = 0, k = 0;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= bw || yy >= bh || st[yy * bw + xx] !== 1) continue;
      const d = at(xx, yy) * 4; r += rgba[d]; g += rgba[d + 1]; b += rgba[d + 2]; k++;
    }
    const o = (y * bw + x) * 3; v[o] = r / k; v[o + 1] = g / k; v[o + 2] = b / k;
  }
  // start each hole row as a straight blend between the known cloth either side of it
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    if (st[y * bw + x] !== 2) continue;
    let l = x, r = x;
    while (l >= 0 && st[y * bw + l] !== 1) l--;
    while (r < bw && st[y * bw + r] !== 1) r++;
    const o = (y * bw + x) * 3, ol = (y * bw + l) * 3, or = (y * bw + r) * 3;
    const t = l >= 0 && r < bw ? (x - l) / (r - l) : l >= 0 ? 0 : 1;
    for (let c = 0; c < 3; c++)
      v[o + c] = l >= 0 && r < bw ? v[ol + c] * (1 - t) + v[or + c] * t : l >= 0 ? v[ol + c] : r < bw ? v[or + c] : 90;
  }
  for (let it = 0; it < 700; it++)
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const p = y * bw + x;
      if (st[p] !== 2) continue;
      let k = 0; const sum = [0, 0, 0];
      for (const q of [p - 1, p + 1, p - bw, p + bw]) {
        if (q < 0 || q >= n || st[q] === 0) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === bw - 1)) continue;
        for (let c = 0; c < 3; c++) sum[c] += v[q * 3 + c];
        k++;
      }
      if (k) for (let c = 0; c < 3; c++) v[p * 3 + c] += 1.85 * (sum[c] / k - v[p * 3 + c]);
    }
  // grain from the robe below the hand
  const DX = 795, DY = 600, dw = 54, dh = 160;
  const lum = (d) => 0.2126 * rgba[d] + 0.7152 * rgba[d + 1] + 0.0722 * rgba[d + 2];
  const grain = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    let m = 0, k = 0;
    for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
      const xx = Math.min(dw - 1, Math.max(0, x + dx)), yy = Math.min(dh - 1, Math.max(0, y + dy));
      m += lum(((DY + yy) * W + DX + xx) * 4); k++;
    }
    grain[y * dw + x] = lum(((DY + y) * W + DX + x) * 4) - m / k;
  }
  const mirror = (u, L) => { const k = u % (2 * L); return k < L ? k : 2 * L - 1 - k; };
  for (let x = 0; x < bw; x++) {
    let edge = 220;                               // capelet's lower edge in this column
    while (edge < Y1 && mSideCape[edge * W + x + X0]) edge++;
    for (let y = 0; y < bh; y++) {
      const p = y * bw + x;
      if (st[p] !== 2) continue;
      const gr = 0.7 * grain[mirror(y, dh) * dw + mirror(x, dw)];
      const shade = 0.45 + 0.55 * smooth(0, 46, y + Y0 - edge);
      const d = at(x, y) * 4;
      for (let c = 0; c < 3; c++) side[d + c] = Math.round(Math.min(255, Math.max(0, (v[p * 3 + c] + gr) * shade)));
      side[d + 3] = rgba[d + 3];
    }
  }
}

// --- 4. night grade -----------------------------------------------------------------------------
// The sheet is lit like a product shot: flat, bright, grey-neutral. The fight happens at night by
// lamp light. Baked here rather than filtered at runtime, because canvas filters are not in every
// browser and a per-frame filter on a full-screen canvas is a phone's whole budget.
function grade(piece) {
  for (let i = 0; i < N; i++) {
    const d = i * 4;
    if (!piece[d + 3]) continue;
    const r = piece[d] / 255, g = piece[d + 1] / 255, b = piece[d + 2] / 255;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // darker, a little more contrast in the mids, desaturated 20%, shadows pulled toward blue
    const k = 0.74 * Math.pow(l, 0.12);
    const mix = (c, toward) => (c * 0.8 + l * 0.2) * k + toward * (1 - l) * 0.05;
    piece[d] = Math.round(Math.min(1, mix(r, 0.02)) * 255);
    piece[d + 1] = Math.round(Math.min(1, mix(g, 0.04)) * 255);
    piece[d + 2] = Math.round(Math.min(1, mix(b, 0.12)) * 255);
  }
}
const PIECES = { front, armL, armR, side, sideArm, sideCape, back };
for (const p of Object.values(PIECES)) grade(p);

// --- 5. pack ------------------------------------------------------------------------------------
function bbox(piece) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (piece[(y * W + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  }
  const P = 2;
  return { x: Math.max(0, x0 - P), y: Math.max(0, y0 - P), w: Math.min(W, x1 + P + 1) - Math.max(0, x0 - P), h: Math.min(H, y1 + P + 1) - Math.max(0, y0 - P) };
}
const boxes = Object.fromEntries(Object.entries(PIECES).map(([k, p]) => [k, bbox(p)]));

// The three full figures side by side; the short pieces (arms, capelet) stacked in columns after
// them, so the atlas is one row tall instead of a tall row and a near-empty one.
const GAP = 4;
const order = Object.keys(PIECES).sort((a, b) => boxes[b].h - boxes[a].h);
const tall = order.filter((k) => boxes[k].h > 700);
const short = order.filter((k) => boxes[k].h <= 700);
const at = {};
let x = 0;
for (const k of tall) { at[k] = { x, y: 0 }; x += boxes[k].w + GAP; }
const AH = Math.max(...tall.map((k) => boxes[k].h));
let y = 0, colW = 0;
for (const k of short) {
  if (y + boxes[k].h > AH) { x += colW + GAP; y = 0; colW = 0; }
  at[k] = { x, y };
  y += boxes[k].h + GAP; colW = Math.max(colW, boxes[k].w);
}
const AW = x + colW;
const atlas = Buffer.alloc(AW * AH * 4);
for (const [k, p] of Object.entries(PIECES)) {
  const b = boxes[k], o = at[k];
  for (let y = 0; y < b.h; y++) p.copy(atlas, ((o.y + y) * AW + o.x) * 4, ((b.y + y) * W + b.x) * 4, ((b.y + y) * W + b.x + b.w) * 4);
}
mkdirSync(OUT_DIR, { recursive: true });
execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${AW}x${AH}`, "-i", "-",
  "-c:v", "libwebp", "-quality", "86", "-compression_level", "6", OUT_IMG], { input: atlas });

// --- 6. measurements for the rig ----------------------------------------------------------------
// The centre line of a view: the mean x of its robe between knee and hem, where the cloth hangs
// straight. The three views are lined up on this when the figure spins.
function axis(piece) {
  let sx = 0, n = 0, foot = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = piece[(y * W + x) * 4 + 3];
    if (a > 128) { foot = Math.max(foot, y); if (y > 620 && y < 900) { sx += x; n++; } }
  }
  return { cx: Math.round(sx / n), foot };
}
// Where the hand is at rest: the centroid of the lowest 24 rows of the arm piece.
function tip(piece) {
  let low = 0;
  for (let i = 0; i < N; i++) if (piece[i * 4 + 3] > 128) low = Math.max(low, (i / W) | 0);
  let sx = 0, sy = 0, n = 0;
  for (let y = low - 24; y <= low; y++) for (let x = 0; x < W; x++) if (piece[(y * W + x) * 4 + 3] > 128) { sx += x; sy += y; n++; }
  return [Math.round(sx / n), Math.round(sy / n)];
}

const parts = Object.fromEntries(Object.keys(PIECES).map((k) => [k, {
  ax: at[k].x, ay: at[k].y, w: boxes[k].w, h: boxes[k].h, sx: boxes[k].x, sy: boxes[k].y,
}]));
const rig = {
  atlas: { src: "/art/fight/wanderer-rig.webp", w: AW, h: AH },
  parts,
  views: { front: axis(front), side: axis(side), back: axis(back) },
  // The joints: inside the capelet, where the shoulder would be. Measured, not computed.
  joints: {
    armL: { pivot: [228, 292], tip: tip(armL) },
    armR: { pivot: [415, 296], tip: tip(armR) },
    sideArm: { pivot: [818, 296], tip: tip(sideArm) },
  },
};
writeFileSync(OUT_TS, `// Generated by scripts/rig-wanderer.mjs from the wanderer turnaround. Do not edit by hand:
// change the script and run it again.
//
// All x/y below are pixels on the ORIGINAL sheet (1536x1024), so a part is drawn at its sheet
// position (sx, sy) and moves relative to the same frame as every other part; ax/ay is where it
// sits in the atlas.
export const RIG = ${JSON.stringify(rig, null, 2)} as const;
`);

const kb = (execFileSync("stat", ["-c", "%s", OUT_IMG]).toString().trim() / 1024).toFixed(0);
console.log(`atlas ${AW}x${AH}, ${kb} kB -> ${OUT_IMG}`);
for (const [k, b] of Object.entries(boxes)) console.log(`  ${k.padEnd(9)} ${b.w}x${b.h} from sheet ${b.x},${b.y} at atlas ${at[k].x},${at[k].y}`);
console.log("views", JSON.stringify(rig.views));
console.log("joints", JSON.stringify(rig.joints));
