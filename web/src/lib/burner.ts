// The Howl wallet: "Play now", with no extension to install and no pop-ups at all.
//
// The key is made by the player's own browser the first time they press Play now (viem's
// generatePrivateKey, which draws on crypto.getRandomValues), and it stays in this browser's
// localStorage. Nothing here sends it anywhere: Howl's server never sees it. The player can back
// it up (show it, copy it) and bring it to another browser (import).
//
// It is a testnet wallet for a game. Any script running on this page could read localStorage, so
// the backup screen says plainly: Sepolia only, never real money.
//
// To the rest of the app it is one more EIP-1193 provider, so the wallet store, Zama's decrypt
// permit and viem's contract writes all work through it unchanged. It signs at once, because the
// player's own click on a Howl button is the approval.
import { createPublicClient, createWalletClient, getAddress, isHex, type Address, type Hex, type Transport } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { CHAIN_HEX, CHAIN_ID, sepoliaTransport } from "./chain.ts";
import type { Eip1193, WalletInfo } from "./wallet.ts";

export const BURNER_RDNS = "howl.burner";

const ICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#f2b443"/>' +
      '<path d="M14.6 5.2a7.2 7.2 0 1 0 4.6 12.1A6.1 6.1 0 0 1 14.6 5.2z" fill="#0c0d10"/></svg>',
  );

export const BURNER_INFO: WalletInfo = { uuid: "howl-burner", name: "Howl wallet", icon: ICON, rdns: BURNER_RDNS };

/* --- the key ------------------------------------------------------------------------------ */

const KEY = "howl.burner";

/** A pasted key, tidied: spaces trimmed, `0x` added if it was left off. Null unless it is a key
 *  secp256k1 accepts (zero, or anything past the curve order, is not). */
export function parseKey(text: string): Hex | null {
  const t = text.trim();
  const hex = /^[0-9a-fA-F]{64}$/.test(t) ? `0x${t}` : t;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) return null;
  try {
    privateKeyToAccount(hex as Hex);
    return hex.toLowerCase() as Hex;
  } catch {
    return null;
  }
}

export const addressOfKey = (key: Hex): Address => privateKeyToAccount(key).address;

/** The key this browser keeps, if it has one. */
export function storedKey(): Hex | null {
  try {
    return parseKey(localStorage.getItem(KEY) ?? "");
  } catch {
    return null; // Storage blocked (some private modes): there is simply no key.
  }
}

/** A brand-new key, made here in the browser, and kept. */
export function makeKey(): Hex {
  const key = generatePrivateKey();
  localStorage.setItem(KEY, key);
  return key;
}

export function keepKey(key: Hex): void {
  localStorage.setItem(KEY, key);
}

export function dropKey(): void {
  localStorage.removeItem(KEY);
}

/* --- the provider ------------------------------------------------------------------------- */

class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const notMine = () => new RpcError(4100, "That request names an address the Howl wallet doesn't hold.");
const sepoliaOnly = () => new RpcError(4901, "The Howl wallet only plays on Sepolia.");

const big = (v: unknown): bigint | undefined =>
  typeof v === "bigint" ? v : typeof v === "number" ? BigInt(v) : typeof v === "string" && v !== "" ? BigInt(v) : undefined;

/** A JSON-RPC transaction object (hex strings) back into the values viem takes. */
function txFrom(tx: Record<string, unknown>, nonce: number) {
  const out: Record<string, unknown> = { nonce };
  if (typeof tx.to === "string") out.to = getAddress(tx.to);
  const data = tx.data ?? tx.input;
  if (typeof data === "string" && data !== "0x") out.data = data;
  const fields = ["value", "gas", "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas"] as const;
  for (const f of fields) {
    const v = big(tx[f]);
    if (v !== undefined) out[f] = v;
  }
  if (Array.isArray(tx.accessList)) out.accessList = tx.accessList;
  return out;
}

/** The Howl wallet as an EIP-1193 provider. `transport` is how it reaches Sepolia: the public
 *  nodes in the app, a stand-in in the tests. */
