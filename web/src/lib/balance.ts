// The player's cUSDT balance, sealed until they ask to see it.
//
// On chain the balance is a ciphertext. Anyone can read its handle (a 32-byte pointer to the
// ciphertext); only the owner can have it decrypted, by signing a permit for Zama's KMS. So this
// polls the handle, which is free and public, and decrypts only when the player clicks Reveal.
//
// Two promises kept here:
//   - No wallet pop-up ever comes from a background refresh. When the balance changes while it is
//     revealed, it is decrypted again only if the permit is already signed; otherwise it reseals.
//   - A stale number is never shown as current. Once the page knows of a newer balance (the
//     handle moved, or a wrap just landed), the old number goes and the view says "updating"
//     until the new one is decrypted. If it can't be, the balance reseals.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { CUSDT } from "@howl/shared/sepolia.ts";
import { isZeroHandle, readBalanceHandle, useVisibleInterval } from "./chain.ts";
import { onSepolia, switchToSepolia, walletMessage, type WalletState } from "./wallet.ts";
import { PERMIT_CONTRACTS, retryTransient, zamaFor, zamaMessage, zamaReady } from "./zama.ts";

export type BalanceView =
  | { kind: "none" }
  | { kind: "reading" }
  /** Every public RPC failed. Says nothing about the balance itself. */
  | { kind: "unreadable" }
  /** An all-zero handle: this account has never held cUSDT. That is a real, public 0. */
  | { kind: "empty" }
  | { kind: "sealed"; busy: boolean }
  | { kind: "open"; value: bigint; busy: boolean }
  /** A newer balance than the one held is on chain, and is being read (and, if the player has
   *  revealed, decrypted). `was`: the number shown before, kept for nothing but a tick that
   *  shouldn't flicker; never display it as the balance. */
  | { kind: "updating"; revealed: boolean; was: bigint | null };

/** A handle and the block it was read at. */
type Handle = { status: "reading" } | { status: "failed" } | { status: "ok"; handle: Hex; block: bigint };

