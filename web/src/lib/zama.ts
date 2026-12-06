// The Zama SDK, loaded only when a player first asks to decrypt something. (Encrypting, for a stake
// or a seal, happens on a worker thread instead: see encrypt.ts.)
//
// It is big (the KMS's WebAssembly comes with it), and a visitor reading the landing page never
// needs it, so it is a separate chunk fetched on the first "Reveal". One SDK per wallet address.
//
// What it keeps, and where: the first Reveal asks the player to sign a decrypt permit (an EIP-712
// message, not a transaction: free, and it moves nothing). The SDK stores that permit, a transport
// key pair and the values it has decrypted in this browser's IndexedDB, on the player's own device
// only, so the next Reveal needs no second signature. It wipes them itself when the wallet switches
// account, and `forgetZama` wipes them when the player disconnects.
import type { ZamaSDK } from "@zama-fhe/sdk";
import type { Address } from "viem";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import { CUSDT } from "@howl/shared/sepolia.ts";
import { publicClient } from "./chain.ts";
import type { Eip1193 } from "./wallet.ts";

/** Every contract a player decrypts from: their cUSDT balance, and their Howl card. One permit
 *  covers both, so whichever they open first asks for the only signature. */
export const PERMIT_CONTRACTS: Address[] = [CUSDT, HOWL_ADDRESS];

let current: { key: string; sdk: Promise<ZamaSDK> } | null = null;

export function zamaFor(provider: Eip1193, address: Address): Promise<ZamaSDK> {
  const key = address.toLowerCase();
  if (current?.key === key) return current.sdk;
  release();
  const sdk = build(provider, address);
  current = { key, sdk };
  // A failed build must not be cached forever: the next click gets a fresh attempt.
  sdk.catch(() => {
    if (current?.key === key) current = null;
  });
  return sdk;
}

/** Already built for this address? Lets a background refresh avoid downloading the SDK. */
export const zamaReady = (address: Address): boolean => current?.key === address.toLowerCase();

/** On disconnect: drop the stored permit and key pair, so this device can't decrypt again
 *  without a fresh signature. */
export async function forgetZama(): Promise<void> {
  const was = current;
  current = null;
  if (!was) return;
  const sdk = await was.sdk.catch(() => null);
  await sdk?.permits.clear().catch(() => undefined);
  sdk?.dispose();
}

function release(): void {
  const was = current;
  current = null;
  void was?.sdk.then((s) => s.dispose(), () => undefined);
}

async function build(provider: Eip1193, address: Address): Promise<ZamaSDK> {
  const [{ ZamaSDK, indexedDBStorage }, { web }, { createConfig }, { sepolia: fhe }, { createWalletClient, custom }, { sepolia }] =
    await Promise.all([
      import("@zama-fhe/sdk"),
      import("@zama-fhe/sdk/web"),
      import("@zama-fhe/sdk/viem"),
      import("@zama-fhe/sdk/chains"),
      import("viem"),
      import("viem/chains"),
    ]);
  const walletClient = createWalletClient({ chain: sepolia, transport: custom(provider), account: address });
  return new ZamaSDK(
    createConfig({
      chains: [fhe],
      publicClient,
      walletClient,
      // Decrypts only. Nothing on the page encrypts through this SDK (see encrypt.ts), so Zama's
      // own encrypt worker, 4.8 MB of script, is never started.
      relayers: { [fhe.id]: web({ offloadEncrypt: false }) },
      storage: indexedDBStorage,
      // A week, not the SDK's default month: a game you play on a borrowed laptop shouldn't stay
      // able to read your balance for thirty days.
      permitTTL: 7,
    }),
  );
}

const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code;

/**
 * A decrypt that may well work a few seconds later. Right after a balance changes (a wrap, a seat
 * paid for), the relayer SDK asks a public node whether this wallet may read the new handle, and a
 * node a block behind still says no: the grant only arrived in that block. The SDK reports that as
 * a plain DECRYPTION_FAILED (it looks for "not authorized to decrypt", and the relayer SDK says
 * "not authorized to user decrypt"), or as NOT_ENTITLED. A relayer that didn't answer is worth
 * another try too. A cancelled signature or an expired permit never is.
 */
export function zamaTransient(e: unknown): boolean {
  const code = codeOf(e);
  return code === "DECRYPTION_FAILED" || code === "NOT_ENTITLED" || code === "RELAYER_REQUEST_FAILED" || code === "RPC_RATE_LIMITED";
}

/** Runs a decrypt, trying again a few seconds apart while it fails in a way that can pass. */
export async function retryTransient<T>(
  run: () => Promise<T>,
  o: { tries?: number; gapMs?: number; keepGoing?: () => boolean } = {},
): Promise<T> {
  const tries = o.tries ?? 5;
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (e) {
      if (i >= tries || !zamaTransient(e) || o.keepGoing?.() === false) throw e;
      await new Promise((r) => setTimeout(r, o.gapMs ?? 3_500));
    }
  }
}

/** Every message in a chain of causes, lower-cased. */
function causeText(e: unknown): string {
  const out: string[] = [];
  let at = e as { message?: unknown; cause?: unknown } | null;
  for (let i = 0; at && typeof at === "object" && i < 8; i++) {
    if (typeof at.message === "string") out.push(at.message);
    at = at.cause as typeof at;
  }
  return out.join(" | ").toLowerCase();
}

/** What is being decrypted, for the wording of a failure. */
export type Sealed = "balance" | "card";

/** What went wrong with a decrypt, in words. */
export function zamaMessage(e: unknown, what: Sealed = "balance"): string {
  const card = what === "card";
  const code = codeOf(e);
  if ((code === "DECRYPTION_FAILED" || code === "NOT_ENTITLED") && /not authorized to (user )?decrypt/.test(causeText(e))) {
    return card
      ? "Sepolia hasn't caught up with the deal yet. Try again in a few seconds."
      : "Sepolia hasn't caught up with your new balance yet. Reveal again in a few seconds.";
  }
  switch (code) {
    case "SIGNING_REJECTED":
      return card ? "You cancelled the signature, so your card stays sealed." : "You cancelled the signature, so nothing was revealed.";
    case "DECRYPTION_FAILED":
      return card ? "Your card couldn't be decrypted just now. Try again in a moment." : "The balance couldn't be decrypted just now. Try again in a moment.";
    case "NOT_ENTITLED":
      return card ? "Only the wallet sitting in this seat can decrypt its card." : "This wallet isn't allowed to decrypt that balance.";
    case "RELAYER_REQUEST_FAILED":
    case "RPC_RATE_LIMITED":
      return "Zama's relayer didn't answer. Try again in a moment.";
    case "KEYPAIR_EXPIRED":
    case "INVALID_KEYPAIR":
      return card ? "Your decrypt permit expired. Decrypt again to sign a new one." : "Your decrypt permit expired. Reveal again to sign a new one.";
  }
  const m = e instanceof Error ? e.message : "";
  return m && m.length < 160 ? m : card ? "Your card couldn't be decrypted." : "The balance couldn't be decrypted.";
}
