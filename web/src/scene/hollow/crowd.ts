// Everyone else walking the Hollow, as the presence feed last heard them, smoothed.
//
// Ids are the server's small numbers for this visit, never an X account or a wallet. The feed
// (scene/hollow/presence.ts) writes here; the figures read it every frame.

export interface Peer {
  id: number;
  name: string;
  /** A cell of the mask atlas, 0..14. */
  mask: number;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  /** 0 standing, 1 sitting. */
  sit: number;
  /** The seat they're on or walking to. */
  seat: { table: number; i: number } | null;
  emote: 0 | 1 | 2;
  /** When the emote began, on `clock()`. */
  emoteAt: number;
}

export const peers = new Map<number, Peer>();
