// The Owl's lines: which one to say, and when. The words and the rules are NARRATOR.md's.
//
// The Owl watched the deal and knows every card, and it never tells. This file makes that true by
// construction: it imports nothing that holds a card, a score or an accusation, only types, and
// every public line is a function of a `PublicState`, which carries what anyone watching the chain
// and the square could see. Your own card reaches only the lines marked 🔒, through `MineState`,
// which is built in this browser from what your key decrypted and goes nowhere else.
//
// The engine: rules are tried in order, most specific first, and the first that matches speaks.
// A line never repeats within a game (or within a Moon, for the per-Moon ones), and there's at most
// one line every 8 seconds, except the scripted ones: a Moon rising, the countdown, the reveal.
import { VILLAGERS } from "@howl/shared/rules.ts";
import type { Call } from "./audio.ts";
import type { Mark } from "./hollow/layout.ts";
import type { CardLook, Mode, YouLook } from "./stage.ts";

export interface Line {
  id: string;
  call: Call;
  text: string;
  /** The seat the line is about, if any. */
  about: number | null;
}

export interface PublicSeat {
  readonly taken: boolean;
  readonly bot: boolean;
  /** "@handle", a short address, or null. */
  readonly name: string | null;
  /** Sealed for the Moon that's up. */
  readonly sealedNow: boolean;
  /** Seconds since this seat's seal landed on this screen, or null if it didn't land while watching. */
  readonly sealedAgo: number | null;
  /** Lines said in the square this Moon. */
  readonly said: number;
}

/** Everything the Owl may know. Nothing in here is anyone's secret. */
export interface PublicState {
  readonly mode: Mode;
  readonly table: number;
  /** 0 before Moon 1, 1..3, 4 once every Moon has set. */
  readonly moon: number;
  readonly secsLeft: number;
  readonly moonSecs: number;
  readonly seats: readonly PublicSeat[];
  readonly taken: number;
  readonly sealed: number;
  readonly saidThisMoon: number;
  /** Seconds since anyone said anything in the square (or since this Moon, or this page, began). */
  readonly quiet: number;
  /** Seconds since this Moon rose on this screen, or null if it rose before you came. */
  readonly moonRose: number | null;
  /** After the Night: the chain's answer, and seconds into the reveal on this screen. */
  readonly reveal: {
    readonly wolves: readonly [number, number];
    readonly found: readonly [number, number];
    readonly settled: boolean;
    readonly t: number;
  } | null;
  /** First time this browser has been to the Hollow. */
  readonly firstVisit: boolean;
  /** The Hollow landmark you're standing beside, if any. Where you walk is on everyone's screen. */
  readonly near: Mark | null;
  /** A touch screen: you tap a prompt rather than press E. */
  readonly touch: boolean;
}

/** About you, from this browser only: read by the 🔒 lines and nothing else. */
export interface MineState {
  readonly seat: number;
  readonly card: CardLook;
  readonly partner: number | null;
  readonly sealedNow: boolean;
  /** Seconds since you last said something (or since this Moon began). */
  readonly quiet: number;
  /** Seconds your seal has been on its way, or null. */
  readonly sealingFor: number | null;
  readonly sealError: string | null;
  /** Seconds since your card turned over on this screen. */
  readonly cardAgo: number;
  readonly you: YouLook | null;
}

/** When the reveal's lines fall, in seconds into it. They follow the unmasking in figures.tsx. */
export const REVEAL_LINES = { wolf: 1.15, found: 3.35, gap: 5.5, after: 12.6, you: 16.4, settled: 21, next: 27 } as const;

type Once = "game" | "moon";
interface Rule {
  id: string;
  call: Call;
  once: Once;
  /** Ignores the 8-second spacing: a Moon rising, a countdown, the reveal. */
  scripted?: boolean;
  /** For rules that may speak once per value (n of fifteen): the no-repeat key. */
  key?: (p: PublicState) => string;
  say: (p: PublicState) => { text: string; about?: number } | null;
}
interface MineRule {
  id: string;
  call: Call;
  once: Once;
  scripted?: boolean;
  key?: (p: PublicState, m: MineState) => string;
  say: (p: PublicState, m: MineState) => { text: string; about?: number } | null;
}

