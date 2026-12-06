// The finish on the picture, on desktops only: the fire and the wolves' eyes bloom, the colour is
// graded a touch cooler, and the corners fall away. Tone mapping happens here, once, at
// the end, so the bloom sees the fire's real brightness.
//
// Phones skip all of it (and the renderer tone-maps by itself), as does ?nofx.
import { Bloom, BrightnessContrast, EffectComposer, HueSaturation, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";

export default function PostFX() {
  return (
    <EffectComposer multisampling={4} enableNormalPass={false}>
      <Bloom mipmapBlur levels={4} luminanceThreshold={0.82} luminanceSmoothing={0.2} intensity={0.85} radius={0.7} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      <HueSaturation saturation={-0.12} />
      <BrightnessContrast brightness={0} contrast={0.06} />
      <Vignette offset={0.3} darkness={0.5} />
    </EffectComposer>
  );
}
