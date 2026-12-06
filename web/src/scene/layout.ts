// Where everything stands in the village, in metres. The bonfire is the origin and +y is up.
//
// The square itself (the logs, the cottages, the well, what you can't walk through) is one copy in
// shared/src/square.ts, so the server walks the bots round the same square the browser draws. What
// only the browser needs, the wooded bowl around it, is here.
export * from "@howl/shared/square.ts";

export const FLAT = 42; // the square and the cottages stand on level ground inside this
export const RIM = 118; // the bowl's lip, where the pines thin out

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Cheap rolling noise for the bowl's slopes: a few sines, no table, the same everywhere. */
function roll(x: number, z: number): number {
  return (
    Math.sin(x * 0.051 + Math.sin(z * 0.037) * 1.7) * 0.55 +
    Math.sin(z * 0.063 - x * 0.021 + 1.3) * 0.35 +
    Math.sin((x + z) * 0.142) * 0.1
  );
}

/** The ground's height. Level inside the square and among the cottages, rising into a wooded bowl. */
export function groundY(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r <= FLAT) return 0;
  const up = Math.pow(smooth(FLAT, RIM + 12, r), 1.5) * 27;
  return up + roll(x, z) * 2.4 * smooth(FLAT, FLAT + 20, r);
}
