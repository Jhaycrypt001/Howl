#!/usr/bin/env bash
# The 3D village's textures (Stage 4), made from the same source art as scripts/art.sh.
#
# Two jobs:
# - The mask atlas. Fifteen figures wear fifteen different masks, and one texture holding all of
#   them is one draw call for every face at the table, instead of fifteen. The cells are the first
#   fifteen of MASKS in web/src/art.ts, in that order (seat 1 is cell 0), five across and three
#   down, 256px each. The two spare masks are painted scenes, not cut-outs, and are left out.
# - Small copies of the tileable textures. The 2D site shows them at 1024px; in the scene a cottage
#   wall is a few hundred pixels tall at most, and a 512px tile repeated is sharp enough there and a
#   quarter of the bytes. The whole scene has a ~5 MB budget (BUILD-PLAN Gate 4).
set -euo pipefail
SRC="/c/Users/USER/howl/howl images"
OUT="/c/Users/USER/howl/web/public/art/3d"
mkdir -p "$OUT"

# Same order as the first fifteen of MASKS in web/src/art.ts. Do not reorder: a seat's mask is part
# of the game's vocabulary.
MASKS=(
  "Ornate Raven Feather Mask.png"
  "Ornate Gilded Stag Mask.png"
  "Ornate Mothwood Spirit Mask.png"
  "Ornate Weathered Gilded Sun Mask.png"
  "Antique Verdigris Toad Mask.png"
  "Golden Straw Ram Mask with Red Ribbon.png"
  "Iridescent Scarab Horn Mask.png"
  "Moss-Crowned Fungal Forest Spirit Mask.png"
  "Ornate Weathered Rooster Mask.png"
  "Ancient Spiral-Etched Bone Mask.png"
  "Glowing Paper Lantern Mask.png"
  "Weathered Blue Fish Mask Against Black.png"
  "Amber Honeycomb Wax Mask.png"
  "Creepy Patchwork Button-Eyed Doll Mask.png"
  "Weathered Ritual Hare Mask.png"
)
COLS=5; CELL=256
args=(); chains=""; layout=""; labels=""
for i in "${!MASKS[@]}"; do
  args+=(-i "$SRC/${MASKS[$i]}")
  chains+="[$i:v]scale=${CELL}:${CELL}:flags=lanczos,format=rgba[m$i];"
  labels+="[m$i]"
  layout+="$(( (i % COLS) * CELL ))_$(( (i / COLS) * CELL ))|"
done
n=${#MASKS[@]}
layout="${layout%|}"
ffmpeg -v error -y "${args[@]}" -filter_complex "${chains}${labels}xstack=inputs=${n}:layout=${layout}:fill=black@0.0,format=rgba" \
  -frames:v 1 -c:v libwebp -quality 88 -compression_level 6 "$OUT/masks.webp"
printf "%-24s %s\n" "masks.webp" "$(du -h "$OUT/masks.webp" | cut -f1)"

tex() {
  local out="$1" src="$2" w="$3" q="$4"
  ffmpeg -v error -y -i "$SRC/$src" -vf "scale=${w}:-1:flags=lanczos" -c:v libwebp -quality "$q" -compression_level 6 "$OUT/$out"
  printf "%-24s %s\n" "$out" "$(du -h "$OUT/$out" | cut -f1)"
}
tex "ground.webp" "Frost-Dusted Forest Floor Texture.png" 512 80
tex "thatch.webp" "Layered Rustic Thatch Texture.png"     512 80
tex "bark.webp"   "Rugged Pine Bark Texture.png"           512 80
tex "planks.webp" "Weathered Rustic Barn Wood Planks.png"  512 80
tex "burlap.webp" "Rustic Woven Burlap Texture.png"        512 80
echo "total: $(du -sh "$OUT" | cut -f1)"
