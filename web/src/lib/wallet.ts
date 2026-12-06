// "Use my wallet": MetaMask, Rabby, or any browser wallet, found through EIP-6963.
//
// EIP-6963 is how a page finds every installed wallet by name instead of fighting over the one
// `window.ethereum` slot (Rabby and MetaMask both want it). Each wallet announces itself with a
// name, an icon and an id. "Connect wallet" opens the browser's own wallet in one tap; a player
// with more than one installed can pick another from the arrow beside it.
//
// Nothing here ever opens a wallet pop-up by itself. On a reload the wallet the player used last
// is asked `eth_accounts`, which answers silently -- with the address if this site is still
// connected, with nothing if it isn't. Only a click on "Connect" may ask for permission.
//
// "Play now" is the other way in: the Howl wallet, made and kept in this browser (burner.ts). It
// sits in this same store as one more provider, so everything downstream treats it alike.
import { useSyncExternalStore } from "react";
import { getAddress, type Address, type Hex } from "viem";
import { addressOfKey, BURNER_INFO, BURNER_RDNS, burnerProvider, dropKey, keepKey, makeKey, storedKey } from "./burner.ts";
import { CHAIN_HEX, CHAIN_ID, SEPOLIA_PARAMS } from "./chain.ts";
import { forgetZama } from "./zama.ts";

export interface Eip1193 {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on?(event: string, fn: (...args: never[]) => void): void;
  removeListener?(event: string, fn: (...args: never[]) => void): void;
}

export interface WalletInfo {
  uuid: string;
  name: string;
  /** A data: URI the wallet supplies. Rendered as an <img src>, never as HTML. */
  icon: string;
  rdns: string;
}

export interface Detected {
  info: WalletInfo;
  provider: Eip1193;
}

export type WalletState =
  | { status: "idle"; error: string | null }
  | { status: "connecting"; via: WalletInfo }
  | { status: "connected"; via: WalletInfo; provider: Eip1193; address: Address; chainId: number };

interface Store {
  detected: Detected[];
  wallet: WalletState;
  /** True once the page has given wallets their moment to announce. Before that, "no wallet
   *  found" would only be a guess. */
  settled: boolean;
  /** The address of the Howl wallet this browser keeps, connected or not. Never the key. */
  burner: Address | null;
}

const LAST = "howl.wallet";

const keptKey = typeof localStorage === "undefined" ? null : storedKey();
let store: Store = { detected: [], wallet: { status: "idle", error: null }, settled: false, burner: keptKey && addressOfKey(keptKey) };
const listeners = new Set<() => void>();

