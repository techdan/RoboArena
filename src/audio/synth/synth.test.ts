import { describe, expect, it } from "vitest";
import { EFFECT_IDS, EFFECTS, type EffectId } from "../catalog";
import { createFilter, filtered, SAMPLE_RATE, silence, tone, type Signal } from "./dsp";
import { PEAK_CEILING_DB, renderEffect } from "./index";
import { fromDb, loudnessOf, measure, peakOf, toDb, truePeakOf } from "./measure";

// Other work may share the machine, so each effect gets its own generous limit.
const SLOW = 60_000;

/** Every take, made once: rendering is the slow part, and it is deterministic. */
const made = new Map<EffectId, readonly Signal[]>();
const takesOf = (id: EffectId): readonly Signal[] => {
  const known = made.get(id);
  if (known !== undefined) return known;
  const takes = Array.from({ length: EFFECTS[id].variants }, (_, take) => renderEffect(id, take));
  made.set(id, takes);
  return takes;
};

describe("measurements", () => {
  it("reads a full-scale 997 Hz tone as -3.01 LUFS, as BS.1770 defines", () => {
    const sine = tone(1, 997, () => 1);
    expect(loudnessOf(sine)).toBeCloseTo(-3.01, 1);
    expect(loudnessOf(sine.map((value) => value * 0.1))).toBeCloseTo(-23.01, 1);
  });

  it("finds a peak that falls between two samples", () => {
    // A quarter-rate tone sampled 45 degrees off its crest never shows its height.
    const hidden = silence(0.05).map((_, index) => Math.sin((Math.PI / 2) * index + Math.PI / 4));
    expect(peakOf(hidden)).toBeCloseTo(0.707, 2);
    expect(truePeakOf(hidden)).toBeGreaterThan(0.97);
  });

  it("keeps a filter steady while its cutoff sweeps", () => {
    const swept = filtered(
      tone(0.5, 300, () => 1),
      "low",
      (time) => 60 + 12_000 * Math.abs(Math.sin(time * 40)),
      6,
    );
    expect(peakOf(swept)).toBeLessThan(8);
    const filter = createFilter("low", 1000);
    for (let index = 0; index < 1000; index += 1) filter.run(1);
    expect(filter.run(1)).toBeCloseTo(1, 3);
  });
});

describe.each(EFFECT_IDS)("%s", (id) => {
  it(
    "is as loud as the mix asks, under the ceiling, and starts and ends cleanly",
    { timeout: SLOW },
    () => {
      const definition = EFFECTS[id];
      const takes = takesOf(id);
      for (const take of takes) {
        const { loudness, truePeakDb, seconds } = measure(take);
        expect(Math.abs(loudness - definition.loudness)).toBeLessThan(1);
        expect(truePeakDb).toBeLessThanOrEqual(PEAK_CEILING_DB + 0.01);
        expect(take.every(Number.isFinite)).toBe(true);
        expect(seconds).toBeGreaterThan(0.05);
        expect(seconds).toBeLessThan(3.2);
        const peak = peakOf(take);
        if (definition.play === "loop") {
          // The jump where a loop repeats is no bigger than jumps inside it.
          let widest = 0;
          for (let index = 1; index < take.length; index += 1)
            widest = Math.max(widest, Math.abs(take[index]! - take[index - 1]!));
          expect(Math.abs(take[0]! - take[take.length - 1]!)).toBeLessThanOrEqual(widest);
        } else {
          expect(Math.abs(take[0]!)).toBeLessThan(peak * 0.02);
          expect(Math.abs(take[take.length - 1]!)).toBeLessThan(peak * 0.01);
        }
      }
      // Repeats must differ, or automatic fire sounds like a loop.
      for (let index = 1; index < takes.length; index += 1)
        expect(takes[index]).not.toEqual(takes[index - 1]);
    },
  );
});

describe("the set as a whole", () => {
  it("makes the same take the same way every time", () => {
    expect(renderEffect("rifle-shot", 2)).toEqual(renderEffect("rifle-shot", 2));
  });

  it("gives automatic weapons more takes than single shots", () => {
    expect(EFFECTS["machine-gun-shot"].variants).toBeGreaterThanOrEqual(5);
  });

  it("orders the battle by weight: blasts over guns over hits over footsteps", () => {
    const loud = (id: EffectId) => EFFECTS[id].loudness;
    expect(loud("bomb-blast")).toBeGreaterThan(loud("missile-impact"));
    expect(loud("missile-impact")).toBeGreaterThan(loud("grenade-impact"));
    expect(loud("grenade-impact")).toBeGreaterThan(loud("rifle-shot"));
    expect(loud("rifle-shot")).toBeGreaterThan(loud("armour-hit-light"));
    expect(loud("armour-hit-heavy")).toBeGreaterThan(loud("miss-wall"));
    expect(loud("step-titan")).toBeGreaterThan(loud("step-strider"));
    expect(loud("step-strider")).toBeGreaterThan(loud("step-hound"));
    expect(loud("step-hound")).toBeGreaterThan(loud("step-crab"));
  });

  it(
    "carries on a tablet's small speakers, which play little below 200 Hz",
    { timeout: SLOW },
    () => {
      const energy = (signal: Signal) => signal.reduce((sum, value) => sum + value * value, 0);
      for (const id of EFFECT_IDS)
        takesOf(id).forEach((take, index) => {
          const small = filtered(filtered(take, "high", 200), "high", 200);
          const loss = 10 * Math.log10(energy(small) / energy(take));
          expect(loss, `${id} take ${index} loses ${loss.toFixed(1)} dB`).toBeGreaterThan(-7.5);
        });
    },
  );

  it("tells the three guns apart by rhythm", () => {
    /** Distinct bangs in the first 160 ms, each a rise to near the peak after a dip. */
    const bangs = (take: Signal): number => {
      // 12 ms windows: shorter ones count the crackle inside a single bang.
      const step = Math.round(SAMPLE_RATE * 0.004);
      const levels: number[] = [];
      for (let start = 0; start < SAMPLE_RATE * 0.16; start += step) {
        let sum = 0;
        for (let index = start; index < start + step * 3; index += 1)
          sum += (take[index] ?? 0) ** 2;
        levels.push(Math.sqrt(sum));
      }
      const top = Math.max(...levels);
      let count = 0;
      let armed = true;
      for (const level of levels) {
        if (armed && level > top * 0.6) {
          count += 1;
          armed = false;
        } else if (level < top * 0.4) armed = true;
      }
      return count;
    };
    expect(
      takesOf("burst-shot")
        .map(bangs)
        .every((count) => count === 3),
    ).toBe(true);
    expect(
      takesOf("rifle-shot")
        .map(bangs)
        .every((count) => count === 1),
    ).toBe(true);
    expect(
      takesOf("machine-gun-shot")
        .map(bangs)
        .every((count) => count === 1),
    ).toBe(true);
    expect(measure(renderEffect("rifle-shot")).seconds).toBeGreaterThan(
      3 * measure(renderEffect("machine-gun-shot")).seconds,
    );
  });

  it("converts decibels both ways", () => {
    expect(toDb(fromDb(-17))).toBeCloseTo(-17, 6);
  });
});
