// GET /tables/:id/reveal (3.8): a finished Night, opened.
//
// `beginReveal` makes every seat's picks and points publicly decryptable, along with the wolves and
// how many villagers found each. Cards stay sealed. This asks Zama's KMS to open them -- a public
// decrypt, free, and open to anyone who asks, so the server holds no special right here either -- and
// keeps the answer: picks can't change after the Night, so one opening serves every viewer.
//
// The answer carries the KMS's signatures (the same kind `settle` hands the contract), and the
// browser re-scores the picks itself and checks them against the points the KMS opened and the
// payouts the contract wrote. The server is not trusted to have opened them honestly; it is only
// saving everyone a trip to the relayer.
import type { Hex } from "viem";
import { MOONS, PHASES, SEATS } from "@howl/shared/rules.ts";
import type { Reveal, RevealReply, RevealTx } from "@howl/shared/reveal.ts";
import { all, now, one, run } from "../db.ts";
import { readHowl } from "../chain.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import { canDecrypt, publicDecrypt } from "../keeper/decrypt.ts";
import { exists, readChain, type ChainView } from "./lobby.ts";

const logr = log.child("reveal");

/** A seat's handles, as `handlesOf` returns them: [stakeCheck, card, points, picks[MOONS]]. */
type Handles = readonly [Hex, Hex, Hex, readonly Hex[]];

const isZero = (h: string): boolean => /^0x0*$/.test(h);

/** Openings in flight, so ten people on one reveal start one decrypt, not ten. */
const opening = new Map<number, Promise<void>>();
/** When a table's last attempt failed. The relayer gets a rest before it is asked again. */
const failedAt = new Map<number, number>();
const RETRY_AFTER_MS = 15_000;

export async function revealOf(id: number): Promise<RevealReply> {
  const kept = one<{ body: string }>("SELECT body FROM reveals WHERE table_id = ?", id);
  if (kept) return { status: "open", reveal: JSON.parse(kept.body) as Reveal, txs: txsOf(id) };

  if (!(await exists(id))) throw new HttpError(404, `There is no table ${id}.`, "no_such_table");
  const chain = await readChain(id, 0n);
  const phase = PHASES[Number(chain.info.phase)] ?? "None";
  if (phase === "Night") return { status: "waiting", phase };
  if (phase !== "Revealing" && phase !== "Settled") {
    throw new HttpError(409, `Table ${id} never reached a reveal: it is ${phase}.`, "no_reveal");
  }
  if (!canDecrypt()) throw new HttpError(503, "This server has no Zama session, so it can't open the reveal.", "no_decrypt");

  const last = failedAt.get(id);
  if (!opening.has(id) && (last === undefined || Date.now() - last >= RETRY_AFTER_MS)) {
    const p = open(id, chain)
      .then(() => void failedAt.delete(id))
      .catch((e: unknown) => {
        failedAt.set(id, Date.now());
        logr.warn("open failed", { table: id, error: e instanceof Error ? e.message : String(e) });
      })
      .finally(() => opening.delete(id));
    opening.set(id, p);
  }
  return { status: "opening" };
}

/** The end-game transactions Howl's keeper sent for this table, in the order it sent them. */
function txsOf(id: number): RevealTx[] {
  return all<{ kind: RevealTx["kind"]; arg: string | null; tx_hash: Hex }>(
    `SELECT kind, arg, tx_hash FROM keeper_jobs
      WHERE table_id = ? AND status = 'done' AND tx_hash IS NOT NULL
        AND kind IN ('beginReveal', 'settle', 'pay')
      ORDER BY id`,
    id,
  ).map((r) => ({ kind: r.kind, arg: r.arg ?? "", txHash: r.tx_hash }));
}

async function open(id: number, chain: ChainView): Promise<void> {
  const t0 = Date.now();
  // Every handle from the one block the phase was read at, so the list and the picks agree.
  const [list, ...seats] = await Promise.all([
    readHowl<readonly Hex[]>("revealHandles", [BigInt(id)], chain.block),
    ...Array.from({ length: SEATS }, (_, s) => readHowl<Handles>("handlesOf", [BigInt(id), s], chain.block)),
  ]);

  // The reveal list (HowlTypes `revealList`): wolf A, wolf B; then, if anyone sealed, the two found
  // counts and the points of every seat that sealed, in seat order.
  const sealedMask = chain.seats.slice(0, SEATS).map((s) => Number(s.sealedMask));
  const scorers = sealedMask.flatMap((mask, seat) => (mask !== 0 ? [seat] : []));
  const expect = 2 + (scorers.length ? 2 + scorers.length : 0);
  if (list.length !== expect) throw new Error(`table ${id}: reveal list has ${list.length} handles, expected ${expect}`);

  // A pick exists for each Moon a seat sealed. Never ask the KMS about a zero handle.
  const want: { seat: number; moon: number; h: Hex }[] = [];
  seats.forEach((handles, seat) => {
    const picks = handles[3];
    for (let m = 0; m < MOONS; m++) {
      const h = picks[m];
      if ((sealedMask[seat]! >> m) & 1 && h && !isZero(h)) want.push({ seat, moon: m, h });
    }
  });

  const L = await publicDecrypt([...list], `reveal list of table ${id}`);
  const P = want.length ? await publicDecrypt(want.map((w) => w.h), `picks of table ${id}`) : null;

  const v = L.values.map(Number);
  const wolves: [number, number] = [v[0]!, v[1]!];
  if (wolves.some((w) => !Number.isInteger(w) || w < 0 || w >= SEATS) || wolves[0] === wolves[1]) {
    throw new Error(`table ${id}: the KMS opened wolves ${wolves.join(", ")}, which can't be two seats`);
  }
  const points = new Array<number>(SEATS).fill(0);
  let found: [number, number] = [0, 0];
  if (scorers.length) {
    found = [v[2]!, v[3]!];
    scorers.forEach((seat, i) => (points[seat] = v[4 + i]!));
  }
  const picks: (number | null)[][] = Array.from({ length: SEATS }, () => new Array<number | null>(MOONS).fill(null));
  want.forEach((w, i) => (picks[w.seat]![w.moon] = Number(P!.values[i]!)));

  const reveal: Reveal = {
    table: id,
    wolves,
    found,
    points,
    picks,
    block: chain.block.toString(),
    proof: { list: L.proof, picks: P?.proof ?? null },
    openedAt: now(),
  };
  run("INSERT OR IGNORE INTO reveals (table_id, body, opened_at) VALUES (?, ?, ?)", id, JSON.stringify(reveal), reveal.openedAt);
  logr.info("opened", { table: id, picks: want.length, ms: Date.now() - t0 });
}

/** For the smoke test: forget what was opened, and any failure's rest. */
export function forgetRevealsForTests(): void {
  run("DELETE FROM reveals");
  failedAt.clear();
}

/** For the smoke test: wait for whatever is opening. */
export async function settledOpenings(): Promise<void> {
  await Promise.all([...opening.values()]);
}