export function burnerProvider(key: Hex, transport: Transport = sepoliaTransport): Eip1193 {
  const account = privateKeyToAccount(key);
  const client = createWalletClient({ account, chain: sepolia, transport });
  const reader = createPublicClient({ chain: sepolia, transport });
  const me = account.address;
  const mine = (a: unknown) => typeof a === "string" && a.toLowerCase() === me.toLowerCase();

  // Sends go one at a time, each with the next nonce. The count comes from the network but never
  // goes backwards from what this page has already sent, because a load-balanced public node can
  // answer from a block behind. The nonce only moves on once a send is accepted, so a send that
  // fails before it is broadcast leaves no gap for the next one to fall into.
  let next = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const send = (tx: Record<string, unknown>): Promise<Hex> => {
    const run = queue.then(async () => {
      const counted = await reader.getTransactionCount({ address: me, blockTag: "pending" });
      const nonce = Math.max(counted, next);
      const hash = await client.sendTransaction(txFrom(tx, nonce) as unknown as Parameters<typeof client.sendTransaction>[0]);
      next = nonce + 1;
      return hash;
    });
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    async request({ method, params }) {
      const p: unknown[] = Array.isArray(params) ? params : [];
      switch (method) {
        case "eth_accounts":
        case "eth_requestAccounts":
          return [me];
        case "eth_chainId":
          return CHAIN_HEX;
        case "net_version":
          return String(CHAIN_ID);

        case "wallet_switchEthereumChain":
        case "wallet_addEthereumChain": {
          const want = (p[0] as { chainId?: unknown } | undefined)?.chainId;
          if (typeof want === "string" && Number.parseInt(want, 16) === CHAIN_ID) return null;
          throw sepoliaOnly();
        }
        case "wallet_getPermissions":
        case "wallet_requestPermissions":
          return [{ parentCapability: "eth_accounts" }];
        case "wallet_revokePermissions":
          return null; // Nothing to revoke: the key stays until the player removes it.

        case "personal_sign": {
          // The message comes first by the spec; a few old callers put the address first.
          const [a, b] = p;
          const [message, who] = mine(a) && !mine(b) ? [b, a] : [a, b];
          if (!mine(who)) throw notMine();
          if (typeof message !== "string") throw new RpcError(-32602, "personal_sign needs a message.");
          return account.signMessage({ message: isHex(message) ? { raw: message } : message });
        }

        case "eth_signTypedData_v4": {
          const [who, raw] = p;
          if (!mine(who)) throw notMine();
          const data = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
            domain?: Record<string, unknown>;
            types?: Record<string, unknown>;
            primaryType?: string;
            message?: Record<string, unknown>;
          };
          // A signature meant for another chain (a mainnet token permit, say) is refused. Zama's
          // decrypt permit names Sepolia, so it passes.
          const domain = data.domain ?? {};
          if (domain.chainId !== undefined && Number(domain.chainId) !== CHAIN_ID) throw sepoliaOnly();
          // viem works the domain's type out for itself, and refuses one handed to it.
          const { EIP712Domain: _domainType, ...types } = data.types ?? {};
          const typed = { domain, types, primaryType: data.primaryType, message: data.message ?? {} };
          return account.signTypedData(typed as unknown as Parameters<typeof account.signTypedData>[0]);
        }

        case "eth_sendTransaction": {
          const tx = p[0] as Record<string, unknown> | undefined;
          if (!tx || (tx.from !== undefined && !mine(tx.from))) throw notMine();
          if (tx.chainId !== undefined && Number(tx.chainId) !== CHAIN_ID) throw sepoliaOnly();
          return send(tx);
        }
      }
      // Any other signing or wallet request is one this wallet doesn't offer. Everything else is a
      // read, and goes straight to Sepolia's public nodes.
      if (method.startsWith("wallet_") || method.startsWith("eth_sign") || method.startsWith("personal_")) {
        throw new RpcError(4200, `The Howl wallet doesn't support ${method}.`);
      }
      return reader.request({ method, params } as never);
    },
    // A Howl wallet never changes account or chain under the page, so there is nothing to announce.
    on() {},
    removeListener() {},
  };
}
