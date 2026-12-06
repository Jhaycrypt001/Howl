// The game, at /play. Step 3.2 is its header and the three places the header leads to; 3.3 adds
// the Howl wallet (Play now) and its dialog; 3.5 the lobby: open tables, one table's seats, and
// invite links to private ones (/play/table/7, /play/join/<code>).
//
// Everything on this screen is real: who you are comes from the server's session cookie, your
// address from your own wallet, the block number and the tables straight from Sepolia, your
// balance from the cUSDT contract (decrypted for you alone). Where something isn't built yet the
// screen says so instead of showing a stand-in.
import { useCallback, useEffect, useState } from "react";
import { useBalance } from "../lib/balance.ts";
import { useNetwork } from "../lib/chain.ts";
import { useSession } from "../lib/session.ts";
import { discoverWallets, useWallet } from "../lib/wallet.ts";
import { StageHost } from "../scene/hole.tsx";
import { BurnerDialog } from "./burner.tsx";
import { Header } from "./Header.tsx";
import { CreateDialog, Lobby, TableScreen } from "./lobby.tsx";
import { labelOf, pathOfRoute, routeOf, sameRoute, tabOf, type Route, type View } from "./nav.ts";
import { JudgeCard } from "./judge.tsx";
import { Proof } from "./proof.tsx";
import { Leaderboard } from "./leaderboard.tsx";
import { Pays } from "./views.tsx";
import "./game.css";
import "./lobby.css";
import "./role.css";
import "./room.css";
import "./reveal.css";

export default function Game({ onLeave }: { onLeave: () => void }) {
  const [route, setRoute] = useState<Route>(() => routeOf(location.pathname));
  const { session, signIn, signOut } = useSession();
  const { wallet } = useWallet();
  const net = useNetwork();
  const balance = useBalance(wallet);

  useEffect(() => discoverWallets(), []);

  // /play/whatever shows the tables, so the address bar should say so: no URL that only looks real.
  useEffect(() => {
    const path = pathOfRoute(routeOf(location.pathname));
    if (location.pathname !== path) history.replaceState(null, "", path + location.search + location.hash);
  }, []);

  // Each place has its own address, so Back and a reload both land where the player was.
  useEffect(() => {
    const onPop = () => setRoute(routeOf(location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const goTo = useCallback((r: Route, how: "push" | "replace" = "push") => {
    const path = pathOfRoute(r);
    if (location.pathname !== path) {
      if (how === "push") history.pushState(null, "", path);
      else history.replaceState(null, "", path);
    }
    setRoute((was) => (sameRoute(was, r) ? was : r));
    if (how === "push") window.scrollTo({ top: 0 });
  }, []);
  const go = useCallback((v: View) => goTo({ view: v }), [goTo]);

  useEffect(() => {
    document.title = `${route.view === "table" ? `Table #${route.id}` : route.view === "join" ? "Invite" : labelOf(route.view)} · Howl`;
    return () => { document.title = "Howl"; };
  }, [route]);

  const notice = (wallet.status === "idle" && wallet.error) || balance.error || null;

  return (
    <div className="game">
      <Header
        view={tabOf(route)}
        go={go}
        onLeave={onLeave}
        session={session}
        signIn={signIn}
        signOut={signOut}
        wallet={wallet}
        net={net}
        balance={balance}
        notice={notice}
      />
      <main className="g-main" id="main">
        {route.view === "tables" && <Lobby session={session} signIn={signIn} wallet={wallet} balance={balance} goTo={goTo} />}
        {route.view === "table" && (
          <TableScreen key={`t${route.id}`} id={route.id} code={null} session={session} signIn={signIn} wallet={wallet} balance={balance} goTo={goTo} />
        )}
        {route.view === "join" && (
          <TableScreen key={`j${route.code}`} id={null} code={route.code} session={session} signIn={signIn} wallet={wallet} balance={balance} goTo={goTo} />
        )}
        {route.view === "pays" && <Pays />}
        {route.view === "leaderboard" && <Leaderboard session={session} signIn={signIn} />}
        {route.view === "proof" && <Proof />}
      </main>
      <StageHost />
      <BurnerDialog />
      <CreateDialog session={session} signIn={signIn} goTo={goTo} />
      <JudgeCard session={session} signIn={signIn} wallet={wallet} balance={balance} goTo={goTo} />
    </div>
  );
}