const who = (p: PublicState, i: number): string => {
  const n = p.seats[i]?.name;
  return n ?? `seat ${i + 1}`;
};
const at = (n: string): string => (n.startsWith("@") || n.startsWith("seat ") || n.startsWith("0x") ? n : `@${n}`);
/** A seat as the Owl names it: a bot by its name, a player by @handle. */
const named = (p: PublicState, i: number): string => (p.seats[i]?.bot ? who(p, i) : at(who(p, i)));
const inMoon = (p: PublicState): boolean => p.mode === "night" && p.moon >= 1 && p.moon <= 3;
const NUM = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen"];
const word = (n: number): string => NUM[n] ?? String(n);
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** A seal seen live just now: the per-Moon seal lines wait for one, so opening a table doesn't recite. */
const freshSeal = (p: PublicState): boolean => p.seats.some((s) => s.sealedNow && s.sealedAgo !== null && s.sealedAgo < 20);
/** "+4.5" as the Owl says it. */
const money = (net: string): string =>
  net.startsWith("+") ? `Plus ${net.slice(1)} cUSDT.` : net.startsWith("−") || net.startsWith("-") ? `Down ${net.slice(1)} cUSDT.` : "Even.";
const rt = (p: PublicState, a: number, b: number): boolean => !!p.reveal && p.reveal.t >= a && p.reveal.t < b;

/* --- the public lines, most specific first ------------------------------------------------------ */

