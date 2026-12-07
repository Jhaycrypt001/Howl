// Sealing an accusation: one encrypted seat number a Moon, sent by the player's own wallet.
//
// The seat is encrypted in this browser before anything leaves it. Zama's SDK binds the
// ciphertext to Howl and to this wallet (so nobody can lift it into their own transaction), and
// Howl scores it without ever decrypting it: the same operations run for a villager and a wolf, for
// a hit and a miss. What the chain shows is that this seat sealed this Moon, and nothing else.
//
// The player can read their own accusations back (the contract grants their wallet, and only
// theirs, access to each one), with the same permit that opens their card.
import { createWalletClient, custom, parseAbi, parseEventLogs, type Abi, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { useEffect, useState } from "react";
import { howlAbi } from "@howl/shared/abi.ts";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import { PROTOCOL_ERRORS, sentenceFor } from "@howl/shared/errors.ts";
import { MOONS, SEATS } from "@howl/shared/rules.ts";
import { isZeroHandle, publicClient } from "./chain.ts";
import { causes, revertName } from "./stake.ts";
import { walletMessage, type Eip1193 } from "./wallet.ts";
import { EncryptError, encryptInput, type KeyProgress } from "./encrypt.ts";
import { retryTransient, zamaFor } from "./zama.ts";

/** A seal measured 1.72M gas on Sepolia, and every seal runs the same operations whatever it
 *  accuses. Fixed rather than estimated, for the same reason as a stake: a starved FHE call
 *  reverts with no data, and an estimate on a node a block behind can come in short. */
export const SEAL_GAS = 2_300_000n;

const sealAbi = [...howlAbi, ...parseAbi(PROTOCOL_ERRORS)] as Abi;

export type SealStep =
  /** Made on a worker thread (see encrypt.ts): about half a minute on a two-core laptop. */
  | { step: "encrypting"; attempt?: number; key?: KeyProgress }
  | { step: "checking" }
  | { step: "signing" }
  | { step: "landing"; tx: Hex };

export class SealError extends Error {
  readonly tx: Hex | null;

  constructor(message: string, tx: Hex | null = null) {
    super(message);
    this.tx = tx;
  }
}

export interface Sealed {
  tx: Hex;
  moon: number;
  block: bigint;
}

/**
 * The least time a seal needs left in its Moon when the wallet sends it: about one Sepolia block.
 * Howl dates a seal by the block that includes it, so a seal included after its Moon sets counts
 * for the next Moon, and spends that one.
 */
export const SEAL_LAND_SECS = 15;

/** Seals an accusation against `target` (0-based) for `moon`, which sets at `endsAt`. */
export async function sealAccusation(o: {
  provider: Eip1193;
  address: Address;
  tableId: number;
  target: number;
  /** The Moon the player picked in, and when it sets (unix seconds, the chain's clock). */
  moon: number;
  endsAt: number;
  /** The chain's clock now, in unix seconds. */
  now: () => number;
  onStep: (s: SealStep) => void;
}): Promise<Sealed> {
  const { provider, address: me, tableId, target, moon, endsAt, now, onStep } = o;
  if (!Number.isInteger(target) || target < 0 || target >= SEATS) throw new SealError("Pick a seat to accuse first.");
  // Asked before the encryption (no point encrypting for a Moon that's setting) and again just
  // before the wallet sends: a slow encryption can outlast the Moon it started in.
  const inTime = (): void => {
    const left = endsAt - now();
    if (left <= 0) {
      throw new SealError(`Moon ${moon} set before your accusation was ready. Nothing was sent: pick again for the Moon that's up.`);
    }
    if (left < SEAL_LAND_SECS) {
      throw new SealError(
        `Moon ${moon} sets in ${Math.ceil(left)} s, too soon for Sepolia to include your accusation. Nothing was sent: it would have counted for the next Moon.`,
      );
    }
  };
  inTime();

  const enc = await encryptInTime({ target, me, endsAt, now, onStep, inTime });
  const args = [BigInt(tableId), enc.handle, enc.inputProof] as const;

  onStep({ step: "checking" });
  const [fees, wei] = await Promise.all([publicClient.estimateFeesPerGas(), publicClient.getBalance({ address: me })]);
  if (wei < SEAL_GAS * fees.maxFeePerGas) throw new SealError("This wallet needs a little Sepolia ETH for gas first.");
  try {
    await publicClient.simulateContract({ account: me, address: HOWL_ADDRESS, abi: sealAbi, functionName: "seal", args, gas: SEAL_GAS });
  } catch (e) {
    const name = revertName(e);
    // A refusal costs nothing here. An RPC that didn't answer says nothing about the seal, so the
    // send goes ahead and the chain decides.
    if (name !== null) throw new SealError(name ? sentenceFor(name) : "Sepolia would refuse this accusation. Nothing was sent; try again in a moment.");
  }

  inTime();
  onStep({ step: "signing" });
  const wallet = createWalletClient({ account: me, chain: sepolia, transport: custom(provider) });
  const tx = await wallet.writeContract({ address: HOWL_ADDRESS, abi: sealAbi, functionName: "seal", args, gas: SEAL_GAS });

  onStep({ step: "landing", tx });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: tx, timeout: 180_000 }).catch(() => {
    throw new SealError("Sepolia hasn't included your accusation yet. It may still land: check it on Etherscan before sealing again.", tx);
  });
  if (receipt.status !== "success") {
    throw new SealError("Your accusation didn't go through on Sepolia. The Moon may have set just before it landed.", tx);
  }
  const howlLogs = receipt.logs.filter((l) => l.address.toLowerCase() === HOWL_ADDRESS.toLowerCase());
  const sealed = parseEventLogs({ abi: howlAbi, eventName: "Sealed", logs: howlLogs })[0];
  if (!sealed) throw new SealError("Your transaction landed but Howl recorded no accusation. Check it on Etherscan.", tx);
  return { tx, moon: Number(sealed.args.moon), block: receipt.blockNumber };
}

