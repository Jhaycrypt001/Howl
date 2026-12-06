// The square's sound, made in WebAudio: no recordings, no voice.
//
// Off until you turn it on, and then it starts only on a tap or a key, as browsers ask. Wind that
// follows the gusts in the pines, the fire, crickets. The Owl's four calls. A soft thunk when a seal
// lands, a pad when a Moon rises, a tick for the last ten seconds, a howl when a wolf is unmasked,
// the murmur of someone talking, coins.
import { stage } from "./stage.ts";

export type Call = "calm" | "low" | "urgent" | "fall";

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let verb: ConvolverNode | null = null;
let verbIn: GainNode | null = null;
let noise: AudioBuffer | null = null;
let amb: { wind: GainNode; windF: BiquadFilterNode; fire: GainNode; crickets: GainNode } | null = null;

/** Seeded, so the fire crackles the same way for everyone. */
function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buffer(c: AudioContext, secs: number, ch: number, fill: (data: Float32Array, rate: number, ch: number) => void): AudioBuffer {
  const b = c.createBuffer(ch, Math.floor(secs * c.sampleRate), c.sampleRate);
  for (let k = 0; k < ch; k++) fill(b.getChannelData(k), c.sampleRate, k);
  return b;
}

function loop(c: AudioContext, b: AudioBuffer, out: AudioNode): void {
  const s = c.createBufferSource();
  s.buffer = b;
  s.loop = true;
  s.connect(out);
  s.start();
}

function build(c: AudioContext): void {
  master = c.createGain();
  master.gain.value = 0;
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.ratio.value = 4;
  master.connect(comp).connect(c.destination);

  // A night's worth of space: a stereo tail of decaying noise, for the Owl and the howls.
  verb = c.createConvolver();
  const r = rand(7);
  verb.buffer = buffer(c, 2.6, 2, (d, rate) => {
    for (let i = 0; i < d.length; i++) d[i] = (r() * 2 - 1) * Math.pow(1 - i / d.length, 2.6) * Math.exp(-i / (rate * 0.7));
  });
  verbIn = c.createGain();
  verbIn.gain.value = 0.32;
  verbIn.connect(verb).connect(master);

  const rn = rand(11);
  noise = buffer(c, 3, 1, (d) => {
    for (let i = 0; i < d.length; i++) d[i] = rn() * 2 - 1;
  });

  // wind: brown-ish noise through a band that moves with the gusts
  const rw = rand(13);
  const brown = buffer(c, 6, 1, (d) => {
    let last = 0;
    for (let i = 0; i < d.length; i++) {
      last = (last + 0.02 * (rw() * 2 - 1)) / 1.02;
      d[i] = last * 3.2;
    }
  });
  const windF = c.createBiquadFilter();
  windF.type = "bandpass";
  windF.frequency.value = 420;
  windF.Q.value = 0.6;
  const wind = c.createGain();
  wind.gain.value = 0;
  windF.connect(wind).connect(master);
  loop(c, brown, windF);

  // the fire: a low roar and crackles, irregular enough that the loop doesn't show
  const rf = rand(17);
  const crackle = buffer(c, 7.3, 1, (d, rate) => {
    let roar = 0;
    for (let i = 0; i < d.length; i++) {
      roar = (roar + 0.04 * (rf() * 2 - 1)) / 1.04;
      d[i] = roar * 0.9;
    }
    const pops = Math.floor(7.3 * 16);
    for (let p = 0; p < pops; p++) {
      const at = Math.floor(rf() * (d.length - rate * 0.02));
      const len = Math.floor(rate * (0.002 + rf() * 0.012));
      const amp = Math.pow(rf(), 2.2) * 0.9;
      for (let i = 0; i < len; i++) d[at + i] = (d[at + i] ?? 0) + (rf() * 2 - 1) * amp * Math.exp(-i / (len * 0.25));
    }
  });
  const fireF = c.createBiquadFilter();
  fireF.type = "highshelf";
  fireF.frequency.value = 2500;
  fireF.gain.value = -6;
  const fire = c.createGain();
  fire.gain.value = 0;
  fireF.connect(fire).connect(master);
  loop(c, crackle, fireF);

  // crickets: two voices chirping on their own rhythms, far off to either side
  const crickets = c.createGain();
  crickets.gain.value = 0;
  crickets.connect(master);
  const chirp = buffer(c, 5.1, 2, (d, rate, ch) => {
    const f = ch === 0 ? 4550 : 4810;
    const period = ch === 0 ? 0.86 : 1.13;
    for (let at = ch * 0.31; at < 5.1 - 0.2; at += period) {
      for (let k = 0; k < 3; k++) {
        const s0 = Math.floor((at + k * 0.045) * rate);
        const len = Math.floor(0.026 * rate);
        for (let i = 0; i < len; i++) {
          const env = Math.sin((Math.PI * i) / len);
          d[s0 + i] = (d[s0 + i] ?? 0) + Math.sin((2 * Math.PI * f * i) / rate) * env * 0.35;
        }
      }
    }
  });
  loop(c, chirp, crickets);

  amb = { wind, windF, fire, crickets };
}

