# The Owl: Howl's narrator

**Who the Owl is:**
- It sits on the dead tree at the edge of the square.
- It watched the deal and knows every role. **It never tells.**
- In the story, the Owl *is* the encrypted contract given a body: it knows everything and reveals nothing until the moon sets.
- **Voice:** old, dry, a little amused, never cruel, never wrong. Short lines.

## How it speaks: no AI voice (the hackathon video rule)

The Owl never uses speech audio. Each line is shown in three ways:
1. **A subtitle** under the scene, with the amber owl icon. It types out quickly and holds for 3.5 s.
2. **An owl call**, synthesised in WebAudio. It isn't speech; it's one of four calls:

   | Call | Sound | When |
   |---|---|---|
   | `calm` | soft "hoo-hoo" | normal lines |
   | `low` | single deep "hooo" | ominous lines |
   | `urgent` | quick "hu-hu-hu" | time running out |
   | `fall` | long falling call | moonset and reveal |

3. **The Owl in the world** turns its head or ruffles toward whoever a line is about.

**Line engine:** a port of Crownfall's `barks.ts`.
- The most specific matching rule wins.
- Each line has a cooldown, and no line repeats within one game.
- There is at most one line per 8 s, except countdowns.

### The hard rule: the Owl can't hint, because it can't know

The narrator code receives only a `PublicState` object:
- phase, moon and seconds left;
- seats filled, seats sealed and who sealed;
- chat counts per seat this moon;
- handles;
- after the reveal, everything.

**No role, card, score or accusation is ever passed to it.** This is enforced by types, so a hint can't happen even by accident.

The only exceptions are lines marked 🔒. They play **only on your own screen**, after **you** decrypt **your own** card.

---

## Lobby: the Hollow

| ID | When | Call | Line |
|---|---|---|---|
| H1 | First visit | calm | "Welcome to the Hollow. Every fire here is a table." |
| H2 | First visit, after H1 | low | "Fifteen seats at each fire. Two of them are lying." |
| H3 | First visit, after H2 | calm | "Walk to the notice board and press E to see every hunt tonight." |
| H4 | Near the notice board | calm | "The board lists every fire. Pick one that's nearly full." |
| H5 | Near the well, no cUSDT | calm | "The well gives test coin. Draw it, then wrap it. The village only takes cUSDT." |
| H6 | Near the mask stall | calm | "Choose a face. Nobody here shows their own." |
| H7 | Near the Owl's tree | low | "I watch every fire. I tell nobody anything. Ask anyway." |
| H8 | Near a fire, n of 15 | calm | "{n} of fifteen. The moon waits for a full ring." |
| H9 | Near a fire, 14 of 15 | urgent | "One seat left. Someone take it before the fire dies." |
| H10 | You took a seat | calm | "Sit. Talk. When the ring is full, we begin." |
| H11 | Your table filled | fall | "Fifteen. The moon is rising. Follow me." |
| H12 | Your table was cancelled | calm | "This fire went out unfilled. Your stake is back in your purse." |
| H13 | Scheduled hunt within 5 min | urgent | "The {name} hunt starts in five minutes. Find a seat." |
| L1 | Idle, rare | low | "Two wolves at every fire. Never one. Never three." |
| L2 | Idle, rare | calm | "Folk say a wolf can't stay quiet for three moons. Folk say a lot." |
| L3 | Idle, rare | calm | "The first moon pays three. Courage gets cheaper later. So do the rewards." |
| L4 | Idle, rare | low | "A mask is cheaper than a reputation." |
| L5 | Idle, rare | calm | "I have watched {gamesSettled} fires burn down. I remember every card." |

## Deal and your card

| ID | When | Call | Line |
|---|---|---|---|
| D1 | Roles dealt | low | "The cards are dealt. I saw every one. I will tell no one." |
| D2 | Card still sealed | calm | "Break your seal. Only your key can read it." |
| D3 🔒 | You're a villager | calm | "Villager. Find them early: the first moon pays the most." |
| D4 🔒 | You're a wolf | low | "Wolf. Your partner sits at seat {k}. Don't look at them." |
| D5 | 20 s to Moon 1, some cards unopened | urgent | "Some of you haven't opened your card. The moon won't wait." |
| D6 | 10 s to Moon 1 | low | "Moon One rises in ten." |

## Moonrise

| ID | When | Call | Line |
|---|---|---|---|
| M1 | Moon 1 rises | fall | "Moon One. A hit is worth three. Choose with your nerve." |
| M2 | Moon 2 rises | fall | "Moon Two. Two points now. Fewer guesses, more evidence." |
| M3 | Moon 3 rises (blood moon) | fall | "The Blood Moon. One point. Last chance to be right." |

## During a moon (public facts only)

| ID | When | Call | Line |
|---|---|---|---|
| G1 | First seal this moon | calm | "@{handle} sealed first. Brave, or just quick." |
| G2 | 8 of 15 sealed | calm | "Half the village has sealed." |
| G3 | 12 or more sealed | calm | "{n} have sealed. {left} still weigh it." |
| G4 | All 15 sealed | low | "Every seal is pressed. Nothing left to do now but talk." |
| G5 | Halfway through the moon, a seat has 0 messages | calm | "@{handle} hasn't said a word this moon." |
| G6 | One seat has ≥30% of this moon's messages | calm | "@{handle} is doing a lot of the talking." |
| G7 | No chat for 60 s | low | "Quiet tonight. Wolves love a quiet village." |
| G8 | You haven't chatted for 3 min | calm | "Say something. Silence gets noticed." |
| G9 | 60 s left | urgent | "One minute left on this moon." |
| G10 🔒 | 60 s left, you haven't sealed | urgent | "You haven't sealed. An empty moon pays nothing." |
| G11 | 10 s left | urgent | "Ten." (then the countdown ticks) |
| G12 | Moon 1 or 2 sets | fall | "The moon sets. Every seal is locked until the last moon is down." |
| G13 | A seal transaction is slow | calm | "Sepolia is slow tonight. Your seal is on its way." |
| G14 🔒 | Your seal transaction failed | urgent | "That seal didn't land. Nothing was recorded. Try again." |

## Reveal and payout

| ID | When | Call | Line |
|---|---|---|---|
| R1 | Moon 3 sets | fall | "The moon is down. Let me show you what I saw." |
| R2 | Each wolf unmasked | low | "@{handle}. Wolf." |
| R3 | After each wolf | calm | "Found by {found} of thirteen." |
| R4 | A wolf nobody found | low | "Nobody found @{handle}. Thirteen fooled." |
| R5 | Villagers scored 0 in total | low | "Not one hit. The wolves take the whole pot." |
| R6 | Every villager found both wolves | calm | "Every villager found both. The wolves go home with nothing." |
| R7 🔒 | You scored as a villager | calm | "You found a wolf on Moon {m}. Plus {net} cUSDT." |
| R8 🔒 | You scored 0 as a villager | calm | "Not this time. The wolves thank you." |
| R9 🔒 | You were a wolf | low | "You fooled {fooled}. Plus {net} cUSDT." |
| R10 | Game settled | calm | "Settled on Sepolia. Every number you see is proven on chain." |
| R11 | Reveal finished | calm | "Another fire is filling. The night isn't over." |
| R12 | Game refunded (abort) | calm | "This game never settled. Everyone's stake is back." |

---

## The pitch video

The rules require **you, a real person,** to narrate the video. In Stage 9 I'll write a 3-minute script around a live 90-second-moon game. The Owl's subtitles and calls appear on screen in that game, which shows the narrator without breaking the rule.
