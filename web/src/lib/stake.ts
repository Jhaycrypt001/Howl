// Taking a seat, and giving it up: the player's own wallet does both, straight with the chain.
//
// A seat is paid for with one cUSDT transfer. The player's wallet sends cUSDT's
// confidentialTransferAndCall to Howl with the amount encrypted, and the seat pass rides along as
// the call's data. cUSDT moves the (secret) amount and hands it to Howl in the same transaction;
// Howl seats the player as Pending and publishes one bit, "was it exactly 10?". Howl's keeper
// decrypts that bit in public and confirms the seat. Anyone could; the keeper is only first.
//
// The server's only part is the pass: a signature saying this X account may sit here with this
// wallet. It never sees the key, the amount, or the transaction before it lands.
//
// What a stake can cost a player who gets it wrong: only gas. A refused transaction moves nothing.
// A stake that isn't exactly 10 cUSDT (a balance too small, say) is sent back by cUSDT in the same
// transaction, and the keeper then frees the seat.
import {
  BaseError,
  ContractFunctionRevertedError,
  createWalletClient,
  custom,
  parseAbi,
  parseEventLogs,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { sepolia } from "viem/chains";
import { howlAbi } from "@howl/shared/abi.ts";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import { PROTOCOL_ERRORS, sentenceFor } from "@howl/shared/errors.ts";
import { STAKE } from "@howl/shared/rules.ts";
import { CUSDT } from "@howl/shared/sepolia.ts";
import { api, ApiError } from "./api.ts";
import { publicClient } from "./chain.ts";
import { walletMessage, type Eip1193 } from "./wallet.ts";
import { EncryptError, encryptInput, type KeyProgress } from "./encrypt.ts";

/**
 * Fixed gas limits. A stake measured 2.76M–2.80M on Sepolia (the encrypted transfer, Howl's seat
 * logic and the check bit). Estimating instead would run on a public node that may be a block
 * behind, and the FHE library starved of gas reverts with empty data, not "out of gas". Leaving
 * sends 10 cUSDT back with one more encrypted transfer.
 */
export const STAKE_GAS = 3_300_000n;
export const LEAVE_GAS = 1_500_000n;

/** cUSDT's call, plus every error Howl or Zama's protocol can raise inside it, so a refusal
 *  decodes to a name. Howl's errors bubble up through cUSDT unchanged. */
const stakeAbi = [
  ...parseAbi(["function confidentialTransferAndCall(address to, bytes32 encryptedAmount, bytes inputProof, bytes data) returns (bytes32)"]),
  ...howlAbi.filter((i) => i.type === "error"),
  ...parseAbi(PROTOCOL_ERRORS),
] as Abi;

const leaveAbi = [...howlAbi.filter((i) => i.type === "error"), ...parseAbi(["function leave(uint256 id)"]), ...parseAbi(PROTOCOL_ERRORS)] as Abi;

export type StakeStep =
  | { step: "pass" }
  /** The first time in a browser this loads Zama's FHE keys, which is most of the wait. */
  | { step: "encrypting"; key?: KeyProgress }
  /** A dry run on a public node: a stake the chain would refuse is stopped here, for free. */
  | { step: "checking" }
  | { step: "signing" }
  | { step: "landing"; tx: Hex };

export class StakeError extends Error {
  readonly tx: Hex | null;
  /** The server's reason code, when the server said no (no transaction was involved). */
  readonly code: string | null;

  constructor(message: string, o: { tx?: Hex | null; code?: string | null } = {}) {
    super(message);
    this.tx = o.tx ?? null;
    this.code = o.code ?? null;
  }
}

interface PassReply {
  tableId: number;
  player: Address;
  deadline: number;
  stakeData: Hex;
}

export interface Staked {
  tx: Hex;
  /** 0-based, as the contract numbers seats. */
  seat: number;
  block: bigint;
}

export interface StakeRun {
  provider: Eip1193;
  address: Address;
  tableId: number;
  /** The invite code, at a private table. */
  code: string | null;
  onStep: (s: StakeStep) => void;
}

/** The name of the contract error behind a failed call, "" for a revert with no data, or null
 *  when the call failed for some other reason (an RPC that didn't answer). */
export function revertName(e: unknown): string | null {
  if (!(e instanceof BaseError)) return null;
  const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
  if (!(r instanceof ContractFunctionRevertedError)) return null;
  return r.data?.errorName ?? "";
}

/** Stakes 10 cUSDT at a table. Resolves once the stake is in a block: the seat is then Pending
 *  until the check bit is confirmed, which the table screen watches for. */
export async function takeSeat(run: StakeRun): Promise<Staked> {
  const { provider, address: me, tableId, onStep } = run;

  onStep({ step: "pass" });
  let pass: PassReply;
  try {
    pass = await api<PassReply>(`/tables/${tableId}/pass`, {
      method: "POST",
      body: JSON.stringify({ player: me, ...(run.code ? { code: run.code } : {}) }),
    });
  } catch (e) {
    if (e instanceof ApiError) throw new StakeError(e.message, { code: e.code });
    throw new StakeError("Howl's server isn't answering, so no seat pass could be issued. Try again in a moment.");
  }

  onStep({ step: "encrypting" });
  const enc = await encryptInput({
    type: "euint64",
    value: STAKE,
    contract: CUSDT,
    user: me,
    onPhase: (p) => onStep(p.phase === "key" ? { step: "encrypting", key: { got: p.got, total: p.total } } : { step: "encrypting" }),
  });
  const args = [HOWL_ADDRESS, enc.handle, enc.inputProof, pass.stakeData] as const;

  onStep({ step: "checking" });
  const [fees, wei] = await Promise.all([publicClient.estimateFeesPerGas(), publicClient.getBalance({ address: me })]);
  if (wei < STAKE_GAS * fees.maxFeePerGas) throw new StakeError("This wallet needs a little Sepolia ETH for gas first. Get free gas above.");
  try {
    await publicClient.simulateContract({ account: me, address: CUSDT, abi: stakeAbi, functionName: "confidentialTransferAndCall", args, gas: STAKE_GAS });
  } catch (e) {
    const name = revertName(e);
    // A refusal costs nothing here. An RPC that didn't answer says nothing about the stake, so
    // the send goes ahead and the chain decides.
    if (name !== null) throw new StakeError(name ? sentenceFor(name) : "Sepolia would refuse this stake. Nothing was sent; try again in a moment.");
  }

  onStep({ step: "signing" });
  const wallet = createWalletClient({ account: me, chain: sepolia, transport: custom(provider) });
  const tx = await wallet.writeContract({ address: CUSDT, abi: stakeAbi, functionName: "confidentialTransferAndCall", args, gas: STAKE_GAS });

  onStep({ step: "landing", tx });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: tx, timeout: 180_000 }).catch(() => {
    throw new StakeError("Sepolia hasn't included your stake yet. It may still land: check it on Etherscan before trying again.", { tx });
  });
  if (receipt.status !== "success") {
    throw new StakeError("Your stake didn't go through on Sepolia, so your cUSDT never left your wallet. Someone may have taken the last seat first.", { tx });
  }
  const howlLogs = receipt.logs.filter((l) => l.address.toLowerCase() === HOWL_ADDRESS.toLowerCase());
  const taken = parseEventLogs({ abi: howlAbi, eventName: "SeatTaken", logs: howlLogs })[0];
  if (!taken) throw new StakeError("Your stake landed but Howl didn't seat you. Check the transaction on Etherscan.", { tx });
  return { tx, seat: Number(taken.args.seat), block: receipt.blockNumber };
}

