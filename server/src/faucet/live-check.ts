// Proves one real drip lands on Sepolia. The gate check stubs the send, deliberately -- its job is
// the caps, and testing those for real would mean spending the faucet. But a stubbed send cannot
// tell us the transfer itself works: the gas floor, the fee settings, the receipt. So this sends
// exactly one, to an address the user supplies, and reports what it cost.
//
//   node --env-file-if-exists=../.env src/faucet/live-check.ts --to 0x... --yes
//
// It spends FAUCET_DRIP_WEI of real Sepolia ETH, so it needs --yes.
import { formatEther, isAddress, type Hex } from "viem";
import { config } from "../config.ts";
import { faucet, pub, sendRaw } from "../chain.ts";

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

const to = flag("to");
const from = faucet();
const balance = await pub().getBalance({ address: from.address });

if (!to || !isAddress(to)) {
  console.log(`\n  Usage: --to 0x<address> [--yes]\n  The faucet is ${from.address} holding ${formatEther(balance)} ETH.\n`);
  process.exitCode = 1;
} else {
  const had = await pub().getBalance({ address: to as Hex });
  console.log(`
  from   ${from.address}  (${formatEther(balance)} ETH)
  to     ${to}  (${formatEther(had)} ETH now)
  amount ${formatEther(config.faucet.dripWei)} ETH
  chain  ${config.chainId}
`);
  if (!process.argv.includes("--yes")) {
    console.log("  Nothing sent. Add --yes to send it for real.\n");
  } else {
    const sent = await sendRaw(from, to as Hex, undefined, `live faucet drip to ${to}`, {
      value: config.faucet.dripWei,
      minGas: 250_000n,
    });
    const nowHas = await pub().getBalance({ address: to as Hex });
    const moved = nowHas - had;
    console.log(`
  tx       ${sent.hash}
  gasUsed  ${sent.gasUsed}
  moved    ${formatEther(moved)} ETH
  balance  ${formatEther(nowHas)} ETH
  ${moved === config.faucet.dripWei ? "The drip landed exactly." : "WRONG AMOUNT -- expected " + formatEther(config.faucet.dripWei)}
`);
    // process.exit races viem's still-open sockets on Windows and trips a libuv assertion.
    process.exitCode = moved === config.faucet.dripWei ? 0 : 1;
  }
}