/** How many times a seal is encrypted before the error goes to the player. */
const ENCRYPT_TRIES = 3;
/** The least Moon left worth starting another encryption in: one takes 25-60 s here. */
const RETRY_NEEDS_SECS = SEAL_LAND_SECS + 45;

/**
 * The seat number, encrypted, tried again when Zama's relayer fails or stalls (it did, several
 * times on 2026-12-04) and the Moon still has time. A stall is cut off where the seal could no
 * longer land anyway, so it never eats the time a retry needs.
 */
async function encryptInTime(o: {
  target: number;
  me: Address;
  endsAt: number;
  now: () => number;
  onStep: (s: SealStep) => void;
  inTime: () => void;
}): Promise<{ handle: Hex; inputProof: Hex }> {
  for (let attempt = 1; ; attempt++) {
    o.onStep(attempt === 1 ? { step: "encrypting" } : { step: "encrypting", attempt });
    const left = o.endsAt - o.now() - SEAL_LAND_SECS;
    try {
      return await encryptInput({
        type: "euint8",
        value: BigInt(o.target),
        contract: HOWL_ADDRESS,
        user: o.me,
        // The Moon's own clock, and the only one: a key still downloading then is given up (but keeps
        // downloading), and a proof still being made is stopped. A slow device is never cut short
        // before that, since a retry would cost it the same time again.
        deadlineMs: Math.max(20_000, left * 1000),
        onPhase: (p) =>
          o.onStep({ step: "encrypting", ...(attempt > 1 ? { attempt } : {}), ...(p.phase === "key" ? { key: { got: p.got, total: p.total } } : {}) }),
      });
    } catch (e) {
      o.inTime();
      if (!(e instanceof EncryptError) || e.code === "KEY_SLOW" || e.code === "ENCRYPT_SLOW" || attempt >= ENCRYPT_TRIES || o.endsAt - o.now() < RETRY_NEEDS_SECS) throw e;
    }
  }
}

