// The Howl wallet (burner.ts) and the faucet's browser-side proof of work (pow.ts), checked in Node
// with no network: Sepolia is played by a stand-in transport that records what it is sent.
//
//   npm run smoke:burner -w web
//
// Every key in here is made by the test for the test, thrown away at the end, and never printed.
import { createHash } from "node:crypto";
import { createWalletClient, custom, parseEther, parseTransaction, recoverTransactionAddress, verifyMessage, verifyTypedData, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { sepolia } from "viem/chains";
import { addressOfKey, burnerProvider, parseKey } from "../src/lib/burner.ts";
import { leadingZeroBits as webBits, sha256Short, solvePow } from "../src/lib/pow.ts";
import { solves } from "../../server/src/faucet/pow.ts";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
}
async function rejects(p: Promise<unknown>): Promise<{ code?: number; message: string } | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e as { code?: number; message: string };
  }
}

/* --- a stand-in Sepolia ------------------------------------------------------------------- */

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n; // secp256k1's order
const raws: Hex[] = [];
let networkNonce = 5; // What the "node" says the next nonce is. A lagging node keeps saying it.
const REVERTS = "0x000000000000000000000000000000000000dead";
const calls: string[] = [];

const fakeSepolia = custom({
  async request({ method, params }: { method: string; params?: unknown[] }) {
    calls.push(method);
    switch (method) {
      case "eth_chainId":
        return "0xaa36a7";
      case "eth_getTransactionCount":
        return `0x${networkNonce.toString(16)}`;
      case "eth_fillTransaction":
        throw Object.assign(new Error("the method eth_fillTransaction does not exist"), { code: -32601 });
      case "eth_estimateGas": {
        const tx = (params?.[0] ?? {}) as { to?: string };
        if (tx.to?.toLowerCase() === REVERTS) throw Object.assign(new Error("execution reverted"), { code: 3, data: "0x" });
        return "0x5208";
      }
      case "eth_maxPriorityFeePerGas":
        return "0x3b9aca00";
      case "eth_gasPrice":
        return "0x77359400";
      case "eth_getBlockByNumber":
        return {
          number: "0x10",
          hash: `0x${"11".repeat(32)}`,
          parentHash: `0x${"22".repeat(32)}`,
          timestamp: "0x6650f000",
          baseFeePerGas: "0x3b9aca00",
          gasLimit: "0x1c9c380",
          gasUsed: "0x0",
          transactions: [],
          uncles: [],
          miner: "0x0000000000000000000000000000000000000000",
          difficulty: "0x0",
          extraData: "0x",
          logsBloom: `0x${"00".repeat(256)}`,
          nonce: "0x0000000000000000",
          size: "0x0",
          stateRoot: `0x${"33".repeat(32)}`,
          receiptsRoot: `0x${"44".repeat(32)}`,
          transactionsRoot: `0x${"55".repeat(32)}`,
          sha3Uncles: `0x${"66".repeat(32)}`,
          mixHash: `0x${"77".repeat(32)}`,
        };
      case "eth_sendRawTransaction": {
        const raw = (params?.[0] ?? "0x") as Hex;
        raws.push(raw);
        return `0x${raws.length.toString(16).padStart(64, "0")}`;
      }
      case "eth_getBalance":
        return "0x1234";
    }
    throw Object.assign(new Error(`stand-in Sepolia has no ${method}`), { code: -32601 });
  },
});

/* --- keys ------------------------------------------------------------------------------- */

const key = generatePrivateKey();
const me = addressOfKey(key);
const bare = key.slice(2);

check("parseKey keeps a valid key", parseKey(key) === key.toLowerCase());
check("parseKey adds a missing 0x and trims", parseKey(`  ${bare.toUpperCase()}\n`) === key.toLowerCase());
check("parseKey refuses the zero key", parseKey(`0x${"0".repeat(64)}`) === null);
check("parseKey refuses the curve order", parseKey(`0x${N.toString(16)}`) === null);
check("parseKey refuses 63 digits", parseKey(key.slice(0, -1)) === null);
check("parseKey refuses an address", parseKey(me) === null);
check("parseKey refuses words", parseKey("correct horse battery staple") === null);
check("two new keys differ", generatePrivateKey() !== generatePrivateKey());

