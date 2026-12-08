// What the panels hand the scene. One hook per screen.
//
// Light on purpose: nothing here imports three.js, so the tables page and the game room can feed
// the stage without pulling the scene's code in. The scene loads only when a hole asks for it
// (hole.tsx), and finds the stage already filled in.
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { moonAt } from "@howl/shared/clock.ts";
import type { LobbyTable, SeatView, TablesList } from "@howl/shared/lobby.ts";
import { hears, heardCount, isWhisper } from "@howl/shared/night.ts";
import { MOONS } from "@howl/shared/rules.ts";
import { shortAddress } from "../lib/chain.ts";
import type { Chat } from "../lib/chat.ts";
import { patchStage, showLobby, showRings, showTable, type CardLook, type ChatLook, type Mode, type RevealLook, type RingLook, type SeatLook } from "./stage.ts";

const modeOf = (t: LobbyTable): Mode =>
  t.phase === "Night" ? "night" : t.phase === "Revealing" || t.phase === "Settled" ? "reveal" : "filling";

const lookOf = (s: SeatView): SeatLook => ({
  taken: s.state !== "Empty" && s.player !== null,
  confirmed: s.state === "Confirmed",
  sealed: s.sealed,
  bot: s.bot,
  name: s.bot ? (s.handle ?? (s.player ? shortAddress(s.player) : null)) : s.handle ? `@${s.handle}` : s.player ? shortAddress(s.player) : null,
});

/** The tables page: no table, the square empty. */
export function useLobbyStage(): void {
  useEffect(() => showLobby(), []);
}

/** One table, as its page has read it. The Moon is worked out from the contract's clock twice a
 *  second, so it turns on time even between reads of the chain. */
export function useTableStage(t: LobbyTable, seats: readonly SeatView[], skew: number): void {
  const last = useRef({ t, seats, skew });
  last.current = { t, seats, skew };
  const push = useCallback(() => {
    const { t, seats, skew } = last.current;
    const mode = modeOf(t);
    const moon = mode === "night" && t.dealtAt > 0 ? moonAt(t.dealtAt, t.moonSecs, Date.now() / 1000 + skew).moon : mode === "reveal" ? MOONS + 1 : 0;
    showTable({ table: t.id, name: t.name, mode, seats: seats.map(lookOf), moon, dealtAt: t.dealtAt, moonSecs: t.moonSecs, skew });
  }, []);
  // A layout effect, so the table is in place before any child's effect counts what it said.
  useLayoutEffect(push);
  useEffect(() => {
    const iv = window.setInterval(push, 500);
    return () => window.clearInterval(iv);
  }, [push]);
}

export interface RoomLook {
  seat: number;
  card: CardLook;
  partner: number | null;
  /** Set while the card can be opened from the scene. */
  open: (() => void) | null;
  target: number | null;
  /** Set while a seat can be picked. */
  pick: ((seat: number) => void) | null;
  /** Set while the picked seat can be sealed (and while it's sealing). */
  seal: (() => void) | null;
  sealing: string | null;
  sealError: string | null;
}

/** A seated player's own side: their card, their pick and the Seal button, in this browser only. */
export function useRoomStage(o: RoomLook): void {
  const now = useRef(o);
  now.current = o;
  // The scene keeps these; they stay the same functions across renders so the stage doesn't churn.
  const open = useCallback(() => now.current.open?.(), []);
  const pick = useCallback((seat: number) => now.current.pick?.(seat), []);
  const seal = useCallback(() => now.current.seal?.(), []);
  useLayoutEffect(() => {
    patchStage({
      me: o.seat,
      card: o.card,
      partner: o.partner,
      openCard: o.open ? open : null,
      target: o.target,
      pick: o.pick ? pick : null,
      seal: o.seal ? seal : null,
      sealing: o.sealing,
      sealError: o.sealError,
    });
  });
  // Cleared as a layout effect: when the Night turns into the reveal, this runs before the reveal
  // sets the seat again, not after.
  useLayoutEffect(
    () => () =>
      patchStage({ me: null, card: "none", partner: null, openCard: null, hut: false, target: null, pick: null, seal: null, sealing: null, sealError: null }),
    [],
  );
}

