// One Howl world for every test file: cUSDT, the libraries, HowlViews, Howl, and 26 funded wallets.
// Deployed once per `hardhat test` run. Each test opens its own table, so tests don't share game
// state. (EVM snapshots aren't used: the mock coprocessor's cleartext store doesn't roll back.)
import { FhevmType } from "@fhevm/hardhat-plugin";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { Contract, type ContractTransactionReceipt, type ContractTransactionResponse, type Log } from "ethers";
import { ethers, fhevm } from "hardhat";
import { PROTOCOL_ERRORS } from "../../shared/src/errors.ts";
import { GRACE_SECS, SEATS, STAKE, UNIT } from "../../shared/src/rules.ts";
import { NO_PASS, SEAT_PASS_TYPES, seatPassDomain, STAKE_DATA_TYPES, type Hex, type SeatPass } from "../../shared/src/seatpass.ts";
import type { Howl, HowlEnd, HowlNight, HowlSeats, HowlViews, TestCUSDT, TestUSDT } from "../types";

export { NO_PASS };
export const cusd = (n: number) => BigInt(Math.round(n * 1_000_000));

export interface World {
  howl: Howl;
  /** HowlViews's ABI at Howl's address: the way every client reads Howl. */
  views: HowlViews;
  /** HowlViews at its own address (empty storage). */
  viewsCode: HowlViews;
  seatsLib: HowlSeats;
  nightLib: HowlNight;
  endLib: HowlEnd;
  /** Decodes errors raised by Zama's own contracts (KMS, input verifier, ACL, HCU limits). */
  protocol: Contract;
  cusdt: TestCUSDT;
  usdt: TestUSDT;
  howlAddr: string;
  cusdtAddr: string;
  owner: HardhatEthersSigner;
  passSigner: HardhatEthersSigner;
  /** Pays gas to confirm seats, reveal and settle. Anyone may; this is just whoever does. */
  keeper: HardhatEthersSigner;
  /** Never sits anywhere. */
  outsider: HardhatEthersSigner;
  /** Holds only 4 cUSDT. */
  shorty: HardhatEthersSigner;
  /** 15 players, 1,000 cUSDT each. */
  players: HardhatEthersSigner[];
  /** 10 more funded wallets, for tables that need fresh faces. */
  extras: HardhatEthersSigner[];
}

let world: Promise<World> | undefined;

export function getWorld(): Promise<World> {
  return (world ??= deployWorld());
}

async function deployWorld(): Promise<World> {
  if (!fhevm.isMock) throw new Error("these tests run on the local mock coprocessor (npx hardhat test)");
  const signers = await ethers.getSigners();
  const [owner, passSigner, keeper, outsider, shorty] = signers;
  const players = signers.slice(5, 5 + SEATS);
  const extras = signers.slice(5 + SEATS, 5 + SEATS + 10);
  if (extras.length < 10) throw new Error("hardhat.config.ts must give the hardhat network 30 accounts");

  const usdt = (await ethers.deployContract("TestUSDT")) as unknown as TestUSDT;
  const cusdt = (await ethers.deployContract("TestCUSDT", [await usdt.getAddress()])) as unknown as TestCUSDT;
  const seatsLib = (await ethers.deployContract("HowlSeats")) as unknown as HowlSeats;
  const nightLib = (await ethers.deployContract("HowlNight")) as unknown as HowlNight;
  const endLib = (await ethers.deployContract("HowlEnd")) as unknown as HowlEnd;
  const viewsCode = (await ethers.deployContract("HowlViews")) as unknown as HowlViews;
  const Howl = await ethers.getContractFactory("Howl", {
    libraries: {
      HowlSeats: await seatsLib.getAddress(),
      HowlNight: await nightLib.getAddress(),
      HowlEnd: await endLib.getAddress(),
    },
  });
  const howl = (await Howl.deploy(
    await cusdt.getAddress(),
    passSigner.address,
    await viewsCode.getAddress(),
    owner.address,
  )) as unknown as Howl;
  await howl.waitForDeployment();
  const howlAddr = await howl.getAddress();
  const cusdtAddr = await cusdt.getAddress();
  const views = (await ethers.getContractAt("HowlViews", howlAddr)) as unknown as HowlViews;

  const w: World = {
    howl, views, viewsCode, seatsLib, nightLib, endLib, cusdt, usdt, howlAddr, cusdtAddr,
    protocol: new Contract(ethers.ZeroAddress, [...PROTOCOL_ERRORS]),
    owner, passSigner, keeper, outsider, shorty, players, extras,
  };
  for (const p of [...players, ...extras]) await fund(w, p, cusd(1_000));
  await fund(w, shorty, cusd(4));
  return w;
}