const PUBLIC: Rule[] = [
  // Moonset and moonrise: scripted, back to back
  {
    id: "G12",
    call: "fall",
    once: "moon",
    scripted: true,
    say: (p) => (inMoon(p) && p.moon >= 2 && p.moonRose !== null && p.moonRose < 1.5 ? { text: "The moon sets. Every seal is locked until the last moon is down." } : null),
  },
  {
    id: "M",
    call: "fall",
    once: "moon",
    scripted: true,
    say: (p) => {
      if (!inMoon(p) || p.moonRose === null) return null;
      const from = p.moon === 1 ? 0 : 4.2;
      if (p.moonRose < from || p.moonRose > from + 4) return null;
      const text =
        p.moon === 1
          ? "Moon One. A hit is worth three. Choose with your nerve."
          : p.moon === 2
            ? "Moon Two. Two points now. Fewer guesses, more evidence."
            : "The Blood Moon. One point. Last chance to be right.";
      return { text };
    },
  },
  {
    id: "G11",
    call: "urgent",
    once: "moon",
    scripted: true,
    say: (p) => (inMoon(p) && p.secsLeft <= 10.4 && p.secsLeft > 7 ? { text: "Ten." } : null),
  },
  {
    id: "D6",
    call: "low",
    once: "game",
    scripted: true,
    say: (p) => (p.mode === "night" && p.moon === 0 && p.secsLeft <= 10.4 && p.secsLeft > 6 ? { text: "Moon One rises in ten." } : null),
  },
  // The reveal: scripted against the unmasking
  {
    id: "R1",
    call: "fall",
    once: "game",
    scripted: true,
    say: (p) =>
      (p.mode === "night" && p.moon === 4) || rt(p, 0, 1) ? { text: "The moon is down. Let me show you what I saw." } : null,
  },
  ...([0, 1] as const).map(
    (k): Rule => ({
      id: `R2.${k}`,
      call: "low",
      once: "game",
      scripted: true,
      say: (p) => {
        const r = p.reveal;
        const s = REVEAL_LINES.wolf + k * REVEAL_LINES.gap;
        if (!r || !rt(p, s, s + 2)) return null;
        const w = r.wolves[k];
        return { text: `${named(p, w)}. Wolf.`, about: w };
      },
    }),
  ),
  ...([0, 1] as const).map(
    (k): Rule => ({
      id: `R3.${k}`,
      call: "calm",
      once: "game",
      scripted: true,
      say: (p) => {
        const r = p.reveal;
        const s = REVEAL_LINES.found + k * REVEAL_LINES.gap;
        if (!r || !rt(p, s, s + 2)) return null;
        const w = r.wolves[k];
        const f = r.found[k];
        return f === 0
          ? { text: `Nobody found ${named(p, w)}. Thirteen fooled.`, about: w }
          : { text: `Found by ${word(f)} of thirteen.`, about: w };
      },
    }),
  ),
  {
    id: "R5",
    call: "low",
    once: "game",
    scripted: true,
    say: (p) => (p.reveal && rt(p, REVEAL_LINES.after, REVEAL_LINES.after + 2.5) && p.reveal.found[0] + p.reveal.found[1] === 0 ? { text: "Not one hit. The wolves take the whole pot." } : null),
  },
  {
    id: "R6",
    call: "calm",
    once: "game",
    scripted: true,
    say: (p) =>
      p.reveal && rt(p, REVEAL_LINES.after, REVEAL_LINES.after + 2.5) && p.reveal.found[0] === VILLAGERS && p.reveal.found[1] === VILLAGERS
        ? { text: "Every villager found both. The wolves go home with nothing." }
        : null,
  },
  {
    id: "R10",
    call: "calm",
    once: "game",
    say: (p) => (p.reveal?.settled && p.reveal.t >= REVEAL_LINES.settled ? { text: "Settled on Sepolia. Every number you see is proven on chain." } : null),
  },
  {
    id: "R11",
    call: "calm",
    once: "game",
    say: (p) => (p.reveal && p.reveal.t >= REVEAL_LINES.next ? { text: "Another fire is filling. The night isn't over." } : null),
  },

  // The deal
  {
    id: "D1",
    call: "low",
    once: "game",
    say: (p) => (p.mode === "night" && p.moon === 0 && p.secsLeft > 14 ? { text: "The cards are dealt. I saw every one. I will tell no one." } : null),
  },

  // During a Moon: public facts only
  {
    id: "G9",
    call: "urgent",
    once: "moon",
    say: (p) => (inMoon(p) && p.secsLeft <= 60 && p.secsLeft > 16 ? { text: "One minute left on this moon." } : null),
  },
  {
    id: "G4",
    call: "low",
    once: "moon",
    say: (p) => (inMoon(p) && p.taken > 0 && p.sealed === p.taken && freshSeal(p) ? { text: "Every seal is pressed. Nothing left to do now but talk." } : null),
  },
  {
    id: "G3",
    call: "calm",
    once: "moon",
    say: (p) =>
      inMoon(p) && p.sealed >= 12 && p.sealed < p.taken && freshSeal(p)
        ? { text: `${cap(word(p.sealed))} have sealed. ${cap(word(p.taken - p.sealed))} still weigh it.` }
        : null,
  },
  {
    id: "G2",
    call: "calm",
    once: "moon",
    say: (p) => (inMoon(p) && p.sealed >= 8 && p.sealed < 12 && freshSeal(p) ? { text: "Half the village has sealed." } : null),
  },
  {
    id: "G1",
    call: "calm",
    once: "moon",
    say: (p) => {
      if (!inMoon(p) || p.sealed !== 1) return null;
      const i = p.seats.findIndex((s) => s.sealedNow);
      const s = p.seats[i];
      if (!s || s.sealedAgo === null || s.sealedAgo > 8) return null;
      return { text: `${named(p, i)} sealed first. Brave, or just quick.`, about: i };
    },
  },
  {
    id: "G6",
    call: "calm",
    once: "moon",
    say: (p) => {
      if (!inMoon(p) || p.saidThisMoon < 12) return null;
      let top = -1;
      let most = 0;
      p.seats.forEach((s, i) => {
        if (s.said > most) {
          most = s.said;
          top = i;
        }
      });
      return top >= 0 && most >= p.saidThisMoon * 0.3 ? { text: `${named(p, top)} is doing a lot of the talking.`, about: top } : null;
    },
  },
  {
    id: "G5",
    call: "calm",
    once: "moon",
    say: (p) => {
      if (!inMoon(p) || p.saidThisMoon < 6 || p.secsLeft > p.moonSecs / 2) return null;
      const i = p.seats.findIndex((s) => s.taken && !s.bot && s.said === 0);
      return i >= 0 ? { text: `${named(p, i)} hasn't said a word this moon.`, about: i } : null;
    },
  },
  {
    id: "G7",
    call: "low",
    once: "moon",
    say: (p) => (inMoon(p) && p.quiet >= 60 && p.secsLeft > 20 ? { text: "Quiet tonight. Wolves love a quiet village." } : null),
  },

  // A table filling
  {
    id: "H9",
    call: "urgent",
    once: "game",
    say: (p) => (p.mode === "filling" && p.taken === 14 ? { text: "One seat left. Someone take it before the fire dies." } : null),
  },
  {
    id: "H8",
    call: "calm",
    once: "game",
    key: (p) => `H8.${p.taken}`,
    say: (p) => (p.mode === "filling" && p.taken >= 1 && p.taken <= 13 ? { text: `${cap(word(p.taken))} of fifteen. The moon waits for a full ring.` } : null),
  },

  // The Hollow
  {
    id: "H1",
    call: "calm",
    once: "game",
    say: (p) => (p.mode === "lobby" && p.firstVisit ? { text: "Welcome to the Hollow. Every fire here is a table." } : null),
  },
  {
    id: "H2",
    call: "low",
    once: "game",
    say: (p) => (p.mode === "lobby" && p.firstVisit ? { text: "Fifteen seats at each fire. Two of them are lying." } : null),
  },
  {
    id: "H3",
    call: "calm",
    once: "game",
    say: (p) =>
      p.mode === "lobby" && p.firstVisit
        ? { text: p.touch ? "Walk to the notice board and tap it to see every hunt tonight." : "Walk to the notice board and press E to see every hunt tonight." }
        : null,
  },
  // Beside a landmark: once a visit each. The well's line plays for everyone, since whether you hold
  // any cUSDT is sealed in your balance, and the Owl reads nothing sealed.
  ...(
    [
      ["H4", "board", "calm", "The board lists every fire. Pick one that's nearly full."],
      ["H5", "well", "calm", "The well gives test coin. Draw it, then wrap it. The village only takes cUSDT."],
      ["H6", "stall", "calm", "Choose a face. Nobody here shows their own."],
      ["H7", "owl", "low", "I watch every fire. I tell nobody anything. Ask anyway."],
    ] as const
  ).map(
    ([id, mark, call, text]): Rule => ({
      id,
      call,
      once: "game",
      say: (p) => (p.mode === "lobby" && p.near === mark ? { text } : null),
    }),
  ),
];

