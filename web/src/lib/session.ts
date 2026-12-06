// Who is signed in, from the server's own cookie. The browser never sees an X token: it only ever
// asks /auth/me, and the answer is whatever the HttpOnly session cookie says.
import { useCallback, useEffect, useState } from "react";
import { api, isUnreachable } from "./api.ts";

export interface Account {
  xId: string;
  xIdHash: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
}

type Me = { loggedIn: false } | { loggedIn: true; account: Account };

export type Session =
  | { status: "loading" }
  | { status: "out" }
  | { status: "in"; account: Account }
  /** The server could not be reached, so nobody can say whether you are signed in. */
  | { status: "offline" };

/** Where a finished X login sends the player: straight back into the game, past the entry. */
export const AFTER_LOGIN = "/play";

export function useSession() {
  const [session, setSession] = useState<Session>({ status: "loading" });

  const load = useCallback(async () => {
    try {
      const me = await api<Me>("/auth/me");
      setSession(me.loggedIn ? { status: "in", account: me.account } : { status: "out" });
    } catch (e) {
      setSession(isUnreachable(e) ? { status: "offline" } : { status: "out" });
    }
  }, []);

  useEffect(() => {
    void load();
    // A login or a logout in another tab shows up the moment this one is looked at again.
    const onShow = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [load]);

  /** A full navigation, not a fetch: X's consent screen has to be a real page. Comes back to the
   *  game page the player was on, so a friend who opened an invite link lands on that table. */
  const signIn = useCallback(() => {
    const here = location.pathname.startsWith("/play/") ? location.pathname : AFTER_LOGIN;
    location.assign(`/auth/x/login?to=${encodeURIComponent(here)}`);
  }, []);

  const signOut = useCallback(async () => {
    await api("/auth/logout", { method: "POST" });
    setSession({ status: "out" });
  }, []);

  return { session, signIn, signOut, reload: load };
}
