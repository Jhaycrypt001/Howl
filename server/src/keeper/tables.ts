// Creating tables. The keeper opens the scheduled ones ("Nightly Blood Moon, 20:00 UTC") in 2.6;
// this is the call itself, so 2.3 can make a table to test against and 2.6 can just schedule it.
//
// createTable touches no FHE at all -- it writes a handful of storage slots -- so it is one of the
// few Howl calls whose gas estimate can be trusted as-is.
import { parseEventLogs, stringToHex, type Hex } from "viem";
import { MAX_MOON_SECS, MIN_MOON_SECS } from "@howl/shared/rules.ts";
import { HOWL_ABI, keeper, readHowl, sendHowl } from "../chain.ts";
import { config } from "../config.ts";
import { log } from "../log.ts";

const logt = log.child("keeper:tables");

export interface NewTable {
  /** Up to 32 bytes of UTF-8. Longer names are refused rather than silently cut in half. */
  name: string;
  moonSecs: number;
  /** Every seat needs a seat pass: one seat per X account. */
  verified: boolean;
  /** Bots may fill the empty seats. */
  botsFill: boolean;
}

/** bytes32 for a table name, refusing anything that wouldn't survive the trip. */
export function encodeName(name: string): Hex {
  const bytes = new TextEncoder().encode(name);
  if (bytes.length === 0) throw new Error("A table needs a name.");
  if (bytes.length > 32) {
    // Cutting at 32 bytes could split a multi-byte character and produce mojibake on every screen
    // the name appears on. Refuse instead, and let the caller pick a shorter one.
    throw new Error(`"${name}" is ${bytes.length} bytes; a table name must fit in 32.`);
  }
  return stringToHex(name, { size: 32 });
}

export interface CreatedTable {
  id: number;
  txHash: Hex;
  gasUsed: bigint;
  /** The block it landed in, so a read straight after can ask for that block or later. */
  block?: bigint;
}

/** An explicit seam so the schedule's "it can never open two tables for one entry" property can be
 *  tested without creating a table on Sepolia for every case. Null means "really create it". */
export type CreateFn = (t: NewTable) => Promise<CreatedTable>;

let createFn: CreateFn | null = null;

export function setCreateForTests(fn: CreateFn): () => void {
  createFn = fn;
  return () => {
    createFn = null;
  };
}

/** Opens a table on chain and returns its id. */
export async function createTable(t: NewTable): Promise<CreatedTable> {
  if (createFn) return createFn(t);
  if (!Number.isInteger(t.moonSecs) || t.moonSecs < MIN_MOON_SECS || t.moonSecs > MAX_MOON_SECS) {
    throw new Error(`moonSecs must be ${MIN_MOON_SECS}–${MAX_MOON_SECS}, got ${t.moonSecs}.`);
  }
  const name = encodeName(t.name);
  const before = Number(await readHowl<bigint>("tableCount"));

  const sent = await sendHowl(
    keeper(),
    "createTable",
    [name, t.moonSecs, t.verified, t.botsFill],
    `createTable ${JSON.stringify(t.name)}`,
  );

  // The id is in the receipt's own TableCreated event: exact, even when someone else opened a table
  // in the same block. Without a receipt (a stubbed send), fall back to the count after the write.
  const created = sent.receipt
    ? parseEventLogs({ abi: HOWL_ABI, logs: sent.receipt.logs, eventName: "TableCreated" }).find(
        (l) => l.address.toLowerCase() === config.howl.toLowerCase(),
      )
    : undefined;
  const fromLog = (created?.args as { table?: bigint } | undefined)?.table;
  const after = fromLog === undefined ? Number(await readHowl<bigint>("tableCount", [], sent.receipt?.blockNumber)) : 0;
  const id = fromLog !== undefined ? Number(fromLog) : after > before ? after : before + 1;
  logt.info("table created", { id, name: t.name, moonSecs: t.moonSecs, verified: t.verified, botsFill: t.botsFill, tx: sent.hash });
  return { id, txHash: sent.hash, gasUsed: sent.gasUsed, ...(sent.receipt ? { block: sent.receipt.blockNumber } : {}) };
}
