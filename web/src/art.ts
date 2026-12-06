// Every image the site uses, named once.
//
// The seat masks are an ordered list because a seat number has to map to the same mask every
// time a player loads the page -- seat 7 is the raven on your screen and on mine, or the table
// cannot talk about "the raven" at all. The order is therefore part of the game's vocabulary
// and must not be shuffled for looks.
export const ART = {
  owl: "/art/owl.webp",
  char: {
    // Both cut by scripts/cutout.mjs. `owlPerch` is the portrait with its flat crop faded out, for
    // anywhere the bird sits on a lit scene; `owlFly` is the wings-spread pose from the turnaround
    // sheet, which the perched owl turns into the moment it leaves the ground.
    owlPerch: "/art/char/owl-perch.webp",
    owlFly: "/art/char/owl-fly.webp",
    owlTurn: "/art/char/owl-turn.webp",
    seekers: "/art/char/seekers.webp",
    wanderer: "/art/char/wanderer.webp",
    wolfTurn: "/art/char/wolf-turn.webp",
    wolfFace: "/art/char/wolf-face.webp",
  },
  scene: {
    village: "/art/scene/village.webp",
    lantern: "/art/scene/lantern.webp",
    triptych: "/art/scene/triptych.webp",
  },
  tex: {
    frost: "/art/tex/frost.webp",
    thatch: "/art/tex/thatch.webp",
    bark: "/art/tex/bark.webp",
    burlap: "/art/tex/burlap.webp",
    planks: "/art/tex/planks.webp",
  },
} as const;

export interface Mask {
  readonly id: string;
  readonly name: string;
  readonly src: string;
}

/** Seventeen masks for fifteen seats: two spare, so a table never runs out and the set can lose
 *  one to a licence or a redraw without renumbering every seat in the game. The first fifteen are
 *  the seats' masks, in seat order, and the 3D village's mask atlas (scripts/art3d.sh) holds exactly
 *  those fifteen, in this order. */
export const MASKS: readonly Mask[] = [
  { id: "raven", name: "The Raven", src: "/art/masks/raven.webp" },
  { id: "stag", name: "The Stag", src: "/art/masks/stag.webp" },
  { id: "moth", name: "The Mothwood", src: "/art/masks/moth.webp" },
  { id: "sun", name: "The Gilded Sun", src: "/art/masks/sun.webp" },
  { id: "toad", name: "The Verdigris Toad", src: "/art/masks/toad.webp" },
  { id: "ram", name: "The Straw Ram", src: "/art/masks/ram.webp" },
  { id: "scarab", name: "The Scarab", src: "/art/masks/scarab.webp" },
  { id: "fungal", name: "The Forest Spirit", src: "/art/masks/fungal.webp" },
  { id: "rooster", name: "The Rooster", src: "/art/masks/rooster.webp" },
  { id: "bone", name: "The Spiral Bone", src: "/art/masks/bone.webp" },
  { id: "lantern", name: "The Paper Lantern", src: "/art/masks/lantern.webp" },
  { id: "fish", name: "The Blue Fish", src: "/art/masks/fish.webp" },
  { id: "honeycomb", name: "The Honeycomb", src: "/art/masks/honeycomb.webp" },
  { id: "doll", name: "The Button Doll", src: "/art/masks/doll.webp" },
  { id: "hare-ritual", name: "The Ritual Hare", src: "/art/masks/hare-ritual.webp" },
  // The two spares. Both are painted scenes with a mask in them rather than cut-out masks, so a
  // figure in the 3D village could not wear them: they stay last, where no seat reaches.
  { id: "hare-moon", name: "The Moon Hare", src: "/art/masks/hare-moon.webp" },
  { id: "owlwood", name: "The Owlwood", src: "/art/masks/owlwood.webp" },
];

/** How many masks the seats wear, and the 3D atlas holds. */
export const SEAT_MASKS = 15;

/** Seat 1 is MASKS[0]. */
export function maskForSeat(seat: number): Mask {
  // Non-null: MASKS is a non-empty literal and the modulo is in range. `noUncheckedIndexedAccess`
  // cannot see that, and an exception here would blank a whole seat ring over a typing rule.
  return MASKS[(seat - 1) % SEAT_MASKS] as Mask;
}
