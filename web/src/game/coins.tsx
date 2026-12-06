// Step 3's button: mint test USDT and wrap it into cUSDT, from the player's own wallet.
import { useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import { formatCusdt, STAKE } from "@howl/shared/rules.ts";
import type { useBalance } from "../lib/balance.ts";
import { EXPLORER } from "../lib/chain.ts";
import { coinsMessage, CoinError, getTestCusdt, GIFT, stepWords, type CoinStep } from "../lib/coins.ts";
import { isBurner, onSepolia, type WalletState } from "../lib/wallet.ts";

type Balance = ReturnType<typeof useBalance>;

// One run at a time for the whole page. A run belongs to the address it started for, so switching
// accounts mid-run never shows one account's progress under another.
type Run =
  | { kind: "idle" }
  | { kind: "busy"; to: Address; step: CoinStep }
  | { kind: "done"; to: Address; tx: Hex; block: bigint }
  | { kind: "failed"; to: Address; text: string; tx: Hex | null };

let run: Run = { kind: "idle" };
const listeners = new Set<() => void>();

function setRun(next: Run): void {
  run = next;
  for (const l of listeners) l();
}

const useRun = (): Run =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => run,
  );

/** This address's latest run, if it has had one on this page. */
export function useCoins(address: Address | null): Run | null {
  const r = useRun();
  return r.kind !== "idle" && r.to === address ? r : null;
}

async function start(w: Extract<WalletState, { status: "connected" }>): Promise<void> {
  if (run.kind === "busy") return;
  const to = w.address;
  setRun({ kind: "busy", to, step: { step: "checking" } });
  try {
    const { tx, block } = await getTestCusdt({ provider: w.provider, address: to, onStep: (step) => setRun({ kind: "busy", to, step }) });
    setRun({ kind: "done", to, tx, block });
  } catch (e) {
    setRun({ kind: "failed", to, text: coinsMessage(e), tx: e instanceof CoinError ? e.tx : null });
  }
}

function stepText(s: CoinStep, burner: boolean): string {
  switch (s.step) {
    case "checking":
      return "Checking what this wallet already has…";
    case "signing": {
      const at = s.of > 1 ? `${s.n} of ${s.of}: ` : "";
      return burner ? `${at}${cap(stepWords(s.kind))}…` : `${at}Confirm in your wallet to ${stepWords(s.kind)}.`;
    }
    case "landing": {
      const at = s.of > 1 ? `${s.n} of ${s.of}: ` : "";
      return `${at}Sent. Waiting for Sepolia to include it…`;
    }
    case "settling":
      return "Wrapped. Waiting for your new balance to show…";
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const txLink = (tx: Hex, label: string) => (
  <a className="g-textbtn" href={`${EXPLORER}/tx/${tx}`} target="_blank" rel="noreferrer">{label}</a>
);

/** Get test cUSDT: the button, what it's doing, and how it went. */
export function CoinsLine({ wallet, balance }: { wallet: WalletState; balance: Balance }) {
  const address = wallet.status === "connected" ? wallet.address : null;
  const mine = useCoins(address);
  const other = useRun();
  const v = balance.view;

  // A finished wrap means a new balance handle: read it now, not at the next tick, and from the
  // wrap's own block or later, so a node a block behind can't show the balance from before it.
  // A layout effect, so the done line is never painted beside the number from before the wrap.
  const doneAt = mine?.kind === "done" ? mine.block : null;
  useLayoutEffect(() => {
    if (doneAt !== null) balance.refresh(doneAt);
  }, [doneAt, balance.refresh]);

  if (wallet.status !== "connected") return null;
  // Until the balance is known there's no telling whether the player needs any.
  if (v.kind === "none" || v.kind === "reading" || v.kind === "unreadable") return null;
  if (!onSepolia(wallet)) {
    return <p className="g-muted g-coins-note">Switch your wallet to Sepolia in step 2 to get test cUSDT.</p>;
  }

  const burner = isBurner(wallet);
  const short = v.kind === "empty" || (v.kind === "open" && v.value < STAKE);

  let status: ReactNode = null;
  if (mine?.kind === "busy") {
    const s = mine.step;
    status = (
      <span className="g-gas-step" role="status">
        {stepText(s, burner)}
        {(s.step === "landing" || s.step === "settling") && <> {txLink(s.tx, "View it")}</>}
      </span>
    );
  } else if (mine?.kind === "done") {
    // Once the balance is revealed the number above says it all; don't still ask for a Reveal.
    status = (
      <span className="g-gas-msg" role="status">
        {v.kind === "open" || (v.kind === "updating" && v.revealed)
          ? `${formatCusdt(GIFT)} cUSDT landed in your wallet.`
          : `${formatCusdt(GIFT)} cUSDT is in your wallet, sealed. Reveal your balance to see it.`}{" "}
        {txLink(mine.tx, "See the wrap")}
      </span>
    );
  } else if (mine?.kind === "failed") {
    status = (
      <span className="g-gas-err" role="status">
        {mine.text}
        {mine.tx && <> {txLink(mine.tx, "View it")}</>}
      </span>
    );
  }

  const busyElsewhere = other.kind === "busy" && other.to !== wallet.address;
  const label = `Get ${formatCusdt(GIFT)} ${short ? "" : "more "}test cUSDT`;

  return (
    <div className="g-coins">
      {status && <div className="g-gas">{status}</div>}
      {mine?.kind !== "busy" && (
        <div className="g-coins-act">
          <button
            type="button"
            className={short && mine?.kind !== "done" ? "btn btn-play" : "g-textbtn"}
            disabled={busyElsewhere}
            onClick={() => void start(wallet)}
          >
            {mine?.kind === "failed" ? "Try again" : label}
          </button>
          {short && mine?.kind !== "done" && (
            <p className="g-fine">
              {burner
                ? "Your Howl wallet sends three quick transactions: mint test USDT, let cUSDT take it, wrap it. No pop-ups."
                : "Your wallet asks up to three times: to mint test USDT, to let cUSDT take it, and to wrap it."}{" "}
              It's Zama's public test money on Sepolia, worth nothing. Gas comes from step 2.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
