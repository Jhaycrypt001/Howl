// Gas: how much Sepolia ETH a wallet holds, and Howl's faucet for when it holds too little.
//
// The faucet lives on Howl's server (server/src/faucet). It gives one drip per X account per day,
// and asks the browser to solve a small proof of work first, so that a script looping over many
// accounts pays for every claim in CPU time.
import { useState } from "react";
import { formatEther, type Address, type Hex } from "viem";
import { api } from "./api.ts";
import { publicClient, useVisibleInterval } from "./chain.ts";
import type { PowIn, PowOut } from "./pow.worker.ts";

/** What the faucet hands out when its status can't be read. The server's figure wins. */
export const DEFAULT_DRIP_WEI = 20_000_000_000_000_000n; // 0.02 ETH

export interface FaucetStatus {
  dripWei: string;
  eth: string;
  powBits: number;
  perDay: number;
  remainingToday: number;
  open: boolean;
  balanceWei: string;
  nextResetUtc: string;
}

interface Challenge {
  challenge: string;
  bits: number;
  expiresAt: number;
  dripWei: string;
}

export interface DripResult {
  sent: boolean;
  txHash: Hex | null;
  wei: string;
  eth: string;
  to: Hex;
  reason?: string;
}

export const faucetStatus = (): Promise<FaucetStatus> => api<FaucetStatus>("/faucet");

/** A wallet's ETH, re-read every 20 seconds while the tab is visible. `null` until the first read. */
export function useGas(address: Address | null): { wei: bigint | null; refresh: () => void } {
  const [read, setRead] = useState<{ of: Address; wei: bigint } | null>(null);
  const [bump, setBump] = useState(0);
  useVisibleInterval(
    () => {
      if (!address) return;
      publicClient.getBalance({ address }).then(
        (wei) => setRead({ of: address, wei }),
        () => undefined, // Keep the last figure; the network pill already says when Sepolia is down.
      );
    },
    20_000,
    [address, bump],
  );
  return { wei: read && read.of === address ? read.wei : null, refresh: () => setBump((n) => n + 1) };
}

export const formatEth = (wei: bigint): string => {
  const s = formatEther(wei);
  const [whole, frac = ""] = s.split(".");
  const cut = frac.slice(0, 4).replace(/0+$/, "");
  return cut ? `${whole}.${cut}` : whole!;
};

/** Solves a challenge in a worker. Rejects if the worker can't run or gives up. */
function solveInWorker(c: Challenge, onTries: (tries: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("./pow.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<PowOut>) => {
      const m = e.data;
      if (m.kind === "progress") return onTries(m.tries);
      w.terminate();
      if (m.kind === "done") resolve(m.solution);
      else reject(new Error(m.message));
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message || "The puzzle solver couldn't start in this browser."));
    };
    w.postMessage({ challenge: c.challenge, bits: c.bits } satisfies PowIn);
  });
}

export type GasStep =
  | { step: "asking" }
  | { step: "solving"; tries: number; expected: number }
  | { step: "sending" }
  | { step: "landing"; tx: Hex };

/** The whole claim: a challenge, the proof of work, the drip, then the transfer landing on chain.
 *  Resolves with the faucet's answer, which may be a cheerful no (`sent: false` with a reason). */
export async function claimGas(to: Address, onStep: (s: GasStep) => void): Promise<DripResult> {
  onStep({ step: "asking" });
  const c = await api<Challenge>("/faucet/challenge", { method: "POST" });
  const expected = 2 ** c.bits;
  onStep({ step: "solving", tries: 0, expected });
  const solution = await solveInWorker(c, (tries) => onStep({ step: "solving", tries, expected }));
  onStep({ step: "sending" });
  const r = await api<DripResult>("/faucet/drip", {
    method: "POST",
    body: JSON.stringify({ to, challenge: c.challenge, solution }),
  });
  if (r.sent && r.txHash) {
    onStep({ step: "landing", tx: r.txHash });
    // The faucet's answer means the transfer was broadcast. Waiting for it here means the balance
    // the player sees next already includes it. If the wait times out, the money still arrives.
    await publicClient.waitForTransactionReceipt({ hash: r.txHash, timeout: 90_000 }).catch(() => undefined);
  }
  return r;
}
