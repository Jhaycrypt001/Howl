// A seat pass: Howl's server signs one per (table, wallet, X account), so a verified table seats
// each X account once and a bot seat is marked blind. It's EIP-712 typed data, checked on-chain
// by HowlSeats.take(). The stake transfer carries it as data: abi.encode(uint256 table, SeatPass).

export type Hex = `0x${string}`;

export interface SeatPass {
  /** keccak256 of the X account id (or a bot's own id). Never zero. */
  xIdHash: Hex;
  /** A bot seat: its card is readable by nobody. Only at tables with botsFill. */
  isBot: boolean;
  /** Unix seconds after which the pass is refused. */
  deadline: bigint;
  /** The pass signer's EIP-712 signature, or "0x" for no pass. */
  signature: Hex;
}

/** Stake without a pass, at a table that isn't verified. */
export const NO_PASS: SeatPass = {
  xIdHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
  isBot: false,
  deadline: 0n,
  signature: "0x",
};

/** What the pass signer signs. */
export interface SeatPassMessage {
  table: bigint;
  player: Hex;
  xIdHash: Hex;
  isBot: boolean;
  deadline: bigint;
}

export const SEAT_PASS_TYPES = {
  SeatPass: [
    { name: "table", type: "uint256" },
    { name: "player", type: "address" },
    { name: "xIdHash", type: "bytes32" },
    { name: "isBot", type: "bool" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

export function seatPassDomain(chainId: number, howl: Hex) {
  return { name: "Howl", version: "1", chainId, verifyingContract: howl } as const;
}

/** The ABI types of the stake transfer's data: abi.encode(uint256 table, SeatPass pass). */
export const STAKE_DATA_TYPES = ["uint256", "tuple(bytes32 xIdHash, bool isBot, uint64 deadline, bytes signature)"] as const;

/** How long a fresh pass stays valid. Long enough to stake, short enough that a leaked pass dies. */
export const SEAT_PASS_TTL_SECS = 15 * 60;
