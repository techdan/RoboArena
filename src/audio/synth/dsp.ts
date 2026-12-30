/**
 * Building blocks for the generated effects: noise, filters, envelopes, struck
 * metal and mixing, all on plain sample arrays.
 *
 * Nothing here touches the Web Audio API, so the same code makes the sounds in a
 * browser, in a test and in the script that writes them to files.
 */

import { between, type RandomSource } from "../random";

/** Samples per second of every generated effect. Browsers resample as needed. */
export const SAMPLE_RATE = 44_100;

export type Signal = Float32Array<ArrayBuffer>;

const TAU = Math.PI * 2;

export const samplesIn = (seconds: number): number =>
  Math.max(1, Math.round(seconds * SAMPLE_RATE));

export const silence = (seconds: number): Signal => new Float32Array(samplesIn(seconds));

/** Fills a new signal from a function of time in seconds. */
export const render = (seconds: number, sample: (time: number) => number): Signal => {
  const out = silence(seconds);
  for (let index = 0; index < out.length; index += 1) out[index] = sample(index / SAMPLE_RATE);
  return out;
};

/** Adds `layer` into `out` starting at `atSeconds`; anything past the end is dropped. */
export const mix = (out: Signal, layer: Signal, atSeconds = 0, gain = 1): Signal => {
  const offset = Math.max(0, Math.round(atSeconds * SAMPLE_RATE));
  const count = Math.min(layer.length, out.length - offset);
  for (let index = 0; index < count; index += 1) {
    out[offset + index] = out[offset + index]! + layer[index]! * gain;
  }
  return out;
};

/** Falls by 60 dB over `seconds`, the usual way to state how long a sound rings. */
export const decay = (time: number, seconds: number): number =>
  time < 0 ? 0 : Math.exp((-6.9078 * time) / seconds);

/** Rises over `attack` seconds, then falls by 60 dB over `release`. */
export const strike = (time: number, attack: number, release: number): number =>
  time < 0 ? 0 : time < attack ? time / attack : decay(time - attack, release);

/** Straight lines between [time, value] points. */
export const curve = (
  time: number,
  points: readonly (readonly [time: number, value: number])[],
): number => {
  const first = points[0];
  if (first === undefined) return 0;
  if (time <= first[0]) return first[1];
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1];
    const to = points[index];
    if (from === undefined || to === undefined) break;
    if (time > to[0]) continue;
    const span = to[0] - from[0];
    return span <= 0 ? to[1] : from[1] + ((to[1] - from[1]) * (time - from[0])) / span;
  }
  return points[points.length - 1]?.[1] ?? 0;
};

/** Moves from `from` to `to` in equal pitch steps rather than equal hertz. */
export const glide = (from: number, to: number, amount: number): number =>
  from * Math.pow(to / from, Math.min(1, Math.max(0, amount)));

/** Rounds off peaks the way an overdriven speaker does, adding harmonics. */
export const saturate = (value: number, drive: number): number =>
  Math.tanh(value * drive) / Math.tanh(drive);

export type FilterKind = "low" | "band" | "high";

/**
 * State-variable filter (trapezoidal). It stays stable while its cutoff moves,
 * which every sweep here depends on. `resonance` is Q; 0.707 has no peak.
 */
export const createFilter = (kind: FilterKind, frequency: number, resonance = 0.707) => {
  let first = 0;
  let second = 0;
  let a1 = 0;
  let a2 = 0;
  let a3 = 0;
  const damping = 1 / Math.max(0.05, resonance);
  const tune = (hertz: number): void => {
    const g = Math.tan((Math.PI * Math.min(Math.max(hertz, 5), SAMPLE_RATE * 0.45)) / SAMPLE_RATE);
    a1 = 1 / (1 + g * (g + damping));
    a2 = g * a1;
    a3 = g * a2;
  };
  tune(frequency);
  const run = (input: number): number => {
    const v3 = input - second;
    const v1 = a1 * first + a2 * v3;
    const v2 = second + a2 * first + a3 * v3;
    first = 2 * v1 - first;
    second = 2 * v2 - second;
    return kind === "low" ? v2 : kind === "band" ? v1 * damping : input - damping * v1 - v2;
  };
  return { tune, run };
};

/** Filters a copy; `frequency` may move with time. Retuned every 16 samples. */
export const filtered = (
  input: Signal,
  kind: FilterKind,
  frequency: number | ((time: number) => number),
  resonance = 0.707,
): Signal => {
  const filter = createFilter(
    kind,
    typeof frequency === "number" ? frequency : frequency(0),
    resonance,
  );
  const out = new Float32Array(input.length);
  for (let index = 0; index < input.length; index += 1) {
    if (typeof frequency !== "number" && index % 16 === 0)
      filter.tune(frequency(index / SAMPLE_RATE));
    out[index] = filter.run(input[index]!);
  }
  return out;
};

