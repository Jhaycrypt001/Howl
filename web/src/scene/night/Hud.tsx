// The Night, full window: what sits over the square once the table is full.
//
// - The countdown: "The table is full", then 3, 2, 1, as the window becomes the village.
// - The bar along the top: the table, the Moon and its clock, how many seats have sealed it, full
//   screen, and the way back out to the panels (which still hold everything, in words).
// - Your card, in this browser only.
// - The chat, the room's own: the same checked lines and the same Send as the panel below.
//
// Everything here is read from `stage`, which the panels fill. Nothing here fetches anything.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { CHAT_MAX_CHARS } from "@howl/shared/chat.ts";
import { moonAt } from "@howl/shared/clock.ts";
import { EAR } from "@howl/shared/night.ts";
import { MOONS, SEATS } from "@howl/shared/rules.ts";
import { draftLength, draftProblem } from "../../lib/chat.ts";
import { EmojiToggle, EmojiTray } from "../../game/emoji.tsx";
import { tick } from "../audio.ts";
import { chainNow, clock, COUNT, cue, patchStage, stage, useStage, type ChatLook } from "../stage.ts";
import "./night.css";

const COARSE = matchMedia("(pointer: coarse)").matches;
const ROMAN = ["", "I", "II", "III"];
const seatNo = (i: number): string => String(i + 1).padStart(2, "0");
const mmss = (s: number): string => {
  const t = Math.max(0, Math.ceil(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

/** Re-renders every `ms` while mounted: the clocks. */
function useTick(ms: number): void {
  const [, set] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => set((n) => n + 1), ms);
    return () => window.clearInterval(id);
  }, [ms]);
}

/** Keeps a CSS variable on the square in step with where an element ends: the bar wraps to two rows
 *  on a phone and the chat grows as people talk, and what sits under the one or above the other
 *  has to move with them rather than be covered. Cleared when the element goes. */
