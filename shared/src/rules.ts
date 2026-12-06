// The rules of Howl, in one place. Howl.sol hard-codes the same numbers; a contract test reads
// them back from the chain and compares, so the two can never drift apart.

/** Seats at every table. */
export const SEATS = 15;
/** Werewolves per table. */
export const WOLVES = 2;
/** Villagers per table (everyone who isn't a wolf). */
export const VILLAGERS = SEATS - WOLVES;

/** cUSDT has 6 decimals, like USDT. */
export const DECIMALS = 6;
export const UNIT = 10n ** BigInt(DECIMALS);
/** Every seat costs exactly 10 cUSDT. */
export const STAKE = 10n * UNIT;
/** A full table's pot: 150 cUSDT. */
export const POT = STAKE * BigInt(SEATS);

/** The house keeps 10% of the pot (in basis points), plus any rounding dust. */
export const HOUSE_BPS = 1_000n;
/** Of what's left, villagers share 75% by points; wolves share the other 25% by villagers fooled. */
export const VILLAGER_SHARE_PCT = 75n;

/** Three moons. A hit on a wolf is worth 3 points on Moon 1, 2 on Moon 2, 1 on Moon 3. */
export const MOONS = 3;
export const MOON_WEIGHTS = [3, 2, 1] as const;
/** The most one villager can score: both wolves, found on Moons 1 and 2. */
export const MAX_POINTS = 5;

/** After the deal, everyone gets 60 seconds to read their card before Moon 1 rises. */
export const GRACE_SECS = 60;
/** Moon lengths a table may choose. The contract accepts anything from 1 to 60 minutes. */
export const MOON_SECS = { demo: 90, short: 600, normal: 900, long: 1_200 } as const;
export const MIN_MOON_SECS = 60;
export const MAX_MOON_SECS = 3_600;

/** A table that hasn't filled within 24 hours can be cancelled by anyone; every stake comes back. */
export const FILL_TIMEOUT_SECS = 24 * 60 * 60;
/** A game not settled within 24 hours of Moon 3 setting can be aborted by anyone; every stake comes back. */
export const SETTLE_TIMEOUT_SECS = 24 * 60 * 60;

/**
 * A role card is one encrypted number per seat:
 *   0      -> villager
 *   1..15  -> werewolf; the number is your partner's seat + 1
 */
export const VILLAGER_CARD = 0;
export function partnerFromCard(card: number): number | null {
  return card === VILLAGER_CARD ? null : card - 1;
}

/** Table phases, in the same order as the Solidity enum. */
export const PHASES = ["None", "Filling", "Night", "Revealing", "Settled", "Cancelled", "Aborted"] as const;
export type Phase = (typeof PHASES)[number];

/** Seat states, in the same order as the Solidity enum. */
export const SEAT_STATES = ["Empty", "Pending", "Confirmed"] as const;
export type SeatState = (typeof SEAT_STATES)[number];

/** Formats base units as cUSDT with up to 6 decimals, trimming zeros: 10_250_000n -> "10.25". */
export function formatCusdt(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / UNIT;
  const frac = (abs % UNIT).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}
