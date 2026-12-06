// The Howl wallet on screen: the Play now choice, the backup and import dialog, and the gas line.
//
// The key itself only ever appears in one place: the backup dialog, after the player presses
// "Show key". It is read from this browser's storage at that moment and dropped from the screen
// again on "Hide" or when the dialog closes.
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { isUnreachable } from "../lib/api.ts";
import { addressOfKey, parseKey } from "../lib/burner.ts";
import { EXPLORER, shortAddress } from "../lib/chain.ts";
import { claimGas, DEFAULT_DRIP_WEI, faucetStatus, formatEth, useGas, type FaucetStatus, type GasStep } from "../lib/gas.ts";
import type { Session } from "../lib/session.ts";
import { burnerKey, importBurner, removeBurner, useWallet } from "../lib/wallet.ts";
import { closeWalletDialog, openWalletDialog, useWalletDialog } from "./dialog.ts";
import { AddrMark, ConnectWallet, PlayNowButton, useCopy } from "./parts.tsx";

/* --- choosing a wallet ------------------------------------------------------------------- */

/** Where a player picks how to play: the Howl wallet, or a wallet of their own. */
export function WalletChoice() {
  const { burner } = useWallet();
  return (
    <div className="g-choice">
      <div className="g-pick">
        <PlayNowButton className="btn btn-play" />
        <ConnectWallet big />
      </div>
      <p className="g-fine">
        {burner ? (
          <>Play now picks up your Howl wallet, <span className="num">{shortAddress(burner)}</span>, kept in this browser.</>
        ) : (
          <>Play now makes a Howl wallet in this browser: nothing to install, no pop-ups.</>
        )}{" "}
        Have a Howl key?{" "}
        <button type="button" className="g-textbtn" onClick={() => openWalletDialog("import")}>Use it</button>
      </p>
    </div>
  );
}

/** Under a connected Howl wallet: where it lives, and the way to keep it. */
export function BurnerNote() {
  return (
    <p className="g-fine">
      Kept in this browser. Clearing its data deletes the wallet, so{" "}
      <button type="button" className="g-textbtn" onClick={() => openWalletDialog("backup")}>back up the key</button>.
    </p>
  );
}

/* --- the dialog -------------------------------------------------------------------------- */

/** One dialog for the whole game, opened with openWalletDialog(). Rendered once, by Game. */
export function BurnerDialog() {
  const which = useWalletDialog();
  const ref = useRef<HTMLDialogElement | null>(null);
  const downOnBackdrop = useRef(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (which) {
      if (!d.open) d.showModal();
      // A field marked for it gets the focus. React's autoFocus fires before the dialog is open,
      // and the dialog then hands focus to its first button instead.
      d.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    } else if (d.open) d.close();
  }, [which]);

  // Escape closes a modal dialog by itself; the store has to hear about it.
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onClose = () => closeWalletDialog();
    d.addEventListener("close", onClose);
    return () => d.removeEventListener("close", onClose);
  }, []);

  return (
    <dialog
      ref={ref}
      className="g-dialog"
      aria-labelledby="g-dialog-h"
      // A click on the dimmed page closes it. Only a press that started there too: selecting the
      // key and letting go outside the box must not.
      onPointerDown={(e) => { downOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (downOnBackdrop.current && e.target === e.currentTarget) closeWalletDialog(); }}
    >
      {which === "backup" && <Backup />}
      {which === "import" && <Import />}
    </dialog>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="g-dialog-in">
      <header className="g-dialog-head">
        <h2 id="g-dialog-h">{title}</h2>
        <button type="button" className="g-dialog-x" aria-label="Close" onClick={closeWalletDialog}>
          <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" /></svg>
        </button>
      </header>
      {children}
    </div>
  );
}