export const whiteNoise = (random: RandomSource, seconds: number): Signal => {
  const out = silence(seconds);
  for (let index = 0; index < out.length; index += 1) out[index] = random() * 2 - 1;
  return out;
};

/** Noise with equal energy per octave (Paul Kellet's filter); less hissy than white. */
export const pinkNoise = (random: RandomSource, seconds: number): Signal => {
  const out = silence(seconds);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let index = 0; index < out.length; index += 1) {
    const white = random() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.963 * b1 + white * 0.2965164;
    b2 = 0.57 * b2 + white * 1.0526913;
    out[index] = (b0 + b1 + b2 + white * 0.1848) * 0.28;
  }
  return out;
};

/** Envelopes are worked out this often and joined by straight lines (0.18 ms). */
const CONTROL_STEP = 8;

/** Multiplies a copy by an envelope. */
export const shaped = (input: Signal, envelope: (time: number) => number): Signal => {
  const out = new Float32Array(input.length);
  let level = envelope(0);
  for (let start = 0; start < input.length; start += CONTROL_STEP) {
    const next = envelope((start + CONTROL_STEP) / SAMPLE_RATE);
    const slope = (next - level) / CONTROL_STEP;
    const end = Math.min(input.length, start + CONTROL_STEP);
    for (let index = start; index < end; index += 1)
      out[index] = input[index]! * (level + slope * (index - start));
    level = next;
  }
  return out;
};

export const driven = (input: Signal, drive: number): Signal =>
  input.map((value) => saturate(value, drive));

const TABLE_SIZE = 4096;

/** One cycle of a wave with `harmonics` partials falling off as 1/n. */
const cycles = new Map<number, Float32Array>();
const cycleOf = (harmonics: number): Float32Array => {
  const known = cycles.get(harmonics);
  if (known !== undefined) return known;
  const table = new Float32Array(TABLE_SIZE + 1);
  for (let n = 1; n <= harmonics; n += 1) {
    for (let index = 0; index <= TABLE_SIZE; index += 1)
      table[index] = table[index]! + Math.sin((TAU * n * index) / TABLE_SIZE) / n;
  }
  cycles.set(harmonics, table);
  return table;
};

/**
 * Plays one stored cycle at a moving pitch. Phase stays continuous, so sweeps
 * never click.
 */
const oscillator = (
  seconds: number,
  frequency: number | ((time: number) => number),
  harmonics: number,
  envelope: (time: number) => number,
): Signal => {
  const table = cycleOf(harmonics);
  const out = silence(seconds);
  let phase = 0;
  let level = envelope(0);
  for (let start = 0; start < out.length; start += CONTROL_STEP) {
    const time = start / SAMPLE_RATE;
    const hertz = typeof frequency === "number" ? frequency : frequency(time);
    const advance = (hertz * TABLE_SIZE) / SAMPLE_RATE;
    const next = envelope(time + CONTROL_STEP / SAMPLE_RATE);
    const slope = (next - level) / CONTROL_STEP;
    const end = Math.min(out.length, start + CONTROL_STEP);
    for (let index = start; index < end; index += 1) {
      phase += advance;
      while (phase >= TABLE_SIZE) phase -= TABLE_SIZE;
      const whole = Math.floor(phase);
      const low = table[whole]!;
      out[index] =
        (low + (table[whole + 1]! - low) * (phase - whole)) * (level + slope * (index - start));
    }
    level = next;
  }
  return out;
};

/** A sine whose pitch may move. */
export const tone = (
  seconds: number,
  frequency: number | ((time: number) => number),
  envelope: (time: number) => number,
): Signal => oscillator(seconds, frequency, 1, envelope);

/** A buzzy, motor-like wave. Keep `harmonics` times the highest pitch below 18 kHz. */
export const buzz = (
  seconds: number,
  frequency: (time: number) => number,
  harmonics: number,
  envelope: (time: number) => number,
): Signal => oscillator(seconds, frequency, harmonics, envelope);

export interface MetalOptions {
  /** Lowest ringing frequency. */
  readonly base: number;
  /** Time for the lowest mode to fall 60 dB. Thick, braced plate is short. */
  readonly ring: number;
  /** 0 is dull, 1 is bright: how strongly the upper modes are struck. */
  readonly brightness: number;
  readonly modes?: number;
  /** Seconds the striking contact lasts; longer is softer. */
  readonly contact?: number;
}

/** Overtones of a free plate. They are not whole multiples, which is what says "metal". */
const PLATE_RATIOS = [1, 1.59, 2.14, 2.3, 2.92, 3.6, 4.23, 5.4, 6.16, 7.5, 9.1, 11.3] as const;

/**
 * Struck metal: a short knock ringing a bank of tuned resonators. Each call
 * moves every mode a little, so two hits on the same plate are never identical.
 */
