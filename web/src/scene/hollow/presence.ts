// 5.5 The others in the Hollow, live. Your figure goes out five times a second; the figures near you
// come back five times a second and are drawn a moment behind, gliding between what the server said.
//
// The server (server/src/hollow) decides who you see: the nearest 40 within 30 m, in a Hollow of at
// most 60. It names them from their own X login, or "Guest"; nothing here can name anyone.
//
// The socket is open only while the Hollow is on screen and the tab is in front. A game moving to the
// Village Square, the tab left in the background, or the page left for another, takes your figure
// out, so nobody walks into a figure that isn't there. A tab that sleeps without saying so (a phone
// in a pocket) goes quiet, and the server takes it out after 10 s of silence.
import { useFrame } from "@react-three/fiber";
import { useEffect, useState } from "react";
import { SEATS } from "@howl/shared/rules.ts";
import { clock, patchStage, placeOf, setMask, stage, useStage, type CrowdLook } from "../stage.ts";
import { peers } from "./crowd.ts";
import { listenEmote, makeRoom, me } from "./walk.ts";

/** How often your figure is sent. The server keeps one every 120 ms at most. */
const SEND_MS = 200;
/** Standing still, it's sent again this often anyway: the server takes 10 s of silence to mean the
 *  tab was put away, and one position it dropped as too soon is never left standing for long. */
const KEEP_MS = 2_000;
/** Others are drawn this far behind the server's clock, so there's nearly always a next position to
 *  glide toward even when a tick comes a little late. */
const BEHIND_MS = 300;
/** A tab in the background this long leaves the Hollow; a glance at another tab doesn't. */
const HIDDEN_GRACE_MS = 10_000;
/** A new mask is saved to your account once you've stopped clicking through them. */
const MASK_SAVE_MS = 1_100;
const WAVE_SECS = 1.8;

interface Snap {
  t: number;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  sit: number;
}

const wsUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
const r2 = (v: number): number => Math.round(v * 100) / 100;
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** What each figure was last heard doing, oldest first. */
const tracks = new Map<number, Snap[]>();
/** This browser's clock minus the server's, the least seen: the fastest a tick has ever arrived. */
let offset = Infinity;
/** Whether the figures still need placing: the first frame after joining snaps, rather than glides. */
let fresh = true;

function forget(): void {
  peers.clear();
  tracks.clear();
  offset = Infinity;
  fresh = true;
}

/** One tick from the server: where everyone near you is now. */
function heard(data: Record<string, unknown>, firstTick: boolean): void {
  const at = num(data.at);
  if (at === null || !Array.isArray(data.p)) return;
  const now = performance.now();
  // creeping up a little each tick lets one freak early tick age out, instead of pinning the clock
  offset = Math.min(offset + 0.5, now - at);

  if (Array.isArray(data.meet)) {
    for (const m of data.meet as unknown[]) {
      if (!Array.isArray(m)) continue;
      const id = num(m[0]);
      if (id === null) continue;
      const name = typeof m[1] === "string" ? m[1].slice(0, 40) : "Guest";
      const p = peers.get(id);
      if (p) p.name = name;
      else peers.set(id, { id, name, mask: 0, x: 0, z: 0, yaw: 0, speed: 0, sit: 0, seat: null, emote: 0, emoteAt: -1e9 });
    }
  }

  const present = new Set<number>();
  for (const row of data.p as unknown[]) {
    if (!Array.isArray(row)) continue;
    const [id, x, z, yaw, speed, sit] = row.slice(0, 6).map(num);
    if (id == null || x == null || z == null || yaw == null || speed == null || sit == null) continue;
    present.add(id);
    let p = peers.get(id);
    if (!p) {
      // a figure without a name yet (its "meet" went missing): it walks, nameless, until it's named
      p = { id, name: "Guest", mask: 0, x, z, yaw, speed: 0, sit, seat: null, emote: 0, emoteAt: -1e9 };
      peers.set(id, p);
    }
    const mask = num(row[6]);
    if (mask !== null && Number.isInteger(mask) && mask >= 0 && mask < SEATS) p.mask = mask;
    const st = num(row[7]);
    const si = num(row[8]);
    p.seat = st !== null && si !== null ? { table: st, i: si } : null;
    let list = tracks.get(id);
    if (!list) {
      list = [];
      tracks.set(id, list);
      // new to you: drawn where it is at once, not sliding in from the Owl's tree
      p.x = x;
      p.z = z;
      p.yaw = yaw;
      p.sit = sit;
    }
    list.push({ t: at, x, z, yaw, speed, sit });
    if (list.length > 16) list.splice(0, list.length - 16);
  }
  for (const id of peers.keys()) {
    if (!present.has(id)) {
      peers.delete(id);
      tracks.delete(id);
    }
  }

  // arriving onto a spot someone's standing on: step aside, once
  if (firstTick) makeRoom((x, z) => [...peers.values()].some((p) => Math.hypot(p.x - x, p.z - z) < 1.2));
}

