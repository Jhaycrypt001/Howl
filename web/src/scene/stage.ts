// The 3D village's state: what the panels already know, handed to the scene.
//
// The panels stay the source of truth. The table screen, the game room and the reveal each push
// what they've read from the chain into `stage`, and the scene only draws it. Nothing in here is
// fetched for the scene's sake, so the 3D can never show something the panels beside it don't.
//
// Private things (your card, your partner) are set only by the room that decrypted them, in this
// browser, and nothing in the scene sends anything anywhere.
//
// Two kinds of change:
// - State, read by React through `useStage()` and by the frame loop straight from `stage`.
// - Cues, the moments things happened (a seal landed, someone spoke, a Moon rose). Timestamps in
//   seconds on `clock()`, read by the frame loop to play a gesture or an effect once.
import { useSyncExternalStore } from "react";
import { MOONS, SEATS } from "@howl/shared/rules.ts";
import type { Mark } from "./hollow/layout.ts";

const q = new URLSearchParams(location.search);
/** Phones and tablets, or ?low: fewer trees, no grass, no post effects, a resolution that gives way
 *  when frames fall behind. ?high forces the desktop scene on a touch screen. */
export const LOW = q.has("low") || (!q.has("high") && matchMedia("(pointer: coarse)").matches);
/** Camera moves become cuts and nothing shakes. */
export const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Seconds, on the same clock as every cue. */
export const clock = (): number => performance.now() / 1000;

export type Mode = "lobby" | "filling" | "night" | "reveal";

/** Where you are: walking the Hollow between games, or in a village square for one. */
export type Place = "square" | "hollow";
export const placeOf = (m: Mode): Place => (m === "night" || m === "reveal" ? "square" : "hollow");

/** An open table, burning as a fire ring in the Hollow. */
export interface RingLook {
  id: number;
  name: string;
  taken: number;
  private: boolean;
  /** You hold a seat at it. */
  mine: boolean;
  /** Which of the Hollow's six places it burns in. Stable while it stays open. */
  slot: number;
}
/** What you're standing beside in the Hollow, that E would use. */
export type Near = { kind: "ring"; id: number; slot: number } | { kind: "mark"; mark: Mark } | null;
/** What you're standing beside in the square at Night, that E would use. */
export type NightNear = { kind: "seat"; seat: number } | { kind: "door" } | { kind: "log" } | null;
/** Who else is in the Hollow with you, as the presence feed last heard. */
export interface CrowdLook {
  /** "joining" until the server answers, "live" while it does, "lost" while it can't be reached. */
  link: "joining" | "live" | "lost";
  /** Which Hollow you're in: a second opens once one holds 60. */
  hollow: number;
  /** Everyone in your Hollow, you included. */
  here: number;
  /** Where your mask is kept: on your X account, in this browser only, or not known yet. */
  kept: "account" | "browser" | null;
}

export interface SeatLook {
  taken: boolean;
  confirmed: boolean;
  /** Bit 0 is Moon 1, as on chain. */
  sealed: number;
  bot: boolean;
  /** "@handle", a short address, or null for an empty seat. */
  name: string | null;
}

/** What your card is doing, in this browser. Never set for anyone else's seat. */
export type CardLook = "none" | "sealed" | "opening" | "villager" | "wolf";

export interface RevealLook {
  wolves: [number, number];
  found: [number, number];
  /** Seats the contract owes something, the wolves included when they fooled anyone. */
  winners: number[];
  settled: boolean;
  /** Your own night, when you held a seat: public by now, read only by the Owl's lines about you. */
  you: YouLook | null;
}
export interface YouLook {
  seat: number;
  wolf: boolean;
  /** The first Moon you found a wolf on, as a villager. */
  hitMoon: number | null;
  /** As a wolf: villagers who never found you. */
  fooled: number;
  /** What you take less your stake, in words: "+4.5". */
  net: string;
}

/** One line of the table's chat, as the scene's HUD shows it. The room checked its signature. */
export interface ChatLook {
  id: number;
  seat: number;
  name: string;
  body: string;
  /** Unix seconds, server time. */
  at: number;
  moon: number;
  /** "bad" when this browser's check failed: shown struck through, never trusted. */
  check: "ok" | "old" | "bad" | null;
  bot: boolean;
  /** 5b.5 A whisper: how many seats were near enough to hear it. Null for a line everyone heard. */
  heardBy: number | null;
  /** Shown now the Moons have set, but you weren't near enough to hear it at the time. */
  missed: boolean;
}

const emptySeat = (): SeatLook => ({ taken: false, confirmed: false, sealed: 0, bot: false, name: null });

