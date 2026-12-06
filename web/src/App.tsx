import { lazy, Suspense, useEffect, useState } from "react";
import { Entry } from "./Entry.tsx";
import { Landing } from "./Landing.tsx";

/* Two experiences, one app.
 *
 *   entry   -- the owl glows, the keyhole opens, the site is underneath
 *   site    -- the cinematic landing page
 *   game    -- the game, at /play
 *
 * The entry is not a page: it has no URL of its own, it must not be linkable, and pressing Back
 * from the site should leave for wherever the player came from rather than replay the front door.
 * The game is the opposite. It has a real address, so a reload mid-game stays in the game, a
 * finished X login can land straight back in it, and Back from the game returns to the site.
 */
type Screen = "entry" | "site" | "game";

const inGame = (): boolean =>
  location.pathname === "/play" || location.pathname.startsWith("/play/") || location.pathname.replace(/\/+$/, "") === "/proof";

/** The entry plays on every load of the site. `?entry=skip` goes straight to the site: useful
 *  when working on a section far down the page, where the front door on every reload is a tax. */
const firstScreen = (): Screen =>
  inGame() ? "game" : new URLSearchParams(location.search).get("entry") === "skip" ? "site" : "entry";

// The game is its own chunk: a visitor reading the landing page never downloads it. It is fetched
// while the site sits idle, so "Play game" opens without a wait.
const loadGame = () => import("./game/Game.tsx");
const Game = lazy(loadGame);

export function App() {
  const [screen, setScreen] = useState<Screen>(firstScreen);

  useEffect(() => {
    const onPop = () => setScreen((s) => (inGame() ? "game" : s === "entry" ? "entry" : "site"));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (screen !== "site") return;
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 1500));
    idle(() => void loadGame());
  }, [screen]);

  const play = () => {
    if (!inGame()) history.pushState(null, "", "/play");
    setScreen("game");
    window.scrollTo({ top: 0 });
  };

  const leave = () => {
    history.pushState(null, "", "/");
    setScreen("site");
    window.scrollTo({ top: 0 });
  };

  if (screen === "game") {
    return (
      <Suspense fallback={<div className="g-loading" aria-label="Opening the game" />}>
        <Game onLeave={leave} />
      </Suspense>
    );
  }

  return (
    <>
      {screen === "entry" && <Entry onDone={() => setScreen("site")} />}
      {screen !== "entry" && <Landing onPlay={play} />}
    </>
  );
}