/** Gives a confirmed seat back while the table is still filling. Howl sends the 10 cUSDT back. */
export async function leaveSeat(o: { provider: Eip1193; address: Address; tableId: number; onStep: (s: StakeStep) => void }): Promise<{ tx: Hex; block: bigint }> {
  const { provider, address: me, tableId, onStep } = o;
  const id = BigInt(tableId);

  onStep({ step: "checking" });
  const [fees, wei] = await Promise.all([publicClient.estimateFeesPerGas(), publicClient.getBalance({ address: me })]);
  if (wei < LEAVE_GAS * fees.maxFeePerGas) throw new StakeError("This wallet needs a little Sepolia ETH for gas first.");
  try {
    await publicClient.simulateContract({ account: me, address: HOWL_ADDRESS, abi: leaveAbi, functionName: "leave", args: [id], gas: LEAVE_GAS });
  } catch (e) {
    const name = revertName(e);
    if (name !== null) throw new StakeError(name ? sentenceFor(name) : "Sepolia would refuse this. Nothing was sent; try again in a moment.");
  }

  onStep({ step: "signing" });
  const wallet = createWalletClient({ account: me, chain: sepolia, transport: custom(provider) });
  const tx = await wallet.writeContract({ address: HOWL_ADDRESS, abi: leaveAbi, functionName: "leave", args: [id], gas: LEAVE_GAS });

  onStep({ step: "landing", tx });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: tx, timeout: 180_000 }).catch(() => {
    throw new StakeError("Sepolia hasn't included it yet. It may still land: check it on Etherscan before trying again.", { tx });
  });
  if (receipt.status !== "success") throw new StakeError("Leaving didn't go through on Sepolia. Your seat and your stake are where they were.", { tx });
  return { tx, block: receipt.blockNumber };
}

/** Gives up a seat pass that was never staked, so another wallet can take the seat. */
export const releasePass = (tableId: number): Promise<{ released: boolean }> => api(`/tables/${tableId}/pass/release`, { method: "POST" });

/** Every error in a chain of causes. */
export function* causes(e: unknown): Generator<{ name?: string; message?: string; code?: unknown }> {
  let at = e as { cause?: unknown } | null;
  for (let i = 0; at && i < 8; i++) {
    yield at as { name?: string; message?: string; code?: unknown };
    at = (at.cause as { cause?: unknown } | null) ?? null;
  }
}

/** A failed stake or leave, in words. */
export function stakeMessage(e: unknown): string {
  if (e instanceof StakeError) return e.message;
  const zama = (e as { code?: unknown } | null)?.code;
  if (zama === "KEY_SLOW") {
    return "Zama's encryption key (4.6 MB, first time only) is still downloading on this connection, so your stake wasn't sent. Keep this tab open and try again in a minute: the download carries on.";
  }
  if (zama === "ENCRYPT_SLOW") {
    return "This device spent over ten minutes encrypting your stake and was stopped. Nothing was sent. Close other tabs and try again.";
  }
  if (zama === "ENCRYPTION_FAILED" || zama === "RELAYER_REQUEST_FAILED" || zama === "RPC_RATE_LIMITED" || zama === "ENCRYPT_STUCK") {
    return "Zama's relayer didn't finish encrypting your stake. Nothing was sent; try again in a moment.";
  }
  if (e instanceof EncryptError) return "Your stake couldn't be encrypted in this browser. Nothing was sent; try again.";
  for (const c of causes(e)) {
    if (c.name === "InsufficientFundsError" || /insufficient funds/i.test(c.message ?? "")) return "Not enough Sepolia ETH for gas.";
    if (c.name === "ChainMismatchError") return "Your wallet is on another network. Switch it to Sepolia.";
  }
  const name = revertName(e);
  if (name) return sentenceFor(name);
  return walletMessage(e);
}
