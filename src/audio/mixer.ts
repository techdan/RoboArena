/**
 * The mixing desk every sound passes through:
 *
 *   effects ─┬──────────┐
 *            └─ echo ───┤
 *   interface ──────────┴─ master ─ levelling ─ limiter ─ ceiling ─ speakers
 *
 * The levelling and limiter hold a crowded battle together. The ceiling is what
 * guarantees no clipping: its curve is flat above the limit, so nothing louder
 * can come out however much goes in. Built from the common part of the live and
 * offline contexts, so the review page can measure the real thing.
 */

import { createSoundRandom } from "./random";
import { decay, filtered, SAMPLE_RATE, silence, whiteNoise, type Signal } from "./synth/dsp";

/** The loudest level that can leave the mixer, as a fraction of full scale (-1 dB). */
export const OUTPUT_CEILING = 0.89;

export interface Mixer {
  readonly effects: GainNode;
  readonly echo: GainNode;
  readonly interface: GainNode;
  readonly master: GainNode;
  /** Disconnects every node the mixer made. */
  dispose(): void;
}

/** Straight up to 70% of the ceiling, then rounds off to meet it. */
export const ceilingCurve = (points = 4097): Float32Array<ArrayBuffer> => {
  const curve = new Float32Array(points);
  const knee = OUTPUT_CEILING * 0.7;
  const room = OUTPUT_CEILING - knee;
  for (let index = 0; index < points; index += 1) {
    const input = (index / (points - 1)) * 2 - 1;
    const size = Math.abs(input);
    const out = size <= knee ? size : knee + room * Math.tanh((size - knee) / room);
    curve[index] = Math.sign(input) * out;
  }
  return curve;
};

/** The same sound at another sample rate; the echo is soft enough for straight lines. */
const resampled = (input: Signal, rate: number): Signal => {
  if (rate === SAMPLE_RATE) return input;
  const step = SAMPLE_RATE / rate;
  return Float32Array.from({ length: Math.floor(input.length / step) }, (_, index) => {
    const at = index * step;
    const before = Math.floor(at);
    const left = input[before] ?? 0;
    return left + ((input[before + 1] ?? 0) - left) * (at - before);
  });
};

/**
 * The arena's own echo: a few hard returns off concrete walls, then a short wash
 * that loses its brightness first. Left and right differ, which gives width.
 *
 * `rate` must be the device's own: a browser converts ordinary sounds for us but
 * refuses an echo at any other rate, and most devices do not run at 44.1 kHz.
 */
export const arenaEcho = (rate: number): readonly [Signal, Signal] => {
  const side = (seed: string, shift: number): Signal => {
    const random = createSoundRandom(seed);
    const out = silence(1.15);
    const wash = filtered(
      whiteNoise(random, 1.15),
      "low",
      (time) => 900 + 5200 * Math.exp(-time * 5),
    );
    for (let index = 0; index < out.length; index += 1) {
      const time = index / SAMPLE_RATE;
      out[index] = wash[index]! * decay(time, 1) * Math.min(1, time / 0.02) * 0.5;
    }
    for (const [at, level] of [
      [0.019, 0.8],
      [0.033, 0.62],
      [0.052, 0.5],
      [0.079, 0.34],
    ] as const) {
      const start = Math.round((at + shift * (0.5 + random())) * SAMPLE_RATE);
      // A spread of a few samples: a wall is not a mirror.
      for (let index = 0; index < 24; index += 1)
        out[start + index] = out[start + index]! + (random() * 2 - 1) * level * (1 - index / 24);
    }
    // Unit energy, so the echo's level is set by how much is sent to it.
    const finished = resampled(out, rate);
    let energy = 0;
    for (const value of finished) energy += value * value;
    const scale = 1 / Math.sqrt(energy);
    return finished.map((value) => value * scale);
  };
  return [side("echo-left", 0.0016), side("echo-right", 0.0034)];
};

interface CompressorSettings {
  readonly threshold: number;
  readonly knee: number;
  readonly ratio: number;
  readonly attack: number;
  readonly release: number;
}

/**
 * `DynamicsCompressorNode` turns its output up by (1 / its gain at full scale) ^
 * 0.6 of its own accord. Returns the level that undoes this, so quiet sounds
 * leave a compressor exactly as loud as they entered.
 */
export const makeupTrim = ({
  threshold,
  knee,
  ratio,
}: Pick<CompressorSettings, "threshold" | "knee" | "ratio">): number => {
  // Above the knee the curve is a straight line of slope 1/ratio; the knee itself
  // is treated as a quadratic bend, close to what browsers do.
  const atTop = threshold + knee * (0.5 + 0.5 / ratio);
  const full = atTop - (threshold + knee) / ratio;
  return Math.pow(10, (full * 0.6) / 20);
};

/** A compressor with the browser's own boost taken straight back out. */
const createCompressor = (
  context: BaseAudioContext,
  settings: CompressorSettings,
): { readonly input: DynamicsCompressorNode; readonly output: GainNode } => {
  const input = context.createDynamicsCompressor();
  input.threshold.value = settings.threshold;
  input.knee.value = settings.knee;
  input.ratio.value = settings.ratio;
  input.attack.value = settings.attack;
  input.release.value = settings.release;
  const output = context.createGain();
  output.gain.value = makeupTrim(settings);
  input.connect(output);
  return { input, output };
};

export const createMixer = (context: BaseAudioContext, destination: AudioNode): Mixer => {
  const effects = context.createGain();
  const echo = context.createGain();
  const controls = context.createGain();
  const master = context.createGain();

  const room = context.createConvolver();
  room.normalize = false;
  const [left, right] = arenaEcho(context.sampleRate);
  const impulse = context.createBuffer(2, left.length, context.sampleRate);
  impulse.copyToChannel(left, 0);
  impulse.copyToChannel(right, 1);
  room.buffer = impulse;

  // Gently evens out a busy moment. A single shot passes almost untouched, so a
  // blast still stands above gunfire.
  const levelling = createCompressor(context, {
    threshold: -11,
    knee: 8,
    ratio: 2,
    attack: 0.008,
    release: 0.16,
  });
  const limiter = createCompressor(context, {
    threshold: -3.5,
    knee: 0,
    ratio: 20,
    attack: 0.001,
    release: 0.09,
  });

  const ceiling = context.createWaveShaper();
  ceiling.curve = ceilingCurve();
  // Oversampling would let its own filter ripple past the ceiling.
  ceiling.oversample = "none";

  effects.connect(master);
  echo.connect(room).connect(effects);
  controls.connect(master);
  master.connect(levelling.input);
  levelling.output.connect(limiter.input);
  limiter.output.connect(ceiling).connect(destination);

  const nodes = [
    effects,
    echo,
    controls,
    master,
    room,
    levelling.input,
    levelling.output,
    limiter.input,
    limiter.output,
    ceiling,
  ];
  return {
    effects,
    echo,
    interface: controls,
    master,
    dispose: () => {
      for (const node of nodes) node.disconnect();
    },
  };
};
