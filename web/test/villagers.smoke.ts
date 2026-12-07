// The Hollow's villagers (scene/hollow/villagers.ts), walked in Node: every leg of every round is
// sampled every 20 cm and checked against the same colliders you walk into, with every ring's fire
// lit, so no villager ever walks through a stump, a wall or the well. Also: the rounds are the same
// on every load (they come from the shared clock), they stay inside the clearing, they never stand
// where you'd stand to use a landmark, and the wave only fires for someone close.
//
//   npm run smoke:villagers -w web
import { setLiveSlots, solid } from "../src/scene/hollow/collide.ts";
import { BOUND, SPAWN, inRing, markFront, SLOTS } from "../src/scene/hollow/layout.ts";
import { placeOn, roundsForTest, stepVillagers, villagers, VILLAGERS, VILLAGERS_LOW } from "../src/scene/hollow/villagers.ts";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
}

// every ring lit: the most there can ever be in the way
setLiveSlots((1 << SLOTS) - 1);

/** A villager's body, a touch wider than a player's. */
const BODY = 0.35;
const rounds = roundsForTest();
check("eight villagers, five on a phone", VILLAGERS === 8 && VILLAGERS_LOW === 5 && rounds.length === 8);

for (const r of rounds) {
  const who = r.name;
  check(`${who}: a round of sensible length`, Number.isFinite(r.period) && r.period > 60 && r.period < 3600, `${r.period.toFixed(1)} s`);

  // legs follow on from each other, in time and in place
  let joined = true;
  let at = "";
  for (let i = 0; i < r.legs.length; i++) {
    const a = r.legs[i]!;
    const b = r.legs[(i + 1) % r.legs.length]!;
    const tEnd = i + 1 < r.legs.length ? b.t0 : r.period;
    if (Math.abs(a.t0 + a.dur - tEnd) > 1e-6 || Math.hypot(a.x1 - b.x0, a.z1 - b.z0) > 1e-6) {
      joined = false;
      at = `leg ${i}`;
      break;
    }
  }
  check(`${who}: legs join up, and the round closes`, joined, at);

  // nothing solid along any leg, and never outside the clearing
  let hit = "";
  for (let i = 0; i < r.legs.length && !hit; i++) {
    const g = r.legs[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(g.x1 - g.x0, g.z1 - g.z0) / 0.2));
    for (let s = 0; s <= n; s++) {
      const x = g.x0 + ((g.x1 - g.x0) * s) / n;
      const z = g.z0 + ((g.z1 - g.z0) * s) / n;
      if (solid(x, z, BODY) || Math.hypot(x, z) > BOUND - 1) {
        hit = `leg ${i} at (${x.toFixed(2)}, ${z.toFixed(2)})`;
        break;
      }
    }
  }
  check(`${who}: walks into nothing`, !hit, hit);

  // where they stand still: not on a landmark's own spot, not on the spawn
  const spots = [...(["well", "stall", "hall", "board"] as const).map((m) => markFront(m)), [SPAWN.x, SPAWN.z] as [number, number]];
  for (let k = 0; k < SLOTS; k++) spots.push(inRing(k, 0, 6.6));
  let crowd = "";
  for (const g of r.legs) {
    if (g.face === null) continue;
    for (const [sx, sz] of spots) {
      const d = Math.hypot(g.x1 - sx, g.z1 - sz);
      // the board is a spur's end: they read it from where you would, and step off when you come
      if (d < 0.9 && !(Math.hypot(sx - markFront("board")[0], sz - markFront("board")[1]) < 1e-6)) crowd = `(${g.x1.toFixed(2)}, ${g.z1.toFixed(2)}) is ${d.toFixed(2)} m from (${sx.toFixed(2)}, ${sz.toFixed(2)})`;
    }
  }
  check(`${who}: never waits on a spot a player uses`, !crowd, crowd);
}

// the same clock gives the same place: what makes two browsers agree
{
  const r = rounds[0]!;
  const a = placeOn(r as never, 1234.5);
  const b = placeOn(r as never, 1234.5 + r.period);
  check("a round repeats exactly", Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.z - b.z) < 1e-9);
  const c = placeOn(r as never, -7.25);
  check("a time before the round's start still places them", Number.isFinite(c.x) && Number.isFinite(c.z));
}
{
  // two steps of the same moment put everyone in the same place, however the frames fall
  const now = 1_765_200_000;
  stepVillagers(1 / 60, now, 10, 999, 999);
  const first = villagers.map((v) => [v.x, v.z]);
  for (let i = 0; i < 30; i++) stepVillagers(1 / 30, now, 10 + i / 30, 999, 999);
  const same = villagers.every((v, i) => v.x === first[i]![0] && v.z === first[i]![1]);
  check("where they are depends only on the shared clock", same);

  // the phone count moves only the first five
  const before = villagers.map((v) => [v.x, v.z]);
  stepVillagers(1 / 60, now + 50, 20, 999, 999, VILLAGERS_LOW);
  const moved = villagers.map((v, i) => v.x !== before[i]![0] || v.z !== before[i]![1]);
  check("a phone moves only five", moved.slice(5).every((m) => !m) && moved.slice(0, 5).some((m) => m));
}
{
  // a wave for someone who walks up, and not again straight away
  const now = 1_765_200_000 + 400;
  stepVillagers(1 / 60, now, 100, 999, 999);
  const v = villagers[2]!;
  v.emote = 0;
  stepVillagers(1 / 60, now, 100, 999, 999);
  check("no wave for someone far off", v.emote === 0);
  stepVillagers(1 / 60, now, 200, v.x + 1.5, v.z);
  check("a wave for someone close", v.emote === 1 && v.emoteAt === 200);
  v.emote = 0;
  stepVillagers(1 / 60, now, 210, v.x + 1.5, v.z);
  check("not again within forty seconds", v.emote === 0);
  stepVillagers(1 / 60, now, 241, v.x + 1.5, v.z);
  check("but again after", v.emote === 1);
}


console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