/** Starts sound, if it's on: call from a tap or a key. Safe to call again and again. */
export function wake(): void {
  if (stage.muted) return;
  if (!ctx) {
    try {
      ctx = new AudioContext();
    } catch {
      return;
    }
    build(ctx);
  }
  if (ctx.state === "suspended") void ctx.resume();
  master?.gain.setTargetAtTime(0.85, ctx.currentTime, 0.3);
}

/** Sound off: faded out, then the context sleeps until it's wanted again. */
export function hush(): void {
  if (!ctx || !master) return;
  master.gain.setTargetAtTime(0, ctx.currentTime, 0.08);
  const c = ctx;
  setTimeout(() => {
    if (stage.muted && c.state === "running") void c.suspend();
  }, 600);
}

const live = (): AudioContext | null => (ctx && master && !stage.muted && ctx.state === "running" ? ctx : null);

/** Every frame: the ambience follows the wind, the fire and the moment. */
export function ambience(gust: number, fire: number, night: boolean): void {
  const c = live();
  if (!c || !amb) return;
  const t = c.currentTime;
  amb.wind.gain.setTargetAtTime(0.05 + gust * 0.12, t, 0.4);
  amb.windF.frequency.setTargetAtTime(300 + gust * 420, t, 0.6);
  amb.fire.gain.setTargetAtTime(0.1 + 0.09 * Math.min(2, fire), t, 0.3);
  amb.crickets.gain.setTargetAtTime(night ? 0.028 : 0.04, t, 1.5);
}

/* --- one-shots ------------------------------------------------------------------------------- */

function env(c: AudioContext, at: number, peak: number, attack: number, hold: number, release: number): GainNode {
  const g = c.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(peak, at + attack);
  g.gain.setValueAtTime(peak, at + attack + hold);
  g.gain.setTargetAtTime(0, at + attack + hold, release / 4);
  return g;
}

function panTo(c: AudioContext, pan: number): AudioNode {
  const p = c.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan));
  p.connect(master as GainNode);
  return p;
}

