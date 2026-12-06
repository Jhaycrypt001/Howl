// The bot seats' wallets.
//
// A bot is a real seat: it stakes real cUSDT, pays its own gas and is paid like anyone else. What
// makes it a bot is the seat pass, signed with isBot = true, which makes the seat `blind` on chain:
// Howl.sol never lets ANYONE decrypt a blind seat's card, the bot included. So the server driving a
// bot learns nothing a player couldn't, and a bot can never be used to peek at the deal.
//
// All 14 come from one 12-word phrase, BOT_MNEMONIC, which `npm run bots` makes and writes to
// howl/.env. 14, not 15: a table filled with bots still needs the one human who asked for them.
// A wallet can sit at several tables at once (Howl.sol checks seats per table), so 14 is enough.
import { mnemonicToAccount, type HDAccount } from "viem/accounts";
import { secret } from "../config.ts";

export const BOT_COUNT = 14;

let accounts: HDAccount[] | null = null;

/** Every bot's account, in seat-filling order. Throws when BOT_MNEMONIC is missing. */
export function botAccounts(): HDAccount[] {
  if (accounts) return accounts;
  const phrase = secret.botMnemonic();
  accounts = Array.from({ length: BOT_COUNT }, (_, i) => mnemonicToAccount(phrase, { addressIndex: i }));
  return accounts;
}

/** True when `address` is one of the bots. */
export function isBot(address: string): boolean {
  const a = address.toLowerCase();
  return botAccounts().some((b) => b.address.toLowerCase() === a);
}
