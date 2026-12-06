// A proof-of-work challenge, so draining the faucet costs the drainer something.
//
// What this does and doesn't buy:
//   * It does NOT stop a determined attacker. Nothing here can -- X accounts are buyable and
//     SHA-256 is cheap on a GPU. The daily budget cap is the only hard limit on losses.
//   * It DOES make a script that loops over a hundred accounts pay a second of CPU each time,
//     which is the difference between a drained faucet in one minute and one in two hours. That
//     is long enough for the budget cap to bite and for us to notice.
//
// The shape is the usual hashcash one: we hand out a random challenge, the browser finds a suffix
// whose hash starts with enough zero bits, and we check it. Checking is one hash; finding one is
// 2^bits hashes. 20 bits is about a million tries -- under a second in a browser, and dull enough
// at scale to matter.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** A hash's leading zero BITS, not bytes: 20 bits is 1,048,576 expected tries, 24 is 16 million. */
export function leadingZeroBits(digest: Buffer): number {
  let bits = 0;
  for (const byte of digest) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    // Math.clz32 counts 32-bit leading zeros, so subtract the 24 bits of padding above a byte.
    return bits + (Math.clz32(byte) - 24);
  }
  return bits;
}

export const hashOf = (challenge: string, solution: string): Buffer =>
  createHash("sha256").update(`${challenge}:${solution}`).digest();

/** True when `solution` solves `challenge` to at least `bits` difficulty. */
export function solves(challenge: string, solution: string, bits: number): boolean {
  // A 64 KB "solution" would make verification a denial-of-service of its own. A real one is a
  // counter, so a few dozen characters is already generous.
  if (solution.length === 0 || solution.length > 64) return false;
  return leadingZeroBits(hashOf(challenge, solution)) >= bits;
}

/** A fresh challenge string. 16 random bytes: not guessable, not replayable once spent. */
export const newChallenge = (): string => randomBytes(16).toString("hex");

/** Solves a challenge. The browser does this in Stage 3; here it backs the tests. */
export function solve(challenge: string, bits: number, maxTries = 1 << 26): { solution: string; tries: number } {
  for (let i = 0; i < maxTries; i++) {
    const solution = i.toString(36);
    if (leadingZeroBits(hashOf(challenge, solution)) >= bits) return { solution, tries: i + 1 };
  }
  throw new Error(`no solution for ${bits} bits in ${maxTries} tries`);
}

/** Constant-time string compare, for anything an attacker can guess byte by byte. */
export function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}
