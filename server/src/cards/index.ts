// The Moon Card: one seat's night at a finished table, as a picture to post on X.
//
//   GET /cards/:id/:seat.png   the card, 1200x630 PNG (seat is 1-based, as the game writes it)
//
// Everything on it comes from the reveal Zama's KMS opened (the `reveals` row) and the payout rule
// in @howl/shared, which the contract tests prove pays to the unit what settle() writes. So a card
// can't brag about a night that didn't happen: it is drawn from the same numbers as the table's
// reveal page, and its link goes there.
//
// Spoiler-free on purpose, like a Wordle grid: it shows how each of your three accusations went,
// never whom you named, which seat you sat in, or who the wolves were.
//
// The page at /play/table/:id?card=:seat carries this picture in its og:image, so a link posted on
// X unfurls into the card (see web.ts). Cards are drawn once and kept: a reveal never changes.
import { createCanvas, GlobalFonts, loadImage, type Image, type SKRSContext2D } from "@napi-rs/canvas";
import { fileURLToPath } from "node:url";
import { MOON_WEIGHTS, MOONS, PHASES, POT, SEATS, STAKE, UNIT, VILLAGERS } from "@howl/shared/rules.ts";
import { score, type Find, type Reveal } from "@howl/shared/reveal.ts";
import { split } from "@howl/shared/payout.ts";
import { one } from "../db.ts";
import { HttpError, need, Raw, type Router } from "../http.ts";
import { log } from "../log.ts";

const logc = log.child("cards");

export const CARD_W = 1200;
export const CARD_H = 630;

/** One seat's night, worked out from the reveal. No seat numbers in it: it is what the card shows. */
export interface MoonCard {
  table: number;
  /** 0-based. Only used to build the link; never drawn. */
  seat: number;
  wolf: boolean;
  /** Each Moon: "found" a wolf, named a wolf "again", named a villager ("miss"), or "none". */
  moons: ("found" | "again" | "miss" | "none")[];
  points: number;
  /** Villagers: how many of the two wolves they found. Wolves: how many villagers never found them. */
  found: number;
  fooled: number;
  take: bigint;
  settled: boolean;
}

export function cardOf(table: number, seat: number): MoonCard | null {
  if (!Number.isSafeInteger(table) || table < 1 || !Number.isInteger(seat) || seat < 0 || seat >= SEATS) return null;
  const row = one<{ body: string }>("SELECT body FROM reveals WHERE table_id = ?", table);
  if (!row) return null;
  const r = JSON.parse(row.body) as Reveal;
  const s = score(r.picks, r.wolves);
  const pay = split(r.points, r.wolves[0], r.wolves[1], r.found[0], r.found[1]);
  const k = seat === r.wolves[0] ? 0 : seat === r.wolves[1] ? 1 : -1;
  const wolf = k >= 0;
  const finds: Find[] = s.finds[seat] ?? [];
  const moons = finds.map((f): MoonCard["moons"][number] => {
    if (f.target === null) return "none";
    if (f.found) return "found";
    if (!wolf && (f.target === r.wolves[0] || f.target === r.wolves[1])) return "again";
    return "miss";
  });
  const phase = one<{ phase: number }>("SELECT phase FROM tables WHERE id = ?", table)?.phase;
  return {
    table,
    seat,
    wolf,
    moons,
    points: r.points[seat] ?? 0,
    found: finds.filter((f) => f.found !== null).length,
    fooled: wolf ? VILLAGERS - (k === 0 ? r.found[0] : r.found[1]) : 0,
    take: pay.payouts[seat] ?? 0n,
    settled: phase !== undefined && PHASES[phase] === "Settled",
  };
}