/** One hoot: a breathy sine that bends down, with a little throat in it. */
function hoot(c: AudioContext, at: number, f0: number, f1: number, dur: number, peak: number, out: AudioNode): void {
  const o = c.createOscillator();
  o.type = "sine";
  o.frequency.setValueAtTime(f0, at);
  o.frequency.exponentialRampToValueAtTime(f1, at + dur);
  const vib = c.createOscillator();
  vib.frequency.value = 5.2;
  const vibG = c.createGain();
  vibG.gain.value = f0 * 0.012;
  vib.connect(vibG).connect(o.frequency);
  const h2 = c.createOscillator();
  h2.type = "sine";
  h2.frequency.setValueAtTime(f0 * 2, at);
  h2.frequency.exponentialRampToValueAtTime(f1 * 2, at + dur);
  const h2g = c.createGain();
  h2g.gain.value = 0.1;
  const g = env(c, at, peak, Math.min(0.07, dur * 0.25), dur * 0.45, dur * 0.6);
  const lp = c.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 1400;
  o.connect(g);
  h2.connect(h2g).connect(g);
  // the breath
  if (noise) {
    const n = c.createBufferSource();
    n.buffer = noise;
    const bp = c.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = f0;
    bp.Q.value = 5;
    const ng = c.createGain();
    ng.gain.value = 0.5;
    n.connect(bp).connect(ng).connect(g);
    n.start(at, Math.random() * 2, dur + 0.6);
  }
  g.connect(lp).connect(out);
  if (verbIn) lp.connect(verbIn);
  const end = at + dur * 1.6 + 0.4;
  for (const s of [o, vib, h2]) {
    s.start(at);
    s.stop(end);
  }
}

/** The Owl. It sits a little to the left of most views, up in its tree. */
export function owlCall(kind: Call): void {
  const c = live();
  if (!c) return;
  const at = c.currentTime + 0.05;
  const out = panTo(c, -0.35);
  if (kind === "calm") {
    hoot(c, at, 395, 352, 0.3, 0.32, out);
    hoot(c, at + 0.46, 372, 318, 0.55, 0.36, out);
  } else if (kind === "low") {
    hoot(c, at, 300, 252, 1.05, 0.42, out);
  } else if (kind === "urgent") {
    for (let k = 0; k < 3; k++) hoot(c, at + k * 0.19, 440, 405, 0.12, 0.3, out);
  } else {
    hoot(c, at, 540, 225, 1.7, 0.38, out);
  }
}

/** A seal landing: a low knock, from the sealer's side of the fire. */
export function thunk(pan: number): void {
  const c = live();
  if (!c) return;
  const at = c.currentTime + 0.01;
  const out = panTo(c, pan * 0.7);
  const o = c.createOscillator();
  o.frequency.setValueAtTime(120, at);
  o.frequency.exponentialRampToValueAtTime(46, at + 0.2);
  const g = env(c, at, 0.5, 0.004, 0.03, 0.28);
  o.connect(g).connect(out);
  o.start(at);
  o.stop(at + 0.5);
  if (noise) {
    const n = c.createBufferSource();
    n.buffer = noise;
    const lp = c.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 900;
    const ng = env(c, at, 0.25, 0.002, 0.01, 0.06);
    n.connect(lp).connect(ng).connect(out);
    n.start(at, Math.random() * 2, 0.15);
  }
}

/** A Moon rising: a slow, low chord, darker for each Moon. */
export function moonPad(moon: number): void {
  const c = live();
  if (!c) return;
  const at = c.currentTime + 0.02;
  const chords: Record<number, number[]> = { 1: [110, 164.8, 261.6], 2: [98, 146.8, 233.1], 3: [82.4, 123.5, 196] };
  const notes = chords[moon] ?? chords[1]!;
  const lp = c.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.setValueAtTime(380, at);
  lp.frequency.linearRampToValueAtTime(1300, at + 1.6);
  lp.frequency.setTargetAtTime(420, at + 2.2, 1.2);
  const g = env(c, at, 0.16, 1.3, 1.6, 3.2);
  lp.connect(g).connect(master as GainNode);
  if (verbIn) g.connect(verbIn);
  for (const f of notes) {
    for (const det of [-7, 7]) {
      const o = c.createOscillator();
      o.type = "sawtooth";
      o.frequency.value = f;
      o.detune.value = det;
      o.connect(lp);
      o.start(at);
      o.stop(at + 7);
    }
  }
}

