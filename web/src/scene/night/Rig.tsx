// The Night's frame, before anything that reads where people stand draws: you, then everyone else,
// then the camera after you while you're up. Sitting back down hands the camera to the square's own
// rig, which eases from wherever this one left it rather than cutting. The corner map is drawn here
// too: it lags the camera by a frame while you sit, which nobody can see.
import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import type * as THREE from "three";
import { easeBack } from "../camera.tsx";
import { seedFollow, stepFollow } from "../hollow/walk.ts";
import { stage } from "../stage.ts";
import { stepBodies } from "./bodies.ts";
import { drawMap } from "./Map.tsx";
import { stepNightWalk, you } from "./walk.ts";

export function NightRig() {
  const was = useRef(false);
  useFrame((state, dt) => {
    stepNightWalk(dt);
    stepBodies(dt);
    if (stage.place !== "square") {
      was.current = false;
      return;
    }
    const camera = state.camera as THREE.PerspectiveCamera;
    if (you.up) {
      if (!was.current) seedFollow(camera, you);
      stepFollow(camera, state.size, dt, you, !you.sitting, true, "square");
    } else if (was.current) easeBack();
    was.current = you.up;
    drawMap(camera);
  }, -10);
  return null;
}
