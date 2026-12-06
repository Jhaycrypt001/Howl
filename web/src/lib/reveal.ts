// The reveal's data, and the check this browser runs on it.
//
// Howl's server asks Zama's KMS to open a finished table's picks and points once, and hands every
// viewer the same answer. That answer isn't taken on trust: `verify` scores the picks here, by the
// contract's own rule, and checks the result against the points the KMS opened and the payouts the
// contract wrote. If the server had changed a pick, the numbers wouldn't meet.
import { useCallback, useRef, useState } from "react";
import type { SeatView, TableResult } from "@howl/shared/lobby.ts";
import { split, type Split } from "@howl/shared/payout.ts";
import { score, type Reveal, type RevealReply, type RevealTx, type Scored } from "@howl/shared/reveal.ts";
import { MOONS } from "@howl/shared/rules.ts";
import { api } from "./api.ts";
import { useVisibleInterval } from "./chain.ts";
import { lobbyMessage } from "./lobby.ts";

export type RevealState =
  | { kind: "loading" }
  /** The table hasn't reached its reveal: the Moons are still up, or nobody has started it. */
  | { kind: "waiting" }
  | { kind: "opening" }
  | { kind: "open"; reveal: Reveal; txs: RevealTx[] }
  | { kind: "failed"; message: string };

/**
 * A table's reveal, read every 3 seconds until the KMS has opened it, then every 10 while seats are
 * still waiting to be paid (each pay batch the keeper sends adds a transaction), then not at all.
 */
export function useReveal(id: number, allPaid: boolean): { state: RevealState; retry: () => void } {
  const [state, setState] = useState<RevealState>({ kind: "loading" });
  const seq = useRef(0);
  const open = state.kind === "open";

  const load = useCallback(() => {
    const n = ++seq.current;
    api<RevealReply>(`/tables/${id}/reveal`).then(
      (r) => {
        if (n !== seq.current) return;
        if (r.status === "open") setState({ kind: "open", reveal: r.reveal, txs: r.txs });
        else setState((was) => (was.kind === "open" ? was : r.status === "waiting" ? { kind: "waiting" } : { kind: "opening" }));
      },
      (e) => {
        if (n !== seq.current) return;
        // An open reveal stays on screen through a missed read; only a first read can fail.
        setState((was) => (was.kind === "open" ? was : { kind: "failed", message: lobbyMessage(e) }));
      },
    );
  }, [id]);

  const done = open && allPaid;
  const tick = useCallback(() => {
    if (!done) load();
  }, [done, load]);
  useVisibleInterval(tick, open ? 10_000 : 3_000, [tick, open]);

  return { state, retry: load };
}

export interface Verdict {
  scored: Scored;
  /** What the points pay, by the same split the contract runs. */
  pay: Split;
  /** How many accusations were sealed in all. */
  picks: number;
  pointsMatch: boolean;
  foundMatch: boolean;
  /** Null until the table has settled: there is nothing on chain to compare with yet. */
  wolvesMatch: boolean | null;
  payoutsMatch: boolean | null;
  houseMatch: boolean | null;
}

export function verify(r: Reveal, seats: readonly SeatView[], result: TableResult | null): Verdict {
  const scored = score(r.picks, r.wolves);
  const pay = split(r.points, r.wolves[0], r.wolves[1], r.found[0], r.found[1]);
  const picks = r.picks.reduce((a, row) => a + row.slice(0, MOONS).filter((p) => p !== null).length, 0);
  return {
    scored,
    pay,
    picks,
    pointsMatch: scored.points.every((p, i) => p === r.points[i]),
    foundMatch: scored.found[0] === r.found[0] && scored.found[1] === r.found[1],
    wolvesMatch: result ? result.wolves[0] === r.wolves[0] && result.wolves[1] === r.wolves[1] : null,
    payoutsMatch: result ? pay.payouts.every((p, i) => String(p) === seats[i]?.owed) : null,
    houseMatch: result ? String(pay.house) === result.house : null,
  };
}
