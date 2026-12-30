/**
 * The host's choice between RoboArena's own balance and the original's numbers
 * ("Classic"), and how it reaches a match (docs/spec.md §2).
 *
 * A room holds the choice; a match holds a rules revision, fixed when it is
 * created. Screens that show a match must ask the match, never its room.
 */

import { ORIGINAL_DEPLOY_RULES_REVISION, TUNED_RULES_REVISION } from "../../engine/constants";
import type { Ruleset } from "../../engine/ruleset";
import { rulesFor } from "../../engine/tunedRules";
import type { GameConfig } from "../../engine/types";
import { DEFAULT_ROOM_CONFIG, type RoomConfig, type RulesChoice } from "./validate";

/** Rooms saved before the choice existed have none, and they were Classic. */
export const roomRulesChoice = (config: Pick<RoomConfig, "rules">): RulesChoice =>
  config.rules ?? "classic";

export const rulesRevisionFor = (
  choice: RulesChoice,
): typeof ORIGINAL_DEPLOY_RULES_REVISION | typeof TUNED_RULES_REVISION =>
  choice === "tuned" ? TUNED_RULES_REVISION : ORIGINAL_DEPLOY_RULES_REVISION;

/** Every revision before the tuned one plays with the original's numbers. */
export const matchRulesChoice = (config: Pick<GameConfig, "rulesRevision">): RulesChoice =>
  config.rulesRevision === TUNED_RULES_REVISION ? "tuned" : "classic";

export const rulesetFor = (choice: RulesChoice): Ruleset =>
  rulesFor({ rulesRevision: rulesRevisionFor(choice) });

/** What a room created now plays by, for screens that belong to no room. */
export const NEW_ROOM_RULES: RulesChoice = roomRulesChoice(DEFAULT_ROOM_CONFIG);

const numbers = (choice: RulesChoice): string => {
  const { robots, weapons } = rulesetFor(choice);
  const { base, mask } = weapons.rifle.damageRoll!;
  return `Rifle hits do ${base}–${base + mask} damage, Missile robots have ${robots.missile.armor} armor.`;
};

/** The names players see. The numbers are read from the rules, so they cannot go stale. */
export const RULES_DETAILS: Readonly<
  Record<RulesChoice, { readonly name: string; readonly summary: string }>
> = {
  tuned: { name: "RoboArena", summary: `Our balance. ${numbers("tuned")}` },
  classic: { name: "Classic", summary: `The 1991 numbers. ${numbers("classic")}` },
};