export const metal = (random: RandomSource, seconds: number, options: MetalOptions): Signal => {
  const out = silence(seconds);
  const contact = Math.max(1, samplesIn(options.contact ?? 0.0008));
  const knock = new Float32Array(contact);
  for (let index = 0; index < contact; index += 1) {
    knock[index] =
      Math.sin((Math.PI * (index + 0.5)) / contact) * (0.75 + 0.25 * (random() * 2 - 1));
  }
  const count = Math.min(options.modes ?? 10, PLATE_RATIOS.length);
  for (let mode = 0; mode < count; mode += 1) {
    const ratio = PLATE_RATIOS[mode] ?? 1;
    const hertz = options.base * ratio * between(random, 0.97, 1.03);
    if (hertz > SAMPLE_RATE * 0.42) break;
    const ring = (options.ring * between(random, 0.75, 1.25)) / Math.pow(ratio, 0.7);
    const level =
      between(random, 0.55, 1) * Math.pow(ratio, -1.7 * (1 - options.brightness) - 0.15);
    const radius = Math.exp(-6.9078 / (ring * SAMPLE_RATE));
    const omega = (TAU * hertz) / SAMPLE_RATE;
    const b1 = 2 * radius * Math.cos(omega);
    const b2 = -radius * radius;
    // Scaled so a mode's loudness does not depend on its pitch.
    const input = Math.sin(omega) * level;
    let y1 = 0;
    let y2 = 0;
    // A mode is done once it has fallen 90 dB.
    const last = Math.min(out.length, contact + samplesIn(ring * 1.5));
    for (let index = 0; index < last; index += 1) {
      const y = b1 * y1 + b2 * y2 + (index < contact ? knock[index]! * input : 0);
      y2 = y1;
      y1 = y;
      out[index] = out[index]! + y;
    }
  }
  return normalised(out, 1);
};

/** Scales a copy so its highest peak is `peak`. */
export const normalised = (input: Signal, peak: number): Signal => {
  let highest = 0;
  for (let index = 0; index < input.length; index += 1)
    highest = Math.max(highest, Math.abs(input[index]!));
  return highest === 0 ? input : input.map((value) => (value * peak) / highest);
};

/**
 * Falling grit and fragments: short puffs of filtered noise, dense at first and
 * thinning out over `seconds`. Many small pieces and a few large ones, soft
 * edged, so they run together as a patter instead of standing out as clicks.
 */
export const debris = (
  random: RandomSource,
  seconds: number,
  options: {
    readonly count: number;
    readonly low: number;
    readonly high: number;
    /** Above 1 crowds the pieces toward the start. */
    readonly crowding?: number;
    readonly grain?: number;
  },
): Signal => {
  const out = silence(seconds);
  for (let piece = 0; piece < options.count; piece += 1) {
    const place = Math.pow(random(), options.crowding ?? 1.8);
    const grain = between(random, 0.5, 1.6) * (options.grain ?? 0.022);
    const filter = createFilter("band", glide(options.low, options.high, random()), 1.5);
    const level = (0.12 + 0.88 * Math.pow(random(), 3)) * (1 - place * 0.7);
    const start = Math.round(place * seconds * SAMPLE_RATE);
    const length = Math.min(samplesIn(grain * 1.5), out.length - start);
    for (let index = 0; index < length; index += 1) {
      const time = index / SAMPLE_RATE;
      out[start + index] =
        (out[start + index] ?? 0) +
        filter.run(random() * 2 - 1) * strike(time, 0.0016, grain) * level;
    }
  }
  return out;
};

/** Removes any constant offset and rumble below hearing, which only waste headroom. */
export const cleaned = (input: Signal): Signal => filtered(input, "high", 24);

/** Short fades so a sound never starts or stops with a click. */
export const edged = (input: Signal, fadeIn: number, fadeOut: number): Signal => {
  const out = new Float32Array(input);
  const head = Math.min(samplesIn(fadeIn), out.length);
  const tail = Math.min(samplesIn(fadeOut), out.length);
  for (let index = 0; index < head; index += 1) out[index] = ((out[index] ?? 0) * index) / head;
  for (let index = 0; index < tail; index += 1) {
    const at = out.length - 1 - index;
    out[at] = ((out[at] ?? 0) * index) / tail;
  }
  return out;
};

/**
 * Makes a steady sound repeat without a seam by crossfading its last
 * `overlap` seconds into its start. The result is shorter by that much.
 */
export const looped = (input: Signal, overlap: number): Signal => {
  const fade = Math.min(samplesIn(overlap), Math.floor(input.length / 2));
  const length = input.length - fade;
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    if (index >= fade) out[index] = input[index] ?? 0;
    else {
      const amount = index / fade;
      out[index] =
        (input[index] ?? 0) * Math.sqrt(amount) +
        (input[length + index] ?? 0) * Math.sqrt(1 - amount);
    }
  }
  return out;
};