/** A failed seal, in words. */
export function sealMessage(e: unknown): string {
  if (e instanceof SealError) return e.message;
  const zama = (e as { code?: unknown } | null)?.code;
  if (zama === "KEY_SLOW") {
    return "This browser was still downloading Zama's encryption key (4.6 MB, first time only), so nothing could be sealed in this Moon. Keep this tab open: the download carries on, and next time it is already here.";
  }
  if (zama === "ENCRYPT_SLOW") {
    return "This device was still encrypting your accusation when the Moon set, so nothing was sent. Encrypting is heavy work for a slow or busy device: seal early in the next Moon, and close other tabs if you can.";
  }
  if (zama === "ENCRYPTION_FAILED" || zama === "RELAYER_REQUEST_FAILED" || zama === "RPC_RATE_LIMITED" || zama === "ENCRYPT_STUCK") {
    return "Zama's relayer didn't finish encrypting your accusation. Nothing was sent; try again in a moment.";
  }
  if (e instanceof EncryptError) return "Your accusation couldn't be encrypted in this browser. Nothing was sent; try again.";
  for (const c of causes(e)) {
    if (c.name === "InsufficientFundsError" || /insufficient funds/i.test(c.message ?? "")) return "Not enough Sepolia ETH for gas.";
    if (c.name === "ChainMismatchError") return "Your wallet is on another network. Switch it to Sepolia.";
  }
  const name = revertName(e);
  if (name) return sentenceFor(name);
  return walletMessage(e);
}

/* ========================================================================================
 * Your own accusations, read back
 * ======================================================================================== */

/** The three pick handles of a seat: zero for a Moon not sealed yet. Never from a block older
 *  than `atLeast`, so a seal that just landed isn't read back as missing. */
export async function readPickHandles(tableId: number, seat: number, atLeast = 0n): Promise<readonly Hex[]> {
  const latest = await publicClient.getBlockNumber();
  const [, , , picks] = await publicClient.readContract({
    address: HOWL_ADDRESS,
    abi: howlAbi,
    functionName: "handlesOf",
    args: [BigInt(tableId), seat],
    blockNumber: latest > atLeast ? latest : atLeast,
  });
  return picks;
}

/** Which seat this wallet accused each Moon: index 0 is Moon 1, null for not sealed or not read. */
export type Picks = readonly (number | null)[];

export const NO_PICKS: Picks = Object.freeze(new Array<number | null>(MOONS).fill(null));

/**
 * Your accusations, decrypted only while `show` is true (your card is open: the same permit, and
 * the same "only on this screen" as the card). Never asks for a signature: with no permit, nothing
 * is decrypted. `known` is what this tab sealed itself, so a fresh pick shows at once while a
 * public node a block behind would still refuse to decrypt it.
 */
export function usePicks(o: {
  tableId: number;
  seat: number;
  provider: Eip1193;
  address: Address;
  sealedMask: number;
  show: boolean;
  known: Picks;
  floor: bigint;
}): { picks: Picks; reading: boolean } {
  const { tableId, seat, provider, address, sealedMask, show, known, floor } = o;
  const [read, setRead] = useState<Picks>(NO_PICKS);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    if (!show) return;
    // Moons sealed on chain, not read yet, and not known from this tab.
    const want = Array.from({ length: MOONS }, (_, i) => i).filter((i) => (sealedMask >> i) & 1 && read[i] == null && known[i] == null);
    if (!want.length) return;
    let stop = false;
    setReading(true);
    void (async () => {
      try {
        const handles = await readPickHandles(tableId, seat, floor);
        const items = want.flatMap((i) => {
          const h = handles[i];
          // A zero handle must never be decrypted: the SDK turns it into 0, which is seat 1.
          return h && !isZeroHandle(h) ? [{ i, h }] : [];
        });
        if (!items.length || stop) return;
        const sdk = await zamaFor(provider, address);
        if (stop || !(await sdk.permits.hasPermit([HOWL_ADDRESS]))) return;
        const clear = await retryTransient(
          () => sdk.decryption.decryptValues(items.map((x) => ({ encryptedValue: x.h, contractAddress: HOWL_ADDRESS }))),
          { keepGoing: () => !stop },
        );
        if (stop) return;
        setRead((was) => {
          const next = [...was];
          for (const { i, h } of items) {
            const v = clear[h];
            const n = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : null;
            // Only a seat number is shown. Anything else would be a misreading, not a pick.
            next[i] = n !== null && Number.isInteger(n) && n >= 0 && n < SEATS ? n : null;
          }
          return next;
        });
      } catch {
        // Quiet: the row says "sealed" without the seat, and the next change tries again.
      } finally {
        if (!stop) setReading(false);
      }
    })();
    return () => {
      stop = true;
      setReading(false);
    };
    // `read` is left out on purpose: a result arriving must not start another read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, sealedMask, tableId, seat, provider, address, known, floor]);

  const picks = Array.from({ length: MOONS }, (_, i) => (show ? (known[i] ?? read[i] ?? null) : null));
  return { picks, reading: show && reading };
}
