/**
 * Every effect in the game: how loud it should be, how many may sound at once,
 * and which ones give way when the arena gets busy.
 *
 * Loudness targets are the mix. They are set here, checked by a test, and built
 * into the samples, so a file from the review script is as loud as it is in play
 * at full volume in the middle of the screen.
 */

/** Which volume slider controls an effect. */
export type SoundGroup = "effects" | "interface";

export interface EffectDefinition {
  /** Plain name for the review page. */
  readonly label: string;
  readonly group: SoundGroup;
  /** Target loudness of the loudest 400 ms, in LUFS. */
  readonly loudness: number;
  /** Different takes to choose from, so repeats never sound copied. */
  readonly variants: number;
  /** Higher wins when there are too many sounds. */
  readonly priority: number;
  /** Most copies of this effect sounding together. */
  readonly voices: number;
  /** Share sent to the arena echo, 0 to 1. */
  readonly echo: number;
  /**
   * `shot` plays once. `loop` repeats for as long as its cue lasts. `fit` is
   * stretched to last exactly as long as its cue.
   */
  readonly play: "shot" | "loop" | "fit";
  /** Largest random pitch change per repeat, as a fraction. */
  readonly pitchSpread: number;
}

const effect = (
  label: string,
  loudness: number,
  variants: number,
  priority: number,
  voices: number,
  echo: number,
  extra: Partial<Pick<EffectDefinition, "play" | "pitchSpread">> = {},
): EffectDefinition => ({
  label,
  group: "effects",
  loudness,
  variants,
  priority,
  voices,
  echo,
  play: "shot",
  pitchSpread: 0.035,
  ...extra,
});

const interfaceEffect = (label: string, loudness: number, variants = 1): EffectDefinition => ({
  label,
  group: "interface",
  loudness,
  variants,
  priority: 100,
  voices: 2,
  echo: 0,
  play: "shot",
  pitchSpread: variants > 1 ? 0.02 : 0,
});

export const EFFECTS = {
  "rifle-shot": effect("Rifle", -17, 4, 60, 5, 0.3),
  "burst-shot": effect("Burst Gun", -18, 4, 60, 5, 0.22),
  "machine-gun-shot": effect("Machine Gun", -20, 6, 58, 6, 0.18),
  "missile-launch": effect("Missile launch", -17, 3, 70, 3, 0.25),
  "missile-flight": effect("Missile in flight", -24, 1, 50, 3, 0.15, { play: "loop" }),
  "missile-impact": effect("Missile impact", -14, 3, 90, 3, 0.35),
  "grenade-launch": effect("Grenade launch", -20, 3, 62, 3, 0.2),
  "grenade-impact": effect("Grenade impact", -15.5, 3, 88, 3, 0.3),
  "bomb-arm": effect("Time Bomb armed", -23, 1, 80, 2, 0.1, { pitchSpread: 0 }),
  "bomb-blast": effect("Time Bomb blast", -12.5, 2, 98, 2, 0.4),
  "self-destruct": effect("Self Destruct", -12.5, 2, 99, 2, 0.4),
  zap: effect("Zap", -18, 3, 66, 3, 0.12),
  "zap-hit": effect("Zap hits armour", -21, 3, 56, 3, 0.12),
  "armour-hit-light": effect("Light hit on armour", -22, 5, 48, 5, 0.18, { pitchSpread: 0.06 }),
  "armour-hit-heavy": effect("Heavy hit on armour", -19, 4, 54, 4, 0.22, { pitchSpread: 0.05 }),
  "miss-ground": effect("Miss into the ground", -26, 5, 30, 4, 0.12, { pitchSpread: 0.08 }),
  "miss-wall": effect("Miss into a wall", -24.5, 5, 32, 4, 0.2, { pitchSpread: 0.08 }),
  "robot-destroyed": effect("Robot destroyed", -13.5, 3, 95, 3, 0.35),
  "step-strider": effect("Footstep: Rifle strider", -29, 5, 14, 4, 0.1, { pitchSpread: 0.06 }),
  "step-hound": effect("Footstep: Burst hound", -31, 5, 12, 4, 0.08, { pitchSpread: 0.06 }),
  "step-crab": effect("Footstep: Machine Gun crab", -32, 5, 11, 4, 0.08, { pitchSpread: 0.06 }),
  "step-titan": effect("Footstep: Missile titan", -24, 5, 18, 4, 0.16, { pitchSpread: 0.05 }),
  "posture-down": effect("Crouching down", -31, 3, 10, 3, 0.06),
  "posture-up": effect("Standing up", -31, 3, 10, 3, 0.06),
  "servo-turn": effect("Turret turning", -34, 1, 8, 3, 0.05, { play: "loop" }),
  "deploy-fall": effect("Deployment drop", -27, 2, 40, 3, 0.15, { play: "fit" }),
  "deploy-landing": effect("Deployment landing", -19.5, 4, 64, 4, 0.3),
  "ui-order-added": interfaceEffect("Order added", -31, 3),
  "ui-undo": interfaceEffect("Undo", -32, 2),
  "ui-locked-in": interfaceEffect("Orders locked in", -23),
  "ui-turn-ready": interfaceEffect("Turn ready", -23),
  "ui-victory": interfaceEffect("Victory", -19),
  "ui-not-allowed": interfaceEffect("Not allowed", -29),
} as const satisfies Readonly<Record<string, EffectDefinition>>;

export type EffectId = keyof typeof EFFECTS;

export const EFFECT_IDS = Object.keys(EFFECTS) as readonly EffectId[];

export const effectDefinition = (id: EffectId): EffectDefinition => EFFECTS[id];
