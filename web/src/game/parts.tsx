// Small pieces the header and the views share.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BURNER_INFO } from "../lib/burner.ts";
import { shortAddress } from "../lib/chain.ts";
import { connect, playNow, preferredWallet, useWallet, type Detected } from "../lib/wallet.ts";
import { openWalletDialog } from "./dialog.ts";

/** A button that opens a small panel under itself. Closes on Escape, on a click outside, or when
 *  the panel's own action calls `close`. */
export function Pop({
  label,
  title,
  ariaLabel,
  className = "",
  children,
}: {
  label: ReactNode;
  title?: string;
  /** For a button whose label is only the arrow. */
  ariaLabel?: string;
  className?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className={`g-popwrap ${className}`} ref={root}>
      <button
        ref={button}
        type="button"
        className={`g-chip ${open ? "on" : ""}`}
        aria-expanded={open}
        aria-controls={id}
        aria-label={ariaLabel}
        title={title}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
        <svg className="g-caret" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" /></svg>
      </button>
      {open && (
        <div className="g-pop" id={id}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** "Connect wallet", everywhere it appears. One tap opens the wallet this browser has: its own
 *  pop-up asks the player, and nothing of ours stands in between. The button wears that wallet's
 *  icon so it is clear which one will open. With a second wallet installed, the arrow beside it
 *  lists the others; with none, it becomes the way to get one.
 *
 *  `withBurner` is for the header, which has room for one button only: its arrow also offers the
 *  Howl wallet, and with no extension installed "Play now" takes the button's place. Everywhere
 *  else Play now has a button of its own (WalletChoice). */
export function ConnectWallet({ big = false, withBurner = false }: { big?: boolean; withBurner?: boolean }) {
  const { wallet, detected, settled } = useWallet();
  const look = big ? "btn btn-line" : "g-chip";

  if (wallet.status === "connecting") {
    return <span className={`${look} g-wait`} role="status">Check {wallet.via.name}…</span>;
  }
  const pick = preferredWallet(detected);
  if (!pick) {
    // Wallets get half a second to announce themselves; until then, don't claim there is none.
    if (!settled) return <span className={`${look} g-wait`} aria-busy="true">Connect wallet</span>;
    if (withBurner) {
      return (
        <div className={`g-cw ${big ? "big" : ""}`}>
          <PlayNowButton className={`${look} g-cw-main`} />
          <Pop className="g-cw-more" label={null} ariaLabel="Other ways in" title="Other ways in">
            {(close) => (
              <div className="g-menu">
                <p className="g-menu-title">Other ways in</p>
                <ul className="g-wallets">
                  <li>
                    <button type="button" onClick={() => { close(); openWalletDialog("import"); }}>
                      <span className="g-wicon g-wicon-key" aria-hidden="true" />
                      <span>Use a Howl key</span>
                    </button>
                  </li>
                  <li>
                    <a href="https://metamask.io/download/" target="_blank" rel="noreferrer" onClick={close}>
                      <span className="g-wicon" aria-hidden="true" />
                      <span>Get MetaMask <span aria-hidden="true">↗</span></span>
                    </a>
                  </li>
                </ul>
              </div>
            )}
          </Pop>
        </div>
      );
    }
    return (
      <a className={`${look} g-getwallet`} href="https://metamask.io/download/" target="_blank" rel="noreferrer" title="There's no wallet in this browser yet">
        Get MetaMask <span aria-hidden="true">↗</span>
      </a>
    );
  }
  const others = detected.filter((d) => d !== pick);
  const more = others.length > 0 || withBurner;
  return (
    <div className={`g-cw ${big ? "big" : ""}`}>
      <button type="button" className={`${look} g-cw-main`} onClick={() => void connect(pick)} title={`Opens ${pick.info.name}`}>
        {pick.info.icon && <img src={pick.info.icon} alt="" width={18} height={18} />}
        Connect wallet
      </button>
      {more && (
        <Pop className="g-cw-more" label={null} ariaLabel="Other ways in" title="Other ways in">
          {(close) => (
            <div className="g-menu">
              {others.length > 0 && (
                <>
                  <p className="g-menu-title">Use another wallet</p>
                  <WalletList detected={others} onPicked={close} />
                </>
              )}
              {withBurner && (
                <>
                  <p className="g-menu-title">No extension needed</p>
                  <BurnerList onPicked={close} />
                </>
              )}
            </div>
          )}
        </Pop>
      )}
    </div>
  );
}

/** "Play now": the Howl wallet this browser keeps, or a new one made on the spot. No pop-up. */
export function PlayNowButton({ className }: { className: string }) {
  const { burner } = useWallet();
  return (
    <button
      type="button"
      className={className}
      onClick={playNow}
      title={burner ? `Your Howl wallet, ${burner}, kept in this browser` : "Makes a Howl wallet in this browser: nothing to install, no pop-ups"}
    >
      <img src={BURNER_INFO.icon} alt="" width={18} height={18} />
      Play now
    </button>
  );
}

/** The Howl wallet's two ways in, as menu rows. */
function BurnerList({ onPicked }: { onPicked: () => void }) {
  const { burner } = useWallet();
  return (
    <ul className="g-wallets">
      <li>
        <button type="button" onClick={() => { onPicked(); playNow(); }}>
          <img src={BURNER_INFO.icon} alt="" width={24} height={24} />
          <span className="g-wname">
            Play now
            <small>{burner ? <>Your Howl wallet <span className="num">{shortAddress(burner)}</span></> : "A Howl wallet, made in this browser"}</small>
          </span>
        </button>
      </li>
      <li>
        <button type="button" onClick={() => { onPicked(); openWalletDialog("import"); }}>
          <span className="g-wicon g-wicon-key" aria-hidden="true" />
          <span>Use a Howl key</span>
        </button>
      </li>
    </ul>
  );
}

/** Wallets by their own name and icon. */
export function WalletList({ detected, onPicked }: { detected: Detected[]; onPicked?: () => void }) {
  return (
    <ul className="g-wallets">
      {detected.map((d) => (
        <li key={d.info.uuid}>
          <button
            type="button"
            onClick={() => {
              onPicked?.();
              void connect(d);
            }}
          >
            {d.info.icon ? <img src={d.info.icon} alt="" width={24} height={24} /> : <span className="g-wicon" aria-hidden="true" />}
            <span>{d.info.name}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A mark drawn from the address itself, so two accounts look different at a glance. Not an
 *  avatar: it carries no meaning beyond "this is that address". */
export function AddrMark({ address }: { address: string }) {
  const a = Number.parseInt(address.slice(2, 8), 16) % 360;
  const b = Number.parseInt(address.slice(-6), 16) % 360;
  return <span className="g-addr-mark" aria-hidden="true" style={{ background: `conic-gradient(from ${a}deg, hsl(${a} 70% 60%), hsl(${b} 70% 45%), hsl(${a} 70% 60%))` }} />;
}

export function Avatar({ url, handle }: { url: string | null; handle: string }) {
  if (!url) return <span className="g-avatar g-avatar-none" aria-hidden="true">{handle.slice(0, 1).toUpperCase()}</span>;
  // No referrer: X learns nothing about which page asked for the picture.
  return <img className="g-avatar" src={url} alt="" width={24} height={24} referrerPolicy="no-referrer" />;
}

export function XLogo() {
  return (
    <svg className="g-xlogo" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

/** Copies, then says so for a moment. */
export function useCopy(): [boolean, (text: string) => void] {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = window.setTimeout(() => setDone(false), 1600);
    return () => window.clearTimeout(t);
  }, [done]);
  return [done, (text) => void navigator.clipboard.writeText(text).then(() => setDone(true), () => undefined)];
}
