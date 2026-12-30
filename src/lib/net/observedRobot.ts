/**
 * Planner and movie code work on complete robots, but the server sends only what
 * a player could see of another team's. This fills one in with its class's public
 * starting loadout: a stand-in, never the robot's real remaining ammunition.
 *
 * The loadout is that of the match's own rules; `observedRobot.test.ts` keeps it
 * the same as what `createDockedRobot` issues.
 */

import { isSupportedFormation } from "../../engine/formations";
import { rulesFor } from "../../engine/tunedRules";
import type { GameConfig, RobotState, WeaponId } from "../../engine/types";
import type { ObservedRobotState } from "./protocol";

export const completeObservedRobot = (
  robot: ObservedRobotState,
  config: Pick<GameConfig, "formation" | "rulesRevision">,
): RobotState => {
  const { formations, robots, weapons } = rulesFor(config);
  const formation = isSupportedFormation(config.formation)
    ? formations[config.formation]
    : undefined;
  const base = robots[robot.robotClass];
  const issued: Partial<Record<WeaponId, number>> =
    formation === undefined
      ? {}
      : { "grenade-launcher": formation.grenades, "missile-launcher": formation.missiles };
  return {
    id: robot.id,
    teamId: robot.teamId,
    definition: {
      ...base,
      ...(formation !== undefined && formation.grenades > 0
        ? { secondaryWeapons: [...(base.secondaryWeapons ?? []), "grenade-launcher" as const] }
        : {}),
      armor: robot.armor,
    },
    position: robot.position,
    hp: robot.hp,
    posture: robot.posture,
    scanHeading: robot.scanHeading,
    damageStaggerActionsRemaining: 0,
    ammo: Object.fromEntries(
      (Object.keys(weapons) as WeaponId[]).map((weapon) => [
        weapon,
        issued[weapon] ?? weapons[weapon].startingAmmo,
      ]),
    ) as RobotState["ammo"],
  };
};