/** Where a figure was at server time `t`, between the two positions heard either side of it. */
function sampleAt(list: readonly Snap[], t: number, out: Snap): void {
  const first = list[0] as Snap;
  const last = list[list.length - 1] as Snap;
  if (t <= first.t) return void Object.assign(out, first);
  // past the last word from the server: stand where they were last heard, rather than guess on
  if (t >= last.t) return void Object.assign(out, last);
  let i = list.length - 1;
  while (i > 0 && (list[i - 1] as Snap).t > t) i--;
  const a = list[i - 1] as Snap;
  const b = list[i] as Snap;
  const k = (t - a.t) / Math.max(1, b.t - a.t);
  out.x = a.x + (b.x - a.x) * k;
  out.z = a.z + (b.z - a.z) * k;
  out.yaw = a.yaw + wrap(b.yaw - a.yaw) * k;
  out.speed = a.speed + (b.speed - a.speed) * k;
  out.sit = a.sit + (b.sit - a.sit) * k;
}

const want: Snap = { t: 0, x: 0, z: 0, yaw: 0, speed: 0, sit: 0 };

/** Every frame: each figure glides to where it was BEHIND_MS ago on the server's clock. */
function glide(dt: number): void {
  if (!Number.isFinite(offset)) return;
  const t = performance.now() - offset - BEHIND_MS;
  const k = fresh ? 1 : 1 - Math.exp(-dt * 18);
  fresh = false;
  const now = clock();
  for (const p of peers.values()) {
    const list = tracks.get(p.id);
    if (!list?.length) continue;
    sampleAt(list, t, want);
    // what's long past is no use: keep one sample before now for the next glide
    let drop = 0;
    while (drop < list.length - 2 && (list[drop + 1] as Snap).t <= t) drop++;
    if (drop) list.splice(0, drop);
    p.x += (want.x - p.x) * k;
    p.z += (want.z - p.z) * k;
    p.yaw = wrap(p.yaw + wrap(want.yaw - p.yaw) * k);
    p.speed = want.speed;
    p.sit += (want.sit - p.sit) * k;
    if (p.emote && now - p.emoteAt > WAVE_SECS) p.emote = 0;
  }
}

function crowd(patch: Partial<CrowdLook>): void {
  const was = stage.crowd ?? { link: "joining", hollow: 0, here: 0, kept: null };
  const next: CrowdLook = { ...was, ...patch };
  if (was.link === next.link && was.hollow === next.hollow && was.here === next.here && was.kept === next.kept && stage.crowd) return;
  patchStage({ crowd: next });
}

/** Whether this browser holds a mask you chose, rather than the first one by default. */
function chosenMask(): boolean {
  try {
    return localStorage.getItem("howl.mask") !== null;
  } catch {
    return false;
  }
}

