/**
 * RoboArena's own balance (rules revision 6), and the lookup from a match to
 * the rules it was created under.
 *
 * The original's numbers stay available as "Classic" (revision 5 and earlier).
 * Only numbers with clear evidence differ; `docs/balance/tuned-rules.md` gives it
 * for each one. The marker rule is the one difference that is not a number.
 * A match keeps its revision for life, so changing anything here after release
 * needs a new revision, never an edit: matches under way and stored replays
 * would no longer verify.
 */

import { TUNED_RULES_REVISION } from "./constants";
import { ORIGINAL_RULES, type Ruleset } from "./ruleset";
import type { GameConfig } from "./types";

const { robots, weapons } = ORIGINAL_RULES;

export const TUNED_RULES: Ruleset = {
  ...ORIGINAL_RULES,
  name: "tuned",
  weapons: {
    ...weapons,
    // 10-17 in the original. Also the Missile robot's second gun.
    rifle: { ...weapons.rifle, damageRoll: { base: 22, mask: 7 } },
  },
  robots: {
    ...robots,
    // 100 in the original.
    missile: { ...robots.missile, armor: 120 },
  },
  // Not balance: a missing X told a player about a kill nobody on the Team saw.
  lastKnown: { deathsNeedWitness: true },
};

/** The rules a match was created under. */
export const rulesFor = (config: Pick<GameConfig, "rulesRevision">): Ruleset =>
  config.rulesRevision === TUNED_RULES_REVISION ? TUNED_RULES : ORIGINAL_RULES;
