<h1 align="center">Howl</h1>

<p align="center"><b>A 15-seat werewolf game where nobody, not even the house, can see the cards.</b></p>

<p align="center">
  <a href="https://howl.up.railway.app/play"><b>Play it</b></a> ·
  <a href="https://sepolia.etherscan.io/address/0xAb87Cb4Be14B51779D8acf9E77a0830e3527925e">Live on-chain proof</a> ·
  <a href="https://sepolia.etherscan.io/address/0xAb87Cb4Be14B51779D8acf9E77a0830e3527925e#code">Contract (verified)</a> ·
  <a href="#for-judges-try-it-in-ten-minutes">Try it in ten minutes</a> ·
  <a href="#what-happens-on-zama">How the chain side works</a> ·
  <a href="#run-it">Run it</a>
</p>

<p align="center">
  <a href="https://github.com/Jhaycrypt001/Howl/actions/workflows/contracts.yml"><img src="https://github.com/Jhaycrypt001/Howl/actions/workflows/contracts.yml/badge.svg" alt="contracts"></a>
  &nbsp;<b>116 contract tests</b> run on every push
</p>

<p align="center">
  <b>35 tables opened · 28 games settled · 33 player wallets · 3,779.999954 cUSDT paid out by the contract</b><br>
  <sub>Counted from Sepolia at block 12,317,932, 11 December 2026, 20:43 UTC. Bots and test wallets included.</sub>
</p>

<img src="docs/shots/01-square.jpg" width="100%" alt="Table 21 at night: fifteen players round the fire in the 3D square, two bots whispering, the player's own card still sealed">

Werewolf has always needed someone who sees every card: a moderator, a dealer, a server. Whoever that is can cheat, sell the wolves' names, or just be wrong. Howl takes that seat away. The cards are dealt by Zama's FHEVM as ciphertexts. Each player can open only their own. Accusations are sealed encrypted and scored encrypted. When the third Moon sets, Zama's KMS opens the results for everyone at once, and the contract checks the KMS's signatures before it pays a single unit.

Fifteen seats, two wolves, 10 cUSDT a seat. Find a wolf early and you score more. Fool the village and the wolves take a share.

