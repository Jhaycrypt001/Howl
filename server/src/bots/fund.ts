// `npm run bots`: makes the bot wallets once, then tops every one of them up. Safe to run again.
//
//   1. If howl/.env has no BOT_MNEMONIC yet, a fresh 12-word phrase is made here and APPENDED to
//      .env. Nothing else in .env is touched, and the phrase is never printed: only the 14 public
//      addresses are.
//   2. Every bot is topped up to BOT_ETH Sepolia ETH and BOT_CUSDT test cUSDT, paid by the deployer.
//      Only what's short is sent, so running it twice in a row sends nothing the second time.
//   3. Every balance is read back: ETH from the chain, cUSDT decrypted with the bot's OWN key (a
//      cUSDT balance is ciphertext, so nobody else could read it).
//
//   npm run bots -- --dry     show the addresses and what would be sent; send nothing.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { encodeFunctionData, formatEther, parseEther, parseUnits, type Hex } from "viem";
import { english, generateMnemonic, privateKeyToAccount } from "viem/accounts";
import { CUSDT, TEST_USDT } from "@howl/shared/sepolia.ts";
import { formatCusdt } from "@howl/shared/rules.ts";
import { secret } from "../config.ts";
import { msgOf, pub, retry, sendRaw, short, sleep } from "../chain.ts";
import { BOT_COUNT, botAccounts } from "./wallets.ts";
import { cusdtAbi, cusdtOf, mapLimit, usdtAbi } from "./cusdt.ts";

const ENV = fileURLToPath(new URL("../../../.env", import.meta.url));
const RECORD = fileURLToPath(new URL("../../data/bot-funding.jsonl", import.meta.url));
const DRY = process.argv.includes("--dry");

const ETH_EACH = parseEther(process.env.BOT_ETH?.trim() || "0.02");
const CUSDT_EACH = parseUnits(process.env.BOT_CUSDT?.trim() || "50", 6);


const say = (s = ""): void => console.log(s);

// ── 1. The phrase ────────────────────────────────────────────────────────────────────────────────

function ensurePhrase(): "made" | "had" {
  if (process.env.BOT_MNEMONIC?.trim()) return "had";
  const text = existsSync(ENV) ? readFileSync(ENV, "utf8") : "";
  // An empty BOT_MNEMONIC= line: someone meant to set it. Never guess, never overwrite.
  if (/^\s*BOT_MNEMONIC\s*=/m.test(text)) {
    throw new Error("howl/.env has a BOT_MNEMONIC line with no value. Delete that line (or fill it in) and run again.");
  }
  const phrase = generateMnemonic(english);
  const lead = text.length && !text.endsWith("\n") ? "\n" : "";
  const day = new Date().toISOString().slice(0, 10);
  appendFileSync(
    ENV,
    `${lead}\n# Bot seats (Stage 6): the game's own wallets, made by \`npm run bots\` on ${day}.\n` +
      `# Not anyone's personal wallet. Holds only Sepolia test funds for the 14 bots.\n` +
      `BOT_MNEMONIC="${phrase}"\n`,
  );
  // Read it back exactly as `node --env-file` will, so a bad write fails here and not mid-game.
  const back = parseEnv(readFileSync(ENV, "utf8")).BOT_MNEMONIC;
  if (back !== phrase) throw new Error("BOT_MNEMONIC was appended to howl/.env but doesn't read back cleanly. Check the end of the file.");
  process.env.BOT_MNEMONIC = phrase;
  return "made";
}

// ── 2. Reading a bot's cUSDT: cusdtOf in ./cusdt.ts, with the bot's own key ─────────────────────

// ── 3. The run ───────────────────────────────────────────────────────────────────────────────────

interface Sent {
  what: string;
  hash: Hex;
  value: string;
  fee: string;
  block: string;
}

