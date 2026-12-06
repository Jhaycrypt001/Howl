// Which moon is it? Moons advance by the clock, with no transaction, exactly as moonAt() in HowlTypes.sol.
//   grace:  dealtAt            .. dealtAt + 60s
//   moon n: dealtAt + 60s + (n-1)*moonSecs .. dealtAt + 60s + n*moonSecs
//   over:   after Moon 3 sets; anyone may call beginReveal()
import { GRACE_SECS, MOONS } from "./rules.ts";

export interface MoonClock {
  /** 0 = grace (reading your card), 1..3 = that moon is up, 4 = all moons have set. */
  moon: number;
  /** Unix seconds when the current stage ends (grace end, moon end, or Moon 3's end once over). */
  endsAt: number;
  /** Seconds until endsAt, never negative. */
  secsLeft: number;
}

export function moonStart(dealtAt: number, moonSecs: number, moon: number): number {
  return dealtAt + GRACE_SECS + (moon - 1) * moonSecs;
}

/** When Moon 3 sets: from here on, the reveal may begin. */
export function nightEnd(dealtAt: number, moonSecs: number): number {
  return dealtAt + GRACE_SECS + MOONS * moonSecs;
}

export function moonAt(dealtAt: number, moonSecs: number, now: number): MoonClock {
  const graceEnd = dealtAt + GRACE_SECS;
  if (now < graceEnd) return { moon: 0, endsAt: graceEnd, secsLeft: graceEnd - now };
  const end = nightEnd(dealtAt, moonSecs);
  if (now >= end) return { moon: MOONS + 1, endsAt: end, secsLeft: 0 };
  const moon = Math.floor((now - graceEnd) / moonSecs) + 1;
  const endsAt = moonStart(dealtAt, moonSecs, moon) + moonSecs;
  return { moon, endsAt, secsLeft: endsAt - now };
}
