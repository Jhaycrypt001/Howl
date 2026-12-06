// The square: a table's chat, live over the relay's WebSocket.
//
// The relay delivers lines and keeps them, and that is all it is trusted with. Every line carries
// the signature of the seat that said it (or of a chat key that seat signed for, with the grant
// attached), and this browser checks each one itself against the seat's wallet on chain. A line
// the relay made up, moved to another seat, or edited fails here, in every player's browser.
//
// Signing:
// - The Howl wallet signs each line itself, here, with no pop-up.
// - A browser wallet (MetaMask, Rabby) would pop up for every line, so it signs ONE grant instead:
//   "this throwaway key may talk for my seat at this table until <time>". The key is made in this
//   tab, kept in this tab's sessionStorage only, and is useless at any other table or after it
//   expires. It can't move funds: it has nothing, and the relay only ever accepts it for chat.
import { createWalletClient, custom, type Hex, type LocalAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HOWL_ADDRESS } from "@howl/shared/addresses.ts";
import {
  CHAT_KEY_TTL_SECS,
  CHAT_KEY_TYPES,
  CHAT_MAX_CHARS,
  CHAT_MIN_GAP_MS,
  CHAT_TYPES,
  chatDomain,
  hasLink,
  normalizeBody,
  type StoredChat,
} from "@howl/shared/chat.ts";
import { checkChat, type ChatCheck } from "@howl/shared/chatcheck.ts";
import type { SeatView } from "@howl/shared/lobby.ts";
import { CHAIN_ID, useVisibleInterval } from "./chain.ts";
import { serverNow } from "./lobby.ts";
import { nightProof } from "@howl/shared/night.ts";
import { connectedNow, isBurner, onSepolia, switchToSepolia, walletMessage, type WalletState } from "./wallet.ts";

type Connected = Extract<WalletState, { status: "connected" }>;

/** The most lines kept in memory: the relay's own history depth. */
const KEEP = 300;
/** How long to wait for the relay to take a line or a grant. */
const ANSWER_MS = 15_000;
/** A chat key is retired this long before its grant runs out, so no line is signed by a dying key. */
const KEY_MARGIN_SECS = 5 * 60;

const domain = chatDomain(CHAIN_ID, HOWL_ADDRESS);

/** What's wrong with a draft before it is sent, in words. Null when it can go (or is empty). */
export function draftProblem(raw: string): string | null {
  const body = normalizeBody(raw);
  if (!body) return null;
  const n = [...body].length;
  if (n > CHAT_MAX_CHARS) return `That's ${n} characters; a line holds ${CHAT_MAX_CHARS}.`;
  if (hasLink(body)) return "Links can't be sent here. Nobody needs one to find a wolf, and they're how players get phished.";
  return null;
}

/** Characters as the relay counts them: code points of the cleaned text. */
export const draftLength = (raw: string): number => [...normalizeBody(raw)].length;

/** The relay said no, with its reason. */
class Refused extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

interface Waiting {
  kind: "chat" | "chat_key";
  signature: Hex;
  resolve: () => void;
  reject: (e: Error) => void;
  timer: number;
}

/* --- the chat key, kept in this tab only ------------------------------------------------- */

interface KeptKey {
  key: Hex;
  expiresAt: number;
}

const keyName = (tableId: number, player: string): string => `howl.chatkey.${tableId}.${player.toLowerCase()}`;

function readKey(name: string): KeptKey | null {
  try {
    const raw = sessionStorage.getItem(name);
    if (!raw) return null;
    const k = JSON.parse(raw) as Partial<KeptKey>;
    return typeof k.key === "string" && /^0x[0-9a-fA-F]{64}$/.test(k.key) && typeof k.expiresAt === "number" ? { key: k.key as Hex, expiresAt: k.expiresAt } : null;
  } catch {
    return null;
  }
}

/** The chat key this tab already holds for a player at a table, while it lasts. The night room takes
 *  a signature from it as proof of the seat, so walking asks your wallet for nothing new. */
export function keptChatKey(tableId: number, player: string, nowSecs: number): Hex | null {
  const k = readKey(keyName(tableId, player));
  return k && k.expiresAt > nowSecs ? k.key : null;
}

function writeKey(name: string, k: KeptKey | null): void {
  try {
    if (k) sessionStorage.setItem(name, JSON.stringify(k));
    else sessionStorage.removeItem(name);
  } catch {
    // No storage (a locked-down private window): the key lives in memory, for this page only.
  }
}

/* --- the hook ------------------------------------------------------------------------------ */

/** Signatures over this moment, from the keys this tab can sign with for its seat without asking:
 *  the Howl wallet (when it's the wallet you play with) and the chat key you were given at this table.
 *  The night room (5b.4) and the chat socket (5b.5) take either as proof of the seat. */
