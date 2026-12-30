/** The facts on each known enemy's card, ready to show. */

import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type { Heading, MatchState, Posture, RobotClass, WeaponId } from "../../engine/types";
import { formatGameTime } from "../../lib/formatTime";
import { isSeen, ticksSinceSeen, type KnownEnemy, type LastSeen } from "./knowledge";
import { isExplosiveWeapon } from "./landing";

export interface EnemyCard {
  readonly id: string;
  readonly label: string;
  readonly teamName: string;
  readonly teamColor: string;
  readonly certainty: KnownEnemy["certainty"];
  readonly robotClass: RobotClass | null;
  /** Current health in sight, or the health at the last sighting. */
  readonly health: { readonly hp: number; readonly armor: number } | null;
  readonly posture: Posture | null;
  readonly facing: Heading | null;
  readonly weapons: readonly {
    readonly id: WeaponId;
    readonly range: number;
    /** Limited shells: the player cannot know how many are left. */
    readonly limited: boolean;
  }[];
  readonly lastSeen: string;
  /** Most tiles it can have walked since, over open ground. Null when unknown or in sight. */
  readonly tilesSince: number | null;
}

export const lastSeenText = (lastSeen: LastSeen): string => {
  if (lastSeen.kind === "now") return "In sight now";
  if (lastSeen.kind === "unknown") return "Last seen in an earlier turn";
  return lastSeen.tick === null
    ? `Last seen in turn ${lastSeen.turn}`
    : `Last seen in turn ${lastSeen.turn} at ${formatGameTime(lastSeen.tick)}`;
};

/** Tiles covered in a time over open ground, two at a time where that is quicker. */
export const tilesInTicks = (ticks: number, movement: Ruleset["movement"]): number => {
  const doubles = Math.floor(ticks / movement.doubleTicks);
  const rest = ticks - doubles * movement.doubleTicks;
  return doubles * 2 + (rest >= movement.singleTicks ? 1 : 0);
};

export const enemyCards = (
  enemies: readonly KnownEnemy[],
  match: Pick<MatchState, "turnNumber">,
  turnTicks: number,
  rules: Ruleset = ORIGINAL_RULES,
): readonly EnemyCard[] =>
  enemies.map((enemy): EnemyCard => {
    const since = isSeen(enemy) ? null : ticksSinceSeen(enemy, match, turnTicks);
    return {
      id: enemy.id,
      label: enemy.label,
      teamName: enemy.teamName,
      teamColor: enemy.teamColor,
      certainty: enemy.certainty,
      robotClass: enemy.kind?.robotClass ?? null,
      health:
        enemy.hp === null || enemy.kind === null ? null : { hp: enemy.hp, armor: enemy.kind.armor },
      posture: enemy.posture,
      facing: isSeen(enemy) ? enemy.heading : null,
      weapons: (enemy.kind?.weapons ?? []).map((id) => ({
        id,
        range: rules.weapons[id].maxRange,
        limited: isExplosiveWeapon(id),
      })),
      lastSeen: lastSeenText(enemy.lastSeen),
      tilesSince: since === null ? null : tilesInTicks(since, rules.movement),
    };
  });