function Backup() {
  const { burner } = useWallet();
  const { wei } = useGas(burner);
  const [key, setKey] = useState<Hex | null>(null);
  const [copied, copy] = useCopy();
  const [removing, setRemoving] = useState(false);

  if (!burner) {
    return (
      <Panel title="No Howl wallet here">
        <p>This browser doesn't keep a Howl wallet. Play now makes one, or you can bring one you backed up somewhere else.</p>
        <div className="g-dialog-row">
          <button type="button" className="btn btn-line" onClick={() => openWalletDialog("import")}>Use a Howl key</button>
          <button type="button" className="btn btn-ghost" onClick={closeWalletDialog}>Close</button>
        </div>
      </Panel>
    );
  }

  return (
    <Panel title="Your Howl wallet">
      <p className="g-dialog-addr"><AddrMark address={burner} /><span className="num">{burner}</span></p>
      <p>
        It lives in this browser, and its key is the wallet itself. Keep a copy, and you can play from another browser
        with <em>Use a Howl key</em>.
      </p>
      <p className="g-dialog-warn">
        Anyone with this key can spend what the wallet holds, so keep it to yourself. It's for Sepolia test money only:
        never send it anything real.
      </p>

      <div className="g-key" aria-live="polite">
        {key ? <code className="num">{key}</code> : <span className="g-key-mask" aria-label="Key hidden">0x •••• •••• •••• •••• •••• •••• •••• ••••</span>}
      </div>
      <div className="g-dialog-row">
        {key ? (
          <>
            <button type="button" className="btn btn-line" onClick={() => copy(key)}>{copied ? "Copied" : "Copy key"}</button>
            <button type="button" className="btn btn-ghost" onClick={() => setKey(null)}>Hide</button>
          </>
        ) : (
          <button type="button" className="btn btn-line" onClick={() => setKey(burnerKey())}>Show key</button>
        )}
      </div>

      <div className="g-dialog-foot">
        {removing ? (
          <div className="g-dialog-confirm">
            <p className="g-dialog-warn">
              Without a copy of the key, this wallet and everything in it are gone for good
              {wei !== null && wei > 0n ? <>, including its <span className="num">{formatEth(wei)}</span> ETH</> : null}.
            </p>
            <div className="g-dialog-row">
              <button type="button" className="btn btn-ghost" onClick={() => void removeBurner().then(closeWalletDialog)}>Yes, remove it</button>
              <button type="button" className="btn btn-line" onClick={() => setRemoving(false)}>Keep it</button>
            </div>
          </div>
        ) : (
          <>
            <button type="button" className="g-textbtn g-quiet" onClick={() => setRemoving(true)}>Remove it from this browser…</button>
            <button type="button" className="btn btn-play" onClick={closeWalletDialog}>Done</button>
          </>
        )}
      </div>
    </Panel>
  );
}

const BAD_KEY = "That isn't a Howl key. A key is 64 characters, 0–9 and a–f, with or without 0x in front.";

function Import() {
  const { burner } = useWallet();
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  /** The Howl wallet this key would replace, once the player has been told so. */
  const [replacing, setReplacing] = useState<Address | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const key = parseKey(text);
    if (!key) return setErr(BAD_KEY);
    if (burner && burner !== addressOfKey(key) && replacing !== burner) return setReplacing(burner);
    setBusy(true);
    try {
      await importBurner(key);
      setText("");
      closeWalletDialog();
    } catch {
      setErr("This browser won't let Howl store the key (private mode can do that).");
      setBusy(false);
    }
  };

  return (
    <Panel title="Use a Howl key">
      <p>Paste the key you backed up from Howl. It stays in this browser: Howl's server never sees it.</p>
      <form className="g-dialog-form" onSubmit={(e) => void submit(e)}>
        <label className="g-field">
          <span>Howl key</span>
          <input
            type="password"
            name="howl-key"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore=""
            data-lpignore="true"
            data-autofocus=""
            value={text}
            placeholder="0x…"
            aria-invalid={err ? true : undefined}
            aria-describedby={err ? "g-key-err" : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setErr(null);
              setReplacing(null);
            }}
          />
        </label>
        {err && <p className="g-dialog-err" id="g-key-err" role="alert">{err}</p>}
        {replacing && (
          <p className="g-dialog-warn" role="alert">
            This browser already keeps a Howl wallet, <span className="num">{shortAddress(replacing)}</span>. This key replaces
            it here, and without its own copy that wallet is gone.{" "}
            <button type="button" className="g-textbtn" onClick={() => openWalletDialog("backup")}>Back it up first</button>
          </p>
        )}
        <p className="g-fine">Only paste a key Howl made. Never paste the key of a wallet that holds real money.</p>
        <div className="g-dialog-row">
          <button type="submit" className="btn btn-play" disabled={busy || !text.trim()}>{replacing ? "Replace it" : "Use this key"}</button>
          <button type="button" className="btn btn-ghost" onClick={closeWalletDialog}>Cancel</button>
        </div>
      </form>
    </Panel>
  );
}

/* --- gas --------------------------------------------------------------------------------- */