/** The reveal, once it's open: the same figures the panels show. Pushed only when they change. */
export function useRevealStage(look: RevealLook | null, me: number | null): void {
  const key = look ? JSON.stringify(look) : "";
  useLayoutEffect(() => {
    patchStage({ reveal: key ? (JSON.parse(key) as RevealLook) : null, me });
  }, [key, me]);
}

/** The Hollow's fire rings: every table still taking seats that this browser can see (the public
 *  ones and your own private ones), and the table on screen, which always gets a fire while it's
 *  taking seats. `focusTaken` is that table's seats as its own page last read them, fresher than the
 *  list's. With no list yet the rings already burning stay as they are. */
export function useRingsStage(list: TablesList | null, skew: number, focus: LobbyTable | null = null, focusTaken?: number): void {
  useEffect(() => {
    if (!list && !focus) return;
    const now = Date.now() / 1000 + skew;
    const seen = new Map<number, Omit<RingLook, "slot">>();
    const add = (t: LobbyTable, taken = t.taken) => {
      if (t.phase !== "Filling" || now >= t.fillsBy || seen.has(t.id)) return;
      seen.set(t.id, { id: t.id, name: t.name, taken, private: t.private, mine: t.mine });
    };
    if (focus) add(focus, focusTaken);
    list?.mine.forEach((t) => add(t));
    list?.open.forEach((t) => add(t));
    showRings([...seen.values()], focus?.id ?? 0, seen.size);
  });
}

/** What walking up to a ring and pressing E does on this screen. Panels close with the screen. */
export function useHollowGo(go: (id: number) => void): void {
  const now = useRef(go);
  now.current = go;
  useLayoutEffect(() => {
    patchStage({ go: (id: number) => now.current(id) });
    // a screen going away ends the walk: the next one starts at the top of its page
    return () => patchStage({ go: null, panel: null, walking: false });
  }, []);
}

/** How many of the last lines the HUD keeps. The panel below has the whole Night. */
const HUD_LINES = 40;

/** The table's chat, handed to the full-window square: the last lines, as this browser checked
 *  them, and the room's own Send. A spectator gets the lines and no Send. */
export function useChatStage(chat: Chat, seats: readonly SeatView[], talk: boolean, me: number | null): void {
  const send = useRef(chat.send);
  send.current = chat.send;
  const say = useCallback((text: string) => send.current(text), []);
  const { lines, link, busy, error, needsGrant, hushed } = chat;
  useLayoutEffect(() => {
    const look: ChatLook[] = lines.slice(-HUD_LINES).map((l) => {
      const s = seats[l.seat];
      const bot = !!s?.bot;
      const name = bot ? (s?.handle ?? "Bot") : s?.handle ? `@${s.handle}` : l.handle ? `@${l.handle}` : s?.player ? shortAddress(s.player) : `Seat ${l.seat + 1}`;
      const whisper = isWhisper(l.heard);
      return {
        id: l.id,
        seat: l.seat,
        name,
        body: l.body,
        at: l.recvAt,
        moon: l.moon,
        check: l.check,
        bot,
        heardBy: whisper ? heardCount(l.heard) : null,
        missed: !hushed && whisper && !hears(me, l.heard),
      };
    });
    patchStage({ chat: look, say: talk ? say : null, chatLink: link, chatBusy: busy, chatError: error, chatGrant: needsGrant, chatHushed: hushed });
  }, [lines, seats, link, busy, error, needsGrant, talk, say, hushed, me]);
  useLayoutEffect(() => () => patchStage({ chat: [], say: null, chatBusy: null, chatError: null, chatGrant: false }), []);
}