/** Mint test USDT and wrap it into cUSDT. */
export async function fund(w: World, who: HardhatEthersSigner, amount: bigint) {
  await (await w.usdt.mint(who.address, amount)).wait();
  await (await w.usdt.connect(who).approve(w.cusdtAddr, amount)).wait();
  await (await w.cusdt.connect(who).wrap(who.address, amount)).wait();
}

/** A wallet's cUSDT balance, decrypted the way the wallet itself would (user decryption). */
export async function balanceOf(w: World, who: HardhatEthersSigner): Promise<bigint> {
  const handle = await w.cusdt.confidentialBalanceOf(who.address);
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.userDecryptEuint(FhevmType.euint64, handle, w.cusdtAddr, who);
}

/** Several balances, one after another: the mock coprocessor can't serve decryptions in parallel. */
export async function balancesOf(w: World, who: HardhatEthersSigner[]): Promise<bigint[]> {
  const out: bigint[] = [];
  for (const p of who) out.push(await balanceOf(w, p));
  return out;
}

/** Howl's own cUSDT balance. A contract can't sign a user decryption, so this reads it directly. */
export async function howlBalance(w: World): Promise<bigint> {
  const handle = await w.cusdt.confidentialBalanceOf(w.howlAddr);
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.debugger.decryptEuint(FhevmType.euint64, handle);
}

// ------------------------------------------------------------------------------------------ tables

export interface TableOptions {
  name?: string;
  moonSecs?: number;
  verified?: boolean;
  botsFill?: boolean;
  by?: HardhatEthersSigner;
}

export async function openTable(w: World, o: TableOptions = {}): Promise<bigint> {
  const tx = await w.howl
    .connect(o.by ?? w.keeper)
    .createTable(ethers.encodeBytes32String(o.name ?? "Test table"), o.moonSecs ?? 90, o.verified ?? false, o.botsFill ?? false);
  const ev = events(w, (await tx.wait())!, "TableCreated");
  return ev[0].args.table as bigint;
}

export async function signPass(
  w: World,
  table: bigint,
  player: string,
  xId: string,
  o: { isBot?: boolean; deadline?: bigint; signer?: HardhatEthersSigner; verifyingContract?: string; xIdHash?: Hex } = {},
): Promise<SeatPass> {
  const xIdHash = o.xIdHash ?? (ethers.id(xId) as Hex);
  const isBot = o.isBot ?? false;
  const deadline = o.deadline ?? BigInt(await time.latest()) + 900n;
  const domain = seatPassDomain(31337, (o.verifyingContract ?? w.howlAddr) as Hex);
  const types = { SeatPass: [...SEAT_PASS_TYPES.SeatPass] };
  const signature = (await (o.signer ?? w.passSigner).signTypedData(domain, types, {
    table, player, xIdHash, isBot, deadline,
  })) as Hex;
  return { xIdHash, isBot, deadline, signature };
}

/** Sends a stake: cUSDT.confidentialTransferAndCall(howl, amount, abi.encode(table, pass)). */
export async function stake(
  w: World,
  who: HardhatEthersSigner,
  table: bigint,
  amount: bigint = STAKE,
  pass: SeatPass = NO_PASS,
): Promise<ContractTransactionResponse> {
  const enc = await fhevm.createEncryptedInput(w.cusdtAddr, who.address).add64(amount).encrypt();
  const data = ethers.AbiCoder.defaultAbiCoder().encode(
    [...STAKE_DATA_TYPES],
    [table, [pass.xIdHash, pass.isBot, pass.deadline, pass.signature]],
  );
  return w.cusdt
    .connect(who)
    ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](w.howlAddr, enc.handles[0], enc.inputProof, data);
}

export interface Taken {
  seat: number;
  stakeCheck: string;
  receipt: ContractTransactionReceipt;
}

/** Stakes and returns the Pending seat it took. */
export async function takeSeat(
  w: World,
  who: HardhatEthersSigner,
  table: bigint,
  amount: bigint = STAKE,
  pass: SeatPass = NO_PASS,
): Promise<Taken> {
  const receipt = (await (await stake(w, who, table, amount, pass)).wait())!;
  const ev = events(w, receipt, "SeatTaken")[0];
  return { seat: Number(ev.args.seat), stakeCheck: ev.args.stakeCheck as string, receipt };
}

/** The keeper confirms (or refuses) a pending seat with the KMS-signed answer to "exactly 10?". */
export async function confirm(w: World, table: bigint, seat: number, stakeCheck: string, by?: HardhatEthersSigner) {
  const pub = await fhevm.publicDecrypt([stakeCheck]);
  return w.howl.connect(by ?? w.keeper).confirmSeat(table, seat, pub.abiEncodedClearValues, pub.decryptionProof);
}