/** The last ten seconds of a Moon. */
export function tick(last: boolean): void {
  const c = live();
  if (!c) return;
  const at = c.currentTime + 0.005;
  const o = c.createOscillator();
  o.type = "square";
  o.frequency.value = last ? 1760 : 1320;
  const bp = c.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = last ? 1760 : 1320;
  bp.Q.value = 8;
  const g = env(c, at, last ? 0.2 : 0.12, 0.002, 0.012, 0.05);
  o.connect(bp).connect(g).connect(master as GainNode);
  o.start(at);
  o.stop(at + 0.15);
}

/** A wolf, unmasked. Built from a saw and two formants: a voice, but nobody's. */
export function howl(pan: number): void {
  const c = live();
  if (!c) return;
  const at = c.currentTime + 0.02;
  const out = panTo(c, pan * 0.6);
  const o = c.createOscillator();
  o.type = "sawtooth";
  o.frequency.setValueAtTime(290, at);
  o.frequency.exponentialRampToValueAtTime(520, at + 0.55);
  o.frequency.linearRampToValueAtTime(575, at + 1.7);
  o.frequency.exponentialRampToValueAtTime(360, at + 2.7);
  const vib = c.createOscillator();
  vib.frequency.value = 5.4;
  const vibG = c.createGain();
  vibG.gain.setValueAtTime(0, at);
  vibG.gain.linearRampToValueAtTime(9, at + 1.8);
  vib.connect(vibG).connect(o.frequency);
  const sum = c.createGain();
  for (const [f, q, k] of [
    [760, 6, 1],
    [1180, 7, 0.6],
  ] as const) {
    const bp = c.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = f;
    bp.Q.value = q;
    const gk = c.createGain();
    gk.gain.value = k;
    o.connect(bp).connect(gk).connect(sum);
  }
  const body = c.createOscillator();
  body.type = "sine";
  body.frequency.setValueAtTime(290, at);
  body.frequency.exponentialRampToValueAtTime(520, at + 0.55);
  body.frequency.linearRampToValueAtTime(575, at + 1.7);
  body.frequency.exponentialRampToValueAtTime(360, at + 2.7);
  const bodyG = c.createGain();
  bodyG.gain.value = 0.35;
  body.connect(bodyG).connect(sum);
  const g = env(c, at, 0.55, 0.35, 1.7, 1.2);
  sum.connect(g).connect(out);
  if (verbIn) g.connect(verbIn);
  for (const s of [o, vib, body]) {
    s.start(at);
    s.stop(at + 4.2);
  }
}

/** Somebody talking at the fire: a few syllables of nothing, from their side. */
export function murmur(pan: number): void {
  const c = live();
  if (!c || !noise) return;
  const at = c.currentTime + 0.01;
  const out = panTo(c, pan * 0.8);
  const n = c.createBufferSource();
  n.buffer = noise;
  const bp = c.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = 520 + Math.random() * 260;
  bp.Q.value = 2.2;
  const g = c.createGain();
  g.gain.setValueAtTime(0, at);
  const syll = 3 + Math.floor(Math.random() * 3);
  let s = at;
  for (let k = 0; k < syll; k++) {
    const len = 0.09 + Math.random() * 0.1;
    g.gain.linearRampToValueAtTime(0.06 + Math.random() * 0.03, s + len * 0.3);
    g.gain.linearRampToValueAtTime(0.005, s + len);
    s += len + 0.03;
  }
  n.connect(bp).connect(g).connect(out);
  n.start(at, Math.random() * 2, s - at + 0.1);
}

/** A coin landing at a winner's feet. */
export function coin(pan: number): void {
  const c = live();
  if (!c) return;
  const at = c.currentTime + 0.005;
  const out = panTo(c, pan * 0.7);
  for (const [f, k] of [
    [2093, 0.1],
    [3165, 0.06],
    [4410, 0.03],
  ] as const) {
    const o = c.createOscillator();
    o.frequency.value = f * (0.99 + Math.random() * 0.02);
    const g = env(c, at, k, 0.002, 0.01, 0.4);
    o.connect(g).connect(out);
    o.start(at);
    o.stop(at + 0.6);
  }
}