/* --- the provider ------------------------------------------------------------------------- */

const provider = burnerProvider(key, fakeSepolia);
const ask = (method: string, params?: unknown) => provider.request(params === undefined ? { method } : { method, params });

check("eth_requestAccounts answers at once with the address", JSON.stringify(await ask("eth_requestAccounts")) === JSON.stringify([me]));
check("eth_chainId is Sepolia", (await ask("eth_chainId")) === "0xaa36a7");
check("switching to Sepolia is a no-op", (await ask("wallet_switchEthereumChain", [{ chainId: "0xaa36a7" }])) === null);
check("switching to mainnet is refused, 4901", (await rejects(ask("wallet_switchEthereumChain", [{ chainId: "0x1" }])))?.code === 4901);
check("eth_sign is refused, 4200", (await rejects(ask("eth_sign", [me, "0x00"])))?.code === 4200);
check("unknown wallet_ methods are refused, 4200", (await rejects(ask("wallet_sendCalls", [{}])))?.code === 4200);
check("reads go to Sepolia", (await ask("eth_getBalance", [me, "latest"])) === "0x1234");

// Through viem exactly as the app uses any wallet: a JSON-RPC account over custom(provider), the
// way zama.ts builds its wallet client. viem serialises bigints to strings on this path.
const app = createWalletClient({ chain: sepolia, transport: custom(provider), account: me });

const permit = {
  domain: { name: "Decryption", version: "1", chainId: 11155111, verifyingContract: "0x5ffdaAB0373E62E2ea2944776209aEf29E631A64" },
  types: {
    UserDecryptRequestVerification: [
      { name: "publicKey", type: "bytes" },
      { name: "contractAddresses", type: "address[]" },
      { name: "startTimestamp", type: "uint256" },
      { name: "durationDays", type: "uint256" },
      { name: "extraData", type: "bytes" },
    ],
  },
  primaryType: "UserDecryptRequestVerification",
  message: {
    publicKey: "0x0102030405",
    contractAddresses: ["0x2b2D4E5f8bB1f7B2b2b3dE6C7aCa1F2dD5E1b6A7".toLowerCase() as Hex],
    startTimestamp: 1_790_000_000n,
    durationDays: 7n,
    extraData: "0x00",
  },
} as const;
const sig = await app.signTypedData(permit);
check("a Zama-shaped permit signs and verifies", await verifyTypedData({ address: me, ...permit, signature: sig }));

const wrongChain = { ...permit, domain: { ...permit.domain, chainId: 1 } };
check("typed data for another chain is refused, 4901", (await rejects(app.signTypedData(wrongChain)))?.code === 4901);

const other = addressOfKey(generatePrivateKey());
check(
  "typed data for another address is refused, 4100",
  (await rejects(ask("eth_signTypedData_v4", [other, JSON.stringify({ ...permit, message: { ...permit.message, startTimestamp: "1", durationDays: "7" } })])))?.code === 4100,
);

const msgSig = await app.signMessage({ message: "Howl seat 7" });
check("personal_sign signs and verifies", await verifyMessage({ address: me, message: "Howl seat 7", signature: msgSig }));
const flipped = (await ask("personal_sign", [me, "0x48656c6c6f"])) as Hex;
check("personal_sign with the address first still signs the message", await verifyMessage({ address: me, message: { raw: "0x48656c6c6f" }, signature: flipped }));

/* --- sending ------------------------------------------------------------------------------ */

