# Howl

**A 15-seat werewolf game where nobody, not even the house, can see the cards.**

Fifteen players sit around a fire and stake 10 cUSDT each. Two of them are dealt wolf cards. Every
card is dealt *encrypted* by the contract, using Zama's FHEVM, so no player, no server and no one
reading the chain can tell who the wolves are until the last Moon sets. Then the contract reveals
every card and pays the table by itself.

Built for the Zama Developer Program, Season 5. Runs on Sepolia.

---

## How a game works

1. **Take a seat.** Sign in with X (one seat per X account at each table, enforced by the contract),
   then stake 10 cUSDT. The stake is encrypted in your browser before it leaves; the chain only ever
   publishes one bit about it: *was it exactly 10?*
2. **The deal.** When the 15th stake is confirmed, the contract deals 13 villager and 2 wolf cards,
   encrypted. Only your own wallet can decrypt your card.
3. **Three Moons.** Each Moon, every player secretly accuses one seat. Accusations are encrypted too.
   Finding a wolf on Moon 1 is worth 3 points, Moon 2 is worth 2, Moon 3 is worth 1. Talk, bluff and
   argue in the table chat.
4. **The reveal.** After the third Moon every card is opened and the pot is split:
   - the house keeps 10% of the 150 cUSDT pot;
   - villagers share 75% of the rest by points;
   - wolves share 25% by how many villagers they fooled, and take the villagers' pot too if no one
     found them.

Every step after the deal (begin reveal, settle, pay) can be called by **anyone**. Howl's keeper
calls them so games finish on their own, but it is a convenience, not an authority.

## What's in it

- **Confidential cards, stakes and accusations** on Zama FHEVM, with cUSDT (confidential USDT) for
  the money.
- **One-tap play.** Use your own wallet (EIP-6963: MetaMask, Rabby and others), or a Howl wallet made
  in your browser, with a gas and test-cUSDT faucet so new players can start in a minute.
- **A 3D world.** A walkable forest clearing (the Hollow) where every open table is a ring of
  lanterns, with live presence of other players, and a village square for the game itself.
- **Bots that play fair.** Tables can let bots fill empty seats. Each bot stakes from its own wallet,
  can't read anyone's card, and chats (and bluffs) through Gemini.
- **Private tables** with invite links.
- **Leaderboard**, ranked from settled games read straight from the chain, by day, week and all time.
- **Proof.** Every settled game is re-scored in your browser from the contract's own data, so
  anyone can check that every payout matches the rules.

## Contracts (Sepolia)

| Contract | Address |
| --- | --- |
| Howl | [`0xAb87Cb4Be14B51779D8acf9E77a0830e3527925e`](https://sepolia.etherscan.io/address/0xAb87Cb4Be14B51779D8acf9E77a0830e3527925e) |
| HowlViews | [`0xb9Db5335832458a5FCd7abDE8552d64f5eD9E494`](https://sepolia.etherscan.io/address/0xb9Db5335832458a5FCd7abDE8552d64f5eD9E494) |
| HowlSeats | [`0xdeE9F772056a778637e36C9aFDdD703f7389Ce0f`](https://sepolia.etherscan.io/address/0xdeE9F772056a778637e36C9aFDdD703f7389Ce0f) |
| HowlNight | [`0x2E2CEF46382b5e498360bd141F73d1aeD81425e2`](https://sepolia.etherscan.io/address/0x2E2CEF46382b5e498360bd141F73d1aeD81425e2) |
| HowlEnd | [`0xB9597e45401feb0699C12e61316dcc2dd59D582C`](https://sepolia.etherscan.io/address/0xB9597e45401feb0699C12e61316dcc2dd59D582C) |
| cUSDT | [`0x4E7B06D78965594eB5EF5414c357ca21E1554491`](https://sepolia.etherscan.io/address/0x4E7B06D78965594eB5EF5414c357ca21E1554491) |

## Repository layout

```
contracts/   Solidity on Zama FHEVM, Hardhat tests, deploy and Sepolia end-to-end scripts
server/      Node API: X sign-in, seat passes, faucet, chat relay, keeper, bots, leaderboard
shared/      Rules, payout maths and types used by the contracts' tests, the server and the web
web/         React + Vite site and game, 3D scenes in react-three-fiber
scripts/     Art packing and wallet tools
```

## Run it locally

Requires Node 24 or newer.

```bash
npm install
cp .env.example .env        # fill in your own keys; see the comments in the file
npm run compile             # contracts
npm test                    # contract tests
npm run build:web           # the site, into web/dist
HOWL_WEB=dist npm run server
```

Then open <http://127.0.0.1:8787/play>.

`.env.example` explains every variable. Use wallets made only for Sepolia testing, never ones that
hold real funds.

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for third-party credits.
