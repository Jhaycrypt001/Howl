// The faucet's proof of work, solved in the browser. It must agree with server/src/faucet/pow.ts
// to the byte: sha256 of `${challenge}:${solution}`, at least `bits` leading zero bits, where the
// solution is a counter written in base 36. The smoke test checks this solver against the
// server's own checker, and this file's SHA-256 against Node's.
//
// A challenge is 32 hex characters, so every message is under 56 bytes and fits in one SHA-256
// block. Hashing that one block with nothing allocated per try is several times faster than a
// general-purpose library: a 20-bit puzzle (about a million tries) takes well under a second
// instead of several. Anything longer falls back to viem's sha256.
import { sha256 } from "viem";

const K = Int32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const IV = Int32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
const W = new Int32Array(64);
const H = new Int32Array(8);

/** SHA-256 of one already-padded 64-byte block, into H. */
function compress(block: Uint8Array): void {
  for (let t = 0; t < 16; t++) {
    const i = t << 2;
    W[t] = (block[i]! << 24) | (block[i + 1]! << 16) | (block[i + 2]! << 8) | block[i + 3]!;
  }
  for (let t = 16; t < 64; t++) {
    const x = W[t - 15]!;
    const y = W[t - 2]!;
    const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
    const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
    W[t] = (W[t - 16]! + s0 + W[t - 7]! + s1) | 0;
  }
  let a = IV[0]!, b = IV[1]!, c = IV[2]!, d = IV[3]!, e = IV[4]!, f = IV[5]!, g = IV[6]!, h = IV[7]!;
  for (let t = 0; t < 64; t++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[t]! + W[t]!) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) | 0;
  }
  H[0] = (IV[0]! + a) | 0;
  H[1] = (IV[1]! + b) | 0;
  H[2] = (IV[2]! + c) | 0;
  H[3] = (IV[3]! + d) | 0;
  H[4] = (IV[4]! + e) | 0;
  H[5] = (IV[5]! + f) | 0;
  H[6] = (IV[6]! + g) | 0;
  H[7] = (IV[7]! + h) | 0;
}

/** Pads a message of up to 55 bytes into `block`, the way SHA-256 does for a single block. */
function pad(block: Uint8Array, len: number): void {
  block[len] = 0x80;
  block.fill(0, len + 1, 62);
  const bitLen = len * 8;
  block[62] = bitLen >>> 8;
  block[63] = bitLen & 0xff;
}

/** SHA-256 of a message of at most 55 bytes. For the tests; the solver works in place. */
export function sha256Short(msg: Uint8Array): Uint8Array {
  if (msg.length > 55) throw new Error("One block holds at most 55 bytes of message.");
  const block = new Uint8Array(64);
  block.set(msg);
  pad(block, msg.length);
  compress(block);
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    const v = H[i]!;
    out[i * 4] = v >>> 24;
    out[i * 4 + 1] = (v >>> 16) & 0xff;
    out[i * 4 + 2] = (v >>> 8) & 0xff;
    out[i * 4 + 3] = v & 0xff;
  }
  return out;
}

export function leadingZeroBits(digest: Uint8Array): number {
  let bits = 0;
  for (const byte of digest) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    return bits + (Math.clz32(byte) - 24);
  }
  return bits;
}

/** Leading zero bits of the digest sitting in H. */
function zeroBitsOfH(): number {
  let bits = 0;
  for (let i = 0; i < 8; i++) {
    const z = Math.clz32(H[i]!);
    bits += z;
    if (z < 32) break;
  }
  return bits;
}

/** Finds a solution, calling `onProgress` every 65,536 tries. 20 bits takes about a million. */
export function solvePow(
  challenge: string,
  bits: number,
  onProgress?: (tries: number) => void,
  maxTries = 1 << 28,
): { solution: string; tries: number } {
  const head = new TextEncoder().encode(`${challenge}:`);
  // Base 36 is plain ASCII, so each character of the counter is one byte. Seven of them count past
  // 2^28, so the fast path needs the head to leave room for seven.
  const fast = head.length + 7 <= 55;
  const block = new Uint8Array(fast ? 64 : head.length + 16);
  block.set(head);
  for (let i = 0; i < maxTries; i++) {
    const s = i.toString(36);
    for (let j = 0; j < s.length; j++) block[head.length + j] = s.charCodeAt(j);
    const len = head.length + s.length;
    let zeros: number;
    if (fast) {
      pad(block, len);
      compress(block);
      zeros = zeroBitsOfH();
    } else {
      zeros = leadingZeroBits(sha256(block.subarray(0, len), "bytes"));
    }
    if (zeros >= bits) return { solution: s, tries: i + 1 };
    if (onProgress && (i & 0xffff) === 0xffff) onProgress(i + 1);
  }
  throw new Error(`No solution in ${maxTries} tries.`);
}
