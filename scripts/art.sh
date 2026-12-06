#!/usr/bin/env bash
# Turns the raw concept PNGs into web assets.
#
# The source folder is 84MB of lossless PNG. That is a fine archive and a terrible website: the
# landing page alone would pull more bytes than a feature film trailer before it drew a frame.
# Everything here is WebP, sized for the job it actually does on screen -- a mask drawn at 96px
# in a seat ring does not need 1254px of detail, but the owl on the entry screen does.
#
# Alpha matters: the owl and every mask are cut out, so they must keep their transparency.
# ffmpeg's libwebp carries rgba through; the rgb24 sources (textures, scenes) do not need it.
set -euo pipefail
SRC="/c/Users/USER/howl/howl images"
OUT="/c/Users/USER/howl/web/public/art"
mkdir -p "$OUT/masks" "$OUT/tex" "$OUT/scene" "$OUT/char"

# name|source|width|quality
conv() {
  local out="$1" src="$2" w="$3" q="$4"
  ffmpeg -v error -y -i "$SRC/$src" -vf "scale=${w}:-1:flags=lanczos" -c:v libwebp -quality "$q" -compression_level 6 "$OUT/$out"
  printf "%-34s %s\n" "$out" "$(du -h "$OUT/$out" | cut -f1)"
}

echo "--- the owl: the hero of the entry, so it keeps its resolution ---"
conv "owl.webp"              "Mystical Keyhole Owl Portrait.png"            1024 92
conv "char/owl-turn.webp"    "Weathered Owl Creature Turnaround.png"        1536 86

echo "--- characters ---"
conv "char/seekers.webp"     "Hooded Seekers Character Lineup.png"          1536 86
conv "char/wanderer.webp"    "Hooded Wanderer Character Turnaround.png"     1536 86
conv "char/wolf-turn.webp"   "Hooded Werewolf Turnaround Concept Sheet.png" 1536 86
conv "char/wolf-face.webp"   "Fierce Ember-Eyed Werewolf Portrait.png"      1024 88

echo "--- scenes: the motion background plates ---"
conv "scene/village.webp"    "Blood Moon Ritual in the Forest Village.png"  1920 84
conv "scene/lantern.webp"    "Moonlit Lantern in the Haunted Forest.png"    1920 84
conv "scene/triptych.webp"   "Moonlit Werewolf Transformation Triptych.png" 1920 84

echo "--- textures: tileable, so no alpha and a smaller box ---"
conv "tex/frost.webp"        "Frost-Dusted Forest Floor Texture.png"        1024 82
conv "tex/thatch.webp"       "Layered Rustic Thatch Texture.png"            1024 82
conv "tex/bark.webp"         "Rugged Pine Bark Texture.png"                 1024 82
conv "tex/burlap.webp"       "Rustic Woven Burlap Texture.png"              1024 82
conv "tex/planks.webp"       "Weathered Rustic Barn Wood Planks.png"        1024 82

echo "--- the 17 masks: one per seat, drawn small, so 512 is generous ---"
conv "masks/honeycomb.webp"  "Amber Honeycomb Wax Mask.png"                 512 88
conv "masks/bone.webp"       "Ancient Spiral-Etched Bone Mask.png"          512 88
conv "masks/toad.webp"       "Antique Verdigris Toad Mask.png"              512 88
conv "masks/doll.webp"       "Creepy Patchwork Button-Eyed Doll Mask.png"   512 88
conv "masks/hare-moon.webp"  "Crimson Moon Hare Mask.png"                   512 88
conv "masks/owlwood.webp"    "Crimson Owlwood Mask of the Night.png"        512 88
conv "masks/lantern.webp"    "Glowing Paper Lantern Mask.png"               512 88
conv "masks/ram.webp"        "Golden Straw Ram Mask with Red Ribbon.png"    512 88
conv "masks/scarab.webp"     "Iridescent Scarab Horn Mask.png"              512 88
conv "masks/fungal.webp"     "Moss-Crowned Fungal Forest Spirit Mask.png"   512 88
conv "masks/stag.webp"       "Ornate Gilded Stag Mask.png"                  512 88
conv "masks/moth.webp"       "Ornate Mothwood Spirit Mask.png"              512 88
conv "masks/raven.webp"      "Ornate Raven Feather Mask.png"                512 88
conv "masks/sun.webp"        "Ornate Weathered Gilded Sun Mask.png"         512 88
conv "masks/rooster.webp"    "Ornate Weathered Rooster Mask.png"            512 88
conv "masks/fish.webp"       "Weathered Blue Fish Mask Against Black.png"   512 88
conv "masks/hare-ritual.webp" "Weathered Ritual Hare Mask.png"              512 88

echo
echo "total: $(du -sh "$OUT" | cut -f1)  (source was $(du -sh "$SRC" | cut -f1))"
