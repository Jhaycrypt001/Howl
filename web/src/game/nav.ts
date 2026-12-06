// The game's addresses. Its own file so the header and the game can both read it without
// importing each other.
import { isInviteCode } from "@howl/shared/lobby.ts";

/** The header's tabs. */
export type View = "tables" | "pays" | "leaderboard" | "proof";

export const VIEWS: readonly { id: View; path: string; label: string }[] = [
  { id: "tables", path: "/play", label: "Tables" },
  { id: "pays", path: "/play/how-it-pays", label: "How it pays" },
  { id: "leaderboard", path: "/play/leaderboard", label: "Leaderboard" },
  { id: "proof", path: "/play/proof", label: "Proof" },
];

/** Every place in the game: a tab, one table, or an invite link to a private table. */
export type Route = { view: View } | { view: "table"; id: number } | { view: "join"; code: string };

const trim = (path: string): string => path.replace(/\/+$/, "") || "/";

/** Unknown paths under /play fall back to the tables, the game's front room. */
export const viewOf = (path: string): View =>
  trim(path) === "/proof" ? "proof" : (VIEWS.find((v) => v.path === trim(path))?.id ?? "tables");

export function routeOf(path: string): Route {
  const p = trim(path);
  const table = /^\/play\/table\/([1-9]\d{0,8})$/.exec(p);
  if (table) return { view: "table", id: Number(table[1]) };
  // An invite code is case-blind (it is read aloud and typed), and anything that can't be one
  // falls back to the tables rather than a page that can only say "no such invite".
  const join = /^\/play\/join\/([A-Za-z0-9]+)$/.exec(p);
  if (join && isInviteCode(join[1]!.toLowerCase())) return { view: "join", code: join[1]!.toLowerCase() };
  return { view: viewOf(p) };
}

export const pathOf = (v: View): string => VIEWS.find((x) => x.id === v)?.path ?? "/play";

export function pathOfRoute(r: Route): string {
  if (r.view === "table") return `/play/table/${r.id}`;
  if (r.view === "join") return `/play/join/${r.code}`;
  return pathOf(r.view);
}

/** Which header tab a place belongs to: a table is part of Tables. */
export const tabOf = (r: Route): View => (r.view === "table" || r.view === "join" ? "tables" : r.view);

export const labelOf = (v: View): string => VIEWS.find((x) => x.id === v)?.label ?? "Tables";

export const sameRoute = (a: Route, b: Route): boolean => pathOfRoute(a) === pathOfRoute(b);