export async function sit(w: World, who: HardhatEthersSigner, table: bigint, pass: SeatPass = NO_PASS) {
  const t = await takeSeat(w, who, table, STAKE, pass);
  const receipt = (await (await confirm(w, table, t.seat, t.stakeCheck)).wait())!;
  return { ...t, confirmReceipt: receipt };
}

export interface FilledTable {
  table: bigint;
  /** Who sits where: seats[s] is the player on seat s. */
  seats: HardhatEthersSigner[];
  dealReceipt: ContractTransactionReceipt;
  stakeReceipts: ContractTransactionReceipt[];
  confirmReceipts: ContractTransactionReceipt[];
}

/** Seats 15 players (stake + confirm each); the 15th confirmation deals. */
export async function fillTable(
  w: World,
  table: bigint,
  who: HardhatEthersSigner[] = w.players,
  passes?: (SeatPass | undefined)[],
): Promise<FilledTable> {
  if (who.length !== SEATS) throw new Error(`need ${SEATS} players`);
  const seats: HardhatEthersSigner[] = [];
  const stakeReceipts: ContractTransactionReceipt[] = [];
  const confirmReceipts: ContractTransactionReceipt[] = [];
  for (let i = 0; i < SEATS; i++) {
    const r = await sit(w, who[i], table, passes?.[i] ?? NO_PASS);
    seats[r.seat] = who[i];
    stakeReceipts.push(r.receipt);
    confirmReceipts.push(r.confirmReceipt);
  }
  return { table, seats, dealReceipt: confirmReceipts[SEATS - 1], stakeReceipts, confirmReceipts };
}

/** Every seat's card, read straight from the mock coprocessor (no ACL check). 0 = villager. */
export async function cards(w: World, table: bigint): Promise<number[]> {
  const out: number[] = [];
  for (let s = 0; s < SEATS; s++) {
    const h = await w.views.handlesOf(table, s);
    out.push(Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, h.card)));
  }
  return out;
}

/** The two wolf seats, in seat order. */
export async function wolvesOf(w: World, table: bigint): Promise<[number, number]> {
  const c = await cards(w, table);
  const wolves = c.map((card, s) => (card > 0 ? s : -1)).filter((s) => s >= 0);
  if (wolves.length !== 2) throw new Error(`expected 2 wolves, cards were ${c}`);
  return [wolves[0], wolves[1]];
}

/** Jumps the clock to the start of `moon` (1..3), or to the moment Moon 3 sets (moon 4). */
export async function toMoon(w: World, table: bigint, moon: number, plusSecs = 0) {
  const info = await w.views.tableInfo(table);
  const at = Number(info.dealtAt) + GRACE_SECS + (moon - 1) * Number(info.moonSecs) + plusSecs;
  if (at > (await time.latest())) await time.increaseTo(at);
}

export async function seal(w: World, who: HardhatEthersSigner, table: bigint, pick: number) {
  const enc = await fhevm.createEncryptedInput(w.howlAddr, who.address).add8(pick).encrypt();
  return w.howl.connect(who).seal(table, enc.handles[0], enc.inputProof);
}

/** After Moon 3: beginReveal, public-decrypt the results, settle with the KMS proof. */
export async function revealAndSettle(w: World, table: bigint) {
  const begin = (await (await w.howl.connect(w.keeper).beginReveal(table)).wait())!;
  const handles = await w.views.revealHandles(table);
  const pub = await fhevm.publicDecrypt([...handles]);
  const settle = (await (await w.howl.connect(w.keeper).settle(table, pub.abiEncodedClearValues, pub.decryptionProof)).wait())!;
  return { begin, settle, pub, handles };
}

export function events(w: World, receipt: ContractTransactionReceipt, name: string) {
  return receipt.logs
    .filter((l: Log) => l.address.toLowerCase() === w.howlAddr.toLowerCase())
    .map((l: Log) => w.howl.interface.parseLog(l))
    .filter((e): e is NonNullable<typeof e> => e !== null && e.name === name);
}

/** Gas spent on executing a transaction, without the calldata it carried (which varies with the bytes of a ciphertext handle). */
export async function executionGas(receipt: ContractTransactionReceipt): Promise<bigint> {
  const tx = (await receipt.getTransaction())!;
  const data = ethers.getBytes(tx.data);
  let calldata = 0n;
  for (const b of data) calldata += b === 0 ? 4n : 16n;
  return receipt.gasUsed - 21_000n - calldata;
}

export const usdString = (units: bigint) => `${units / UNIT}.${(units % UNIT).toString().padStart(6, "0")}`;