function useEdge(ref: { current: HTMLElement | null }, name: string, edge: "bottom" | "right" | "height", on = true): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const st = el?.closest<HTMLElement>(".st");
    if (!on || !el || !st) return;
    const px = () =>
      edge === "bottom" ? el.offsetTop + el.offsetHeight : edge === "right" ? el.offsetLeft + el.offsetWidth : el.offsetHeight;
    const set = () => st.style.setProperty(name, `${px()}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => {
      ro.disconnect();
      st.style.removeProperty(name);
    };
  }, [ref, name, edge, on]);
}

/* --- the countdown -------------------------------------------------------------------------- */

type Beat = "full" | 3 | 2 | 1;

/** True from the deal until the 1 is done, on the screen that saw the table fill. */
export const counting = (): boolean => stage.mode === "night" && clock() - cue.full < COUNT.end;

export function Countdown() {
  const s = useStage();
  const [, wake] = useState(0);
  const age = clock() - cue.full;
  const on = s.mode === "night" && age >= 0 && age < COUNT.end;
  const beat: Beat | null = !on ? null : age < COUNT.three ? "full" : age < COUNT.two ? 3 : age < COUNT.one ? 2 : 1;
  // wake for the next beat, and once more when it's over
  useEffect(() => {
    if (!on) return;
    const next = beat === "full" ? COUNT.three : beat === 3 ? COUNT.two : beat === 2 ? COUNT.one : COUNT.end;
    const id = window.setTimeout(() => wake((n) => n + 1), Math.max(16, (cue.full + next - clock()) * 1000));
    return () => window.clearTimeout(id);
  });
  const last = useRef<Beat | null>(null);
  useEffect(() => {
    if (beat !== last.current && typeof beat === "number" && !stage.muted) tick(beat === 1);
    last.current = beat;
  }, [beat]);
  if (!on || beat === null) return null;
  return (
    <div className="nt-count" role="status" aria-live="assertive">
      {beat === "full" ? (
        <>
          <p className="nt-count-title">The table is full</p>
          <p className="nt-count-sub">
            <span className="num">{SEATS}</span> of <span className="num">{SEATS}</span> confirmed. The cards are dealt, encrypted.
          </p>
        </>
      ) : (
        <>
          <p className="nt-count-n num" key={beat}>{beat}</p>
          <p className="nt-count-sub">Into the village square</p>
        </>
      )}
    </div>
  );
}

/* --- out and back in ------------------------------------------------------------------------- */

/** Back to the page, at the panels that hold the same game in words. */
export function stepOut(): void {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  patchStage({ out: true, walking: false });
  requestAnimationFrame(() => {
    const to = document.querySelector(".m-room, .v-reveal");
    if (!to) return;
    const head = document.querySelector(".g-head")?.getBoundingClientRect().bottom ?? 0;
    const top = to.getBoundingClientRect().top + scrollY - Math.max(0, head) - 12;
    scrollTo({ top: Math.max(0, top), behavior: "instant" });
  });
}

/** Over the scene in the page, once you've stepped out: the way back in. */
export function StepIn() {
  const s = useStage();
  if (!s.out || (s.mode !== "night" && s.mode !== "reveal")) return null;
  return (
    <button type="button" className="nt-in" onClick={() => patchStage({ out: false })}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      Back into the square
    </button>
  );
}

function FullScreen() {
  const [on, setOn] = useState(() => !!document.fullscreenElement);
  useEffect(() => {
    const f = () => setOn(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", f);
    return () => document.removeEventListener("fullscreenchange", f);
  }, []);
  // iPhones can't put a page in full screen, only a video: the window is the most there is
  if (!document.fullscreenEnabled) return null;
  return (
    <button
      type="button"
      className="nt-btn"
      aria-pressed={on}
      aria-label={on ? "Exit full screen" : "Full screen"}
      onClick={() => {
        if (on) void document.exitFullscreen().catch(() => {});
        else void document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
      }}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        {on ? (
          <path d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        ) : (
          <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        )}
      </svg>
      <span>{on ? "Exit full screen" : "Full screen"}</span>
    </button>
  );
}

/* --- the bar along the top ------------------------------------------------------------------------ */

export function NightBar() {
  const s = useStage();
  useTick(500);
  const night = s.mode === "night";
  const c = night && s.dealtAt ? moonAt(s.dealtAt, s.moonSecs, chainNow()) : null;
  const up = c && c.moon >= 1 && c.moon <= MOONS ? c.moon : 0;
  const bit = up ? 1 << (up - 1) : 0;
  const sealed = bit ? s.seats.filter((x) => x.sealed & bit).length : 0;
  const late = c !== null && up > 0 && c.secsLeft < 40;
  const bar = useRef<HTMLDivElement>(null);
  useEdge(bar, "--bar-b", "bottom");

  return (
    <div className="nt-bar" ref={bar} data-hw-ui>
      <button type="button" className="nt-btn nt-out" onClick={stepOut}>
        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M7.5 2.5L4 6l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <span>{night ? "Panels" : "The results"}</span>
      </button>
      <p className="nt-table">
        <span className="nt-table-name">{s.tableName}</span> <span className="num">#{s.table}</span>
      </p>
      {night && c && (
        <p className={`nt-moon ${up === 3 ? "blood" : ""} ${late ? "late" : ""}`}>
          {c.moon === 0 ? (
            <>Moon I rises in <span className="num">{mmss(c.secsLeft)}</span></>
          ) : c.moon > MOONS ? (
            <>Every Moon has set</>
          ) : (
            <>
              {up === 3 ? "Blood Moon" : `Moon ${ROMAN[up]}`} · <span className="num">{mmss(c.secsLeft)}</span>
            </>
          )}
        </p>
      )}
      {night && up > 0 && (
        <p className="nt-seals">
          <span className="num">{sealed}</span>/<span className="num">{SEATS}</span> sealed
        </p>
      )}
      {!night && <p className="nt-moon">The reveal</p>}
      <span className="nt-gap" />
      <FullScreen />
    </div>
  );
}

/* --- your card ------------------------------------------------------------------------------------ */

export function CardChip() {
  const s = useStage();
  const chip = useRef<HTMLDivElement>(null);
  const shown = s.mode === "night" && s.me !== null && s.card !== "none";
  // its right edge: on a phone on its side the accusation sits beside it, so it must know how wide
  useEdge(chip, "--card-r", "right", shown);
  if (!shown) return null;
  if (s.card === "sealed") {
    return (
      <div ref={chip} className="nt-card" data-hw-ui>
        <span className="nt-card-what">Your card is sealed</span>
        {s.openCard && (
          <button type="button" className="nt-card-open" onClick={() => s.openCard?.()}>
            Open it
          </button>
        )}
      </div>
    );
  }
  if (s.card === "opening") {
    return (
      <div ref={chip} className="nt-card" data-hw-ui role="status">
        <span className="nt-card-what">Decrypting your card…</span>
      </div>
    );
  }
  const wolf = s.card === "wolf";
  return (
    <div ref={chip} className={`nt-card ${wolf ? "wolf" : "villager"}`} data-hw-ui>
      <span className="nt-card-what">{wolf ? "You are a wolf" : "You are a villager"}</span>
      {wolf && s.partner !== null && (
        <span className="nt-card-sub">
          partner <span className="num">{seatNo(s.partner)}</span>
        </span>
      )}
    </div>
  );
}

/* --- the chat ------------------------------------------------------------------------------------- */

function Line({ l, me }: { l: ChatLook; me: number | null }) {
  const cls = ["nt-line", l.seat === me ? "mine" : "", l.check === "bad" ? "bad" : "", l.moon < stage.moon ? "old" : "", l.missed ? "missed" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <li className={cls}>
      <span className="nt-line-n num">{seatNo(l.seat)}</span>
      <span className="nt-line-name">{l.name}</span>
      {l.bot && <span className="nt-line-tag">Bot</span>}
      {l.heardBy !== null && (
        <span className="nt-line-tag whisper" title={`Only ${l.heardBy} of ${SEATS} seats were near enough to hear this.`}>
          Whisper · <span className="num">{l.heardBy}</span>
        </span>
      )}
      <span className="nt-line-body">{l.body}</span>
      {l.missed && <span className="nt-line-missed">{me !== null ? "You weren't near enough to hear this." : "Said away from the fire."}</span>}
      {l.check === "bad" && <span className="nt-line-why">Failed its signature check: don&apos;t trust it.</span>}
    </li>
  );
}

/** Focuses the HUD's chat box: Enter or T on the scene. */
export function focusChat(): boolean {
  const el = document.querySelector<HTMLInputElement>(".nt-say input");
  if (!el || el.disabled) return false;
  el.focus({ preventScroll: true });
  return true;
}

export function ChatBox({ root }: { root: { current: HTMLDivElement | null } }) {
  const s = useStage();
  const [draft, setDraft] = useState("");
  const [shut, setShut] = useState(COARSE);
  const [emo, setEmo] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const box = useRef<HTMLElement>(null);
  useEdge(box, "--chat-h", "height", !shut);
  const n = draftLength(draft);
  const problem = draftProblem(draft);
  const lines = s.chat;

  useLayoutEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines, shut]);

  // a phone keeps the box shut until it's opened; a new line shows how many are waiting
  const seen = useRef(lines.length);
  if (!shut) seen.current = lines.length;
  const unread = Math.max(0, lines.length - seen.current);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!s.say || !n || problem) return;
    if (await s.say(draft)) {
      setDraft("");
      setEmo(false);
    }
  };
  const back = () => root.current?.focus({ preventScroll: true });
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      // the first Escape shuts the emoji tray; the next one hands the keys back to walking
      if (emo) return setEmo(false);
      (e.target as HTMLInputElement).blur();
      back();
    }
  };

  if (shut) {
    return (
      <button type="button" className="nt-chat-open" data-hw-ui onClick={() => setShut(false)}>
        Chat{unread > 0 && <span className="nt-unread num">{unread}</span>}
      </button>
    );
  }

  const live = s.chatLink === "live";
  return (
    <section className="nt-chat" ref={box} data-hw-ui aria-label="Table chat">
      <header className="nt-chat-head">
        <p>
          The square
          <span className={`nt-link ${s.chatLink}`}>{live ? "" : s.chatLink === "connecting" ? " · connecting…" : " · reconnecting…"}</span>
        </p>
        <button type="button" className="nt-x" aria-label="Hide the chat" onClick={() => setShut(true)}>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
            <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <p className="nt-ear">
        {s.chatHushed
          ? s.say
            ? `You hear only who's within ${EAR} m of you. Walk off to whisper.`
            : "Watching, you hear only what's said at the fire."
          : lines.some((l) => l.heardBy !== null)
            ? "The Moons have set: every line is out, whispers marked."
            : `At Night a voice carries ${EAR} m.`}
      </p>
      <ol className="nt-lines" ref={list} role="log" aria-label="What's been said">
        {lines.length ? (
          lines.map((l) => <Line key={l.id} l={l} me={s.me} />)
        ) : (
          <li className="nt-none">Nothing said yet.{s.say ? " Start the argument." : ""}</li>
        )}
      </ol>
      {s.say && emo && <EmojiTray compact input={field} value={draft} onChange={setDraft} onClose={() => setEmo(false)} />}
      {s.say ? (
        <form className="nt-say" onSubmit={(e) => void submit(e)}>
          <label className="l-sr" htmlFor="nt-draft">Say something to the table</label>
          <input
            id="nt-draft"
            ref={field}
            type="text"
            autoComplete="off"
            enterKeyHint="send"
            placeholder={COARSE ? "Who's the wolf?" : "Who's the wolf?  (Enter to talk)"}
            value={draft}
            maxLength={CHAT_MAX_CHARS * 4}
            disabled={s.chatBusy !== null}
            onKeyDown={onKey}
            onChange={(e) => setDraft(e.target.value)}
          />
          <EmojiToggle className="small" open={emo} disabled={s.chatBusy !== null} onToggle={() => setEmo((o) => !o)} />
          <button type="submit" className="nt-send" disabled={!n || !!problem || s.chatBusy !== null || !live}>
            {s.chatBusy === "grant" ? "Sign…" : s.chatBusy ? "…" : "Say"}
          </button>
        </form>
      ) : (
        <p className="nt-only">Only the {SEATS} seated players talk. You can read along.</p>
      )}
      {s.say && (problem ?? s.chatError) && (
        <p className="nt-warn" role="alert">
          {problem ?? s.chatError}
        </p>
      )}
      {s.say && s.chatBusy === "grant" && <p className="nt-fine">Sign the chat key in your wallet: one free signature, for this table only.</p>}
    </section>
  );
}