/** cUSDT to two places, rounded DOWN, so a card never claims a unit more than was paid. */
export const money = (units: bigint): string => {
  const neg = units < 0n;
  const a = neg ? -units : units;
  const cents = (a * 100n) / UNIT;
  return `${neg ? "−" : ""}${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
};
const net = (c: MoonCard): string => {
  const d = c.take - STAKE;
  return d > 0n ? `+${money(d)}` : d < 0n ? money(d) : "±0.00";
};

/** The card's one-line verdict, shared by the picture, the X post and the page's og:title. */
export function headline(c: MoonCard): string {
  if (c.wolf) return c.fooled === 0 ? "Every villager found me" : `${c.fooled} of ${VILLAGERS} never found me`;
  if (c.found === 2) return "I found both wolves";
  if (c.found === 1) return "I found one of two wolves";
  return "The wolves fooled me";
}

/* --- drawing ------------------------------------------------------------------------------ */

const NIGHT = "#0c0d10";
const NIGHT_3 = "#1c1e23";
const AMBER = "#f2b443";
const CREAM = "#efe8d8";
const CREAM_DIM = "#9a948a";
const WOLF = "#ff7a5c"; // the wolf's colour, and nothing else's
const EDGE = "rgba(239,232,216,0.16)";

const FONTS = fileURLToPath(new URL("../../assets/fonts/", import.meta.url));
const ART = fileURLToPath(new URL("../../../web/public/art/", import.meta.url));
let ready: Promise<{ village: Image }> | null = null;

function setup(): Promise<{ village: Image }> {
  ready ??= (async () => {
    GlobalFonts.registerFromPath(`${FONTS}outfit-latin-wght-normal.woff2`, "Outfit");
    GlobalFonts.registerFromPath(`${FONTS}dm-sans-latin-wght-normal.woff2`, "DM Sans");
    GlobalFonts.registerFromPath(`${FONTS}jetbrains-mono-latin-500-normal.woff2`, "JetBrains Mono");
    return { village: await loadImage(`${ART}scene/village.webp`) };
  })();
  ready.catch(() => (ready = null));
  return ready;
}

function roundRect(g: SKRSContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

/** Letter-spaced caps, the way the site sets its eyebrows. Returns the width drawn. */
function spaced(g: SKRSContext2D, text: string, x: number, y: number, gap: number): number {
  let at = x;
  for (const ch of text) {
    g.fillText(ch, at, y);
    at += g.measureText(ch).width + gap;
  }
  return at - x - gap;
}

export async function drawCard(c: MoonCard): Promise<Buffer> {
  const { village } = await setup();
  const cv = createCanvas(CARD_W, CARD_H);
  const g = cv.getContext("2d");

  // The village, set to the right and fading into the night on the left.
  g.fillStyle = NIGHT;
  g.fillRect(0, 0, CARD_W, CARD_H);
  const h = CARD_H;
  const w = (village.width / village.height) * h;
  g.globalAlpha = 0.9;
  g.drawImage(village, CARD_W - w + 120, 0, w, h);
  g.globalAlpha = 1;
  const fade = g.createLinearGradient(0, 0, CARD_W, 0);
  fade.addColorStop(0, NIGHT);
  fade.addColorStop(0.5, NIGHT);
  fade.addColorStop(0.78, "rgba(12,13,16,0.55)");
  fade.addColorStop(1, "rgba(12,13,16,0.15)");
  g.fillStyle = fade;
  g.fillRect(0, 0, CARD_W, CARD_H);
  const floor = g.createLinearGradient(0, CARD_H - 160, 0, CARD_H);
  floor.addColorStop(0, "rgba(12,13,16,0)");
  floor.addColorStop(1, "rgba(12,13,16,0.85)");
  g.fillStyle = floor;
  g.fillRect(0, CARD_H - 160, CARD_W, 160);

  const X = 72;
  const accent = c.wolf ? WOLF : AMBER;

  // Eyebrow.
  g.textBaseline = "alphabetic";
  g.font = "500 19px 'JetBrains Mono'";
  g.fillStyle = AMBER;
  const ew = spaced(g, "HOWL", X, 92, 3);
  g.fillStyle = CREAM_DIM;
  spaced(g, `  ·  TABLE #${c.table}  ·  MOON CARD`, X + ew, 92, 2);

  // Role and verdict.
  g.font = "600 24px 'DM Sans'";
  g.fillStyle = accent;
  g.fillText(c.wolf ? "Wolf" : "Villager", X, 148);
  g.font = "700 60px Outfit";
  g.fillStyle = CREAM;
  g.fillText(headline(c), X, 214);

  // The grid: three Moons, or for a wolf, the thirteen villagers.
  const top = 262;
  if (!c.wolf) {
    const tw = 150;
    const th = 150;
    const gap = 18;
    for (let m = 0; m < MOONS; m++) {
      const x = X + m * (tw + gap);
      const k = c.moons[m] ?? "none";
      roundRect(g, x, top, tw, th, 18);
      if (k === "found") {
        g.fillStyle = AMBER;
        g.fill();
      } else {
        g.fillStyle = k === "none" ? "rgba(12,13,16,0.6)" : NIGHT_3;
        g.fill();
        g.lineWidth = 2;
        g.strokeStyle = k === "again" ? AMBER : EDGE;
        if (k === "none") g.setLineDash([7, 7]);
        g.stroke();
        g.setLineDash([]);
      }
      const ink = k === "found" ? NIGHT : CREAM_DIM;
      g.font = "500 16px 'JetBrains Mono'";
      g.fillStyle = ink;
      spaced(g, `MOON ${m + 1}`, x + 20, top + 36, 2);
      g.textAlign = "right";
      g.fillText(`×${MOON_WEIGHTS[m]}`, x + tw - 20, top + 36);
      g.textAlign = "left";
      g.font = k === "found" ? "700 52px Outfit" : "600 26px 'DM Sans'";
      g.fillStyle = k === "found" ? NIGHT : k === "again" ? AMBER : CREAM_DIM;
      const word = k === "found" ? `+${MOON_WEIGHTS[m]}` : k === "again" ? "Again" : k === "miss" ? "Missed" : "No pick";
      g.fillText(word, x + 20, top + th - 26);
    }
  } else {
    // Thirteen villagers: lit for each one this wolf fooled.
    g.font = "500 16px 'JetBrains Mono'";
    g.fillStyle = CREAM_DIM;
    spaced(g, "VILLAGERS FOOLED", X, top + 22, 2);
    const r = 17;
    const step = 2 * r + 12;
    for (let i = 0; i < VILLAGERS; i++) {
      const cx = X + r + i * step;
      const cy = top + 78;
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      if (i < c.fooled) {
        g.fillStyle = WOLF;
        g.fill();
      } else {
        g.lineWidth = 2;
        g.strokeStyle = EDGE;
        g.stroke();
      }
    }
    g.font = "500 18px 'DM Sans'";
    g.fillStyle = CREAM_DIM;
    g.fillText("A wolf's accusations never score. Wolves are paid for the villagers they fool.", X, top + 142);
  }

  // The take.
  const ty = 498;
  g.font = "700 72px Outfit";
  const big = net(c);
  g.fillStyle = c.take > STAKE ? accent : CREAM;
  g.fillText(big, X, ty);
  const bw = g.measureText(big).width;
  g.font = "500 24px 'JetBrains Mono'";
  g.fillStyle = CREAM_DIM;
  g.fillText("cUSDT", X + bw + 16, ty);
  g.font = "400 21px 'DM Sans'";
  g.fillStyle = CREAM_DIM;
  const took = c.settled ? "Took" : "Takes";
  g.fillText(`${took} ${money(c.take)} of the ${money(POT)} pot · staked ${money(STAKE)}${c.wolf ? "" : ` · ${c.points} ${c.points === 1 ? "point" : "points"}`}`, X, ty + 40);

  // Foot.
  g.font = "400 19px 'DM Sans'";
  g.fillStyle = CREAM_DIM;
  g.fillText("Every card and accusation stayed encrypted on Zama FHEVM until the reveal.", X, CARD_H - 42);

  return cv.toBuffer("image/png");
}

