// Runs the faucet's proof of work off the main thread, so the page keeps drawing while it works.
import { solvePow } from "./pow.ts";

export type PowIn = { challenge: string; bits: number };
export type PowOut = { kind: "progress"; tries: number } | { kind: "done"; solution: string; tries: number } | { kind: "fail"; message: string };

const post = (m: PowOut) => self.postMessage(m);

self.onmessage = (e: MessageEvent<PowIn>) => {
  try {
    const r = solvePow(e.data.challenge, e.data.bits, (tries) => post({ kind: "progress", tries }));
    post({ kind: "done", ...r });
  } catch (err) {
    post({ kind: "fail", message: err instanceof Error ? err.message : String(err) });
  }
};
