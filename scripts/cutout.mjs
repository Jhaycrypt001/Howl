#!/usr/bin/env node
// Cuts two web sprites out of the concept art, with no image library: ffmpeg decodes to raw RGBA,
// this file edits the bytes, ffmpeg encodes the result. There is no ImageMagick, cwebp or Python
// on the build machine, and adding an npm image dependency for two files a year
// is a worse trade than forty lines of flood fill.
//
//   owl-fly.webp   -- the wings-spread pose from the owl turnaround sheet. The hero owl turns
//                     into this when it takes off, so the flight shows real wings instead of a
//                     bust sliding up the screen.
//   owl-perch.webp -- the portrait owl with its flat bottom crop faded out. The source is cut
//                     straight across the chest at full opacity, which is invisible on the entry
//                     screen but reads as a sticker edge once the bird sits on a lit scene.
//
// Run from the repo root:  node scripts/cutout.mjs
import { execFileSync } from "node:child_process";

const SRC = "howl images";
const OUT = "web/public/art/char";

function decode(file, crop) {
  const vf = crop ? [`-vf`, `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y}`] : [];
  return execFileSync("ffmpeg", ["-v", "error", "-i", `${SRC}/${file}`, ...vf, "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
    { maxBuffer: 1 << 28 });
}

function encode(buf, w, h, out, quality) {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${w}x${h}`, "-i", "-",
    "-c:v", "libwebp", "-quality", String(quality), "-compression_level", "6", `${OUT}/${out}`], { input: buf });
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// --- the flying owl -------------------------------------------------------------------------
{
  // The fourth pose on the sheet, from just left of the far wing tip to the right edge, and from
  // above the ear tufts down to just below the talons. Measured off a gridded crop of the sheet.
  const crop = { x: 762, y: 190, w: 774, h: 470 };
  const px = decode("Weathered Owl Creature Turnaround.png", crop);
  const { w, h } = crop;
  const N = w * h;

  // The backdrop is a flat studio grey. Sampled at three corners: (104,102,103), (103,101,101),
  // (104,102,102). Distance is plain RGB Euclidean -- the feathers are brown, so even where their
  // brightness matches the grey their hue does not.
  const BG = [103, 101, 102];
  const dist = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const r = px[i * 4] - BG[0], g = px[i * 4 + 1] - BG[1], b = px[i * 4 + 2] - BG[2];
    dist[i] = Math.sqrt(r * r + g * g + b * b);
  }

  // Background is grey AND reachable from the border. Flood fill rather than a global colour key,
  // so a grey-ish highlight in the middle of a wing is never punched out as a hole.
  const HARD = 16;
  const bg = new Uint8Array(N);
  const stack = [];
  for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop();
    if (bg[i] || dist[i] >= HARD) continue;
    bg[i] = 1;
    const x = i % w, y = (i / w) | 0;
    if (x > 0) stack.push(i - 1);
    if (x < w - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - w);
    if (y < h - 1) stack.push(i + w);
  }

  // Keep only the largest connected piece of foreground. The crop clips a sliver of the third
  // pose (the owl from behind) on its left edge, and that must not come along for the ride.
  const label = new Int32Array(N);
  let best = 0, bestSize = 0, next = 0;
  for (let s = 0; s < N; s++) {
    if (bg[s] || label[s]) continue;
    next++;
    let size = 0;
    stack.push(s);
    label[s] = next;
    while (stack.length) {
      const i = stack.pop();
      size++;
      const x = i % w, y = (i / w) | 0;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j >= 0 && !bg[j] && !label[j]) { label[j] = next; stack.push(j); }
      }
    }
    if (size > bestSize) { bestSize = size; best = next; }
  }

  const out = Buffer.from(px);
  for (let i = 0; i < N; i++) {
    const y = (i / w) | 0;
    let a = label[i] === best ? 1 : 0;
    if (a) {
      // Soft edge: a foreground pixel that touches the background and is still close to grey is
      // a blend of feather and backdrop, so it gets partial alpha instead of a hard stair-step.
      const x = i % w;
      const touches = (x > 0 && bg[i - 1]) || (x < w - 1 && bg[i + 1]) || (y > 0 && bg[i - w]) || (y < h - 1 && bg[i + w]);
      if (touches) a = smooth(HARD, HARD + 34, dist[i]) * 0.85 + 0.15;
    }
    // The talons grip a branch that a flying bird does not carry. Fade the body out just above
    // it, so the owl reads as rising out of the dark rather than carrying a stick into the sky.
    a *= 1 - smooth(h - 112, h - 40, y);
    if (a > 0 && a < 1) {
      // Un-mix the grey out of the edge colour, so a soft edge is a soft BROWN edge and does not
      // leave a grey halo when the bird crosses something lit.
      for (let c = 0; c < 3; c++) {
        const v = (px[i * 4 + c] - (1 - a) * BG[c]) / Math.max(a, 0.2);
        out[i * 4 + c] = Math.max(0, Math.min(255, Math.round(v)));
      }
    }
    out[i * 4 + 3] = Math.round(a * 255);
  }
  encode(out, w, h, "owl-fly.webp", 88);
  console.log(`owl-fly.webp     ${w}x${h}  kept ${bestSize} px in the largest piece, ${next} pieces found`);
}

// --- the perched owl ------------------------------------------------------------------------
{
  const w = 1254, h = 1254;
  const px = decode("Mystical Keyhole Owl Portrait.png");
  const out = Buffer.from(px);
  // Fade the bottom fifth. Multiplied into the existing alpha, so the cut-out silhouette is kept
  // exactly and only the straight crop line goes soft.
  for (let y = 0; y < h; y++) {
    const k = 1 - smooth(h * 0.78, h * 0.985, y);
    if (k === 1) continue;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4 + 3;
      out[i] = Math.round(out[i] * k);
    }
  }
  // Written at full size, then scaled to the same 1024 the entry owl uses.
  encode(out, w, h, "owl-perch.tmp.webp", 100);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", `${OUT}/owl-perch.tmp.webp`, "-vf", "scale=1024:-1:flags=lanczos",
    "-c:v", "libwebp", "-quality", "90", "-compression_level", "6", `${OUT}/owl-perch.webp`]);
  execFileSync("rm", ["-f", `${OUT}/owl-perch.tmp.webp`]);
  console.log("owl-perch.webp   1024x1024  bottom 22% faded");
}
