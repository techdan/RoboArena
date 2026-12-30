/**
 * Named playing styles for the balance lab (docs/balance-lab.md).
 *
 * A style is a set of traits. `cover-no-posture` is the `cover` style with one
 * trait switched off, which is how the lab measures what a trait is worth: the
 * two versions play each other and nothing else differs.
 */

export interface Traits {
  /**
   * `charge` closes in without stopping for long, `bound` moves in short hops
   * and scans after each, `wait` holds a position and advances after quiet turns.
   */
  readonly advance: "charge" | "bound" | "wait";
  /** Prefer tiles that are protected from known enemies. */
  readonly cover: boolean;
  /** Move ducked and crouch when stopping. */
  readonly posture: boolean;
  /** Set Scan & Fire's Maximum Distance to the expected range; otherwise leave it at the maximum. */
  readonly scan: boolean;
  /** Open with Aim & Fire at enemies already in view. */
  readonly aim: boolean;
  /** Throw missiles and grenades when no teammate can be caught in the blast. */
  readonly explosives: boolean;
  /** Always scan to this distance, like a player who never touches the default. */
  readonly fixedScan?: number;
}

export const STYLES = {
  rush: {
    advance: "charge",
    cover: false,
    posture: false,
    scan: true,
    aim: true,
    explosives: true,
  },
  hold: { advance: "wait", cover: true, posture: true, scan: true, aim: true, explosives: true },
  cover: { advance: "bound", cover: true, posture: true, scan: true, aim: true, explosives: true },
  novice: {
    advance: "charge",
    cover: false,
    posture: false,
    scan: false,
    aim: false,
    explosives: false,
  },
} as const satisfies Readonly<Record<string, Traits>>;

export type StyleName = keyof typeof STYLES;

/** The styles a balance finding must hold under; `novice` is only the weak comparison. */
export const COMPETENT_STYLES = ["rush", "hold", "cover"] as const satisfies readonly StyleName[];

export const SWITCHABLE_TRAITS = ["cover", "posture", "scan", "aim", "explosives"] as const;
export type SwitchableTrait = (typeof SWITCHABLE_TRAITS)[number];

/**
 * Parses `cover`, `cover-no-posture`, `cover-no-posture-no-scan` or `cover@8`,
 * which leaves every Scan & Fire at Maximum Distance 8.
 */
export const parseStyle = (style: string): Traits => {
  const [habits = "", distance] = style.split("@");
  const [name, ...removed] = habits.split("-no-");
  if (name === undefined || !Object.hasOwn(STYLES, name)) {
    throw new Error(`Unknown style "${style}". Styles: ${Object.keys(STYLES).join(", ")}.`);
  }
  const fixedScan = Number(distance);
  if (distance !== undefined && !(Number.isInteger(fixedScan) && fixedScan >= 1)) {
    throw new Error(`"${style}" needs a whole number of tiles after the @.`);
  }
  const traits: Traits = {
    ...STYLES[name as StyleName],
    ...(distance === undefined ? {} : { fixedScan }),
  };
  return removed.reduce<Traits>((current, trait) => {
    if (!(SWITCHABLE_TRAITS as readonly string[]).includes(trait)) {
      throw new Error(
        `Unknown trait "${trait}" in "${style}". Traits: ${SWITCHABLE_TRAITS.join(", ")}.`,
      );
    }
    if (!current[trait as SwitchableTrait]) {
      throw new Error(`"${name}" does not use "${trait}", so there is nothing to switch off.`);
    }
    return { ...current, [trait]: false };
  }, traits);
};