export function useBalance(w: WalletState) {
  const address = w.status === "connected" ? w.address : null;
  const [handle, setHandle] = useState<Handle>({ status: "reading" });
  const [open, setOpen] = useState<{ handle: Hex; value: bigint } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The player asked to see the number, and hasn't hidden it since. */
  const [want, setWant] = useState(false);
  /** Bumped to read the handle now, not at the next tick (after the player wraps some cUSDT). */
  const [bump, setBump] = useState(0);

  /** The newest block a read was made at, or asked for. Reads never go back past it, so a node a
   *  block behind can't swap the balance just shown for the one from before. */
  const seen = useRef(0n);
  /** The block the handle held now was read at. Below `seen` after a wrap: a read is owed. */
  const heldAt = useRef(0n);
  /** A block known to hold a newer balance than any handle read before it (a wrap's receipt). A
   *  handle read below it is out of date, and its number is not shown. */
  const [floor, setFloor] = useState(0n);

  // Everything resets when the account changes: one player's number never shows under another's.
  const live = useRef(address);
  useEffect(() => {
    live.current = address;
    seen.current = 0n;
    heldAt.current = 0n;
    setFloor(0n);
    setHandle({ status: "reading" });
    setOpen(null);
    setWant(false);
    setError(null);
  }, [address]);

  useVisibleInterval(
    () => {
      if (!address) return;
      readBalanceHandle(address, seen.current).then(
        ({ handle: h, block }) => {
          if (live.current !== address || block < seen.current) return;
          seen.current = block;
          heldAt.current = block;
          setHandle((prev) =>
            prev.status === "ok" && prev.handle === h && prev.block >= block ? prev : { status: "ok", handle: h, block },
          );
        },
        () => {
          if (live.current !== address) return;
          // A blip keeps the last good handle; only a first read that fails says "unreadable".
          setHandle((prev) => (prev.status === "ok" ? prev : { status: "failed" }));
          // Owed a newer balance (a node hadn't reached the wrap's block yet): look again soon,
          // not in fifteen seconds.
          if (heldAt.current < seen.current) window.setTimeout(() => live.current === address && setBump((n) => n + 1), 3_000);
        },
      );
    },
    15_000,
    [address, bump],
  );

  /** The handle held is older than a balance the page knows about. */
  const behind = handle.status === "ok" && handle.block < floor;

  const decrypt = useCallback(
    async (h: Hex, quiet: boolean) => {
      if (w.status !== "connected") return;
      const who = w.address;
      setBusy(true);
      setError(null);
      try {
        if (quiet && !zamaReady(who)) throw new Error("sealed");
        const sdk = await zamaFor(w.provider, who);
        // Quietly means without a signature: if the permit lapsed, reseal instead of asking.
        if (quiet && !(await sdk.permits.hasPermit([CUSDT]))) throw new Error("sealed");
        // Asked for: sign for the card too, so opening it later needs no second signature. Free,
        // and a no-op when a permit already covers both.
        if (!quiet) await sdk.permits.grantPermit(PERMIT_CONTRACTS);
        // Decrypt the handle this page read, not whatever "latest" a node returns now: the number
        // shown always belongs to the handle it is shown for. Right after the balance changes, a
        // node a block behind can still refuse the new handle; a few seconds later it won't. Each
        // try after the first reuses the stored permit, so it never brings a second signature.
        const clear = await retryTransient(
          () => sdk.decryption.decryptValues([{ encryptedValue: h, contractAddress: CUSDT }]),
          { keepGoing: () => live.current === who },
        );
        const value = clear[h];
        if (typeof value !== "bigint") throw new Error("The balance couldn't be decrypted.");
        if (live.current === who) setOpen({ handle: h, value });
      } catch (e) {
        if (live.current !== who) return;
        setOpen(null);
        setWant(false);
        if (quiet) setError("Your balance changed. Reveal again to see it.");
        else setError(zamaMessage(e));
      } finally {
        if (live.current === who) setBusy(false);
      }
    },
    [w],
  );

  // While revealed, follow the balance: a new handle means a new number to decrypt. Also finishes a
  // Reveal asked for while a newer handle was still being read (`want` with nothing open): that one
  // may ask for the permit, because the player clicked for it.
  useEffect(() => {
    if (!want || busy || behind || handle.status !== "ok" || isZeroHandle(handle.handle)) return;
    if (open?.handle === handle.handle) return;
    void decrypt(handle.handle, open !== null);
  }, [want, busy, behind, handle, open, decrypt]);

  const reveal = useCallback(async () => {
    if (handle.status !== "ok") return;
    setError(null);
    // The permit is signed for Sepolia; a wallet on another network would refuse to sign it.
    if (!onSepolia(w)) {
      try {
        await switchToSepolia();
      } catch (e) {
        setError(walletMessage(e));
        return;
      }
    }
    setWant(true);
    // Never decrypt a handle already known to be out of date: the effect above decrypts the new
    // one as soon as it is read.
    if (behind || isZeroHandle(handle.handle)) return;
    await decrypt(handle.handle, false);
  }, [handle, behind, w, decrypt]);

  const hide = useCallback(() => {
    setWant(false);
    setOpen(null);
    setError(null);
  }, []);

  let view: BalanceView;
  if (!address) view = { kind: "none" };
  else if (handle.status === "reading") view = { kind: "reading" };
  else if (handle.status === "failed") view = { kind: "unreadable" };
  // A number belongs to one handle. Out of date, or not yet decrypted for the handle now held: no
  // number, only "updating". (The last case is a Reveal asked for while out of date, in the moment
  // before the effect above starts its decrypt.)
  else if (behind || (open && open.handle !== handle.handle) || (want && !open && !busy && !isZeroHandle(handle.handle)))
    view = { kind: "updating", revealed: want, was: open?.value ?? null };
  else if (isZeroHandle(handle.handle)) view = { kind: "empty" };
  else if (open) view = { kind: "open", value: open.value, busy };
  else view = { kind: "sealed", busy };

  /** Read the handle now. `atLeast`: a block known to hold a newer balance (a wrap's receipt):
   *  until a handle read at or after it arrives, no older number is shown. */
  const refresh = useCallback((atLeast?: bigint) => {
    if (atLeast !== undefined) {
      if (atLeast > seen.current) seen.current = atLeast;
      setFloor((f) => (atLeast > f ? atLeast : f));
    }
    setBump((n) => n + 1);
  }, []);

  return { view, error, reveal, hide, refresh };
}
