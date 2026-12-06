// 5b.4 The square at Night, shared. While you're up, where you stand goes to the night room five
// times a second. Where everyone else stands comes back five times a second: other players, and the
// bots on their errands. bodies.ts glides each figure between what it heard.
//
// The room moves a seat only for a socket that has proved it holds that seat, in one of two ways:
// - the X login this browser is signed in with, if that account's seat pass is for this table;
// - a signature made here without asking you, either by the Howl wallet this browser keeps (when
//   it's the wallet you play with) or by the chat key the room already gave you at this table.
// Without either you still see everyone walk, but nobody sees you leave your log, and the screen
// says why.
//
// The socket is open only while your table's Night fills the window and the tab is in front. A tab
// left in the background for 10 s leaves the room, and so does a page that's being left.
import { useEffect, useState } from "react";
import { NIGHT_KEEP_MS, NIGHT_SEND_MS } from "@howl/shared/night.ts";
import { seatProofs } from "../../lib/chat.ts";
import { chainNow, fullOf, patchStage, stage, useStage } from "../stage.ts";
import { heard } from "./bodies.ts";
import { you } from "./walk.ts";

/** A seat that couldn't be proved tries again this often: a chat key granted since, an X login. */
const REPROVE_MS = 15_000;
/** A glance at another tab doesn't take you out of the square; leaving it there does. */
const HIDDEN_GRACE_MS = 10_000;

const wsUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
const r2 = (v: number): number => Math.round(v * 100) / 100;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
type Why = NonNullable<typeof stage.nightWhy>;
const WHYS: readonly Why[] = ["no_proof", "not_seated", "chain", "bad_clock"];

/** The room for one table, from opening the socket until it's closed for good. */
function join(tableId: number): () => void {
  let ws: WebSocket | null = null;
  let done = false;
  let seat: number | null = null;
  let backoff = 1_000;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let reprove: ReturnType<typeof setTimeout> | undefined;
  let sentAt = 0;
  let sent = "";
  patchStage({ nightLink: "joining", nightWhy: null });

  const say = (kind: string, data: Record<string, unknown> = {}) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ kind, ...data }));
  };
  const prove = async () => {
    clearTimeout(reprove);
    const proof = await seatProofs(tableId, chainNow()).catch(() => null);
    if (done) return;
    say("night_join", { tableId, ...(proof ?? {}) });
  };

  const open = () => {
    const sock = new WebSocket(wsUrl());
    ws = sock;
    sock.onopen = () => {
      backoff = 1_000;
      void prove();
    };
    sock.onmessage = (e) => {
      let m: { event?: unknown; data?: Record<string, unknown> };
      try {
        m = JSON.parse(String(e.data)) as typeof m;
      } catch {
        return;
      }
      const d = m.data ?? {};
      if (m.event === "night_tick") {
        if (!Array.isArray(d.p)) return;
        for (const row of d.p as unknown[]) {
          if (!Array.isArray(row)) continue;
          const [s, x, z, yaw, sit] = row.map(num);
          if (s === null || s === undefined || x == null || z == null || yaw == null || sit == null) continue;
          heard(s, x, z, yaw, sit);
        }
      } else if (m.event === "night_welcome") {
        if (d.tableId !== tableId) return;
        seat = num(d.seat);
        const why = WHYS.find((w) => w === d.why) ?? null;
        if (seat !== null) patchStage({ nightLink: "seen", nightWhy: null });
        else {
          // a spectator watches with nothing to prove; a seat that couldn't be proved keeps trying
          patchStage({ nightLink: "watching", nightWhy: stage.me === null ? null : why });
          if (stage.me !== null) reprove = setTimeout(() => void prove(), REPROVE_MS);
        }
      } else if (m.event === "night_left") {
        // the room stopped hearing from this tab (a phone asleep in a pocket): back in, if still here
        seat = null;
        if (!done) void prove();
      } else if (m.event === "night_refused") {
        patchStage({ nightLink: "down" });
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      seat = null;
      clearTimeout(reprove);
      if (done) return;
      patchStage({ nightLink: "down" });
      reconnect = setTimeout(open, backoff);
      backoff = Math.min(10_000, backoff * 2);
    };
  };

  // you, five times a second while you move; and a word every two seconds anyway, so the room knows
  // this tab is still here (a watcher's word moves nobody)
  const send = setInterval(() => {
    if (ws?.readyState !== WebSocket.OPEN) return;
    const mine = seat !== null && you.seat === seat && you.table === tableId;
    const p = mine ? [r2(you.x), r2(you.z), r2(you.yaw), r2(you.sit)] : [0, 0, 0, 1];
    const key = p.join();
    const t = Date.now();
    if ((mine && key !== sent) || t - sentAt >= NIGHT_KEEP_MS) {
      say("night_pos", { p });
      sent = key;
      sentAt = t;
    }
  }, NIGHT_SEND_MS);

  open();
  return () => {
    done = true;
    clearInterval(send);
    clearTimeout(reconnect);
    clearTimeout(reprove);
    const sock = ws;
    ws = null;
    if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ kind: "night_leave" }));
    sock?.close();
    patchStage({ nightLink: "off", nightWhy: null });
  };
}

/** In front, or not long out of it. */
function useInFront(): boolean {
  const [front, setFront] = useState(() => !document.hidden);
  useEffect(() => {
    let away: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(away);
      if (!document.hidden) setFront(true);
      else away = setTimeout(() => setFront(false), HIDDEN_GRACE_MS);
    };
    // a page being left (or put in the back-forward cache) leaves the square now, not 10 s later
    const leaving = () => {
      clearTimeout(away);
      setFront(false);
    };
    const back = (e: PageTransitionEvent) => {
      if (e.persisted) setFront(!document.hidden);
    };
    document.addEventListener("visibilitychange", look);
    window.addEventListener("pagehide", leaving);
    window.addEventListener("pageshow", back);
    return () => {
      clearTimeout(away);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("pagehide", leaving);
      window.removeEventListener("pageshow", back);
    };
  }, []);
  return front;
}

/** Mounted with the scene: in the night room while your table's Night fills the window. */
export function NightFeed(): null {
  const s = useStage();
  const front = useInFront();
  const on = front && s.table > 0 && s.mode === "night" && fullOf(s);
  const table = s.table;
  // a seat taken (or let go) mid-Night: prove again from scratch
  const me = s.me;
  useEffect(() => (on ? join(table) : undefined), [on, table, me]);
  return null;
}
