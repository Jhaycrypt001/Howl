// Opens a table on Sepolia from the command line. Real money's worth of gas, so it says what it
// is about to do and needs --yes to actually send.
//
//   node --env-file-if-exists=../.env src/keeper/create-table.ts \
//     --name "Nightly Blood Moon" --moons 900 --verified --yes
import { formatEther } from "viem";
import { MOON_SECS } from "@howl/shared/rules.ts";
import { config } from "../config.ts";
import { keeper, pub } from "../chain.ts";
import { createTable, encodeName } from "./tables.ts";

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}
const has = (name: string): boolean => process.argv.includes(`--${name}`);

const name = flag("name") ?? "Test Table";
const moonSecs = Number(flag("moons") ?? MOON_SECS.demo);
const verified = has("verified");
const botsFill = has("bots");

encodeName(name); // fail now, before any RPC, if the name is too long

const who = keeper();
const balance = await pub().getBalance({ address: who.address });

console.log(`
  table    ${JSON.stringify(name)}
  moons    ${moonSecs}s each (${(moonSecs / 60).toFixed(1)} min)
  verified ${verified}  (every seat needs a seat pass)
  bots     ${botsFill}
  chain    ${config.chainId}
  howl     ${config.howl}
  from     ${who.address}  (${formatEther(balance)} ETH)
`);

// process.exit races viem's still-open sockets on Windows and trips a libuv assertion (the same one
// the 2.1 smoke test hit). Set exitCode and let Node close them and leave on its own.
if (!has("yes")) {
  console.log("  Nothing sent. Add --yes to create it.\n");
} else {
  const { id, txHash, gasUsed } = await createTable({ name, moonSecs, verified, botsFill });
  console.log(`\n  created table ${id}  gas ${gasUsed}  tx ${txHash}\n`);
}