async function main(): Promise<void> {
  const phrase = ensurePhrase();
  say(phrase === "made" ? "Made a new bot phrase and saved it to howl/.env as BOT_MNEMONIC (not shown)." : "Using the bot phrase already in howl/.env.");

  const bots = botAccounts();
  const deployer = privateKeyToAccount(secret.deployerKey());
  say(`\n${BOT_COUNT} bot wallets:`);
  bots.forEach((b, i) => say(`  bot ${String(i + 1).padStart(2)}  ${b.address}`));

  say(`\nReading balances (cUSDT is decrypted by each bot's own key)...`);
  const ethBefore = await mapLimit(bots, 7, (b) => retry("balance", () => pub().getBalance({ address: b.address })));
  const cusdtBefore = await mapLimit(bots, 4, (b) => cusdtOf(b));

  const ethTops = bots.map((b, i) => ({ b, value: ethBefore[i]! < ETH_EACH ? ETH_EACH - ethBefore[i]! : 0n })).filter((t) => t.value > 0n);
  const wraps = bots.map((b, i) => ({ b, need: cusdtBefore[i]! < CUSDT_EACH ? CUSDT_EACH - cusdtBefore[i]! : 0n })).filter((t) => t.need > 0n);
  const ethTotal = ethTops.reduce((s, t) => s + t.value, 0n);
  const cusdtTotal = wraps.reduce((s, t) => s + t.need, 0n);
  const deployerEth = await pub().getBalance({ address: deployer.address });

  say(`\nTarget per bot: ${formatEther(ETH_EACH)} Sepolia ETH and ${formatCusdt(CUSDT_EACH)} test cUSDT.`);
  say(`Deployer ${deployer.address} holds ${formatEther(deployerEth)} ETH.`);
  say(`To send: ${formatEther(ethTotal)} ETH to ${ethTops.length} bot(s), ${formatCusdt(cusdtTotal)} cUSDT to ${wraps.length} bot(s).`);
  if (!ethTops.length && !wraps.length) {
    say("\nEvery bot is already topped up. Nothing sent.");
    return;
  }
  if (DRY) {
    say("\n--dry: nothing sent.");
    return;
  }
  // Room for the transfers plus gas for ~30 transactions, with a wide margin.
  if (deployerEth < ethTotal + parseEther("0.02")) throw new Error("The deployer doesn't hold enough Sepolia ETH for this top-up.");

  const sent: Sent[] = [];
  let lastBlock = 0n;
  const send = async (to: Hex, data: Hex | undefined, what: string, value?: bigint): Promise<void> => {
    const r = await sendRaw(deployer, to, data, what, value === undefined ? {} : { value });
    const fee = r.receipt ? r.receipt.gasUsed * r.receipt.effectiveGasPrice : 0n;
    if (r.receipt && r.receipt.blockNumber > lastBlock) lastBlock = r.receipt.blockNumber;
    sent.push({ what, hash: r.hash, value: formatEther(value ?? 0n), fee: formatEther(fee), block: String(r.receipt?.blockNumber ?? "") });
    say(`  ok  ${what.padEnd(34)} ${r.hash}`);
  };

  if (ethTops.length) say(`\nSending ETH...`);
  // sendRaw estimates every transfer: a transfer that creates a new account costs ~207k gas on
  // Sepolia, not 21,000, and a hardcoded limit is mined as out-of-gas.
  for (const t of ethTops) await send(t.b.address, undefined, `ETH ${formatEther(t.value)} to ${short(t.b.address)}`, t.value);

  if (wraps.length) {
    say(`\nMinting, approving and wrapping test cUSDT...`);
    await send(TEST_USDT, encodeFunctionData({ abi: usdtAbi, functionName: "mint", args: [deployer.address, cusdtTotal] }), `mint ${formatCusdt(cusdtTotal)} test USDT`);
    await send(TEST_USDT, encodeFunctionData({ abi: usdtAbi, functionName: "approve", args: [CUSDT, cusdtTotal] }), `approve cUSDT to wrap ${formatCusdt(cusdtTotal)}`);
    // wrap(to, ...) mints the confidential coin straight into the bot's balance.
    for (const w of wraps) await send(CUSDT, encodeFunctionData({ abi: cusdtAbi, functionName: "wrap", args: [w.b.address, w.need] }), `wrap ${formatCusdt(w.need)} cUSDT for ${short(w.b.address)}`);
  }

  say(`\nReading every balance back at block ${lastBlock}...`);
  await sleep(2_000);
  const ethAfter = await mapLimit(bots, 7, (b) => retry("balance", () => pub().getBalance({ address: b.address, blockNumber: lastBlock })));
  const cusdtAfter = await mapLimit(bots, 4, (b) => cusdtOf(b, lastBlock));
  bots.forEach((b, i) => say(`  bot ${String(i + 1).padStart(2)}  ${b.address}  ${formatEther(ethAfter[i]!).padEnd(8)} ETH  ${formatCusdt(cusdtAfter[i]!)} cUSDT`));
  const short_ = bots.filter((_, i) => ethAfter[i]! < ETH_EACH || cusdtAfter[i]! < CUSDT_EACH);

  const value = sent.reduce((s, t) => s + parseEther(t.value), 0n);
  const fees = sent.reduce((s, t) => s + parseEther(t.fee), 0n);
  say(`\n${sent.length} transactions. ETH sent to bots ${formatEther(value)}, gas ${formatEther(fees)}, total from the deployer ${formatEther(value + fees)}.`);

  mkdirSync(fileURLToPath(new URL("../../data/", import.meta.url)), { recursive: true });
  appendFileSync(
    RECORD,
    JSON.stringify({ at: new Date().toISOString(), deployer: deployer.address, bots: bots.map((b) => b.address), sent, totalEth: formatEther(value + fees) }) + "\n",
  );
  say(`Recorded in server/data/bot-funding.jsonl.`);
  if (short_.length) throw new Error(`${short_.length} bot(s) still read below target: ${short_.map((b) => short(b.address)).join(", ")}`);
  say(`\nAll ${BOT_COUNT} bots hold at least ${formatEther(ETH_EACH)} ETH and ${formatCusdt(CUSDT_EACH)} cUSDT.`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(`\nbots: ${msgOf(e)}`);
    process.exit(1);
  },
);
