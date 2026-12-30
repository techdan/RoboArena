import { describe, expect, it } from "vitest";
import type { RobotClass } from "../../engine/types";
import { FORMATION_SETUPS } from "../../engine/formations";
import { rulesFor } from "../../engine/tunedRules";
import { createDockedRobot } from "../setup/matchState";
import { completeObservedRobot } from "./observedRobot";
import { observeRobot } from "./protocol";

const CLASSES: readonly RobotClass[] = ["rifle", "burst", "auto", "missile"];

describe("robots completed from what a player can see", () => {
  it("match a freshly issued robot of that class in every formation, under both rules", () => {
    for (const rulesRevision of [5, 6] as const)
      for (const formation of ["beginner", "standard"] as const) {
        for (const robotClass of CLASSES) {
          const rules = rulesFor({ rulesRevision });
          const setup = rules.formations[formation];
          const issued = createDockedRobot("bravo", robotClass, 1, setup, rules);
          expect(completeObservedRobot(observeRobot(issued), { formation, rulesRevision })).toEqual(
            issued,
          );
        }
      }
  });

  it("carry nothing of the real robot's ammunition, stagger or bombs", () => {
    const issued = createDockedRobot("bravo", "missile", 0, FORMATION_SETUPS.standard);
    const spent = {
      ...issued,
      ammo: { ...issued.ammo, "missile-launcher": 0, "grenade-launcher": 0 },
      damageStaggerActionsRemaining: 2,
      timeBombs: 0,
    };
    const config = { formation: "standard", rulesRevision: 5 } as const;
    expect(completeObservedRobot(observeRobot(spent), config)).toEqual(
      completeObservedRobot(observeRobot(issued), config),
    );
  });
});