function set(next: Partial<Store>): void {
  store = { ...store, ...next };
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useWallet() {
  return useSyncExternalStore(subscribe, () => store);
}

/* --- discovery ---------------------------------------------------------------------------- */

let started = false;

/** Starts listening for wallets. Safe to call more than once. */
export function discoverWallets(): void {
  if (started || typeof window === "undefined") return;
  started = true;

  // The Howl wallet needs no announcing: if it was the one in use, it is simply back.
  if (localStorage.getItem(LAST) === BURNER_RDNS) {
    const key = storedKey();
    if (key) bindBurner(key);
  }

  window.addEventListener("eip6963:announceProvider", ((e: CustomEvent<Detected>) => {
    const d = e.detail;
    if (!d?.info?.rdns || !d.provider) return;
    if (store.detected.some((x) => x.info.uuid === d.info.uuid)) return;
    set({ detected: [...store.detected, { info: d.info, provider: d.provider }] });
    // The wallet the player used last time: reconnect silently if the site is still allowed.
    if (store.wallet.status === "idle" && localStorage.getItem(LAST) === d.info.rdns) void resume(d);
  }) as EventListener);
  window.dispatchEvent(new Event("eip6963:requestProvider"));

  // An older wallet that only knows `window.ethereum`. Given a moment, so that a wallet which
  // does speak EIP-6963 is listed under its own name rather than as "Browser wallet".
  window.setTimeout(() => {
    const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
    if (!store.detected.length && eth) {
      const d: Detected = { info: { uuid: "injected", name: "Browser wallet", icon: "", rdns: "injected" }, provider: eth };
      set({ detected: [d] });
      if (store.wallet.status === "idle" && localStorage.getItem(LAST) === "injected") void resume(d);
    }
    set({ settled: true });
  }, 500);
}

/** The flag each wallet sets on the `window.ethereum` it injects, and the start of its EIP-6963
 *  id. Rabby, Phantom and others also set `isMetaMask` for old sites, so MetaMask comes last. */
const DEFAULT_FLAGS: readonly (readonly [string, string])[] = [
  ["isRabby", "io.rabby"],
  ["isPhantom", "app.phantom"],
  ["isCoinbaseWallet", "com.coinbase"],
  ["isOkxWallet", "com.okex"],
  ["isBraveWallet", "com.brave"],
  ["isTrust", "com.trustwallet"],
  ["isMetaMask", "io.metamask"],
];

/** The wallet a tap on "Connect wallet" opens, with no list to choose from first: the one the
 *  player connected here before; else the browser's own default, the extension holding
 *  `window.ethereum`; else the first that announced itself. Anyone with a second wallet can still
 *  pick it from the arrow beside the button. */
export function preferredWallet(detected: readonly Detected[]): Detected | null {
  if (!detected.length) return null;
  const last = localStorage.getItem(LAST);
  const before = detected.find((d) => d.info.rdns === last);
  if (before) return before;
  const eth = (window as unknown as { ethereum?: Eip1193 & Record<string, unknown> }).ethereum;
  if (eth) {
    const same = detected.find((d) => d.provider === eth);
    if (same) return same;
    // Some wallets hand EIP-6963 a different object from the one in window.ethereum.
    for (const [flag, rdns] of DEFAULT_FLAGS) {
      const hit = eth[flag] === true ? detected.find((d) => d.info.rdns.startsWith(rdns)) : undefined;
      if (hit) return hit;
    }
  }
  return detected[0]!;
}

/* --- connecting --------------------------------------------------------------------------- */

const asAddress = (a: unknown): Address | null => {
  try {
    return typeof a === "string" ? getAddress(a) : null;
  } catch {
    return null;
  }
};

let unbind: (() => void) | null = null;

function bind(d: Detected, address: Address, chainId: number): void {
  unbind?.();
  const onAccounts = (accounts: unknown[]) => {
    const next = asAddress(accounts[0]);
    if (!next) return forget(null);
    if (store.wallet.status === "connected") set({ wallet: { ...store.wallet, address: next } });
  };
  const onChain = (hex: unknown) => {
    if (store.wallet.status === "connected" && typeof hex === "string") {
      set({ wallet: { ...store.wallet, chainId: Number.parseInt(hex, 16) } });
    }
  };
  d.provider.on?.("accountsChanged", onAccounts as (...a: never[]) => void);
  d.provider.on?.("chainChanged", onChain as (...a: never[]) => void);
  unbind = () => {
    d.provider.removeListener?.("accountsChanged", onAccounts as (...a: never[]) => void);
    d.provider.removeListener?.("chainChanged", onChain as (...a: never[]) => void);
  };
  localStorage.setItem(LAST, d.info.rdns);
  set({ wallet: { status: "connected", via: d.info, provider: d.provider, address, chainId } });
}

async function chainOf(p: Eip1193): Promise<number> {
  const hex = await p.request({ method: "eth_chainId" });
  return typeof hex === "string" ? Number.parseInt(hex, 16) : 0;
}

/** Silent: `eth_accounts` never opens a pop-up. */
async function resume(d: Detected): Promise<void> {
  try {
    const accounts = (await d.provider.request({ method: "eth_accounts" })) as unknown[];
    const address = asAddress(accounts?.[0]);
    if (!address) return;
    bind(d, address, await chainOf(d.provider));
  } catch {
    // A locked or confused wallet just means "not connected yet".
  }
}

/** Asks the wallet for permission. This one opens the wallet's pop-up, on the player's click. */
export async function connect(d: Detected): Promise<void> {
  set({ wallet: { status: "connecting", via: d.info } });
  try {
    const accounts = (await d.provider.request({ method: "eth_requestAccounts" })) as unknown[];
    const address = asAddress(accounts?.[0]);
    if (!address) throw new Error("The wallet didn't share an address.");
    bind(d, address, await chainOf(d.provider));
  } catch (e) {
    set({ wallet: { status: "idle", error: walletMessage(e) } });
  }
}

/* --- the Howl wallet ---------------------------------------------------------------------- */

function bindBurner(key: Hex): void {
  const address = addressOfKey(key);
  set({ burner: address });
  bind({ info: BURNER_INFO, provider: burnerProvider(key) }, address, CHAIN_ID);
}

export const isBurner = (w: WalletState): boolean => w.status !== "idle" && w.via.rdns === BURNER_RDNS;

/** The wallet connected right now, outside React: its address, and the key when it's the Howl wallet
 *  this browser keeps (which only ever signs here, for this page). */
export function connectedNow(): { address: Address; key: Hex | null } | null {
  const w = store.wallet;
  if (w.status !== "connected") return null;
  const key = isBurner(w) ? storedKey() : null;
  return { address: w.address, key: key && addressOfKey(key) === w.address ? key : null };
}

/** "Play now": the Howl wallet this browser already keeps, or a new one made here and now. */
export function playNow(): void {
  try {
    bindBurner(storedKey() ?? makeKey());
  } catch {
    set({ wallet: { status: "idle", error: "This browser won't let Howl store a wallet (private mode can do that). Connect a wallet instead." } });
  }
}

/** The key, for the player's own backup screen. */
export const burnerKey = (): Hex | null => storedKey();

/** Makes a backed-up key this browser's Howl wallet and connects it. Whatever was connected lets
 *  go first, with its decrypt permit. */
export async function importBurner(key: Hex): Promise<void> {
  if (store.wallet.status === "connected") await disconnect();
  keepKey(key);
  bindBurner(key);
}

/** Deletes the Howl wallet from this browser. Without a backup, it is gone for good. */
export async function removeBurner(): Promise<void> {
  if (isBurner(store.wallet)) await disconnect();
  dropKey();
  set({ burner: null });
}

/** Moves the wallet to Sepolia, adding the network first if the wallet has never seen it. */
export async function switchToSepolia(): Promise<void> {
  const w = store.wallet;
  if (w.status !== "connected") return;
  try {
    await w.provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] });
  } catch (e) {
    if (codeOf(e) !== 4902) throw new Error(walletMessage(e));
    await w.provider.request({ method: "wallet_addEthereumChain", params: [SEPOLIA_PARAMS] });
  }
  // Some wallets switch without firing chainChanged at a page that did the asking.
  const chainId = await chainOf(w.provider);
  if (store.wallet.status === "connected") set({ wallet: { ...store.wallet, chainId } });
}