- **Play:** a 3D village in the browser. Sign in with X, take a seat, read your own card, talk at the fire, seal one accusation each Moon. Bots fill any empty seats and talk through Gemini.
- **Contract:** [`Howl`](https://sepolia.etherscan.io/address/0xAb87Cb4Be14B51779D8acf9E77a0830e3527925e#code) on Sepolia, verified, not a proxy. Stakes and payouts are Zama's confidential USDT (ERC-7984).
- **Built for:** Zama Developer Program, Season 5.

## Live on Sepolia right now

Every one of these is a real transaction on Sepolia. Table 20 is a full game, from the first stake to the last payout:

- **Table opened:** [`createTable`](https://sepolia.etherscan.io/tx/0x5d1f5e773c8eb9d2b34980254259e97f0410e488f3e88ec0f87e8b129a660d38), 364,300 gas.
- **A stake, encrypted in the browser:** [`transferAndCall` to Howl](https://sepolia.etherscan.io/tx/0x1f3133a1275351c6b2695c8f870705b05a57feb841298bb53d5f1beb66d5a738). The amount on chain is a ciphertext.
- **The stake proven, the seat confirmed:** [`confirmSeat`](https://sepolia.etherscan.io/tx/0xbe4738ab1cdad344881fa228cf1f74f5dd3faf8fc5c6b93c8058690e80ebbac2). Only the bit "this was exactly 10 cUSDT" was ever made public.
- **Accusations sealed:** [one](https://sepolia.etherscan.io/tx/0xfbc228439d879a89d8d40991c71653cc6a12a5cf953d3670accb0100728a66b8), [another](https://sepolia.etherscan.io/tx/0xcd1f5b845b11624aa08a579ee0f75e9db82e9407a74465a50c2a92beb75a80be). 26 were sealed this game. Nobody could read any of them until the reveal.
- **The reveal:** [`beginReveal`](https://sepolia.etherscan.io/tx/0xdb9eaf4ad9ea4d9e9271b38d8fdcb33102f0b27b9a892c42881be5a9ae6f0e27), 5,301,340 gas. Anyone can call it once Moon 3 has set.
- **Settled on the KMS's word:** [`settle`](https://sepolia.etherscan.io/tx/0x2860ffcf5d08226b43d44b19e491170ff319db11e1e029b083f31a4e43415aa9), 657,526 gas. Zama's KMS opened the results at block 12,288,957. The contract checked the KMS signatures, then wrote every payout.
- **Paid:** [seats 01–05](https://sepolia.etherscan.io/tx/0x6ed8f95b5b97b72c861bc9f895f63a83e9cfb8e2431789b1391728795a4c099d), [06–10](https://sepolia.etherscan.io/tx/0x5ae9dd4a32c4ad72558d58ab7c2496ccf43c2287eeb36f0259141bf29d2b25da), [11–15](https://sepolia.etherscan.io/tx/0x612098e5fd6f13afd954ad3b4cbd057fa387bb3cb84991f519870b5444ca5ae2).
- **The result:** the wolves were seats 14 (Jonas) and 09 (Mara). One villager found Jonas; eleven found Mara. Villagers shared 101.25 cUSDT by 32 points, the wolves shared 33.75 for the 12 and 2 villagers they fooled, and the house kept 15 plus 0.000005 of rounding dust.

Table 21 played out the same way a few minutes later, hands-free: [`beginReveal`](https://sepolia.etherscan.io/tx/0x220b81acf76db4667c847a11b15a7b58d01d437e716814348f66750f150cb1bc), [`settle`](https://sepolia.etherscan.io/tx/0xa098f228958f9cc4e14f4e621ea16b65ccfbd8fe552e4356f86f70ba72193da6), then pay ([1](https://sepolia.etherscan.io/tx/0xd66ecd44c60838114d9481bff3617a211bc47f7ccd297ad381a5b51fa009e431), [2](https://sepolia.etherscan.io/tx/0x6e1606224ad3b0cbfba3549e8219be6f5b89f05b55c4214ef0776f28bb4ab6a9), [3](https://sepolia.etherscan.io/tx/0x1a707214d0a02869ca671783809fefb8b6c56a66927d9abc0985da728b6d8794)). Its wolves were seats 15 (Ada) and 05 (Bram), each found by just one villager.

## Confidential by design, claim by claim

| What | How Howl does it | See it on chain |
| --- | --- | --- |
| Nobody sees the cards, not even the house | The deal draws the two wolf seats with `FHE.randEuint16` inside the contract. Each card is a ciphertext that only its own player is allowed to decrypt. A bot's card is allowed to nobody. | Table 20, seat 01's card: Zama's ACL says `isAllowed(card, owner) = false` and `isAllowedForDecryption(card) = false`, even now the game is over. [Try it yourself](#for-judges-try-it-in-ten-minutes). |
| A stake can't be faked | A confidential transfer that's short silently moves 0. So the contract checks `amount == 10 cUSDT` under encryption, publishes only that one bit, and confirms the seat on a KMS-signed proof that the bit is true. | [stake](https://sepolia.etherscan.io/tx/0x1f3133a1275351c6b2695c8f870705b05a57feb841298bb53d5f1beb66d5a738) then [`confirmSeat`](https://sepolia.etherscan.io/tx/0xbe4738ab1cdad344881fa228cf1f74f5dd3faf8fc5c6b93c8058690e80ebbac2) |
| Accusations stay sealed | `seal()` takes an encrypted seat number and an input proof. Scoring runs on ciphertexts and never branches on a secret, so every seal costs the same gas and leaks nothing. | [a seal](https://sepolia.etherscan.io/tx/0xfbc228439d879a89d8d40991c71653cc6a12a5cf953d3670accb0100728a66b8) |
| No event leaks a secret | No event emitted before the reveal names a card, a role, a wolf, an accusation or a score. A test reads every log of a full game to prove it. | `contracts/test/08-contract-facts.test.ts` |
| Nobody can hold the reveal hostage | `beginReveal`, `settle` and `pay` can be called by anyone. Howl's keeper calls them to save players the trouble, but it has no power the players don't. | [`beginReveal`](https://sepolia.etherscan.io/tx/0xdb9eaf4ad9ea4d9e9271b38d8fdcb33102f0b27b9a892c42881be5a9ae6f0e27) |
| The results come from Zama's KMS, not from Howl | `settle()` takes the decrypted results with the KMS's proof and runs `FHE.checkSignatures` before it writes a payout. A server that lied about one value would make the call revert. | [`settle`](https://sepolia.etherscan.io/tx/0x2860ffcf5d08226b43d44b19e491170ff319db11e1e029b083f31a4e43415aa9) |
| The pot can't get stuck | An unfilled table can be cancelled after 24 h; a game nobody settled can be aborted 24 h after Moon 3. Both refund every stake in full. The house takes nothing. | 6 of the first 35 tables were cancelled. `contracts/test/07-cancel-abort-owner.test.ts` |
| One seat per X account | The stake carries an EIP-712 seat pass signed for that X account. The contract checks the signature and keeps a used-account list per table. | `contracts/test/03-seat-passes.test.ts` |
| The owner can't touch a game | The owner can take the house's cut, change the pass signer, pause new tables, and hand over or give up ownership. Nothing else. No function moves a seated stake, changes a payout or reads a card. | [the code](https://sepolia.etherscan.io/address/0xAb87Cb4Be14B51779D8acf9E77a0830e3527925e#code) |

<table>
  <tr>
    <td width="50%"><img src="docs/shots/07-wolves.jpg" alt="The reveal: the wolves were seats 14 and 09"></td>
    <td width="50%"><img src="docs/shots/08-hunt.jpg" alt="The hunt: every sealed accusation, Moon by Moon, with each seat's points and takings"></td>
  </tr>
  <tr>
    <td><b>The reveal.</b> Table 20's wolves, how many villagers found each, and the pot split to the last unit, all read from the contract.</td>
    <td><b>The hunt.</b> Every accusation, made public only after Moon 3. Seats 03, 04, 05, 07 and 08 all named Mara (09) on Moon 1, for 3 points each.</td>
  </tr>
</table>

## For judges: try it in ten minutes

The fastest way to see the whole thing is judge mode. Add `?judge` to the game's address: **[howl.up.railway.app/play?judge](https://howl.up.railway.app/play?judge)** (or `http://127.0.0.1:8787/play?judge` when you [run it yourself](#run-it)). A panel opens on the right and walks you through a real game on Sepolia: your own private table, 150-second Moons, and 14 bots in the other seats. It takes about nine minutes from the deal to your payout.

<img src="docs/shots/14-judge.jpg" width="100%" alt="Judge mode: the step-by-step panel beside the walkable 3D Hollow">

| # | Do this | You'll see |
| --- | --- | --- |
| 1 | **Sign in with X** | Your X account is tied to your seat. The contract, not the server, checks one seat per account. |
| 2 | **Make my wallet** | A fresh wallet is made in your browser and funded with Sepolia gas from Howl's faucet. Its key never leaves the browser. |
| 3 | **Hold 10 cUSDT** | Test cUSDT from the faucet. *Reveal my balance* decrypts it for your wallet alone. |
| 4 | **Open my judge table** | A private table with 150 s Moons. Bots will fill the other 14 seats once yours confirms. |
| 5 | **Take a seat at the table** | One transaction. The stake is encrypted in your browser first. The contract confirms it was exactly 10 cUSDT without ever learning the amount. |
| 6 | Wait for the bots | 14 bots stake and confirm. Their seats are blind: the contract gives their cards no read permission at all. |
| 7 | **Open your card** | Zama's relayer decrypts your card for your wallet only. Villager, or wolf with your partner's seat. |
| 8 | **Try to read seat N's card** | Your wallet asks for someone else's card. Zama's ACL says no and the relayer refuses to decrypt it. |
| 9 | **Seal an accusation each Moon** | Walk up to someone and press E, or pick a seat from the list. Only the fact that you sealed is public. |
| 10 | Wait for Moon 3 to set | The keeper begins the reveal; the KMS opens the results; the contract settles and pays. |
| 11 | **Settled, and re-scored in your browser** | Your browser scores every opened accusation by the contract's rule and checks each payout and the house's cut against the chain. Then *Your payout, decrypted*. |

**Or check it without a wallet.** Every read below goes straight to Sepolia. Read Howl's rules, then table 20, then ask Zama's ACL who may decrypt seat 01's card:

```bash
RPC=https://ethereum-sepolia-rpc.publicnode.com
HOWL=0xAb87Cb4Be14B51779D8acf9E77a0830e3527925e
ACL=0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D   # Zama's ACL on Sepolia

cast call $HOWL "rules()(uint8,uint8,uint64,uint256,uint256,uint8,uint32,uint32,uint32,uint32,uint32)" --rpc-url $RPC
# 15 seats, 2 wolves, 10000000 (10 cUSDT), 1000 bps house, 75% to villagers, 3 Moons, 60 s grace,
# Moons of 60 to 3600 s, 86400 s to fill, 86400 s to settle

cast call $HOWL "tableInfo(uint256)((bytes32,address,uint8,uint32,bool,bool,uint8,uint8,uint40,uint40,uint8,uint256,uint8,uint8,uint64))" 20 --rpc-url $RPC
# phase 4 (Settled), 15 taken, 15 confirmed, wolfA 13 and wolfB 8 (seats 14 and 09), house 15000005

CARD=$(cast call $HOWL "handlesOf(uint256,uint8)(bytes32,bytes32,bytes32,bytes32[3])" 20 0 --rpc-url $RPC | sed -n 2p)
cast call $ACL "isAllowed(bytes32,address)(bool)" $CARD 0x203BDFC8174f94A16F118b0Eb5090d076e3c8701 --rpc-url $RPC
# false: Howl's owner may not read the card
cast call $ACL "isAllowedForDecryption(bytes32)(bool)" $CARD --rpc-url $RPC
# false: nobody may decrypt it publicly, not even now the game is over
```

The [Proof page](#the-proof-page) does all of this for every game in the browser, with no wallet.

## What Zama's FHEVM makes possible here

| The problem with werewolf online | What Howl uses | Where |
| --- | --- | --- |
| Someone has to deal and see the cards | Encrypted randomness (`FHE.randEuint16`) and per-player ACL grants | `HowlNight.deal` |
| Votes reveal who suspects whom, and wolves vote tactically | Encrypted inputs (`externalEuint8` + input proof), encrypted scoring with `FHE.select`, no branching | `HowlNight.seal` |
| Stakes reveal who is playing for how much | ERC-7984 confidential transfers, and an encrypted equality check made public as one bit | `HowlSeats` |
| The operator could lie about the result | Public decryption by the KMS, verified on chain with `FHE.checkSignatures` | `HowlEnd.settle` |
| A player has to trust the page they're reading | User decryption through Zama's relayer, with an EIP-712 permit that covers cUSDT and Howl together | `web/src/lib/role.ts`, `web/src/lib/balance.ts` |

## The story

The village sits round the fire. Two of the fifteen are wolves, and they know each other. Everyone else knows only their own card.

Every Moon, each player seals one accusation. Name a wolf on the first Moon and it's worth 3 points; on the second, 2; on the third, 1. Naming a wolf someone else has already found is still worth it, because points are counted per villager, not per wolf. A wolf's accusations score nothing: the wolves are paid for the villagers they fool.

At Night your voice carries 20 metres. Talk at the fire and the ring hears you. Walk to someone's door and only their neighbours hear. Every line is signed by your seat's wallet, and when the game ends every line comes out, whispers marked with who heard them at the time.

When the third Moon sets the masks come off. The contract settles on what the KMS opened, pays everyone, and the Unmasking Replay plays the Night again, knowing what nobody knew then.

<table>
  <tr>
    <td width="33%"><img src="docs/shots/02-landing.jpg" alt="Landing page: The village keeps a secret from itself"></td>
    <td width="33%"><img src="docs/shots/03-fight.jpg" alt="The scroll story: two of the fifteen are wolves"></td>
    <td width="33%"><img src="docs/shots/04-hollow.jpg" alt="The Hollow: a walkable 3D village with live presence"></td>
  </tr>
  <tr>
    <td><b>The landing.</b> "The village keeps a secret from itself."</td>
    <td><b>The rules as a story.</b> The scroll fight that explains the game.</td>
    <td><b>The Hollow.</b> A walkable 3D village. Other players appear live as they walk in.</td>
  </tr>
  <tr>
    <td><img src="docs/shots/05-tables.jpg" alt="Tables: the Full Moon countdown, open tables and games in play"></td>
    <td><img src="docs/shots/06-reveal.jpg" alt="The 3D square at the reveal, with the full chat"></td>
    <td><img src="docs/shots/09-replay.jpg" alt="The Unmasking Replay: the ring of fifteen seats with the wolves marked"></td>
  </tr>
  <tr>
    <td><b>Tables.</b> The daily Full Moon countdown, open tables, and games in play.</td>
    <td><b>The square at the reveal.</b> Every line is out now, whispers marked.</td>
    <td><b>The Unmasking Replay.</b> Each Moon's accusations drawn across the ring as it sets.</td>
  </tr>
  <tr>
    <td><img src="docs/shots/10-said.jpg" alt="What was said: 21 lines, each signed and verified in the browser"></td>
    <td><img src="docs/shots/12-pays.jpg" alt="How it pays: where the 150 cUSDT pot goes"></td>
    <td><img src="docs/shots/13-leaderboard.jpg" alt="The leaderboard"></td>
  </tr>
  <tr>
    <td><b>What was said.</b> 21 lines, 3 whispers, 21 of 21 signatures checked in the browser.</td>
    <td><b>How it pays.</b> The split, the points, and the edge cases, in plain words.</td>
    <td><b>The leaderboard.</b> Built from settled games on chain.</td>
  </tr>
</table>

## How to play

1. **Find a table.** Open one (pick Moon length, verified X accounts only or not, bots fill or not), join an open one, or follow a private link. Every day at 20:00 UTC a Full Moon table opens with 10-minute Moons.
2. **Take a seat.** Sign in with X, then stake 10 cUSDT. Use your own wallet (any EIP-6963 wallet, e.g. MetaMask or Rabby) or let Howl make one in your browser with free gas from the faucet.
3. **Read your card.** When the fifteenth seat confirms, the cards are dealt. Open yours: villager, or wolf and your partner's seat.
4. **Talk.** Walk the square. The fire carries your voice to the ring; a door carries it to your neighbours.
5. **Seal one accusation each Moon.** Earlier finds are worth more: 3, 2, 1.
6. **The reveal.** After Moon 3 the results open, the contract settles, and everyone who won something is paid. Share your Moon Card.

<table>
  <tr>
    <td width="50%"><img src="docs/shots/17-moon-card.png" alt="A Moon Card: Wolf, 12 of 13 never found me, +6.87 cUSDT"></td>
    <td width="25%"><img src="docs/shots/15-phone-reveal.jpg" alt="The 3D square on a phone"></td>
    <td width="25%"><img src="docs/shots/16-phone-judge.jpg" alt="Judge mode on a phone"></td>
  </tr>
  <tr>
    <td><b>The Moon Card.</b> Every seat of every settled game gets one, drawn by the server from the chain at <code>/cards/:table/:seat</code>.</td>
    <td><b>On a phone.</b> The square at the reveal.</td>
    <td><b>Judge mode on a phone.</b></td>
  </tr>
</table>

### Where the 150 cUSDT goes

| Share | Amount | How it's split |
| --- | --- | --- |
| House | 15 cUSDT (10%) | Plus any rounding dust below 0.000001 cUSDT. |
| Villagers | 101.25 cUSDT (67.5%) | 75% of what's left, shared by points. |
| Wolves | 33.75 cUSDT (22.5%) | The other 25%, shared by how many villagers each wolf fooled. |

If no villager scores at all, the villagers' pot goes to the wolves. If every villager finds both wolves, the wolves' pot goes to the villagers. Every share rounds down to the last unit and the dust goes to the house, never to a player's loss. The same rule is written twice, in Solidity (`HowlPayout.sol`) and TypeScript (`shared/src/payout.ts`), and a test checks both against the same table of cases (`shared/fixtures/payouts.json`) to the last unit.

### The fourteen bots

Empty seats fill with bots so a game never waits forever. A bot's seat is **blind**: the contract never lets anyone read its card, not even the bot. So a bot plays on the chat alone, like a villager with no card in hand: Gemini writes its lines from a one-line manner and names the seat each bot suspects most (with fallback lines when Gemini is off).

| Bot | Manner | Bot | Manner |
| --- | --- | --- | --- |
| Mara | dry, suspicious, short sentences, trusts nobody who talks too much | Odile | theatrical, speaks of the moon and the woods, still makes real accusations |
| Tobi | jokey and loud, makes light of everything, secretly counts who accuses whom | Sami | friendly newcomer, asks questions, repeats what others suspect |
| Ines | methodical, talks about patterns and who went quiet, polite but firm | Priya | sharp and analytical, keeps score of the moons, calls out lazy reasoning |
| Kofi | warm, calls people by seat number, likes to build a group consensus | Jonas | laconic farmer type, plain words, slow to accuse, stubborn once it does |
| Yuki | terse, rarely speaks, and when it does it names a seat outright | Ada | playful provocateur, accuses to see how people react, then explains why |
| Bram | contrarian, defends whoever is being piled on, enjoys an argument | Nico | calm mediator, sums up the table, nudges the quiet ones to speak |
| Lena | nervous, overexplains, insists it's innocent a little too often | Rafa | confident gambler, talks odds and bluffs, changes its mind with a grin |

## What happens on Zama

```mermaid
flowchart LR
  subgraph Browser["Player's browser"]
    UI["3D village<br/>React + three.js"]
    ENC["Encrypt worker<br/>TFHE WASM"]
    KEY["Your wallet<br/>(EIP-6963 or a key made in the browser)"]
    PROOF["Proof page<br/>re-scores every game"]
  end

  subgraph Server["Howl server (Node 24)"]
    AUTH["X sign-in"]
    PASS["Seat passes<br/>EIP-712"]
    FAUCET["Faucet<br/>gas + test cUSDT"]
    CHAT["Chat relay<br/>signed lines, 20 m at Night"]
    KEEPER["Keeper<br/>calls anyone may make"]
    BOTS["14 bots<br/>Gemini lines"]
  end

  subgraph Zama["Zama on Sepolia"]
    REL["Relayer"]
    KMS["KMS"]
    ACL["ACL"]
    COP["FHE coprocessor"]
  end

  subgraph Contracts["Howl contracts on Sepolia"]
    HOWL["Howl<br/>tables, stakes, seals, payouts"]
    LIBS["HowlSeats · HowlNight · HowlEnd<br/>(libraries, delegatecall)"]
    VIEWS["HowlViews<br/>(reads, via fallback)"]
    CUSDT["cUSDT<br/>ERC-7984"]
  end

  UI --> ENC --> REL
  KEY -- "stake, seal" --> HOWL
  AUTH --> PASS -- "signed pass rides in the stake" --> HOWL
  FAUCET --> KEY
  CHAT <--> UI
  KEEPER -- "confirmSeat, beginReveal, settle, pay" --> HOWL
  BOTS -- "stake, seal (blind seats)" --> HOWL
  CUSDT -- "transferAndCall" --> HOWL
  HOWL --- LIBS
  HOWL --- VIEWS
  HOWL -- "FHE ops" --> COP
  COP --- ACL
  KMS -- "signed decryptions" --> REL
  REL -- "your card, your balance" --> UI
  PROOF -- "reads at one block" --> HOWL
  PROOF -- "who may decrypt?" --> ACL
```

One game, from the first stake to the last payout:

```mermaid
sequenceDiagram
  autonumber
  participant P as Player (browser)
  participant S as Howl server
  participant C as cUSDT (ERC-7984)
  participant H as Howl
  participant Z as Zama (relayer + KMS)

  P->>S: Sign in with X, ask for a seat pass
  S-->>P: EIP-712 seat pass for this table and X account
  P->>P: Encrypt 10 cUSDT in the browser
  P->>C: confidentialTransferAndCall(Howl, amount, pass)
  C->>H: onConfidentialTransferReceived
  H->>H: check pass, seat Pending, stakeOk = (amount == 10) made public
  S->>Z: public decrypt of stakeOk
  Z-->>S: true, with KMS signatures
  S->>H: confirmSeat(proof) (anyone may)
  Note over H: the 15th confirm deals two wolf seats from FHE.randEuint16
  P->>Z: user decrypt my card (EIP-712 permit)
  Z-->>P: villager, or wolf + partner's seat
  loop Moons 1 to 3
    P->>H: seal(encrypted seat, proof)
    H->>H: score under encryption, no branches
  end
  S->>H: beginReveal() after Moon 3 (anyone may)
  S->>Z: public decrypt of the results
  Z-->>S: wolves, finds, points, accusations + KMS signatures
  S->>H: settle(cleartexts, proof) (anyone may)
  H->>H: FHE.checkSignatures, then write every payout
  S->>H: pay(from, to) (anyone may)
  H->>C: confidential transfers to every seat owed something
```

**The stake check.** A confidential transfer from a wallet that's short doesn't revert: it silently moves 0. So a stake only makes the seat *Pending*. Inside the same call, `HowlSeats` computes `amount == 10 cUSDT` on the ciphertext and marks that single bit publicly decryptable. The seat becomes *Confirmed* only when someone brings `confirmSeat` a KMS-signed proof that the bit is true. A wrong amount is refunded by cUSDT in the same transfer.

**The seat pass.** The stake's data carries `abi.encode(table, SeatPass)`, where `SeatPass(uint256 table, address player, bytes32 xIdHash, bool isBot, uint64 deadline)` is signed under EIP-712 (domain "Howl", version "1") by the pass signer. The contract checks the signature and that this X account hasn't already taken a seat at this table. A bot's pass makes its seat blind.

**The deal.** When the fifteenth seat confirms, `HowlNight` draws `a = randEuint16 % 15` and `k = randEuint16 % 14`, and sets `b = a + 1 + k` wrapped into 0..14, so the two wolf seats can never be the same. 16-bit randomness keeps the modulo bias under 1 in 30,000. Every card is `0` for a villager, or the partner's seat + 1 for a wolf, so a wolf learns its partner by opening its own card. Each card is allowed to its own player only, and a blind seat's card to nobody. The deal costs 1,733,658 gas and 5,037,096 HCU against a 20,000,000 limit, at an HCU depth of 1,079,032 against 5,000,000.

**The seal.** Each player seals one encrypted seat number per Moon. Only villagers score. The first time a villager names a given wolf it scores 3, 2 or 1 by Moon; naming that same wolf again scores 0. Nothing branches on a secret, so every seal costs the same gas whatever it says. `FHE.allow(pick, msg.sender)` lets you re-read your own accusation, and nobody else's.

**The reveal.** After Moon 3 anyone can call `beginReveal`. It marks the results publicly decryptable: the two wolf seats, how many villagers found each, the points of every seat that sealed, and every accusation. The cards themselves are never opened. Who the wolves were comes from the two encrypted wolf seats the deal drew.

**Settle and pay.** `settle` takes the cleartexts with the KMS's proof and runs `FHE.checkSignatures` before anything else. Then `HowlPayout` splits the pot (the same rule as `shared/src/payout.ts`, tested to the last unit) and writes what each seat is owed. `pay(id, from, to)` sends it in batches, and anyone may call it.

**When a game can't finish.** `cancel` refunds a table that didn't fill within 24 hours. `abort` refunds a game nobody settled within 24 hours of Moon 3. Both refund every stake in full and the house takes nothing.

**Why five contracts.** Sepolia caps a transaction at 16,777,216 gas, and Howl in one piece wouldn't deploy under it. So the seat logic, the Night and the ending are external libraries that run inside Howl by `delegatecall` (deploy gas: HowlSeats ~11.39M, HowlNight ~10.25M, HowlEnd ~11.31M), and the reads live in HowlViews (~6.45M), reached through Howl's fallback. HowlViews has only view and pure functions, and its address is fixed in Howl's bytecode at deploy. Table storage sits at an ERC-7201 slot.

## What isn't proven on chain

Howl's contract is the referee for the money and the cards. Some things around it are not on chain, and we'd rather say so:

- **Chat and presence go through Howl's server.** The server could drop or delay a line. It can't forge one: every line is signed by its seat's wallet and checked in your browser, and after the game the full log is shown with each signature verified.
- **The 20-metre voice rule is enforced by the server.** It decides who hears what at Night. After the game, every whisper is shown with the seats that heard it.
- **Bots are run by the server.** Their chat comes from Gemini. Their seats are blind on chain, so neither the server nor the bot ever learns a bot's card: a bot argues and accuses on the chat alone, without knowing whether it's a wolf.
- **X sign-in is trusted to the pass signer.** The contract checks that a pass was signed by the pass signer and enforces one seat per X account per table, but whether that X account is a real person is up to X.
- **The keeper is a convenience.** It confirms seats, begins reveals, settles and pays because every one of those calls is open to anyone. If it stops, any player can make the same calls.

## Calls

| Call | Who signs | What it does |
| --- | --- | --- |
| `createTable(name, moonSecs, verified, botsFill)` | anyone | Opens a table. Moons of 60 to 3,600 s. |
| `cUSDT.confidentialTransferAndCall(Howl, amount, proof, data)` | the player | Stakes 10 cUSDT with a seat pass in `data`. The seat goes Pending. |
| `confirmSeat(id, seat, cleartexts, proof)` | anyone | Confirms a seat on the KMS's proof that the stake was exactly 10 cUSDT. The fifteenth deals the cards. |
| `leave(id)` | the player | Before the table fills: leave and get the 10 cUSDT back. |
| `seal(id, pick, proof)` | the player | Seals this Moon's encrypted accusation. |
| `beginReveal(id)` | anyone | After Moon 3: makes the results publicly decryptable. |
| `settle(id, cleartexts, proof)` | anyone | Checks the KMS signatures and writes every payout. |
| `pay(id, from, to)` | anyone | Sends what seats `from` to `to` are owed, or refunds them on a cancelled or aborted table. |
| `cancel(id)` / `abort(id)` | anyone | Refunds an unfilled table after 24 h, or an unsettled game 24 h after Moon 3. |
| `withdrawHouse(to)` | owner | Takes the house's cut. |
| `setPassSigner(signer)` / `pauseNewTables(paused)` | owner | Rotates the pass signer; pauses new tables (open games play out). |

Views, called at Howl's address: `tableInfo`, `seatsOf`, `seatOf`, `handlesOf` (who may decrypt them is up to the ACL: a stake check by anyone, a card and picks by their own player, points by nobody until the reveal), `revealHandles`, `rules`.

## The Proof page

`/play/proof` reads everything from Sepolia in your browser, at one block, through public RPCs and Zama's own ACL contract. Howl's server is asked for one thing only: each finished game's accusations, which you could open from Zama instead.

<table>
  <tr>
    <td width="50%"><img src="docs/shots/11-proof.jpg" alt="The Proof page: the contract, verified, not a proxy, and what the owner can do"></td>
    <td width="50%"><img src="docs/shots/18-table-21.jpg" alt="Table 21 after the reveal: the wolves were seats 15 and 05"></td>
  </tr>
  <tr>
    <td><b>Don't trust us.</b> The code is verified, the proxy slots are empty, the views address is the one fixed at deploy, and the owner's powers are listed with live values.</td>
    <td><b>Table 21.</b> A second game settled hands-free the same afternoon.</td>
  </tr>
</table>

For each table it checks:

- Howl has its code at its address (6,628 bytes, source verified on Etherscan), and all three EIP-1967 proxy slots are empty.
- Every seat's card: Zama's ACL lets its own player decrypt it, never the owner, and never the public. A blind seat's card, nobody.
- Scoring the sealed accusations by the contract's rule gives the same points the KMS opened.
- Splitting those points pays all 15 seats and the house exactly what the contract wrote.
- The wolves are the two that `settle()` wrote, and every transaction of the game links to Etherscan.

## Built with

- **Contracts:** Solidity 0.8.27, Zama FHEVM (`@fhevm/solidity` 0.11.1), OpenZeppelin Confidential Contracts 0.5.3 (ERC-7984), OpenZeppelin Contracts 5, Hardhat with the FHEVM plugin in mock mode for tests.
- **Zama:** `@zama-fhe/sdk` 3.8.0 in the browser and on the server (encrypted inputs, user decryption, public decryption), the Sepolia relayer and KMS, and Zama's cUSDT.
- **Server:** Node 24 with no framework, `node:sqlite`, `ws` for chat and presence, viem, `@napi-rs/canvas` for the Moon Cards, Gemini for the bots' lines, X OAuth 2.0 with PKCE.
- **Web:** React 18, Vite 6, three.js with React Three Fiber, drei and postprocessing, viem, a Web Worker for TFHE encryption, EIP-6963 wallet discovery.
- **Shared:** one TypeScript package for the rules, the payout, the scoring, the seat pass and the chat format, used by the contracts' tests, the server and the browser.

## Repo layout

| Path | What |
| --- | --- |
| `contracts/contracts/` | `Howl.sol` and its libraries `HowlSeats`, `HowlNight`, `HowlEnd`, `HowlPayout`; `HowlViews`; shared types. |
| `contracts/test/` | 116 Hardhat tests: payout, tables and seats, seat passes, the deal, the Night, reveal/settle/pay, cancel/abort/owner, contract facts, FHE probes. |
| `contracts/scripts/` | Deploy, verify, a gas estimate for each deploy, and the end-to-end Sepolia run. |
| `contracts/e2e-runs/` | Records of the first scripted games on Sepolia (tables 1 and 2). |
| `server/src/` | `auth` (X), `seats` (passes), `faucet`, `relay` (chat), `keeper`, `bots`, `cards` (Moon Cards), `hollow` (presence), `night`, `tables`, `leaderboard`. |
| `web/src/` | The landing page, the game (`game/`), the 3D world (`scene/`), and the chain and Zama code (`lib/`). |
| `shared/src/` | Rules, payout, scoring, seat pass, chat signing, addresses and ABI, shared by all three. |
| `shared/fixtures/` | `payouts.json`: the payout cases both the Solidity and the TypeScript rule must match. |
| `scripts/` | Wallet balances and art pipeline helpers. |
| `docs/shots/` | The screenshots in this README, all from the live game on Sepolia. |
| `.github/workflows/` | CI: compiles the contracts and runs the full test suite on every push. |

## When it was built

- **25 November 2026:** Howl deployed to Sepolia (blocks 12,206,601 to 12,206,605, [deploy tx](https://sepolia.etherscan.io/tx/0x8b877b57feb1707dee098553019e64a20dcf99d665ecb6cfc7969eb2eedf5e3c)). Table 1 filled from a script the same day: 15 encrypted stakes, the deal, three Moons of sealed accusations.
- **26 November:** the keeper finished table 1 hands-free: reveal, settle, pay.
- **Late November to 3 December:** the website, the 3D square and Hollow, the lobby, the role reveal, the game room, the reveal page, and the bots.
- **6 December:** first public commit.
- **7 December:** Moon Cards, the Unmasking Replay, the daily Full Moon, a server security pass. Tables 20 and 21 played and settled on Sepolia.
- **8 December:** emoji in table chat, villagers walking the Hollow, huts you can walk into, and the game playable on a phone held either way.

## Run it

You need Node 24 or later.

```bash
git clone https://github.com/Jhaycrypt001/Howl.git
cd Howl
npm install

# Contracts: compile and run the 116 tests (no keys, no network)
npm run compile
npm test

# The game, against the live contracts on Sepolia
cp .env.example .env        # fill in your own keys: see the comments in the file
npm run build:web
HOWL_WEB=dist npm run server
# open http://127.0.0.1:8787/play   (or /play?judge for judge mode)
```

The server needs a Sepolia RPC URL, a keeper key with Sepolia ETH, a pass signer key, an X app's client ID and secret for sign-in, and optionally a faucet key and a Gemini key. `npm run bots` funds the bot wallets. Every script prints only addresses and transaction hashes, never a key.

## License

[MIT](LICENSE). Copyright (c) 2026 Jhaycrypt001.
