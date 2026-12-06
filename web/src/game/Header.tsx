// The game's header: where you are, which network, what you hold, who you are.
//
//   HOWL · Tables / How it pays / Leaderboard · ● Sepolia testnet · ••••• cUSDT Reveal · @you · 0x7a3…91c
//
// On a wide screen that is one line. Narrower, the tabs drop to a row of their own; on a phone the
// account, the wallet and the network move into a sheet behind the burger, and the balance stays.
import { useEffect, useRef, useState } from "react";
import { formatCusdt } from "@howl/shared/rules.ts";
import type { useBalance } from "../lib/balance.ts";
import { EXPLORER, shortAddress, type Network } from "../lib/chain.ts";
import type { Session } from "../lib/session.ts";
import { disconnect, isBurner, onSepolia, switchToSepolia, type WalletState } from "../lib/wallet.ts";
import { ART } from "../art.ts";
import { BurnerNote, GasLine, WalletChoice } from "./burner.tsx";
import { openWalletDialog } from "./dialog.ts";
import { VIEWS, type View } from "./nav.ts";
import { AddrMark, Avatar, ConnectWallet, Pop, useCopy, XLogo } from "./parts.tsx";

type Balance = ReturnType<typeof useBalance>;

interface Props {
  view: View;
  go: (v: View) => void;
  onLeave: () => void;
  session: Session;
  signIn: () => void;
  signOut: () => Promise<void>;
  wallet: WalletState;
  net: Network;
  balance: Balance;
  notice: string | null;
}

export function Header(p: Props) {
  const [sheet, setSheet] = useState(false);
  const [stuck, setStuck] = useState(false);
  const sheetEl = useRef<HTMLDivElement | null>(null);

  // A closed sheet is invisible, and must be unreachable too: no tabbing into it, no screen
  // reader wandering through it. React 18 has no `inert` prop, so it's set on the element.
  useEffect(() => {
    if (sheetEl.current) sheetEl.current.inert = !sheet;
  }, [sheet]);

  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // The open sheet owns the screen, like the landing page's menu.
  useEffect(() => {
    if (!sheet) return;
    const root = document.documentElement;
    const prev = root.style.overflow;
    root.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSheet(false); };
    window.addEventListener("keydown", onKey);
    return () => {
      root.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [sheet]);

  const tabs = (where: string) => (
    <nav className={`g-tabs ${where}`} aria-label="Game">
      {VIEWS.map((v) => (
        <a
          key={v.id}
          href={v.path}
          aria-current={p.view === v.id ? "page" : undefined}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            setSheet(false);
            p.go(v.id);
          }}
        >
          {v.label}
        </a>
      ))}
    </nav>
  );

  return (
    <>
      <a className="g-skip" href="#main">Skip to the game</a>
      <header className={`g-head ${stuck ? "stuck" : ""} ${sheet ? "sheet-open" : ""}`}>
        <div className="g-bar">
          <a
            className="brand"
            href="/"
            title="Back to the Howl site"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              p.onLeave();
            }}
          >
            <img src={ART.owl} alt="" className="brand-owl" />
            <span>HOWL</span>
          </a>
          {tabs("g-tabs-inline")}
          <div className="g-end">
            <NetPill net={p.net} />
            <BalanceChip b={p.balance} />
            <span className="g-wide"><XChip session={p.session} signIn={p.signIn} signOut={p.signOut} /></span>
            <span className="g-wide"><WalletChip wallet={p.wallet} session={p.session} signIn={p.signIn} /></span>
            <button
              type="button"
              className="burger g-burger"
              aria-label={sheet ? "Close account menu" : "Open account menu"}
              aria-expanded={sheet}
              aria-controls="g-sheet"
              onClick={() => setSheet((s) => !s)}
            >
              <span /><span />
            </button>
          </div>
        </div>
        {tabs("g-tabs-row")}
        <Notice text={p.notice} />
      </header>

      <div id="g-sheet" ref={sheetEl} className={`g-sheet ${sheet ? "open" : ""}`}>
        <SheetBody {...p} close={() => setSheet(false)} />
      </div>
    </>
  );
}

/* --- the network ------------------------------------------------------------------------ */

