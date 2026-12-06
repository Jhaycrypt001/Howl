// /proof: Howl, checked from this browser.
//
// Everything here is read from Sepolia through public RPCs, from Zama's ACL contract, and (for the
// accusations only) from Zama's KMS. Howl's server is asked for one thing: each finished table's
// accusations, which the KMS opened once and the server kept. Those aren't trusted either: this
// browser scores them by the contract's rule and checks the result against what the contract
// itself wrote (the wolves, every seat's payout, the house's cut), and "Ask Zama yourself" opens
// them again straight from Zama's relayer, with no Howl server in the way.
import type { Address, Hex } from "viem";
import { howlAbi } from "@howl/shared/abi.ts";
import { DEPLOYMENT, HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import { split } from "@howl/shared/payout.ts";
import { score, type RevealReply } from "@howl/shared/reveal.ts";
import { MOONS, PHASES, SEATS, type Phase } from "@howl/shared/rules.ts";
import { ZAMA_SEPOLIA } from "@howl/shared/sepolia.ts";
import { api } from "./api.ts";
import { publicClient } from "./chain.ts";

/** The three EIP-1967 slots an upgradeable proxy keeps its implementation, admin and beacon in. */
const PROXY_SLOTS = {
  implementation: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  admin: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
  beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
} as const;

export const aclAbi = [
  {
    type: "function",
    name: "isAllowed",
    stateMutability: "view",
    inputs: [
      { name: "handle", type: "bytes32" },
      { name: "account", type: "address" },
    ],
    outputs: [{ type: "bool" }],
  },
  {
    type: "function",
    name: "isAllowedForDecryption",
    stateMutability: "view",
    inputs: [{ name: "handle", type: "bytes32" }],
    outputs: [{ type: "bool" }],
  },
] as const;

const isZero = (h: string): boolean => /^0x0*$/.test(h);
const howl = { address: HOWL_ADDRESS, abi: howlAbi } as const;
const acl = { address: ZAMA_SEPOLIA.acl as Address, abi: aclAbi } as const;
/** Calls per eth_call: big enough that a whole page is a handful of requests. */
const BATCH = 32_768;

export interface ContractFacts {
  block: bigint;
  codeBytes: number;
  /** Every EIP-1967 slot is empty: nothing can swap Howl's code out from under a table. */
  noProxy: boolean;
  /** HowlViews, the read-only code Howl's fallback runs, fixed in Howl's bytecode at deploy. */
  views: Address;
  viewsAsDeployed: boolean;
  owner: Address;
  passSigner: Address;
  newTablesPaused: boolean;
  houseBalance: bigint;
  tableCount: number;
}

export async function readContract(): Promise<ContractFacts> {
  const block = await publicClient.getBlockNumber();
  const [code, impl, admin, beacon, read] = await Promise.all([
    publicClient.getCode({ address: HOWL_ADDRESS, blockNumber: block }),
    publicClient.getStorageAt({ address: HOWL_ADDRESS, slot: PROXY_SLOTS.implementation, blockNumber: block }),
    publicClient.getStorageAt({ address: HOWL_ADDRESS, slot: PROXY_SLOTS.admin, blockNumber: block }),
    publicClient.getStorageAt({ address: HOWL_ADDRESS, slot: PROXY_SLOTS.beacon, blockNumber: block }),
    publicClient.multicall({
      allowFailure: false,
      blockNumber: block,
      contracts: [
        { ...howl, functionName: "views" },
        { ...howl, functionName: "owner" },
        { ...howl, functionName: "passSigner" },
        { ...howl, functionName: "newTablesPaused" },
        { ...howl, functionName: "houseBalance" },
        { ...howl, functionName: "tableCount" },
      ],
    }),
  ]);
  const [views, owner, passSigner, newTablesPaused, houseBalance, tableCount] = read as unknown as [
    Address,
    Address,
    Address,
    boolean,
    bigint,
    bigint,
  ];
  return {
    block,
    codeBytes: code ? (code.length - 2) / 2 : 0,
    noProxy: [impl, admin, beacon].every((s) => !s || isZero(s)),
    views,
    viewsAsDeployed: views.toLowerCase() === DEPLOYMENT.views.toLowerCase(),
    owner,
    passSigner,
    newTablesPaused,
    houseBalance,
    tableCount: Number(tableCount),
  };
}

export interface ChainSeat {
  player: Address;
  blind: boolean;
  sealedMask: number;
  owed: bigint;
  paid: boolean;
  card: Hex;
  picks: Hex[];
  /** Zama's ACL, asked directly: may this seat's own player read its card? */
  playerCanRead: boolean;
  /** May Howl's owner? Must be false for every seat but one the owner played themself. */
  ownerCanRead: boolean;
  /** Has the card been opened to everyone? Must be false for every seat, even after the reveal. */
  publicCard: boolean;
}

export interface Game {
  id: number;
  name: string;
  moonSecs: number;
  dealtAt: number;
  wolves: [number, number];
  house: bigint;
  seats: ChainSeat[];
}

interface TableInfo {
  name: Hex;
  phase: number;
  moonSecs: number;
  dealtAt: number;
  wolfA: number;
  wolfB: number;
  house: bigint;
}

interface SeatRow {
  player: Address;
  blind: boolean;
  paid: boolean;
  sealedMask: number;
  owed: bigint;
}

const tableName = (h: Hex): string => {
  const bytes = h.slice(2).match(/../g)!.map((x) => parseInt(x, 16));
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(new Uint8Array(end < 0 ? bytes : bytes.slice(0, end)));
};

/** How many settled games one page of /proof shows, and how many table ids one scan reads. */
export const GAMES_PER_PAGE = 10;
const SCAN = 200;

export interface GamesPage {
  games: Game[];
  /** The table id this page starts from (inclusive). */
  top: number;
  /** Where the next older page starts, or null when no older game has settled. */
  older: number | null;
}

const isSettled = (t: TableInfo) => PHASES[Number(t.phase)] === "Settled";

/** One page of settled games, newest first: table ids are scanned downward from `from` until
 *  `want` settled ones are found (plus one more, so the page knows whether an older page exists).
 *  So the page costs the same with 20 tables or 200,000. All of it at the facts' block. */
export async function readGames(facts: ContractFacts, opts: { from?: number | null | undefined; want?: number | undefined } = {}): Promise<GamesPage> {
  const want = opts.want ?? GAMES_PER_PAGE;
  const top = Math.min(Math.max(1, opts.from ?? facts.tableCount), facts.tableCount);
  const found: { id: number; info: TableInfo }[] = [];
  for (let hi = top; hi >= 1 && found.length <= want; hi -= SCAN) {
    const ids = Array.from({ length: Math.min(SCAN, hi) }, (_, i) => hi - i);
    const infos = (await publicClient.multicall({
      allowFailure: false,
      blockNumber: facts.block,
      batchSize: BATCH,
      contracts: ids.map((id) => ({ ...howl, functionName: "tableInfo", args: [BigInt(id)] }) as const),
    })) as unknown as TableInfo[];
    ids.forEach((id, i) => isSettled(infos[i]!) && found.push({ id, info: infos[i]! }));
  }
  const page = found.slice(0, want);
  return { games: await loadGames(facts, page), top, older: found[want]?.id ?? null };
}

/** One table, if it has settled; otherwise its phase, so the page can say why there's nothing to check. */
export async function readGame(facts: ContractFacts, id: number): Promise<{ game: Game } | { phase: Phase }> {
  if (!Number.isInteger(id) || id < 1 || id > facts.tableCount) return { phase: "None" };
  const info = (await publicClient.readContract({
    ...howl,
    functionName: "tableInfo",
    args: [BigInt(id)],
    blockNumber: facts.block,
  })) as unknown as TableInfo;
  if (!isSettled(info)) return { phase: PHASES[Number(info.phase)] ?? "None" };
  const [game] = await loadGames(facts, [{ id, info }]);
  return { game: game! };
}

/** Each game's seats, card handles and card permissions, read from Zama's ACL. */
async function loadGames(facts: ContractFacts, tables: { id: number; info: TableInfo }[]): Promise<Game[]> {
  const block = facts.block;
  const settled = tables.map((t) => t.id);
  if (!settled.length) return [];

  const [seatRows, handles] = await Promise.all([
    publicClient.multicall({
      allowFailure: false,
      blockNumber: block,
      batchSize: BATCH,
      contracts: settled.map((id) => ({ ...howl, functionName: "seatsOf", args: [BigInt(id)] }) as const),
    }) as unknown as Promise<SeatRow[][]>,
    publicClient.multicall({
      allowFailure: false,
      blockNumber: block,
      batchSize: BATCH,
      contracts: settled.flatMap((id) =>
        Array.from({ length: SEATS }, (_, s) => ({ ...howl, functionName: "handlesOf", args: [BigInt(id), s] }) as const),
      ),
    }) as unknown as Promise<[Hex, Hex, Hex, Hex[]][]>,
  ]);

  // Three questions to the ACL per seat: can its player read the card, can the owner, can anyone.
  const asks = settled.flatMap((_, g) =>
    Array.from({ length: SEATS }, (_, s) => {
      const card = handles[g * SEATS + s]![1];
      const player = seatRows[g]![s]!.player;
      return [
        { ...acl, functionName: "isAllowed", args: [card, player] },
        { ...acl, functionName: "isAllowed", args: [card, facts.owner] },
        { ...acl, functionName: "isAllowedForDecryption", args: [card] },
      ] as const;
    }),
  ).flat();
  const answers = (await publicClient.multicall({ allowFailure: false, blockNumber: block, batchSize: BATCH, contracts: asks })) as boolean[];

  return tables.map(({ id, info: t }, g) => {
    const seats = seatRows[g]!.slice(0, SEATS).map((row, s): ChainSeat => {
      const [, card, , picks] = handles[g * SEATS + s]!;
      const k = (g * SEATS + s) * 3;
      return {
        player: row.player,
        blind: row.blind,
        sealedMask: Number(row.sealedMask),
        owed: BigInt(row.owed),
        paid: row.paid,
        card,
        picks: [...picks],
        playerCanRead: answers[k]!,
        // a seat the owner played themself is theirs to read, like anyone's own seat
        ownerCanRead: answers[k + 1]! && row.player.toLowerCase() !== facts.owner.toLowerCase(),
        publicCard: answers[k + 2]!,
      };
    });
    return {
      id,
      name: tableName(t.name),
      moonSecs: Number(t.moonSecs),
      dealtAt: Number(t.dealtAt),
      wolves: [Number(t.wolfA), Number(t.wolfB)] as [number, number],
      house: BigInt(t.house),
      seats,
    };
  });
}

/** "Bots are blind", for one game: nobody can read a bot's card, not the bot, not Howl's owner,
 *  not the public; and no card at all is open to the owner or the public. */
export interface Blindness {
  bots: number;
  botsBlind: boolean;
  humans: number;
  /** Each human seat can read its own card, as the game needs. */
  humansSee: boolean;
  ownerSeesNone: boolean;
  noCardPublic: boolean;
}

export function blindness(g: Game): Blindness {
  const bots = g.seats.filter((s) => s.blind);
  const humans = g.seats.filter((s) => !s.blind);
  return {
    bots: bots.length,
    botsBlind: bots.every((s) => !s.playerCanRead && !s.ownerCanRead && !s.publicCard),
    humans: humans.length,
    humansSee: humans.every((s) => s.playerCanRead),
    ownerSeesNone: g.seats.every((s) => !s.ownerCanRead),
    noCardPublic: g.seats.every((s) => !s.publicCard),
  };
}

/** One game's accusations: `picks[seat][moon - 1]`, a seat (0-based) or null for a Moon not sealed. */
export type Picks = (number | null)[][];

export type PicksFrom = "server" | "zama";

export interface Recompute {
  picks: number;
  wolvesMatch: boolean;
  payoutsMatch: boolean;
  houseMatch: boolean;
  /** Points per seat, as this browser scored them. */
  points: number[];
  found: [number, number];
}

/** Scores the picks by the contract's rule and pays them by the contract's split, then compares
 *  with what the contract wrote. Only the chain's numbers are on the other side of the check. */
export function recompute(g: Game, picks: Picks, wolvesOpened: [number, number]): Recompute {
  const scored = score(picks, g.wolves);
  const pay = split(scored.points, g.wolves[0], g.wolves[1], scored.found[0], scored.found[1]);
  return {
    picks: picks.reduce((a, row) => a + row.slice(0, MOONS).filter((p) => p !== null).length, 0),
    wolvesMatch: wolvesOpened[0] === g.wolves[0] && wolvesOpened[1] === g.wolves[1],
    payoutsMatch: pay.payouts.every((p, i) => BigInt(p) === g.seats[i]!.owed),
    houseMatch: BigInt(pay.house) === g.house,
    points: scored.points,
    found: scored.found,
  };
}

/** The accusations as Howl's server keeps them (opened by the KMS once, at the reveal). Null while
 *  the server is still opening them: ask again in a few seconds. */
export async function picksFromServer(id: number): Promise<{ picks: Picks; wolves: [number, number] } | null> {
  const r = await api<RevealReply>(`/tables/${id}/reveal`);
  if (r.status !== "open") return null;
  return { picks: r.reveal.picks, wolves: r.reveal.wolves };
}

/** The same accusations, opened by Zama's relayer for this browser, with no Howl server involved:
 *  `beginReveal` made them publicly decryptable, so anyone may ask. The KMS's signatures over the
 *  answer are checked by Zama's SDK before it returns. */
export async function picksFromZama(g: Game): Promise<Picks> {
  const want: { seat: number; moon: number; h: Hex }[] = [];
  g.seats.forEach((s, seat) => {
    for (let m = 0; m < MOONS; m++) {
      const h = s.picks[m];
      if ((s.sealedMask >> m) & 1 && h && !isZero(h)) want.push({ seat, moon: m, h });
    }
  });
  const picks: Picks = Array.from({ length: SEATS }, () => new Array<number | null>(MOONS).fill(null));
  if (!want.length) return picks;
  const sdk = await publicSdk();
  const out = await sdk.decryption.decryptPublicValues(want.map((w) => w.h));
  const { decodeAbiParameters } = await import("viem");
  const values = decodeAbiParameters(
    want.map(() => ({ type: "uint256" }) as const),
    out.abiEncodedClearValues as Hex,
  );
  want.forEach((w, i) => (picks[w.seat]![w.moon] = Number(values[i] as bigint)));
  return picks;
}

type Sdk = import("@zama-fhe/sdk").ZamaSDK;
let sdk: Promise<Sdk> | null = null;

/** A Zama session that can only make public decryptions: its stand-in wallet answers which chain
 *  and account it is, and refuses everything else, so nothing on /proof can ask you to sign. */
function publicSdk(): Promise<Sdk> {
  sdk ??= (async () => {
    const [{ ZamaSDK, memoryStorage }, { web }, { createConfig }, { sepolia: fhe }, { createWalletClient, custom }, { sepolia }] =
      await Promise.all([
        import("@zama-fhe/sdk"),
        import("@zama-fhe/sdk/web"),
        import("@zama-fhe/sdk/viem"),
        import("@zama-fhe/sdk/chains"),
        import("viem"),
        import("viem/chains"),
      ]);
    const nobody = "0x0000000000000000000000000000000000000001" as Address;
    const transport = custom({
      request: async ({ method }: { method: string }) => {
        if (method === "eth_chainId") return "0xaa36a7";
        if (method === "eth_accounts") return [nobody];
        throw new Error(`/proof has no wallet (asked for ${method})`);
      },
    });
    return new ZamaSDK(
      createConfig({
        chains: [fhe],
        publicClient,
        walletClient: createWalletClient({ chain: sepolia, transport, account: nobody }),
        relayers: { [fhe.id]: web({ offloadEncrypt: false }) },
        storage: memoryStorage,
      }),
    );
  })();
  sdk.catch(() => (sdk = null));
  return sdk;
}

export const samePicks = (a: Picks, b: Picks): boolean =>
  a.length === b.length && a.every((row, s) => row.every((p, m) => p === (b[s]?.[m] ?? null)));
