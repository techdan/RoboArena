/**
 * Planner and movie code work on complete robots, but the server sends only what
 * a player could see of another team's. This fills one in with its class's public
 * starting loadout: a stand-in, never the robot's real remaining ammunition.
 *
 * It composes the engine's plain data because pages cannot bundle `catalog.ts`
 * (see `browserBundle.test.ts`); `observedRobot.test.ts` keeps the two the same.
 */

import { ROBOT_CATALOG_DATA, WEAPON_CATALOG_DATA } from "../../engine/catalogData";
import { FORMATION_SETUPS, isSupportedFormation } from "../../engine/formations";
import type { MatchState, RobotState, WeaponId } from "../../engine/types";
import type { ObservedRobotState } from "./protocol";

export const completeObservedRobot = (
  robot: ObservedRobotState,
  formationName: MatchState["config"]["formation"],
): RobotState => {
  const formation = isSupportedFormation(formationName)
    ? FORMATION_SETUPS[formationName]
    : undefined;
  const base = ROBOT_CATALOG_DATA[robot.robotClass];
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
      (Object.keys(WEAPON_CATALOG_DATA) as WeaponId[]).map((weapon) => [
        weapon,
        issued[weapon] ?? WEAPON_CATALOG_DATA[weapon].startingAmmo,
      ]),
    ) as RobotState["ammo"],
  };
};
