/**
 * Short staged moments for the review page: how the effects sit together, and
 * whether the mix holds when far more happens at once than a turn should allow.
 */

import { effectDefinition, type EffectId } from "../catalog";
import { createMixer } from "../mixer";
import { placeSound, type ScreenPoint } from "../placement";
import { renderEffect } from "../synth";
import { SAMPLE_RATE } from "../synth/dsp";
import { loudnessOf, toDb, truePeakOf } from "../synth/measure";

interface SceneSound {
  readonly effect: EffectId;
  /** Seconds from the start. */
  readonly at: number;
  /** Across the screen, -1 to 1. */
  readonly x: number;
  readonly toX?: number;
  readonly seconds?: number;
}

export interface Scene {
  readonly name: string;
  readonly note: string;
  readonly sounds: readonly SceneSound[];
}

const every = (
  effect: EffectId,
  times: readonly number[],
  x: number,
  extra: Partial<SceneSound> = {},
): readonly SceneSound[] => times.map((at) => ({ effect, at, x, ...extra }));

const steps = (count: number, gap: number, from = 0): readonly number[] =>
  Array.from({ length: count }, (_, index) => from + index * gap);

export const SCENES: readonly Scene[] = [
  {
    name: "Three guns in turn",
    note: "Rifle, Burst Gun, Machine Gun, three times each",
    sounds: [
      ...every("rifle-shot", steps(3, 0.75), 0),
      ...every("burst-shot", steps(3, 0.55, 2.6), 0),
      ...every("machine-gun-shot", steps(9, 0.167, 4.6), 0),
    ],
  },
  {
    name: "Four robots firing at once",
    note: "Every gun together, with hits and misses",
    sounds: steps(3, 0.7).flatMap((at) => [
      { effect: "rifle-shot" as const, at, x: -0.8 },
      { effect: "burst-shot" as const, at, x: -0.3 },
      ...every("machine-gun-shot", steps(4, 0.167, at), 0.3),
      { effect: "missile-launch" as const, at, x: 0.8 },
      { effect: "armour-hit-heavy" as const, at: at + 0.18, x: 0.4 },
      { effect: "armour-hit-light" as const, at: at + 0.24, x: -0.5 },
      { effect: "miss-wall" as const, at: at + 0.3, x: 0.7 },
    ]),
  },
  {
    name: "Missile, left to right",
    note: "Launch, flight and impact",
    sounds: [
      { effect: "missile-launch", at: 0, x: -0.8 },
      { effect: "missile-flight", at: 0.05, x: -0.8, toX: 0.8, seconds: 1.3 },
      { effect: "missile-impact", at: 1.35, x: 0.8 },
    ],
  },
  {
    name: "Time Bomb",
    note: "Armed, then the blast and a robot destroyed",
    sounds: [
      { effect: "bomb-arm", at: 0, x: -0.2 },
      { effect: "bomb-blast", at: 2, x: -0.2 },
      { effect: "robot-destroyed", at: 2.08, x: 0.1 },
    ],
  },
  {
    name: "Footsteps, light to heavy",
    note: "Machine Gun crab, Burst hound, Rifle strider, Missile titan",
    sounds: [
      ...every("step-crab", steps(6, 0.17), 0),
      ...every("step-hound", steps(6, 0.2, 1.5), 0),
      ...every("step-strider", steps(4, 0.25, 3.2), 0),
      ...every("step-titan", steps(4, 0.28, 4.7), 0),
    ],
  },
  {
    name: "Deployment",
    note: "Four robots drop in",
    sounds: [-0.7, -0.2, 0.3, 0.8].flatMap((x, index) => [
      { effect: "deploy-fall" as const, at: index * 0.12, x, seconds: 0.7 },
      { effect: "deploy-landing" as const, at: 0.7 + index * 0.12, x },
    ]),
  },
  {
    name: "Far too much at once",
    note: "Three of every blast on the same instant; must not crackle",
    sounds: [-0.6, 0, 0.6].flatMap((x) =>
      (
        [
          "bomb-blast",
          "self-destruct",
          "missile-impact",
          "grenade-impact",
          "robot-destroyed",
          "rifle-shot",
          "burst-shot",
          "missile-launch",
        ] as const
      ).map((effect) => ({ effect, at: 0, x })),
    ),
  },
];

export interface SceneMeasure {
  /** Loudest sample, or between samples, in dB below full scale. */
  readonly truePeakDb: number;
  readonly samplePeak: number;
  readonly loudness: number;
}

/**
 * Runs a scene through the game's mixer faster than real time and measures what
 * would reach the speakers, at the given effects level. Nothing is left out by
 * the voice limit, so this is harder on the mix than play is.
 */
export const measureScene = async (scene: Scene, level = 1): Promise<SceneMeasure> => {
  const length = Math.max(...scene.sounds.map(({ at }) => at)) + 3.5;
  const context = new OfflineAudioContext(2, Math.ceil(length * SAMPLE_RATE), SAMPLE_RATE);
  const mixer = createMixer(context, context.destination);
  mixer.effects.gain.value = level;
  scene.sounds.forEach((sound, index) => {
    const definition = effectDefinition(sound.effect);
    const samples = renderEffect(sound.effect, index % definition.variants);
    const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const point: ScreenPoint = { x: sound.x, y: 0 };
    const place = placeSound(point);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = definition.play === "loop";
    const gain = context.createGain();
    gain.gain.value = place.gain;
    const echo = context.createGain();
    echo.gain.value = definition.echo * place.echo;
    const panner = context.createStereoPanner();
    panner.pan.value = place.pan;
    source.connect(gain).connect(panner).connect(mixer.effects);
    gain.connect(echo).connect(mixer.echo);
    source.start(sound.at);
    if (sound.seconds !== undefined) source.stop(sound.at + sound.seconds);
  });
  const result = await context.startRendering();
  const channels = [result.getChannelData(0), result.getChannelData(1)];
  let samplePeak = 0;
  for (const channel of channels)
    for (const value of channel) samplePeak = Math.max(samplePeak, Math.abs(value));
  return {
    samplePeak,
    truePeakDb: toDb(Math.max(...channels.map(truePeakOf))),
    // Both ears add up as power, as BS.1770 defines.
    loudness: 10 * Math.log10(channels.reduce((sum, one) => sum + 10 ** (loudnessOf(one) / 10), 0)),
  };
};