export const stage = {
  version: 0,
  /** Where the scene is drawn: the hole a screen left for it. Null when no screen wants it. */
  hole: null as HTMLElement | null,
  /** The hole is on screen and the tab is visible: frames are worth drawing. */
  active: false,
  mode: "lobby" as Mode,
  table: 0,
  tableName: "",
  seats: Array.from({ length: SEATS }, emptySeat) as SeatLook[],
  /** 0 before Moon 1 rises, 1..3 during the Night, 4 once every Moon has set. */
  moon: 0,
  /** The Night's clock, as the contract keeps it: unix seconds, 0 until the cards are dealt. */
  dealtAt: 0,
  moonSecs: 0,
  /** Server time minus this browser's, in seconds. */
  skew: 0,
  /** Lines said in the square this game, per Moon (0..4) and seat, and when the last one landed. */
  said: Array.from({ length: MOONS + 2 }, () => new Array<number>(SEATS).fill(0)),
  lastSaid: -1e9,
  myLastSaid: -1e9,
  /** Your seat at this table, when the connected wallet holds one. */
  me: null as number | null,
  card: "none" as CardLook,
  partner: null as number | null,
  /** Opens your card: the same call as the panel's button. Null when there's nothing to open. */
  openCard: null as (() => void) | null,
  /** You walked in through your own door at Night: the card on the table inside. */
  hut: false,
  /** The seat you have picked to accuse, not yet sealed. */
  target: null as number | null,
  /** Picks a seat (or un-picks it). Null when you can't pick now. */
  pick: null as ((seat: number) => void) | null,
  /** Seals the picked accusation: the same call as the panel's button. */
  seal: null as (() => void) | null,
  /** What sealing is doing, in words, while it runs. */
  sealing: null as string | null,
  sealError: null as string | null,
  reveal: null as RevealLook | null,
  /** The seat under the pointer, for its name. */
  hover: null as number | null,
  /** Sound, which starts muted until the first tap anywhere and remembers your choice. */
  muted: readMuted(),

  /* the Hollow */
  /** The open tables burning as rings, at most six. */
  rings: [] as RingLook[],
  /** Every open table, the ones without a ring included: the notice board's count. */
  tablesOpen: 0,
  /** Your keys and pointer drive your figure. */
  walking: false,
  near: null as Near,
  /** The landmark whose panel is open. */
  panel: null as Mark | null,
  /** Goes to a table's take-a-seat card. Set by the screen that can navigate. */
  go: null as ((id: number) => void) | null,
  /** Your face in the Hollow: a cell of the mask atlas, 0..14. */
  mask: readMask(),
  /** The figure under the pointer in the Hollow, for its name. */
  hollowHover: null as { key: string; name: string } | null,
  /** The others walking the Hollow, from the presence feed. Null while you aren't in it. */
  crowd: null as CrowdLook | null,
  /** The place the scene is showing. Trails `placeOf(mode)` by the veil's fade, so a frame loop asks this. */
  place: "hollow" as Place,

  /* the Night, full window */
  /** You stepped out of the full-window square to the panels, for this table. */
  out: false,
  /** The scene couldn't run here: the panels carry the game, and nothing goes full window. */
  broken: false,
  /** The table's chat, as the room has checked it: the last lines only. */
  chat: [] as ChatLook[],
  /** Says a line, as the room's Send button does. Null for a spectator. */
  say: null as ((text: string) => Promise<boolean>) | null,
  chatLink: "connecting" as "connecting" | "live" | "down",
  chatBusy: null as "grant" | "signing" | "sending" | null,
  chatError: null as string | null,
  chatGrant: false,
  /** 5b.5 The Moons are up: you hear only who's near you. */
  chatHushed: false,
  /** You're up off your log, walking the square. */
  standing: false,
  nightNear: null as NightNear,
  /** A word about something you tried in the square that can't happen from where you are. */
  nightNote: null as string | null,
  /** The night room's link: whether the others see you walk. "watching": they see everyone else,
   *  but you only on your log, for the reason in nightWhy. */
  nightLink: "off" as "off" | "joining" | "seen" | "watching" | "down",
  nightWhy: null as "no_proof" | "not_seated" | "chain" | "bad_clock" | null,
};
export type Stage = typeof stage;

export const cue = {
  seal: new Float64Array(SEATS).fill(-1e9),
  speak: new Float64Array(SEATS).fill(-1e9),
  join: new Float64Array(SEATS).fill(-1e9),
  /** When the current Moon rose, if it rose while you were watching. */
  moon: -1e9,
  /** When your card turned over, if it turned over while you were watching. */
  card: -1e9,
  /** When the reveal began playing on this screen. */
  reveal: -1e9,
  /** When the table changed: the scene settles without replaying anything. */
  table: -1e9,
  /** When the 15th seat was confirmed and the cards dealt, if it happened while you were watching:
   *  "The table is full", then 3, 2, 1. */
  full: -1e9,
};

