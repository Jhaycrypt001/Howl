// The emoji tray for table chat: a small hand-picked set, not a 2 MB library. It opens inside the
// chat box, just above the line you're typing, so nothing floats over the scene or gets clipped by
// a panel's edge. A pick goes in where the cursor is.

import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import "./emoji.css";

/** Each set is one row of tabs. Every entry is one emoji that survives normalizeBody unchanged
 *  (NFKC folds a few, like ℹ️ to "i", so those are left out) -- checked in web smoke:emoji. */
export const EMOJI_SETS: readonly { id: string; label: string; icon: string; list: readonly string[] }[] = [
  {
    id: "howl",
    label: "The village",
    icon: "🐺",
    list: [
      "🐺", "🌕", "🌑", "🌙", "🔥", "🕯️", "👀", "🤔", "🤫", "🤨", "🧐", "😏", "😈", "😇", "😱", "💀",
      "🩸", "🗡️", "🪓", "🏹", "🛡️", "🔮", "🕵️", "🦇", "🦉", "🐾", "⚰️", "🪦", "🌲", "🛖", "🧑‍🌾", "🔔",
      "✅", "❌", "❓", "❗",
    ],
  },
  {
    id: "faces",
    label: "Faces",
    icon: "😀",
    list: [
      "😀", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "😉", "😊", "😍", "🥰", "😘", "😎", "🤓", "🥳",
      "😬", "😐", "😑", "😶", "🙄", "😒", "😔", "😢", "😭", "😤", "😠", "😡", "🤯", "😳", "🥺", "😴",
      "🤥", "🤐", "🫣", "🫡", "🤭", "🥶", "🤡", "🫠",
    ],
  },
  {
    id: "hands",
    label: "Hands",
    icon: "👍",
    list: [
      "👍", "👎", "👏", "🙌", "🙏", "🤝", "👋", "✌️", "🤞", "🫵", "👉", "👈", "👆", "👇", "☝️", "✋",
      "👊", "💪", "🫶", "🤷", "🙋", "🙅", "🤦", "🖐️",
    ],
  },
  {
    id: "signs",
    label: "Hearts and signs",
    icon: "❤️",
    list: [
      "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "🤍", "💔", "💯", "💢", "💥", "💤", "💬", "💭", "⚡",
      "✨", "⭐", "🎯", "🏆", "🎲", "🍀", "☠️", "⚠️",
    ],
  },
  {
    id: "night",
    label: "Night and nature",
    icon: "🌲",
    list: [
      "🌕", "🌖", "🌗", "🌘", "🌑", "🌒", "🌓", "🌔", "🌳", "🍂", "🍄", "🌫️", "🌧️", "⛈️", "🦊", "🐈‍⬛",
      "🐀", "🐍", "🕷️", "🕸️", "🐓", "🐑", "🐐", "🐄", "🌾", "🏡", "🪵", "🏕️",
    ],
  },
];

const RECENT_KEY = "howl.emoji.recent";
const RECENT_MAX = 16;
const COARSE = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    const known = new Set(EMOJI_SETS.flatMap((s) => s.list));
    return Array.isArray(v) ? v.filter((e): e is string => typeof e === "string" && known.has(e)).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function saveRecent(list: string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // a private window or blocked storage: the tray just forgets, which is fine
  }
}

/** The button beside the chat box that opens and shuts the tray. */
export function EmojiToggle({ open, onToggle, disabled, className }: { open: boolean; onToggle: () => void; disabled?: boolean; className?: string }) {
  return (
    <button
      type="button"
      className={`emo-toggle${open ? " on" : ""}${className ? ` ${className}` : ""}`}
      aria-label={open ? "Hide emoji" : "Add an emoji"}
      aria-expanded={open}
      title={open ? "Hide emoji" : "Add an emoji"}
      disabled={disabled}
      onClick={onToggle}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.7" />
        <circle cx="9" cy="10" r="1.2" fill="currentColor" />
        <circle cx="15" cy="10" r="1.2" fill="currentColor" />
        <path d="M8 14.2c1 1.5 2.4 2.3 4 2.3s3-.8 4-2.3" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      </svg>
    </button>
  );
}

