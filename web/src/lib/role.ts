// Your role card: one encrypted number per seat, dealt by the contract when the 15th seat is
// confirmed. 0 is a villager; k (1..15) is a wolf, and k - 1 is the other wolf's seat.
//
// The card's handle (a 32-byte pointer to the ciphertext) is public: anyone can read it with
// `handlesOf`. Only the seat's own wallet may have it decrypted. The contract granted that wallet,
// and nobody else, access in the deal. So the page reads the handle for free, and decrypts it only
// when the player asks, through Zama's relayer, which re-encrypts the card for a key that lives in
// this browser.
//
// One permit covers both things a player decrypts: their cUSDT balance and their Howl card (and
// later their own accusations). Whichever they open first asks for the one signature.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { howlAbi } from "@howl/shared/abi.ts";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import { SEATS } from "@howl/shared/rules.ts";
import { isZeroHandle, publicClient } from "./chain.ts";
import { onSepolia, switchToSepolia, walletMessage, type Eip1193, type WalletState } from "./wallet.ts";
import { PERMIT_CONTRACTS, retryTransient, zamaFor, zamaMessage, zamaReady } from "./zama.ts";

/** A seat's card handle. Zero until the deal, and for a moment after it on a node a block behind. */
export async function readCardHandle(tableId: number, seat: number): Promise<Hex> {
  const [, card] = await publicClient.readContract({
    address: HOWL_ADDRESS,
    abi: howlAbi,
    functionName: "handlesOf",
    args: [BigInt(tableId), seat],
  });
  return card;
}

export type Role = { kind: "villager" } | { kind: "wolf"; partner: number };

/** What a decrypted card says. Anything outside the deal's range is refused, not guessed at. */
export function roleOf(card: number, seat: number): Role | null {
  if (!Number.isInteger(card) || card < 0 || card > SEATS) return null;
  if (card === 0) return { kind: "villager" };
  const partner = card - 1;
  return partner === seat ? null : { kind: "wolf", partner };
}

/** While a card is being opened: the SDK loading, a signature, then the relayer. */
export type OpenStep = "loading" | "signing" | "relayer";

export type CardState =
  | { kind: "reading" }
  /** Every public node failed, a few times running. Still retrying. */
  | { kind: "unreadable" }
  | { kind: "sealed"; handle: Hex }
  | { kind: "open"; handle: Hex; role: Role; card: number };

/** The player opened this card in this browser and hasn't covered it since. A flag, not the role:
 *  the role stays in Zama's own store, and is decrypted again from it. */
const openKey = (tableId: number, address: Address): string => `howl.card.${tableId}.${address.toLowerCase()}`;
const wasOpen = (k: string): boolean => {
  try {
    return localStorage.getItem(k) === "1";
  } catch {
    return false;
  }
};
const markOpen = (k: string, on: boolean): void => {
  try {
    if (on) localStorage.setItem(k, "1");
    else localStorage.removeItem(k);
  } catch {
    // Private mode without storage: the card just asks again next time.
  }
};

async function decryptCard(provider: Eip1193, address: Address, handle: Hex, keepGoing: () => boolean): Promise<number> {
  const sdk = await zamaFor(provider, address);
  const clear = await retryTransient(() => sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: HOWL_ADDRESS }]), { keepGoing });
  const v = clear[handle];
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "number") return v;
  throw new Error("Zama's relayer returned no value for your card.");
}

/**
 * One seat's card, for the wallet sitting in it. Mount it keyed by table, seat and address: a
 * card never shows under another account.
 *
 * - The handle is read until a non-zero one arrives (right after the deal, a node a block behind
 *   still has zero, and a zero handle must never be decrypted: the SDK turns it into 0, a villager).
 * - `open()` is the button: it may ask for one signature. Nothing else here ever does.
 * - A card opened before in this browser opens again by itself on the next visit, but only if the
 *   permit is still there. Without one it stays sealed rather than ask.
 */