/* --- 🔒 lines: about you, from your own card, on your own screen ---------------------------------- */

const MINE: MineRule[] = [
  {
    id: "G14",
    call: "urgent",
    once: "game",
    scripted: true,
    key: (_p, m) => `G14.${m.sealError ?? ""}`,
    say: (_p, m) => (m.sealError ? { text: "That seal didn't land. Nothing was recorded. Try again." } : null),
  },
  {
    id: "D4",
    call: "low",
    once: "game",
    scripted: true,
    say: (p, m) =>
      p.mode === "night" && m.card === "wolf" && m.cardAgo < 6
        ? { text: m.partner === null ? "Wolf. Your partner is at this fire. Don't look at them." : `Wolf. Your partner sits at seat ${m.partner + 1}. Don't look at them.` }
        : null,
  },
  {
    id: "D3",
    call: "calm",
    once: "game",
    scripted: true,
    say: (p, m) => (p.mode === "night" && m.card === "villager" && m.cardAgo < 6 ? { text: "Villager. Find them early: the first moon pays the most." } : null),
  },
  {
    id: "G10",
    call: "urgent",
    once: "moon",
    say: (p, m) => (inMoon(p) && !m.sealedNow && p.secsLeft <= 60 && p.secsLeft > 16 ? { text: "You haven't sealed. An empty moon pays nothing." } : null),
  },
  {
    id: "D5",
    call: "urgent",
    once: "game",
    say: (p, m) =>
      p.mode === "night" && p.moon === 0 && p.secsLeft <= 21 && p.secsLeft > 12 && (m.card === "sealed" || m.card === "opening")
        ? { text: "Some of you haven't opened your card. The moon won't wait." }
        : null,
  },
  {
    id: "D2",
    call: "calm",
    once: "game",
    say: (p, m) => (p.mode === "night" && p.moon === 0 && p.secsLeft > 22 && m.card === "sealed" ? { text: "Break your seal. Only your key can read it." } : null),
  },
  {
    id: "G13",
    call: "calm",
    once: "moon",
    say: (_p, m) => (m.sealingFor !== null && m.sealingFor > 25 ? { text: "Sepolia is slow tonight. Your seal is on its way." } : null),
  },
  {
    id: "G8",
    call: "calm",
    once: "moon",
    say: (p, m) => (inMoon(p) && m.quiet >= 180 && p.secsLeft > 30 ? { text: "Say something. Silence gets noticed." } : null),
  },
  {
    id: "H10",
    call: "calm",
    once: "game",
    say: (p) => (p.mode === "filling" ? { text: "Sit. Talk. When the ring is full, we begin." } : null),
  },
  {
    id: "R7",
    call: "calm",
    once: "game",
    scripted: true,
    say: (p, m) => {
      const y = m.you;
      if (!y || y.wolf || y.hitMoon === null || !rt(p, REVEAL_LINES.you, REVEAL_LINES.you + 3)) return null;
      return { text: `You found a wolf on Moon ${y.hitMoon}. ${money(y.net)}` };
    },
  },
  {
    id: "R8",
    call: "calm",
    once: "game",
    scripted: true,
    say: (p, m) => (m.you && !m.you.wolf && m.you.hitMoon === null && rt(p, REVEAL_LINES.you, REVEAL_LINES.you + 3) ? { text: "Not this time. The wolves thank you." } : null),
  },
  {
    id: "R9",
    call: "low",
    once: "game",
    scripted: true,
    say: (p, m) =>
      m.you?.wolf && rt(p, REVEAL_LINES.you, REVEAL_LINES.you + 3) ? { text: `You fooled ${word(m.you.fooled)}. ${money(m.you.net)}` } : null,
  },
];

