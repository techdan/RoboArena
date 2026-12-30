/**
 * Measurements used to keep the effects consistent: peak level, loudness as
 * people hear it (ITU-R BS.1770), and length.
 *
 * Effects are far shorter than the programmes that standard was written for, so
 * loudness here is the loudest 400 ms ("momentary maximum"), the usual figure
 * for sound effects. A sound shorter than 400 ms is measured with silence after
 * it, which is also how the ear judges it: brief sounds seem quieter.
 */

import { SAMPLE_RATE, type Signal } from "./dsp";

export interface SoundMeasurement {
  /** Highest sample, in dB relative to full scale (0 is the most a file can hold). */
  readonly peakDb: number;
  /** Highest point between samples too, estimated at four times the rate. */
  readonly truePeakDb: number;
  /** Loudest 400 ms, in LUFS. */
  readonly loudness: number;
  readonly seconds: number;
}

export const toDb = (value: number): number => (value <= 1e-9 ? -180 : 20 * Math.log10(value));
export const fromDb = (db: number): number => Math.pow(10, db / 20);

/** The two BS.1770 weighting filters, computed for any sample rate. */
const weighting = (sampleRate: number) => {
  const shelf = (() => {
    const k = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
    const q = 0.7071752369554196;
    const vh = Math.pow(10, 3.999843853973347 / 20);
    const vb = Math.pow(vh, 0.4996667741545416);
    const a0 = 1 + k / q + k * k;
    return {
      b0: (vh + (vb * k) / q + k * k) / a0,
      b1: (2 * (k * k - vh)) / a0,
      b2: (vh - (vb * k) / q + k * k) / a0,
      a1: (2 * (k * k - 1)) / a0,
      a2: (1 - k / q + k * k) / a0,
    };
  })();
  const highpass = (() => {
    const k = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
    const q = 0.5003270373238773;
    const a0 = 1 + k / q + k * k;
    return { b0: 1, b1: -2, b2: 1, a1: (2 * (k * k - 1)) / a0, a2: (1 - k / q + k * k) / a0 };
  })();
  return [shelf, highpass] as const;
};

/** Loudest 400 ms in LUFS, for one channel. */
export const loudnessOf = (input: Signal, sampleRate = SAMPLE_RATE): number => {
  const [shelf, high] = weighting(sampleRate);
  const window = Math.round(0.4 * sampleRate);
  const power = new Float64Array(input.length);
  // Both filters in one pass, each in transposed direct form.
  let s1 = 0;
  let s2 = 0;
  let h1 = 0;
  let h2 = 0;
  let sum = 0;
  let loudest = 0;
  for (let index = 0; index < input.length; index += 1) {
    const x = input[index]!;
    const y = shelf.b0 * x + s1;
    s1 = shelf.b1 * x - shelf.a1 * y + s2;
    s2 = shelf.b2 * x - shelf.a2 * y;
    const z = high.b0 * y + h1;
    h1 = high.b1 * y - high.a1 * z + h2;
    h2 = high.b2 * y - high.a2 * z;
    power[index] = z * z;
    sum += z * z;
    if (index >= window) sum -= power[index - window]!;
    if (sum > loudest) loudest = sum;
  }
  return loudest <= 0 ? -180 : -0.691 + 10 * Math.log10(loudest / window);
};

export const peakOf = (input: ArrayLike<number>): number => {
  let highest = 0;
  for (let index = 0; index < input.length; index += 1)
    highest = Math.max(highest, Math.abs(input[index] ?? 0));
  return highest;
};

/** Peak between samples, by windowed-sinc interpolation at the quarter points. */
export const truePeakOf = (input: ArrayLike<number>): number => {
  const reach = 8;
  const taps = [0.25, 0.5, 0.75].map((shift) =>
    Array.from({ length: reach * 2 }, (_, index) => {
      const x = index - reach + 1 - shift;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      return sinc * (0.5 + 0.5 * Math.cos((Math.PI * x) / reach));
    }),
  );
  let highest = peakOf(input);
  // Between-sample peaks only matter next to samples that are already high.
  const floor = highest * 0.6;
  for (let index = 0; index < input.length; index += 1) {
    if (Math.abs(input[index] ?? 0) < floor) continue;
    for (const start of [index - 1, index]) {
      for (const tap of taps) {
        let sum = 0;
        for (let k = 0; k < tap.length; k += 1)
          sum += (input[start + k - reach + 1] ?? 0) * (tap[k] ?? 0);
        highest = Math.max(highest, Math.abs(sum));
      }
    }
  }
  return highest;
};

export const measure = (input: Signal, sampleRate = SAMPLE_RATE): SoundMeasurement => ({
  peakDb: toDb(peakOf(input)),
  truePeakDb: toDb(truePeakOf(input)),
  loudness: loudnessOf(input, sampleRate),
  seconds: input.length / sampleRate,
});
