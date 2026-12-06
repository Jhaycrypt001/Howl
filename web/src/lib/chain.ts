// Reading Sepolia from the browser. Public RPCs only: nothing here may carry an API key, because
// everything in a web bundle is public.
import { useEffect, useState } from "react";
import { createPublicClient, fallback, http, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { CUSDT, SEPOLIA_CHAIN_ID } from "@howl/shared/sepolia.ts";

/** Keyless Sepolia endpoints, tried in order. publicnode is load-balanced and occasionally serves a
 *  stale block, which is why there is more than one. */
const RPCS = [
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://1rpc.io/sepolia",
  "https://sepolia.drpc.org",
];

/** Those endpoints as one viem transport. The Howl wallet (burner.ts) sends through it too. */
export const sepoliaTransport = fallback(RPCS.map((u) => http(u, { timeout: 10_000, retryCount: 1 })));

export const publicClient = createPublicClient({ chain: sepolia, transport: sepoliaTransport });

export const CHAIN_ID = SEPOLIA_CHAIN_ID;
export const CHAIN_HEX = `0x${SEPOLIA_CHAIN_ID.toString(16)}` as const;
export const EXPLORER = "https://sepolia.etherscan.io";

/** What `wallet_addEthereumChain` needs when a wallet has never heard of Sepolia. */
export const SEPOLIA_PARAMS = {
  chainId: CHAIN_HEX,
  chainName: "Sepolia",
  nativeCurrency: { name: "Sepolia Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: [RPCS[0]!],
  blockExplorerUrls: [EXPLORER],
};

export const shortAddress = (a: string): string => `${a.slice(0, 5)}…${a.slice(-3)}`;

/** Runs `tick` now and every `ms` while the tab is visible. A hidden tab polls nothing. */
export function useVisibleInterval(tick: () => void, ms: number, deps: unknown[]): void {
  useEffect(() => {
    let id: number | undefined;
    const start = () => {
      if (id !== undefined) return;
      tick();
      id = window.setInterval(tick, ms);
    };
    const stop = () => {
      if (id !== undefined) window.clearInterval(id);
      id = undefined;
    };
    const onVis = () => (document.visibilityState === "visible" ? start() : stop());
    onVis();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, deps);
}

export type Network = { status: "checking" } | { status: "live"; block: bigint } | { status: "down" };

/** Sepolia's latest block, refreshed about once a block. "down" means every RPC failed. */
export function useNetwork(): Network {
  const [net, setNet] = useState<Network>({ status: "checking" });
  useVisibleInterval(() => {
    publicClient.getBlockNumber({ cacheTime: 0 }).then(
      (block) => setNet({ status: "live", block }),
      () => setNet({ status: "down" }),
    );
  }, 12_000, []);
  return net;
}

const balanceAbi = [
  {
    type: "function",
    name: "confidentialBalanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
] as const;

/** The ciphertext handle of an account's cUSDT balance. Public: anyone can read the handle, only
 *  the owner can have it decrypted. An all-zero handle means the account has never held cUSDT.
 *
 *  Read at a block no older than `atLeast`, and says which block it read at. The public nodes are
 *  load-balanced and some run a block behind, so a plain "latest" read can hand back the balance
 *  from before a wrap the page has already shown. A node that doesn't have the block yet errors
 *  rather than answering from an older one. */
export async function readBalanceHandle(owner: Address, atLeast = 0n): Promise<{ handle: Hex; block: bigint }> {
  const latest = await publicClient.getBlockNumber({ cacheTime: 0 });
  const block = latest > atLeast ? latest : atLeast;
  const handle = await publicClient.readContract({ address: CUSDT, abi: balanceAbi, functionName: "confidentialBalanceOf", args: [owner], blockNumber: block });
  return { handle, block };
}

export const isZeroHandle = (h: string): boolean => /^0x0*$/.test(h);