function NetPill({ net }: { net: Network }) {
  if (net.status === "live") {
    return (
      <a
        className="g-net live"
        href={`${EXPLORER}/block/${net.block}`}
        target="_blank"
        rel="noreferrer"
        title="Sepolia's latest block, read from public nodes about every 12 seconds"
      >
        <i className="g-dot" aria-hidden="true" />
        <span className="g-net-name">Sepolia<span className="g-net-test"> testnet</span></span>
        {/* Keyed by the block, so each new block replays the little flash. */}
        <span key={String(net.block)} className="num g-block">#{net.block.toLocaleString("en-US")}</span>
      </a>
    );
  }
  return (
    <span className={`g-net ${net.status}`} title={net.status === "down" ? "None of the public Sepolia nodes answered. Retrying." : "Reaching Sepolia…"}>
      <i className="g-dot" aria-hidden="true" />
      <span className="g-net-name">Sepolia<span className="g-net-test"> {net.status === "down" ? "unreachable" : "testnet"}</span></span>
    </span>
  );
}

/* --- the balance ------------------------------------------------------------------------ */

const REVEAL_HELP =
  "Your cUSDT balance is encrypted on chain. Reveal asks Zama's KMS to decrypt it for you alone. " +
  "The first time, your wallet asks you to sign a decrypt permit: free, and it moves nothing.";

function BalanceChip({ b }: { b: Balance }) {
  const v = b.view;
  if (v.kind === "none") return null;
  const unit = <span className="g-unit">cUSDT</span>;
  switch (v.kind) {
    case "reading":
      return <span className="g-bal reading" aria-label="Reading your balance"><span className="num g-mask">•••••</span>{unit}</span>;
    case "updating":
      return (
        <span className="g-bal reading" aria-label="Reading your new balance">
          <span className="num g-mask">•••••</span>{unit}
          <span className="g-reveal" aria-hidden="true">Updating…</span>
        </span>
      );
    case "unreadable":
      return <span className="g-bal" title="Sepolia didn't answer, so the balance couldn't be read. Retrying."><span className="num g-muted">—</span>{unit}</span>;
    case "empty":
      return <span className="g-bal" title="This wallet has never held cUSDT, so its balance is a public zero."><span className="num">0</span>{unit}</span>;
    case "sealed":
      return (
        <span className="g-bal">
          <span className="num g-mask" aria-label="Encrypted">•••••</span>{unit}
          <button type="button" className="g-reveal" onClick={() => void b.reveal()} disabled={v.busy} title={REVEAL_HELP}>
            {v.busy ? "Decrypting…" : "Reveal"}
          </button>
        </span>
      );
    case "open":
      return (
        <span className="g-bal open">
          <span className="num g-amount">{formatCusdt(v.value)}</span>{unit}
          <button type="button" className="g-reveal" onClick={b.hide} disabled={v.busy}>{v.busy ? "Updating…" : "Hide"}</button>
        </span>
      );
  }
}

/* --- who you are ------------------------------------------------------------------------ */

function XChip({ session, signIn, signOut }: { session: Session; signIn: () => void; signOut: () => Promise<void> }) {
  switch (session.status) {
    case "loading":
      return <span className="g-chip g-skel" aria-label="Checking your sign-in" />;
    case "offline":
      return <span className="g-chip g-off" title="Howl's server isn't answering, so sign-in is unavailable until it's back.">Server offline</span>;
    case "out":
      return (
        <button type="button" className="btn btn-line g-signin" onClick={signIn}>
          <XLogo /> Sign in
        </button>
      );
    case "in": {
      const a = session.account;
      return (
        <Pop label={<><Avatar url={a.avatarUrl} handle={a.handle} /><span className="g-handle">@{a.handle}</span></>} title="Your X account">
          {(close) => (
            <div className="g-menu">
              <p className="g-menu-who">
                <span>{a.name}</span>
                <span className="g-muted">@{a.handle}</span>
              </p>
              <p className="g-menu-note">One seat per X account, per table. The contract enforces it.</p>
              <button type="button" onClick={() => { close(); void signOut(); }}>Sign out</button>
            </div>
          )}
        </Pop>
      );
    }
  }
}

/* --- the wallet ------------------------------------------------------------------------- */

function WalletChip({ wallet, session, signIn }: { wallet: WalletState; session: Session; signIn: () => void }) {
  if (wallet.status !== "connected") return <ConnectWallet withBurner />;
  const wrong = !onSepolia(wallet);
  return (
    <Pop
      label={
        <>
          <AddrMark address={wallet.address} />
          <span className="num">{shortAddress(wallet.address)}</span>
          {wrong && <span className="g-flag">Wrong network</span>}
        </>
      }
      title={`${wallet.via.name}: ${wallet.address}`}
    >
      {(close) => <WalletMenu wallet={wallet} wrong={wrong} close={close} session={session} signIn={signIn} />}
    </Pop>
  );
}