/** Lets go of the wallet. Where the wallet supports it, the site's permission is revoked too, so
 *  "disconnect" means what it says instead of quietly reconnecting on the next visit. The decrypt
 *  permit stored on this device goes with it. */
export async function disconnect(): Promise<void> {
  const w = store.wallet;
  await forgetZama();
  if (w.status === "connected") {
    await w.provider
      .request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] })
      .catch(() => undefined);
  }
  forget(null);
}

function forget(error: string | null): void {
  unbind?.();
  unbind = null;
  localStorage.removeItem(LAST);
  set({ wallet: { status: "idle", error } });
}

export const onSepolia = (w: WalletState): boolean => w.status === "connected" && w.chainId === CHAIN_ID;

/* --- errors ------------------------------------------------------------------------------- */

/** The first numeric code in the error or its causes: viem wraps a wallet's own error (4001 for a
 *  cancel) a few layers down, under errors of its own that carry none. */
function codeOf(e: unknown): number | undefined {
  let at = e as { code?: unknown; cause?: unknown } | null;
  for (let i = 0; at && typeof at === "object" && i < 8; i++) {
    if (typeof at.code === "number") return at.code;
    at = at.cause as typeof at;
  }
  return undefined;
}

/** The handful of wallet errors a player actually meets, in words. */
export function walletMessage(e: unknown): string {
  switch (codeOf(e)) {
    case 4001:
      return "You cancelled that in your wallet.";
    case -32002:
      return "Your wallet already has a request waiting. Open it to finish or cancel that first.";
    case 4100:
      return "Your wallet is locked, or hasn't allowed this site yet.";
  }
  // viem's own errors keep the plain sentence in shortMessage; message adds pages of detail.
  const short = (e as { shortMessage?: unknown } | null)?.shortMessage;
  const m = typeof short === "string" ? short : e instanceof Error ? e.message : "";
  return m && m.length < 160 ? m : "The wallet didn't answer as expected.";
}