const table = "0x00000000000000000000000000000000000000aa";
const h1 = await app.sendTransaction({ to: table, value: parseEther("0.001"), data: "0xabcdef01" });
check("a send is broadcast as a signed raw transaction", raws.length === 1 && typeof h1 === "string");
const t1 = parseTransaction(raws[0]!);
check("it is signed by the Howl wallet", (await recoverTransactionAddress({ serializedTransaction: raws[0]! as never })) === me);
check("to, value, data and chain are what was asked", t1.to === table && t1.value === parseEther("0.001") && t1.data === "0xabcdef01" && t1.chainId === 11155111);
check("its nonce is the network's", t1.nonce === 5);

// The node lags and still says 5. The next send must not reuse it.
await app.sendTransaction({ to: table, value: 1n });
check("a lagging node doesn't make the next send reuse a nonce", parseTransaction(raws[1]!).nonce === 6);

// A send that reverts at estimate time never reaches the network, so it must not burn a nonce.
const reverted = await rejects(app.sendTransaction({ to: REVERTS, value: 1n }));
check("a send that reverts on estimate fails", reverted !== null && raws.length === 2);
await app.sendTransaction({ to: table, value: 2n });
check("...and leaves no gap: the next send takes 7", parseTransaction(raws[2]!).nonce === 7);

// Two sends at once still get two nonces.
networkNonce = 8;
await Promise.all([app.sendTransaction({ to: table, value: 3n }), app.sendTransaction({ to: table, value: 4n })]);
const n3 = parseTransaction(raws[3]!).nonce;
const n4 = parseTransaction(raws[4]!).nonce;
check("two sends at once get 8 and 9", [n3, n4].sort().join() === "8,9", `${n3},${n4}`);

check("a send from another address is refused, 4100", (await rejects(ask("eth_sendTransaction", [{ from: other, to: table }])))?.code === 4100);
check("a send for another chain is refused, 4901", (await rejects(ask("eth_sendTransaction", [{ from: me, to: table, chainId: "0x1" }])))?.code === 4901);

/* --- the faucet's proof of work ------------------------------------------------------------ */

for (const bits of [8, 12, 16]) {
  const challenge = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  let progressed = false;
  const { solution, tries } = solvePow(challenge, bits, () => (progressed = true));
  check(`a ${bits}-bit solution from the browser solver passes the server's check`, solves(challenge, solution, bits), `${tries} tries`);
  check(`...and fails the server's check at ${bits + 8} bits unless it happens to qualify`, solves(challenge, solution, bits + 8) === webBits(sha(challenge, solution)) >= bits + 8);
  if (bits === 16) check("the solver reports progress on long runs", progressed || tries < 65_536);
}

// The solver's own one-block SHA-256 against Node's, at every length it can be asked to hash.
let same = 0;
for (let len = 0; len <= 55; len++) {
  for (let k = 0; k < 40; k++) {
    const msg = crypto.getRandomValues(new Uint8Array(len));
    const ours = Buffer.from(sha256Short(msg)).toString("hex");
    if (ours === createHash("sha256").update(msg).digest("hex")) same++;
  }
}
check("the one-block SHA-256 matches Node's on 2,240 random messages of 0 to 55 bytes", same === 56 * 40, `${same}`);

// A challenge too long for one block takes the general path, and must still agree.
const long = "f".repeat(60);
const slow = solvePow(long, 10);
check("a challenge too long for one block still solves, by the general path", solves(long, slow.solution, 10));

// The speed the server's comment promises: a 20-bit puzzle is about a million tries.
const t0 = performance.now();
const twenty = solvePow("a1b2c3d4e5f60718293a4b5c6d7e8f90", 20);
const ms = performance.now() - t0;
const rate = Math.round(twenty.tries / (ms / 1000));
check("a 20-bit puzzle solves and passes the server's check", solves("a1b2c3d4e5f60718293a4b5c6d7e8f90", twenty.solution, 20));
console.log(`     (${twenty.tries.toLocaleString("en-US")} tries in ${Math.round(ms)} ms, ${rate.toLocaleString("en-US")} hashes a second)`);

/** Node's own sha256, independent of the one the browser solver uses. */
function sha(challenge: string, solution: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(`${challenge}:${solution}`).digest());
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
