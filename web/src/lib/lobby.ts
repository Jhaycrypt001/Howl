// The lobby's data: the list of tables and one table's seats, both from Howl's server, which reads
// them from the chain (the seats at request time, the list from the keeper's cache of it).
import { useCallback, useEffect, useRef, useState } from "react";
import type { CreatedTableReply, TableBots, TableDetail, TablesList } from "@howl/shared/lobby.ts";
import { api, ApiError, isUnreachable } from "./api.ts";
import { useVisibleInterval } from "./chain.ts";

export interface CreateRequest {
  name: string;
  moonSecs: number;
  private: boolean;
  botsFill: boolean;
}

export const openTable = (req: CreateRequest): Promise<CreatedTableReply> => api("/tables", { method: "POST", body: JSON.stringify(req) });

/** Ask for bots in this table's empty seats now. Only a player seated here may; the server checks on chain. */
export const callBots = (tableId: number): Promise<TableBots> => api(`/tables/${tableId}/bots`, { method: "POST", body: "{}" });

/** A failed lobby request, in words. The server's own messages are already sentences. */
export function lobbyMessage(e: unknown): string {
  if (isUnreachable(e)) return "Howl's server isn't answering right now.";
  if (e instanceof ApiError) return e.message;
  return e instanceof Error && e.message.length < 160 ? e.message : "Something went wrong.";
}

/** How far the server's clock is ahead of this browser's, in seconds. Countdowns use the server's. */
const skewOf = (at: number): number => at - Date.now() / 1000;
export const serverNow = (skew: number): number => Math.floor(Date.now() / 1000 + skew);

export type TablesState =
  | { kind: "loading" }
  | { kind: "ok"; list: TablesList; skew: number; stale: boolean }
  | { kind: "failed"; message: string };

/** Every table worth listing, read again every 15 seconds while the tab is looked at. `who`
 *  changes when the player signs in or out, which changes "Your tables". */
export function useTables(who: string): { state: TablesState; reload: () => void } {
  const [state, setState] = useState<TablesState>({ kind: "loading" });
  const seq = useRef(0);

  const load = useCallback(() => {
    const n = ++seq.current;
    api<TablesList>("/tables").then(
      (list) => n === seq.current && setState({ kind: "ok", list, skew: skewOf(list.at), stale: false }),
      (e) => {
        if (n !== seq.current) return;
        // A list already on screen stays there, marked out of date, rather than vanishing.
        setState((was) => (was.kind === "ok" ? { ...was, stale: true } : { kind: "failed", message: lobbyMessage(e) }));
      },
    );
  }, []);

  useVisibleInterval(load, 15_000, [who]);
  return { state, reload: load };
}

export type TableState =
  /** Working out which table an invite code opens. */
  | { kind: "resolving" }
  /** An invite code that opens nothing, or a table number that doesn't exist. */
  | { kind: "missing"; message: string }
  | { kind: "loading"; id: number }
  | { kind: "ok"; id: number; detail: TableDetail; skew: number; stale: boolean }
  | { kind: "failed"; id: number; message: string };

/**
 * One table, polled: every 5 seconds, every 2.5 while a seat is waiting for its stake check (the
 * keeper usually confirms within half a minute, and the player is watching for it).
 *
 * `refresh(block)` reads again now, and never from a block older than `block` again: after a
 * stake or a leave lands, a public node a block behind must not put the seat back as it was.
 */
export function useTable(id: number | null, code: string | null) {
  const [state, setState] = useState<TableState>(id === null ? { kind: "resolving" } : { kind: "loading", id });
  const [resolved, setResolved] = useState<number | null>(id);
  const floor = useRef(0n);
  const seq = useRef(0);

  // An invite link names a code, not a table: ask which table it opens.
  useEffect(() => {
    if (id !== null || code === null) return;
    let live = true;
    api<{ tableId: number }>(`/join/${code}`).then(
      (r) => {
        if (!live) return;
        setResolved(r.tableId);
        setState({ kind: "loading", id: r.tableId });
      },
      (e) => live && setState({ kind: "missing", message: lobbyMessage(e) }),
    );
    return () => { live = false; };
  }, [id, code]);

  const load = useCallback(() => {
    if (resolved === null) return;
    const n = ++seq.current;
    const q = new URLSearchParams();
    if (code) q.set("code", code);
    if (floor.current > 0n) q.set("atLeast", floor.current.toString());
    const qs = q.toString();
    api<TableDetail>(`/tables/${resolved}${qs ? `?${qs}` : ""}`).then(
      (detail) => n === seq.current && setState({ kind: "ok", id: resolved, detail, skew: skewOf(detail.at), stale: false }),
      (e) => {
        if (n !== seq.current) return;
        if (e instanceof ApiError && e.code === "no_such_table") return setState({ kind: "missing", message: e.message });
        setState((was) => (was.kind === "ok" ? { ...was, stale: true } : { kind: "failed", id: resolved, message: lobbyMessage(e) }));
      },
    );
  }, [resolved, code]);

  const waiting = state.kind === "ok" && state.detail.seats.some((s) => s.state === "Pending");
  useVisibleInterval(load, waiting ? 2_500 : 5_000, [load, waiting]);

  const refresh = useCallback(
    (atLeast?: bigint) => {
      if (atLeast !== undefined && atLeast > floor.current) floor.current = atLeast;
      load();
    },
    [load],
  );

  return { state, refresh };
}
