// The Hollow: the clearing you walk between games. Its landmarks, a fire ring for every open table,
// everyone in it, and the rig that moves you and the camera.
//
// It shares the scene with the Village Square (the sky, the ground, the pines and the cottages are
// drawn once for both); Scene.tsx shows one place or the other.
import { useFrame } from "@react-three/fiber";
import type * as THREE from "three";
import type { Textures } from "../mats.ts";
import { stage } from "../stage.ts";
import { Landmarks } from "./Landmarks.tsx";
import { Presence } from "./presence.ts";
import { Rings } from "./Rings.tsx";
import { Walkers } from "./Walkers.tsx";
import { stepCamera, stepWalk } from "./walk.ts";

/** Moves you, then the camera after you: before anything that reads where you are draws. */
function PlayerRig() {
  useFrame((state, dt) => {
    if (stage.place !== "hollow") return;
    stepWalk(dt);
    stepCamera(state.camera as THREE.PerspectiveCamera, state.size, dt);
  }, -10);
  return null;
}

export function Hollow({ tex }: { tex: Textures }) {
  return (
    <>
      <PlayerRig />
      <Presence />
      <Landmarks tex={tex} />
      <Rings tex={tex} />
      <Walkers tex={tex} />
    </>
  );
}