export function useCard(tableId: number, seat: number, w: Extract<WalletState, { status: "connected" }>) {
  const [state, setState] = useState<CardState>({ kind: "reading" });
  const [step, setStep] = useState<OpenStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Opened quietly, from a visit before: show it without the flip. */
  const [quiet, setQuiet] = useState(false);
  /** Whether a permit already covers Howl, so the page can say no signature is needed. Null: not known yet. */
  const [covered, setCovered] = useState<boolean | null>(null);
  const live = useRef(true);
  /** One opening at a time, claimed synchronously: the button's and the quiet re-open's. */
  const busy = useRef(false);
  const key = openKey(tableId, w.address);
  const { provider, address } = w;

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // The handle: read until there is one. It never changes after the deal, so no polling after that.
  useEffect(() => {
    let stop = false;
    let fails = 0;
    let timer: number | undefined;
    const tick = () => {
      readCardHandle(tableId, seat).then(
        (h) => {
          if (stop) return;
          if (isZeroHandle(h)) {
            timer = window.setTimeout(tick, 3_000);
            return;
          }
          setState((s) => (s.kind === "reading" || s.kind === "unreadable" ? { kind: "sealed", handle: h } : s));
        },
        () => {
          if (stop) return;
          if (++fails >= 3) setState((s) => (s.kind === "reading" ? { kind: "unreadable" } : s));
          timer = window.setTimeout(tick, 4_000);
        },
      );
    };
    tick();
    return () => {
      stop = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [tableId, seat]);

  const handle = state.kind === "sealed" || state.kind === "open" ? state.handle : null;

  const show = useCallback(
    (h: Hex, card: number, silent: boolean) => {
      const role = roleOf(card, seat);
      if (!role) throw new Error("Your card decrypted to a number the deal never makes. Nothing is shown.");
      setQuiet(silent);
      setState({ kind: "open", handle: h, role, card });
      markOpen(key, true);
    },
    [seat, key],
  );

  // The Zama SDK is a big download: fetch it while the player reads the sealed card, and find out
  // whether a permit from earlier (a balance Reveal) already covers this. A card opened here before
  // opens again, without a signature, if the permit is still there.
  useEffect(() => {
    if (!handle || state.kind !== "sealed") return;
    let stop = false;
    /** Whether this effect set the step. A click that came first owns it, and keeps it. */
    let stepped = false;
    const reopen = wasOpen(key);
    void (async () => {
      try {
        const sdk = await zamaFor(provider, address);
        const has = await sdk.permits.hasPermit([HOWL_ADDRESS]);
        if (stop || !live.current) return;
        setCovered(has);
        if (!reopen || !has || busy.current) return;
        busy.current = stepped = true;
        setStep("relayer");
        const card = await decryptCard(provider, address, handle, () => !stop && live.current);
        if (!stop && live.current) show(handle, card, true);
      } catch {
        // Quiet means quiet: a failure here leaves the card sealed, and the button still works.
      } finally {
        if (stepped) {
          busy.current = false;
          if (live.current) setStep(null);
        }
      }
    })();
    return () => {
      stop = true;
    };
    // Only when the handle first arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle]);

  const open = useCallback(async () => {
    if (state.kind !== "sealed" || busy.current) return;
    busy.current = true;
    const h = state.handle;
    setError(null);
    // The permit is signed for Sepolia; a wallet on another network would refuse to sign it.
    if (!onSepolia(w)) {
      try {
        await switchToSepolia();
      } catch (e) {
        busy.current = false;
        setError(walletMessage(e));
        return;
      }
    }
    try {
      setStep(zamaReady(address) ? "relayer" : "loading");
      const sdk = await zamaFor(provider, address);
      if (!(await sdk.permits.hasPermit([HOWL_ADDRESS]))) {
        if (!live.current) return;
        setStep("signing");
        // Both contracts in one permit: the balance Reveal won't ask again, nor will this.
        await sdk.permits.grantPermit(PERMIT_CONTRACTS);
        setCovered(true);
      }
      if (!live.current) return;
      setStep("relayer");
      const card = await decryptCard(provider, address, h, () => live.current);
      if (live.current) show(h, card, false);
    } catch (e) {
      if (live.current) setError(e instanceof Error && e.message.startsWith("Your card decrypted") ? e.message : zamaMessage(e, "card"));
    } finally {
      busy.current = false;
      if (live.current) setStep(null);
    }
  }, [state, w, provider, address, show]);

  /** Covers the card again, for a screen someone else can see. Opening it again needs no signature. */
  const cover = useCallback(() => {
    if (state.kind !== "open") return;
    markOpen(key, false);
    setQuiet(false);
    setState({ kind: "sealed", handle: state.handle });
  }, [state, key]);

  return { state, step, error, quiet, covered, open, cover };
}
