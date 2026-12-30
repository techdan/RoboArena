import { describe, expect, it } from "vitest";
import { EFFECTS, type EffectId } from "./catalog";
import { MAX_EFFECT_VOICES, VoiceLimiter } from "./voices";

const ask = (limiter: VoiceLimiter, effect: EffectId, start: number, gain = 1, length = 1) =>
  limiter.request({ effect, gain, start, end: start + length });

describe("voice limits", () => {
  it("never lets more than its share of one effect sound together", () => {
    const limiter = new VoiceLimiter();
    for (let shot = 0; shot < 40; shot += 1) ask(limiter, "machine-gun-shot", shot * 0.01, 1, 5);
    expect(limiter.count).toBe(EFFECTS["machine-gun-shot"].voices);
  });

  it("drops the oldest copy to make room for a new one", () => {
    const limiter = new VoiceLimiter();
    const first = ask(limiter, "zap", 0, 1, 5).voice;
    for (const at of [0.1, 0.2]) ask(limiter, "zap", at, 1, 5);
    expect(ask(limiter, "zap", 0.3, 1, 5).stopped).toEqual([first]);
  });

  it("caps the whole battle and gives up the least important sound first", () => {
    const limiter = new VoiceLimiter(3);
    const step = ask(limiter, "step-hound", 0).voice;
    ask(limiter, "rifle-shot", 0.01);
    ask(limiter, "armour-hit-heavy", 0.02);
    const blast = ask(limiter, "bomb-blast", 0.03);
    expect(blast.voice).not.toBeNull();
    expect(blast.stopped).toEqual([step]);
  });

  it("turns a footstep away when the arena is full of louder things", () => {
    const limiter = new VoiceLimiter(2);
    ask(limiter, "missile-impact", 0);
    ask(limiter, "robot-destroyed", 0.01);
    expect(ask(limiter, "step-titan", 0.02)).toEqual({ voice: null, stopped: [] });
  });

  it("always answers the player's own controls", () => {
    const limiter = new VoiceLimiter(1);
    ask(limiter, "bomb-blast", 0);
    const click = ask(limiter, "ui-order-added", 0.01);
    expect(click.voice).not.toBeNull();
    expect(click.stopped).toEqual([]);
  });

  it("merges copies that would land on the same instant", () => {
    const limiter = new VoiceLimiter();
    expect(ask(limiter, "miss-ground", 1).voice).not.toBeNull();
    expect(ask(limiter, "miss-ground", 1.001).voice).toBeNull();
  });

  it("counts only sounds that overlap in time", () => {
    const limiter = new VoiceLimiter();
    for (let shot = 0; shot < 20; shot += 1)
      expect(ask(limiter, "rifle-shot", shot * 2).stopped).toEqual([]);
  });

  it("frees a place when a sound ends", () => {
    const limiter = new VoiceLimiter(1);
    const { voice } = ask(limiter, "bomb-blast", 0);
    limiter.release(voice!.id);
    expect(ask(limiter, "step-hound", 0.1).voice).not.toBeNull();
    limiter.clear();
    expect(limiter.count).toBe(0);
  });

  it("holds its cap under a worst-case turn", () => {
    const limiter = new VoiceLimiter();
    const effects = Object.keys(EFFECTS).filter((id) => !id.startsWith("ui-")) as EffectId[];
    const kept = new Map<number, { start: number; end: number }>();
    for (let index = 0; index < 1200; index += 1) {
      const start = index * 0.012;
      const { voice, stopped } = ask(limiter, effects[index % effects.length]!, start, 1, 1.5);
      for (const cut of stopped) kept.set(cut.id, { start: cut.start, end: start });
      if (voice !== null) kept.set(voice.id, { start, end: start + 1.5 });
      const sounding = [...kept.values()].filter((item) => item.start <= start && item.end > start);
      expect(sounding.length).toBeLessThanOrEqual(MAX_EFFECT_VOICES);
    }
  });
});