/** The countdown's beats, in seconds after `cue.full`: the title, then 3, 2 and 1. */
export const COUNT = { three: 1.6, two: 2.6, one: 3.6, end: 4.6, /** the veil starts down during the 1 */ swap: 3.9 } as const;

/** The square takes the whole window: the Night and the reveal, unless you stepped out, or the
 *  scene can't run here. */
export const fullOf = (s: Stage): boolean => (s.mode === "night" || s.mode === "reveal") && !s.out && !s.broken;

const subs = new Set<() => void>();
export function emit(): void {
  stage.version++;
  subs.forEach((f) => f());
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
export function useStage(): Stage {
  useSyncExternalStore(subscribe, () => stage.version);
  return stage;
}
if (import.meta.env.MODE === "development") Object.assign(window, { __stage: stage, __cue: cue });

/* --- what the panels push in ---------------------------------------------------------------- */

const sameSeats = (a: readonly SeatLook[], b: readonly SeatLook[]): boolean =>
  a.length === b.length &&
  a.every((s, i) => {
    const t = b[i];
    return !!t && s.taken === t.taken && s.confirmed === t.confirmed && s.sealed === t.sealed && s.bot === t.bot && s.name === t.name;
  });

/** The table being shown, from the table screen. Cues fire only for changes seen live: opening a
 *  table where eight seals already landed doesn't replay eight seals. */
export function showTable(o: { table: number; name: string; mode: Mode; seats: SeatLook[]; moon: number; dealtAt: number; moonSecs: number; skew: number }): void {
  const fresh = o.table !== stage.table;
  const t = clock();
  if (fresh) {
    cue.table = t;
    cue.seal.fill(-1e9);
    cue.speak.fill(-1e9);
    cue.join.fill(-1e9);
    cue.moon = cue.card = cue.reveal = cue.full = -1e9;
    stage.out = false;
    stage.me = null;
    stage.card = "none";
    stage.partner = null;
    stage.target = null;
    stage.reveal = null;
    stage.said = Array.from({ length: MOONS + 2 }, () => new Array<number>(SEATS).fill(0));
    stage.lastSaid = stage.myLastSaid = -1e9;
  } else {
    o.seats.forEach((s, i) => {
      const was = stage.seats[i];
      if (!was) return;
      if (s.taken && !was.taken) cue.join[i] = t;
      // A seal for the Moon that's up now: the seat's gesture, its window, and the ember.
      const bit = o.moon >= 1 && o.moon <= MOONS ? 1 << (o.moon - 1) : 0;
      if (bit && s.sealed & bit && !(was.sealed & bit)) cue.seal[i] = t;
    });
    if (o.moon !== stage.moon && o.moon >= 1 && o.moon <= MOONS && stage.mode === "night") cue.moon = t;
    // the 15th seat confirmed while you watched: the deal is in the same transaction
    if (o.mode === "night" && stage.mode === "filling") cue.full = t;
  }
  const changed =
    fresh || o.mode !== stage.mode || o.moon !== stage.moon || o.name !== stage.tableName || !sameSeats(o.seats, stage.seats);
  if (o.mode === "reveal" && stage.mode !== "reveal") cue.reveal = -1e9; // armed: plays once the reveal data lands
  stage.table = o.table;
  stage.tableName = o.name;
  stage.mode = o.mode;
  stage.seats = o.seats;
  stage.moon = o.moon;
  stage.dealtAt = o.dealtAt;
  stage.moonSecs = o.moonSecs;
  stage.skew = o.skew;
  if (changed) emit();
}

/** The lobby, or no table at all. */
export function showLobby(): void {
  if (stage.mode === "lobby" && stage.table === 0) return;
  stage.table = 0;
  stage.tableName = "";
  stage.mode = "lobby";
  stage.seats = Array.from({ length: SEATS }, emptySeat);
  stage.moon = 0;
  stage.dealtAt = stage.moonSecs = 0;
  stage.me = null;
  stage.card = "none";
  stage.partner = null;
  stage.target = null;
  stage.pick = stage.seal = stage.openCard = null;
  stage.reveal = null;
  stage.out = false;
  cue.full = -1e9;
  cue.table = clock();
  emit();
}

type Patch = Partial<
  Pick<
    Stage,
    | "me"
    | "card"
    | "partner"
    | "openCard"
    | "hut"
    | "target"
    | "pick"
    | "seal"
    | "sealing"
    | "sealError"
    | "reveal"
    | "hover"
    | "muted"
    | "walking"
    | "near"
    | "panel"
    | "go"
    | "mask"
    | "hollowHover"
    | "crowd"
    | "out"
    | "broken"
    | "chat"
    | "say"
    | "chatLink"
    | "chatBusy"
    | "chatError"
    | "chatGrant"
    | "chatHushed"
    | "standing"
    | "nightNear"
    | "nightNote"
    | "nightLink"
    | "nightWhy"
  >
>;

/** Anything else, from the room or the reveal. Emits only when something actually changed. */
export function patchStage(p: Patch): void {
  let changed = false;
  const t = clock();
  for (const k of Object.keys(p) as (keyof Patch)[]) {
    const v = p[k];
    if (stage[k] === v) continue;
    if (k === "card" && (v === "villager" || v === "wolf") && stage.card === "opening") cue.card = t;
    if (k === "seal" && !v && stage.me !== null) {
      // nothing: the seal function going away isn't an event
    }
    if (k === "reveal" && v && !stage.reveal) cue.reveal = t;
    (stage as Record<string, unknown>)[k] = v;
    changed = true;
  }
  if (changed) emit();
}

/** A line was said in the square: the speaker's figure leans in and the others turn to look.
 *  `live` is false for the backlog a fresh page loads: counted, but nobody turns to look. */
export function spoke(seat: number, moon: number, live: boolean): void {
  if (seat < 0 || seat >= SEATS) return;
  const row = stage.said[Math.min(MOONS + 1, Math.max(0, moon))];
  if (row) row[seat] = (row[seat] ?? 0) + 1;
  if (!live) return;
  const t = clock();
  cue.speak[seat] = t;
  stage.lastSaid = t;
  if (seat === stage.me) stage.myLastSaid = t;
}

/** Unix seconds by the server's clock, the one the contract's Moons keep. */
export const chainNow = (): number => Date.now() / 1000 + stage.skew;

/** Your own seal landed: the cue fires at once, before Sepolia's public nodes catch up. */
export function sealedNow(seat: number): void {
  if (seat >= 0 && seat < SEATS) cue.seal[seat] = clock();
}

/* --- the Hollow's rings ------------------------------------------------------------------------ */

export const RING_SLOTS = 6;
/** Table id → slot, kept while the table stays open so a fire never jumps to another place. */
const slotOf = new Map<number, number>();

/** The open tables, from the lobby's list. The one being looked at always gets a fire; the rest
 *  take the free places in the order given, and whatever doesn't fit stays on the notice board. */
export function showRings(open: readonly Omit<RingLook, "slot">[], focus: number, total: number): void {
  const lit = open.filter((t) => t.id === focus).concat(open.filter((t) => t.id !== focus)).slice(0, RING_SLOTS);
  const ids = new Set(lit.map((t) => t.id));
  for (const id of [...slotOf.keys()]) if (!ids.has(id)) slotOf.delete(id);
  const used = new Set(slotOf.values());
  const rings: RingLook[] = lit.map((t) => {
    let slot = slotOf.get(t.id);
    if (slot === undefined) {
      slot = 0;
      while (used.has(slot)) slot++;
      used.add(slot);
      slotOf.set(t.id, slot);
    }
    return { ...t, slot };
  });
  rings.sort((a, b) => a.slot - b.slot);
  const same =
    total === stage.tablesOpen &&
    rings.length === stage.rings.length &&
    rings.every((r, i) => {
      const o = stage.rings[i];
      return !!o && o.id === r.id && o.slot === r.slot && o.taken === r.taken && o.name === r.name && o.private === r.private && o.mine === r.mine;
    });
  if (same) return;
  stage.rings = rings;
  stage.tablesOpen = total;
  emit();
}

/* --- your mask ----------------------------------------------------------------------------- */

function readMask(): number {
  try {
    const n = Number(localStorage.getItem("howl.mask"));
    return Number.isInteger(n) && n >= 0 && n < SEATS ? n : 0;
  } catch {
    return 0;
  }
}
export function setMask(n: number): void {
  if (!Number.isInteger(n) || n < 0 || n >= SEATS) return;
  try {
    localStorage.setItem("howl.mask", String(n));
  } catch {
    /* private window */
  }
  patchStage({ mask: n });
}

/* --- sound preference ----------------------------------------------------------------------- */

function readMuted(): boolean {
  try {
    return localStorage.getItem("howl.sound") !== "on";
  } catch {
    return true;
  }
}
export function setMuted(m: boolean): void {
  try {
    localStorage.setItem("howl.sound", m ? "off" : "on");
  } catch {
    /* private window */
  }
  patchStage({ muted: m });
}