// One claim at a time for the whole page, so the header menu and the Tables page show the same
// progress, and closing the menu mid-claim loses nothing.
type Claim =
  | { kind: "idle" }
  | { kind: "busy"; to: Address; step: GasStep }
  | { kind: "done"; to: Address; text: string; tx: Hex | null }
  | { kind: "failed"; to: Address; text: string };

let claim: Claim = { kind: "idle" };
const claimListeners = new Set<() => void>();

function setClaim(next: Claim): void {
  claim = next;
  for (const l of claimListeners) l();
}

const useClaim = (): Claim =>
  useSyncExternalStore(
    (l) => {
      claimListeners.add(l);
      return () => claimListeners.delete(l);
    },
    () => claim,
  );

async function startClaim(to: Address): Promise<void> {
  if (claim.kind === "busy") return;
  setClaim({ kind: "busy", to, step: { step: "asking" } });
  try {
    const r = await claimGas(to, (step) => setClaim({ kind: "busy", to, step }));
    setClaim(
      r.sent
        ? { kind: "done", to, text: `${r.eth} ETH from Howl's faucet.`, tx: r.txHash }
        : { kind: "done", to, text: r.reason ?? "The faucet sent nothing this time.", tx: null },
    );
  } catch (e) {
    const text = isUnreachable(e) ? "Howl's server isn't answering, so the faucet is closed for now." : e instanceof Error ? e.message : "The faucet didn't answer.";
    setClaim({ kind: "failed", to, text });
  }
}

function stepText(s: GasStep): string {
  switch (s.step) {
    case "asking":
      return "Asking the faucet…";
    case "solving":
      return s.tries > 0
        ? `Solving a small puzzle, so bots can't drain the faucet… ${Math.round(s.tries / 1000)}k tries`
        : "Solving a small puzzle, so bots can't drain the faucet…";
    case "sending":
      return "Sending…";
    case "landing":
      return "On its way. Waiting for Sepolia to include it…";
  }
}

/** How much ETH the wallet has for gas, and Howl's faucet when that isn't enough to play. */
export function GasLine({ address, session, signIn }: { address: Address; session: Session; signIn: () => void }) {
  const { wei, refresh } = useGas(address);
  const c = useClaim();
  const mine = c.kind !== "idle" && c.to === address ? c : null;
  const [status, setStatus] = useState<FaucetStatus | null>(null);

  // The faucet's own figures: what one drip is, whether it can still pay today, and whether this
  // account has had today's. Read again after every claim.
  const settled = mine?.kind === "done" || mine?.kind === "failed";
  useEffect(() => {
    let live = true;
    faucetStatus().then((s) => live && setStatus(s), () => undefined);
    return () => { live = false; };
  }, [session.status, settled]);

  useEffect(() => {
    if (mine?.kind === "done") refresh();
  }, [mine?.kind]);

  const drip = status ? BigInt(status.dripWei) : DEFAULT_DRIP_WEI;
  const low = wei !== null && wei < drip;

  let action: ReactNode = null;
  if (mine?.kind === "busy") {
    action = (
      <span className="g-gas-step" role="status">
        {stepText(mine.step)}
        {mine.step.step === "landing" && (
          <> <a className="g-textbtn" href={`${EXPLORER}/tx/${mine.step.tx}`} target="_blank" rel="noreferrer">View it</a></>
        )}
      </span>
    );
  } else if (mine) {
    action = (
      <span className={mine.kind === "failed" ? "g-gas-err" : "g-gas-msg"} role="status">
        {mine.text}
        {mine.kind === "done" && mine.tx && (
          <> <a className="g-textbtn" href={`${EXPLORER}/tx/${mine.tx}`} target="_blank" rel="noreferrer">See the transfer</a></>
        )}
      </span>
    );
  } else if (low) {
    if (session.status === "in") {
      if (status && !status.open) action = <span className="g-muted">The faucet has given out today's gas. It refills at midnight UTC.</span>;
      else if (status && status.remainingToday === 0) action = <span className="g-muted">You've had today's free gas. More at midnight UTC.</span>;
      else action = <button type="button" className="g-textbtn" onClick={() => void startClaim(address)}>Get free gas</button>;
    } else if (session.status === "out") {
      action = (
        <span className="g-muted">
          <button type="button" className="g-textbtn" onClick={signIn}>Sign in with X</button> and Howl's faucet sends you some.
        </span>
      );
    }
  }

  return (
    <div className="g-gas">
      <span className="g-gas-amt">
        {wei === null ? <span className="g-muted">Reading gas…</span> : <><span className="num">{formatEth(wei)}</span> ETH for gas</>}
      </span>
      {action}
    </div>
  );
}