/* --- idle lore, in the Hollow and at a filling fire ------------------------------------------------ */

const LORE: { id: string; call: Call; text: string }[] = [
  { id: "L1", call: "low", text: "Two wolves at every fire. Never one. Never three." },
  { id: "L2", call: "calm", text: "Folk say a wolf can't stay quiet for three moons. Folk say a lot." },
  { id: "L3", call: "calm", text: "The first moon pays three. Courage gets cheaper later. So do the rewards." },
  { id: "L4", call: "low", text: "A mask is cheaper than a reputation." },
];
const LORE_EVERY = 95;

/* --- the engine ------------------------------------------------------------------------------------ */

const GAP = 8;

export class Narrator {
  private said = new Set<string>();
  private table = Number.NaN;
  private last = -1e9;
  private lastScripted = -1e9;

  /** The line to say now, if any. `t` is seconds on the scene's clock. */
  step(p: PublicState, m: MineState | null, t: number): Line | null {
    if (p.table !== this.table) {
      this.table = p.table;
      this.said.clear();
      this.last = t - GAP + 2.5; // let the scene settle before the first word
    }
    const free = t - this.last >= GAP && t - this.lastScripted >= 4;
    const moonKey = (id: string, once: Once) => (once === "moon" ? `${id}@${p.moon}` : id);

    const tryRule = (id: string, call: Call, once: Once, scripted: boolean, key: string | undefined, got: { text: string; about?: number } | null): Line | null => {
      if (!got) return null;
      const k = key ?? moonKey(id, once);
      if (this.said.has(k)) return null;
      if (!scripted && !free) return null;
      if (scripted && t - this.last < 1.2) return null;
      this.said.add(k);
      this.last = t;
      if (scripted) this.lastScripted = t;
      return { id, call, text: got.text, about: got.about ?? null };
    };

    // Yours first among equals: an error with your seal, your card turning over.
    if (m) {
      for (const r of MINE.filter((r) => r.scripted)) {
        const line = tryRule(r.id, r.call, r.once, true, r.key?.(p, m), r.say(p, m));
        if (line) return line;
      }
    }
    for (const r of PUBLIC.filter((r) => r.scripted)) {
      const line = tryRule(r.id, r.call, r.once, true, r.key?.(p), r.say(p));
      if (line) return line;
    }
    if (!free) return null;
    if (m) {
      for (const r of MINE.filter((r) => !r.scripted)) {
        const line = tryRule(r.id, r.call, r.once, false, r.key?.(p, m), r.say(p, m));
        if (line) return line;
      }
    }
    for (const r of PUBLIC.filter((r) => !r.scripted)) {
      const line = tryRule(r.id, r.call, r.once, false, r.key?.(p), r.say(p));
      if (line) return line;
    }
    // Nothing to say about the moment: now and then, something about the village.
    if ((p.mode === "lobby" || p.mode === "filling") && t - this.last >= LORE_EVERY) {
      const next = LORE.find((l) => !this.said.has(l.id)) ?? null;
      if (next) {
        this.said.add(next.id);
        this.last = t;
        return { id: next.id, call: next.call, text: next.text, about: null };
      }
    }
    return null;
  }
}