export async function seatProofs(tableId: number, nowSecs: number): Promise<{ at: number; sigs: Hex[] }> {
  const at = Math.floor(nowSecs);
  const w = connectedNow();
  const keys = new Set<Hex>();
  if (w?.key) keys.add(w.key);
  const chat = w && keptChatKey(tableId, w.address, at);
  if (chat) keys.add(chat);
  const message = nightProof(tableId, at);
  const sigs = await Promise.all([...keys].map((k) => privateKeyToAccount(k).signMessage({ message })));
  return { at, sigs };
}

/** Which seat this tab hears as (5b.5): null until the relay has answered, then the seat it proved,
 *  or none (a spectator) with the reason. */
export type Hearing = { seat: number | null; why: string | null } | null;

export type ChatLink = "connecting" | "live" | "down";
/** What sending is doing: asking the wallet for the one grant, signing the line, or waiting for the relay. */
export type ChatBusy = "grant" | "signing" | "sending";

export interface ChatLine extends StoredChat {
  /** Null while this browser is still checking the signature. */
  check: ChatCheck | null;
}

const wsUrl = (): string => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;

/**
 * One table's square. `me` is the seat this wallet holds, when it holds one: without it the
 * square is read-only, which is all a spectator is.
 */
export function useChat(o: {
  tableId: number;
  seats: readonly SeatView[];
  skew: number;
  me: { seat: number; w: Connected } | null;
  /** 5b.5 The Moons are up: you hear only who's near you. When this turns false every line is shown. */
  hushed: boolean;
}) {
  const { tableId, seats, skew, me, hushed } = o;
  const [msgs, setMsgs] = useState<StoredChat[]>([]);
  const [checks, setChecks] = useState<ReadonlyMap<number, ChatCheck>>(() => new Map());
  const [link, setLink] = useState<ChatLink>("connecting");
  const [watching, setWatching] = useState(0);
  const [busy, setBusy] = useState<ChatBusy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hearing, setHearing] = useState<Hearing>(null);

  const ws = useRef<WebSocket | null>(null);
  /** Asks the relay which seat this socket hears as, then catches up on what that seat heard. */
  const hearRef = useRef<(full: boolean) => void>(() => {});
  const lastId = useRef(0);
  const waiting = useRef<Waiting | null>(null);
  const checking = useRef(new Set<number>());
  const nonce = useRef(0);
  const lastSent = useRef(0);
  const memKey = useRef<KeptKey | null>(null);
  const meRef = useRef(me);
  meRef.current = me;
  const skewRef = useRef(skew);
  skewRef.current = skew;
  const sendingNow = useRef(false);

  const settle = (e: Error | null): void => {
    const w = waiting.current;
    if (!w) return;
    waiting.current = null;
    window.clearTimeout(w.timer);
    if (e) w.reject(e);
    else w.resolve();
  };

  const merge = useCallback(
    (incoming: readonly StoredChat[]) => {
      const fresh = incoming.filter((m) => m && typeof m.id === "number" && m.tableId === tableId);
      if (!fresh.length) return;
      for (const m of fresh) if (m.id > lastId.current) lastId.current = m.id;
      setMsgs((was) => {
        const byId = new Map(was.map((m) => [m.id, m]));
        for (const m of fresh) byId.set(m.id, m);
        return [...byId.values()].sort((a, b) => a.id - b.id).slice(-KEEP);
      });
    },
    [tableId],
  );

  // The socket: open, watch the table, catch up, and come back by itself after a drop.
  useEffect(() => {
    let stop = false;
    let tries = 0;
    let timer: number | undefined;

    const open = () => {
      if (stop) return;
      setLink("connecting");
      const sock = new WebSocket(wsUrl());
      ws.current = sock;
      const say = (kind: string, data: Record<string, unknown>) => {
        if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ kind, ...data }));
      };

      // 5b.5 Prove the seat this tab hears as (its X login does it by itself; otherwise a signature,
      // made here without asking), and only then catch up, so the catch-up is what that seat heard.
      let catchUp: "after" | "full" | null = null;
      let reprove: number | undefined;
      const hear = async (full: boolean) => {
        window.clearTimeout(reprove);
        catchUp = full || !lastId.current ? "full" : "after";
        const proof = meRef.current ? await seatProofs(tableId, serverNow(skewRef.current)).catch(() => null) : null;
        say("hear", { tableId, ...(proof ?? {}) });
      };
      hearRef.current = (full) => void hear(full);

      sock.onopen = () => {
        tries = 0;
        setLink("live");
        say("watch", { tableId });
        // After a drop, only what was said since the last line this tab has.
        void hear(false);
        say("who", { tableId });
      };

      sock.onmessage = (ev) => {
        let msg: { event?: unknown; data?: unknown };
        try {
          msg = JSON.parse(String(ev.data)) as { event?: unknown; data?: unknown };
        } catch {
          return;
        }
        const data = (msg.data ?? {}) as Record<string, unknown>;
        switch (msg.event) {
          case "chat": {
            const m = data as unknown as StoredChat;
            if (Number(m.tableId) !== tableId) break;
            merge([m]);
            const w = waiting.current;
            if (w?.kind === "chat" && typeof m.signature === "string" && m.signature.toLowerCase() === w.signature.toLowerCase()) settle(null);
            break;
          }
          case "chat_history":
            if (Number(data.tableId) === tableId && Array.isArray(data.messages)) merge(data.messages as StoredChat[]);
            break;
          case "hearing": {
            if (Number(data.tableId) !== tableId) break;
            const seat = typeof data.seat === "number" ? data.seat : null;
            setHearing({ seat, why: typeof data.why === "string" ? data.why : null });
            if (catchUp) say("chat_history", catchUp === "after" ? { tableId, after: lastId.current } : { tableId });
            catchUp = null;
            // a seat that couldn't be proved (the chain didn't answer, say) tries again
            if (seat === null && meRef.current) reprove = window.setTimeout(() => void hear(true), 15_000);
            break;
          }
          case "watching":
            if (Number(data.tableId) === tableId) setWatching(Number(data.watchers) || 0);
            break;
          case "who":
            if (Number(data.tableId) === tableId) setWatching(Number(data.watching) || 0);
            break;
          case "chat_key":
            if (waiting.current?.kind === "chat_key") settle(null);
            // the key proves the seat, so the relay now sends what it hears: catch up on what it missed
            void hear(true);
            break;
          case "chat_refused":
          case "error": {
            const text = typeof data.message === "string" && data.message ? data.message : "The relay refused that.";
            const code = typeof data.code === "string" ? data.code : "";
            if (waiting.current) settle(new Refused(code, text));
            else setError(text);
            break;
          }
        }
      };

      sock.onclose = () => {
        window.clearTimeout(reprove);
        if (ws.current === sock) ws.current = null;
        if (waiting.current) {
          settle(new Error("The connection dropped before the relay answered. If your line doesn't appear once it's back, send it again."));
        }
        if (stop) return;
        setLink("down");
        timer = window.setTimeout(open, Math.min(15_000, 1_000 * 2 ** tries++));
      };
    };

    open();
    return () => {
      stop = true;
      if (timer !== undefined) window.clearTimeout(timer);
      const sock = ws.current;
      ws.current = null;
      if (sock) {
        sock.onclose = null;
        sock.close();
      }
      settle(new Error("Left the table."));
    };
    // `settle` reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableId, merge]);

  // When the last Moon sets every line comes out, whispers too: catch up on the whole Night.
  const wasHushed = useRef(hushed);
  useEffect(() => {
    if (wasHushed.current && !hushed) hearRef.current(true);
    wasHushed.current = hushed;
  }, [hushed]);

  // Who is watching, now and then. The socket's own "watching" reply covers the moment of joining.
  useVisibleInterval(
    () => {
      const sock = ws.current;
      if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ kind: "who", tableId }));
    },
    20_000,
    [tableId],
  );

  // Every line is checked here, once, against the wallet that holds its seat on chain.
  const players = seats.map((s) => s.player ?? "").join(",");
  useEffect(() => {
    const todo = msgs.filter((m) => !checks.has(m.id) && !checking.current.has(m.id));
    if (!todo.length) return;
    for (const m of todo) checking.current.add(m.id);
    void Promise.all(
      todo.map(async (m) => {
        const check = await checkChat(m, seats[m.seat]?.player ?? null, CHAIN_ID, HOWL_ADDRESS).catch((): ChatCheck => "bad");
        return [m.id, check] as const;
      }),
    ).then((done) => {
      for (const [id] of done) checking.current.delete(id);
      setChecks((was) => {
        const next = new Map(was);
        for (const [id, c] of done) next.set(id, c);
        return next;
      });
    });
    // A seat's wallet is fixed for the Night; `players` stands in for `seats`, which is a new
    // array on every poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [msgs, checks, players]);

  /** Sends one message to the relay and waits for its answer. */
  const ask = (kind: Waiting["kind"], data: Record<string, unknown>, signature: Hex): Promise<void> =>
    new Promise((resolve, reject) => {
      const sock = ws.current;
      if (!sock || sock.readyState !== WebSocket.OPEN) {
        reject(new Error("The square isn't connected right now. It reconnects by itself; try again in a moment."));
        return;
      }
      settle(new Error("Superseded."));
      const timer = window.setTimeout(
        () => settle(new Error("The relay didn't answer in time. If your line doesn't appear, send it again.")),
        ANSWER_MS,
      );
      waiting.current = { kind, signature, resolve, reject, timer };
      sock.send(JSON.stringify({ kind, ...data }));
    });

  /** The key that signs this seat's lines: the Howl wallet itself, or a chat key it granted. */
  const signerFor = async (seat: { seat: number; w: Connected }): Promise<{ sign: (msg: Record<string, unknown>) => Promise<Hex>; viaKey: boolean }> => {
    const { w } = seat;
    const wallet = createWalletClient({ account: w.address, chain: sepolia, transport: custom(w.provider) });
    if (isBurner(w)) {
      return {
        viaKey: false,
        sign: (message) => wallet.signTypedData({ domain, types: CHAT_TYPES, primaryType: "Chat", message: message as never }),
      };
    }

    const name = keyName(tableId, w.address);
    const now = serverNow(skew);
    const kept = readKey(name) ?? memKey.current;
    let account: LocalAccount;
    if (kept && kept.expiresAt - KEY_MARGIN_SECS > now) {
      account = privateKeyToAccount(kept.key);
    } else {
      // One signature for the evening: a throwaway key, made here, granted by the seat's wallet.
      setBusy("grant");
      if (!onSepolia(w)) await switchToSepolia();
      const key = generatePrivateKey();
      account = privateKeyToAccount(key);
      const expiresAt = now + CHAT_KEY_TTL_SECS - KEY_MARGIN_SECS;
      const signature = await wallet.signTypedData({
        domain,
        types: CHAT_KEY_TYPES,
        primaryType: "ChatKey",
        message: { table: BigInt(tableId), chatKey: account.address, expiresAt: BigInt(expiresAt) },
      });
      await ask("chat_key", { tableId, player: w.address, chatKey: account.address, expiresAt, signature }, signature);
      const k = { key, expiresAt };
      memKey.current = k;
      writeKey(name, k);
    }
    return {
      viaKey: true,
      sign: (message) => account.signTypedData({ domain, types: CHAT_TYPES, primaryType: "Chat", message: message as never }),
    };
  };

  /** Says one line. Resolves true once the relay has taken it (it is in the list by then). */
  const send = async (raw: string): Promise<boolean> => {
    if (!me || sendingNow.current) return false;
    const body = normalizeBody(raw);
    if (!body) return false;
    const problem = draftProblem(raw);
    if (problem) {
      setError(problem);
      return false;
    }
    const gap = Date.now() - lastSent.current;
    if (gap < CHAT_MIN_GAP_MS) {
      setError(`One line every ${CHAT_MIN_GAP_MS / 1000} seconds. Wait ${((CHAT_MIN_GAP_MS - gap) / 1000).toFixed(1)}s.`);
      return false;
    }
    sendingNow.current = true;
    setError(null);
    let viaKey = false;
    try {
      const signer = await signerFor(me);
      viaKey = signer.viaKey;
      setBusy("signing");
      const sentAt = serverNow(skew);
      nonce.current = Math.max(Date.now(), nonce.current + 1);
      const n = nonce.current;
      const signature = await signer.sign({ table: BigInt(tableId), seat: me.seat, sentAt: BigInt(sentAt), nonce: BigInt(n), body });
      setBusy("sending");
      await ask("chat", { tableId, seat: me.seat, sentAt, nonce: n, body, signature }, signature);
      lastSent.current = Date.now();
      return true;
    } catch (e) {
      if (e instanceof Refused && e.code === "not_seated" && viaKey) {
        // Another tab signed a newer grant for this seat, which retires this one's key.
        memKey.current = null;
        writeKey(keyName(tableId, me.w.address), null);
        setError("This tab's chat key was replaced, probably by another tab at this table. Send again to sign a new one here.");
      } else {
        setError(e instanceof Refused ? e.message : walletMessage(e));
      }
      return false;
    } finally {
      sendingNow.current = false;
      setBusy(null);
    }
  };

  // the same array until a line or a check changes: the 3D square is handed it on every change
  const lines: ChatLine[] = useMemo(() => msgs.map((m) => ({ ...m, check: checks.get(m.id) ?? null })), [msgs, checks]);
  /** True when a browser wallet will be asked for its one grant on the next send. */
  const needsGrant = !!me && !isBurner(me.w) && !((): boolean => {
    const k = readKey(keyName(tableId, me.w.address)) ?? memKey.current;
    return !!k && k.expiresAt - KEY_MARGIN_SECS > serverNow(skew);
  })();

  return { lines, link, watching, busy, error, clearError: () => setError(null), send, needsGrant, hearing, hushed };
}

export type Chat = ReturnType<typeof useChat>;