/** The socket, from opening to closing: joins, keeps sending you, keeps hearing them. */
function connect(): () => void {
  let stop = false;
  let tries = 0;
  let retry: number | undefined;
  let sock: WebSocket | null = null;
  let joined = false;
  let firstTick = false;
  let sent = "";
  let sentAt = 0;
  let mask = stage.mask;
  let maskAt = 0;
  /** Put away whole with the page (the back/forward cache): out of the Hollow until it's shown again. */
  let parked = false;

  const say = (kind: string, data: Record<string, unknown> = {}) => {
    if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ kind, ...data }));
  };
  const join = () => say("hollow_join", { x: r2(me.x), z: r2(me.z), yaw: r2(me.yaw), mask: stage.mask });

  /** Out of the Hollow and the socket shut, on purpose: no "can't reach" line, no retry. */
  const shut = () => {
    if (retry !== undefined) window.clearTimeout(retry);
    retry = undefined;
    const ws = sock;
    sock = null;
    joined = false;
    if (ws) {
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ kind: "hollow_leave" }));
      ws.close();
    }
    forget();
  };

  const open = () => {
    if (stop || parked) return;
    const ws = new WebSocket(wsUrl());
    sock = ws;
    ws.onopen = () => {
      tries = 0;
      join();
    };
    ws.onmessage = (ev) => {
      if (sock !== ws) return;
      let msg: { event?: unknown; data?: unknown };
      try {
        msg = JSON.parse(String(ev.data)) as typeof msg;
      } catch {
        return;
      }
      const data = (msg.data ?? {}) as Record<string, unknown>;
      switch (msg.event) {
        case "hollow_welcome": {
          joined = true;
          firstTick = true;
          sent = "";
          forget();
          const saved = data.saved === true;
          const m = num(data.mask);
          // your account's mask is your look wherever you log in
          if (saved && m !== null && m !== stage.mask) setMask(m);
          mask = stage.mask;
          crowd({ link: "live", hollow: num(data.hollow) ?? 1, here: num(data.here) ?? 1, kept: saved ? "account" : null });
          // a mask picked here before you logged in goes onto the account now
          if (!saved && chosenMask()) say("hollow_mask", { mask: stage.mask });
          break;
        }
        case "hollow_tick":
          if (!joined) break;
          heard(data, firstTick);
          firstTick = false;
          crowd({ here: num(data.here) ?? stage.crowd?.here ?? 1 });
          break;
        case "hollow_emote": {
          const p = peers.get(num(data.id) ?? -1);
          if (p && (data.e === 1 || data.e === 2)) {
            p.emote = data.e;
            p.emoteAt = clock();
          }
          break;
        }
        case "hollow_mask":
          if (data.saved === true) crowd({ kept: "account" });
          else if (data.reason === "not_logged_in") crowd({ kept: "browser" });
          break;
        case "hollow_left":
          // the server stopped hearing from this tab while it slept: back in, as a newcomer
          joined = false;
          forget();
          join();
          break;
      }
    };
    ws.onclose = () => {
      if (sock === ws) sock = null;
      joined = false;
      forget();
      if (stop) return;
      crowd({ link: "lost" });
      retry = window.setTimeout(open, Math.min(15_000, 1_000 * 2 ** tries++));
    };
  };

  // you, five times a second, when you've changed
  const send = window.setInterval(() => {
    if (!joined) return;
    const p = [r2(me.x), r2(me.z), r2(me.yaw), r2(me.speed), r2(me.sit), stage.mask, me.seat ? me.seat.table : null, me.seat ? me.seat.i : null];
    const key = p.join();
    const now = performance.now();
    if (key !== sent || now - sentAt >= KEEP_MS) {
      sent = key;
      sentAt = now;
      say("hollow_pos", { p });
    }
    // a new mask is kept once you've settled on one
    if (stage.mask !== mask) {
      if (!maskAt) maskAt = now;
      else if (now - maskAt >= MASK_SAVE_MS) {
        mask = stage.mask;
        maskAt = 0;
        say("hollow_mask", { mask });
      }
    } else maskAt = 0;
  }, SEND_MS);

  // Leaving the page. A closed tab shuts its socket anyway, but a page kept whole for the back button
  // (the back/forward cache) can keep it open, its figure standing in the Hollow until it comes back.
  const hide = () => {
    parked = true;
    shut();
  };
  const show = (e: PageTransitionEvent) => {
    if (!e.persisted || !parked || stop) return;
    parked = false;
    tries = 0;
    crowd({ link: "joining", hollow: 0, here: 0, kept: null });
    open();
  };
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);

  listenEmote((e) => say("hollow_emote", { e }));
  crowd({ link: "joining", hollow: 0, here: 0, kept: null });
  open();

  return () => {
    stop = true;
    window.clearInterval(send);
    window.removeEventListener("pagehide", hide);
    window.removeEventListener("pageshow", show);
    listenEmote(null);
    shut();
    patchStage({ crowd: null });
  };
}

/** Whether the tab is in front, give or take a glance at another one. */
function useInFront(): boolean {
  const [front, setFront] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    let away: number | undefined;
    const on = () => {
      if (document.visibilityState === "visible") {
        if (away !== undefined) window.clearTimeout(away);
        away = undefined;
        setFront(true);
      } else if (away === undefined) {
        away = window.setTimeout(() => setFront(false), HIDDEN_GRACE_MS);
      }
    };
    document.addEventListener("visibilitychange", on);
    return () => {
      document.removeEventListener("visibilitychange", on);
      if (away !== undefined) window.clearTimeout(away);
    };
  }, []);
  return front;
}

/** In the Hollow's scene: the feed while you're in the Hollow, and the glide every frame. */
export function Presence() {
  const s = useStage();
  const front = useInFront();
  // the table's mode, not `stage.place`: that one trails the veil and doesn't tell React it moved
  const on = placeOf(s.mode) === "hollow" && front;
  useEffect(() => (on ? connect() : undefined), [on]);
  // after you've moved (PlayerRig, -10) and before the figures draw
  useFrame((_, dt) => {
    if (stage.place !== "hollow") return;
    glide(Math.min(dt, 0.1));
  }, -9);
  return null;
}

if (import.meta.env.MODE === "development") {
  Object.assign(window, { __crowd: { peers, tracks, offset: () => offset } });
}