/** The tray itself. A pick replaces whatever is selected in `input` (or goes in at the cursor). */
export function EmojiTray({
  input,
  value,
  onChange,
  onClose,
  compact,
}: {
  input: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (next: string) => void;
  onClose: () => void;
  /** The Night panel is short, so its grid shows fewer rows. */
  compact?: boolean;
}) {
  // What was recent when the tray opened is what its first tab shows. Picks made while it's open
  // are saved for next time but don't reshuffle the grid (or add a tab) under the pointer.
  const [opened] = useState<string[]>(readRecent);
  const recent = useRef(opened);
  const [tab, setTab] = useState<string>(() => (opened.length ? "recent" : EMOJI_SETS[0]!.id));
  const [focusAt, setFocusAt] = useState(0);
  const grid = useRef<HTMLDivElement>(null);

  const sets = opened.length ? [{ id: "recent", label: "Recently used", icon: "🕘", list: opened }, ...EMOJI_SETS] : EMOJI_SETS;
  const shown = sets.find((s) => s.id === tab) ?? sets[0]!;

  // A new tab starts its keyboard focus at the first emoji.
  useEffect(() => setFocusAt(0), [tab]);

  const pick = (e: string) => {
    const el = input.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = value.slice(0, start) + e + value.slice(end);
    const caret = start + e.length;
    onChange(next);
    recent.current = [e, ...recent.current.filter((x) => x !== e)].slice(0, RECENT_MAX);
    saveRecent(recent.current);
    // Put the cursor after the emoji. On a phone, leave the keyboard down so the tray stays in view.
    requestAnimationFrame(() => {
      if (!el) return;
      if (!COARSE) el.focus({ preventScroll: true });
      try {
        el.setSelectionRange(caret, caret);
      } catch {
        // some input types refuse a selection; text inputs don't
      }
    });
  };

  // Arrow keys move through the grid; only one emoji sits in the tab order at a time.
  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const cols = 8;
    const n = shown.list.length;
    let to = focusAt;
    if (e.key === "ArrowRight") to = Math.min(n - 1, focusAt + 1);
    else if (e.key === "ArrowLeft") to = Math.max(0, focusAt - 1);
    else if (e.key === "ArrowDown") to = Math.min(n - 1, focusAt + cols);
    else if (e.key === "ArrowUp") to = Math.max(0, focusAt - cols);
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = n - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    setFocusAt(to);
    grid.current?.querySelectorAll<HTMLButtonElement>("button")[to]?.focus();
  };

  // Escape anywhere in the tray (a tab, the grid, the close button) shuts it and goes back to typing.
  const onTrayKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
    input.current?.focus({ preventScroll: true });
  };

  return (
    <div className={`emo-tray${compact ? " compact" : ""}`} role="group" aria-label="Emoji" onKeyDown={onTrayKey}>
      <div className="emo-tabs" role="tablist" aria-label="Emoji sets">
        {sets.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={s.id === shown.id}
            aria-label={s.label}
            title={s.label}
            className="emo-tab"
            onClick={() => setTab(s.id)}
          >
            {s.icon}
          </button>
        ))}
        <button
          type="button"
          className="emo-x"
          aria-label="Hide emoji"
          title="Hide emoji"
          onClick={() => {
            onClose();
            if (!COARSE) input.current?.focus({ preventScroll: true });
          }}
        >
          <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
            <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="emo-grid" ref={grid} role="tabpanel" aria-label={shown.label} onKeyDown={onGridKey}>
        {shown.list.map((e, i) => (
          <button key={e} type="button" className="emo-pick" tabIndex={i === focusAt ? 0 : -1} onClick={() => pick(e)} onFocus={() => setFocusAt(i)}>
            {e}
          </button>
        ))}
      </div>
    </div>
  );
}
