// Which of the game's dialogs is open. The Howl-wallet dialog is one for the whole game, opened from the header,
// the phone sheet or the Tables checklist alike.
import { useSyncExternalStore } from "react";

export type WalletDialog = "backup" | "import" | null;

let open: WalletDialog = null;
const listeners = new Set<() => void>();

export function openWalletDialog(which: Exclude<WalletDialog, null>): void {
  open = which;
  for (const l of listeners) l();
}

export function closeWalletDialog(): void {
  if (open === null) return;
  open = null;
  for (const l of listeners) l();
}

export function useWalletDialog(): WalletDialog {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open,
  );
}

/* --- Create table ------------------------------------------------------------------------ */

let creating = false;
const createListeners = new Set<() => void>();

function setCreating(next: boolean): void {
  if (creating === next) return;
  creating = next;
  for (const l of createListeners) l();
}

export const openCreate = (): void => setCreating(true);
export const closeCreate = (): void => setCreating(false);

export function useCreateOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      createListeners.add(l);
      return () => createListeners.delete(l);
    },
    () => creating,
  );
}