/* --- serving ------------------------------------------------------------------------------ */

/** Drawn cards, newest last. A reveal never changes, so a card never goes stale; only the
 *  "Takes"/"Took" word does, so a card drawn before settle() is keyed apart from one after. */
const kept = new Map<string, Buffer>();
const KEEP = 300;

export async function cardPng(table: number, seat: number): Promise<Buffer | null> {
  const c = cardOf(table, seat);
  if (!c) return null;
  const key = `${table}:${seat}:${c.settled ? 1 : 0}`;
  const hit = kept.get(key);
  if (hit) {
    // Least recently used goes first: a hit moves to the back, so a shared card stays drawn.
    kept.delete(key);
    kept.set(key, hit);
    return hit;
  }
  // One draw per card at a time: a link posted on X is fetched by many at once.
  const pending = drawing.get(key);
  if (pending) return pending;
  const t0 = Date.now();
  const p = drawCard(c).then((png) => {
    kept.set(key, png);
    if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
    logc.info("drawn", { table, seat: seat + 1, ms: Date.now() - t0, bytes: png.length });
    return png;
  });
  drawing.set(key, p);
  try {
    return await p;
  } finally {
    drawing.delete(key);
  }
}
const drawing = new Map<string, Promise<Buffer>>();

export function cardRoutes(r: Router): void {
  r.get("/cards/:id/:seat", async (ctx) => {
    const id = need(ctx.params.id, "table");
    const m = /^([1-9]\d?)(?:\.png)?$/.exec(need(ctx.params.seat, "seat"));
    if (!/^[1-9]\d{0,8}$/.test(id) || !m) throw new HttpError(400, "A card is /cards/<table>/<seat 1-15>.png.", "bad_card");
    const png = await cardPng(Number(id), Number(m[1]) - 1);
    if (!png) throw new HttpError(404, "No card yet: that table hasn't been revealed, or has no such seat.", "no_card");
    return new Raw(png, "image/png", 200, { "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" });
  });
}
