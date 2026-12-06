// The keeper's Zama session: turning public ciphertext handles into KMS-signed cleartexts.
//
// Two of the keeper's calls cannot be made from the chain alone. `confirmSeat` needs the answer to
// "was the stake exactly 10 cUSDT?", and `settle` needs the wolves, the finders and every seat's
// points. Those live as ciphertext on chain; the contract will only accept them back with the KMS's
// signatures over them, which is what makes an off-chain decrypt safe to trust on chain.
//
// IMPORTANT: this is a PUBLIC decrypt, which only works on handles the contract has already made
// publicly decryptable -- `beginReveal` does that for the reveal list, and `take` does it for the
// stake check. The keeper holds no special reading rights. It cannot read a player's card, and
// nothing here would let it: a card is never made publicly decryptable, so asking for one simply
// fails. The keeper being unable to cheat is a property of the contract, not of its good behaviour.
import { ZamaSDK } from "@zama-fhe/sdk";
import { sepolia as sepoliaFhe } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { decodeAbiParameters, type Account, type Hex } from "viem";
import { config } from "../config.ts";
import { keeper, pub, retry, walletFor } from "../chain.ts";
import { log } from "../log.ts";

const logd = log.child("keeper:decrypt");

/** What the contract wants handed back: the cleartexts and the KMS signatures over them. */
export interface Opened {
  /** Pass straight to the contract as `cleartexts`. */
  cleartexts: Hex;
  /** Pass straight to the contract as `proof`. */
  proof: Hex;
  /** The same values decoded, for logging and for checking our own arithmetic first. */
  values: bigint[];
}

let sdk: ZamaSDK | null = null;

/** One session for the keeper wallet, built on first use so a missing key never stops the web side. */
function session(): ZamaSDK {
  if (sdk) return sdk;
  const account = keeper();
  const fheChain = { ...sepoliaFhe, id: config.chainId };
  sdk = new ZamaSDK(
    createConfig({
      chains: [fheChain],
      publicClient: pub(),
      walletClient: walletFor(account),
      relayers: { [fheChain.id]: node() },
    }),
  );
  logd.info("zama session ready");
  return sdk;
}

/** The decrypt itself, swappable so the gate check can run without the relayer. */
export type PublicDecrypt = (handles: Hex[], label: string) => Promise<Opened>;

const isZero = (h: string): boolean => /^0x0*$/.test(h);

const liveDecrypt: PublicDecrypt = async (handles, label) => {
  if (!handles.length) throw new Error(`${label}: nothing to decrypt`);
  if (handles.some(isZero)) throw new Error(`${label}: an uninitialised handle cannot be decrypted`);
  // The relayer is a third party on a testnet: it rate-limits, restarts and occasionally times out.
  // Nothing here is urgent to the second, so retry patiently rather than fail a whole game.
  const out = await retry(label, () => session().decryption.decryptPublicValues(handles), 30, 4_000);
  const cleartexts = out.abiEncodedClearValues as Hex;
  const values = decodeAbiParameters(
    handles.map(() => ({ type: "uint256" }) as const),
    cleartexts,
  ).map((v) => BigInt(v as bigint));
  return { cleartexts, proof: out.decryptionProof as Hex, values };
};

let decryptFn: PublicDecrypt = liveDecrypt;

/** An explicit seam, not module patching: ESM bindings are immutable, so a test that reassigned
 *  an imported function would leave the real one being called and pass while testing nothing. */
export function setDecryptForTests(fn: PublicDecrypt): () => void {
  decryptFn = fn;
  return () => {
    decryptFn = liveDecrypt;
  };
}

/** Decrypts handles the contract has already published. Returns what the contract needs back. */
export function publicDecrypt(handles: Hex[], label: string): Promise<Opened> {
  return decryptFn(handles, label);
}

/** True once a Zama session can be built at all, so a preflight can say so plainly. */
export function canDecrypt(): boolean {
  try {
    keeper();
    return true;
  } catch {
    return false;
  }
}

export type { Account };