function WalletMenu({
  wallet,
  wrong,
  close,
  session,
  signIn,
}: {
  wallet: Extract<WalletState, { status: "connected" }>;
  wrong: boolean;
  close: () => void;
  session: Session;
  signIn: () => void;
}) {
  const [copied, copy] = useCopy();
  const [err, setErr] = useState<string | null>(null);
  const burner = isBurner(wallet);
  return (
    <div className="g-menu">
      <p className="g-menu-title">{wallet.via.name}</p>
      <p className="num g-fulladdr">{wallet.address}</p>
      {burner && <p className="g-menu-note">Kept in this browser. Back up its key to keep it, or to play from another browser.</p>}
      {!wrong && <GasLine address={wallet.address} session={session} signIn={signIn} />}
      {wrong && (
        <>
          <button type="button" className="g-primary" onClick={() => switchToSepolia().then(close, (e: Error) => setErr(e.message))}>
            Switch to Sepolia
          </button>
          {err && <p className="g-menu-err">{err}</p>}
        </>
      )}
      {burner && <button type="button" onClick={() => { close(); openWalletDialog("backup"); }}>Back up key</button>}
      <button type="button" onClick={() => copy(wallet.address)}>{copied ? "Copied" : "Copy address"}</button>
      <a href={`${EXPLORER}/address/${wallet.address}`} target="_blank" rel="noreferrer" onClick={close}>View on Etherscan</a>
      <button
        type="button"
        title={burner ? "The Howl wallet stays in this browser: Play now brings it back" : undefined}
        onClick={() => { close(); void disconnect(); }}
      >
        Disconnect
      </button>
    </div>
  );
}

/* --- the phone sheet -------------------------------------------------------------------- */

function SheetBody(p: Props & { close: () => void }) {
  const [copied, copy] = useCopy();
  const w = p.wallet;
  return (
    <div className="g-sheet-in">
      <section>
        <h2 className="g-sheet-h">X account</h2>
        {p.session.status === "in" ? (
          <div className="g-sheet-row">
            <Avatar url={p.session.account.avatarUrl} handle={p.session.account.handle} />
            <span>@{p.session.account.handle}</span>
            <button type="button" className="btn btn-ghost" onClick={() => { p.close(); void p.signOut(); }}>Sign out</button>
          </div>
        ) : p.session.status === "out" ? (
          <button type="button" className="btn btn-line" onClick={p.signIn}><XLogo /> Sign in with X</button>
        ) : (
          <p className="g-muted">{p.session.status === "offline" ? "Howl's server isn't answering." : "Checking…"}</p>
        )}
      </section>

      <section>
        <h2 className="g-sheet-h">Wallet</h2>
        {w.status === "connected" ? (
          <>
            <div className="g-sheet-row">
              <AddrMark address={w.address} />
              <span className="num">{shortAddress(w.address)}</span>
              <span className="g-muted">{w.via.name}</span>
            </div>
            {isBurner(w) && <BurnerNote />}
            {onSepolia(w) && <GasLine address={w.address} session={p.session} signIn={p.signIn} />}
            <div className="g-sheet-actions">
              {!onSepolia(w) && <button type="button" className="btn btn-play" onClick={() => void switchToSepolia().catch(() => undefined)}>Switch to Sepolia</button>}
              {isBurner(w) && <button type="button" className="btn btn-ghost" onClick={() => openWalletDialog("backup")}>Back up key</button>}
              <button type="button" className="btn btn-ghost" onClick={() => copy(w.address)}>{copied ? "Copied" : "Copy address"}</button>
              <a className="btn btn-ghost" href={`${EXPLORER}/address/${w.address}`} target="_blank" rel="noreferrer">Etherscan</a>
              <button type="button" className="btn btn-ghost" onClick={() => { p.close(); void disconnect(); }}>Disconnect</button>
            </div>
          </>
        ) : (
          <WalletChoice />
        )}
      </section>

      <section>
        <h2 className="g-sheet-h">Network</h2>
        <NetPill net={p.net} />
      </section>
    </div>
  );
}

/* --- one line of news under the header -------------------------------------------------- */

function Notice({ text }: { text: string | null }) {
  const [gone, setGone] = useState<string | null>(null);
  if (!text || text === gone) return null;
  return (
    <div className="g-notice" role="status">
      <span>{text}</span>
      <button type="button" aria-label="Dismiss" onClick={() => setGone(text)}>×</button>
    </div>
  );
}
