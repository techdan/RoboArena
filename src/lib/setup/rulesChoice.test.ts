import { describe, expect, it } from "vitest";
import { makeOpenArena } from "../../engine/__fixtures__/match";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import { TUNED_RULES, rulesFor } from "../../engine/tunedRules";
import { createSurvivalMatchState, formationRoster } from "./matchState";
import {
  RULES_DETAILS,
  matchRulesChoice,
  roomRulesChoice,
  rulesRevisionFor,
  rulesetFor,
} from "./rulesChoice";
import {
  configForLength,
  DEFAULT_ROOM_CONFIG,
  RULES_CHOICES,
  roomConfigSchema,
  withGameLength,
  type RoomConfig,
} from "./validate";

/** A room saved before the choice existed. */
const oldRoom = (): RoomConfig => {
  const config: Record<string, unknown> = { ...DEFAULT_ROOM_CONFIG };
  delete config.rules;
  return roomConfigSchema.parse(config);
};

describe("the rules a room plays by", () => {
  it("are the tuned ones in a new room and Classic in a room saved without the choice", () => {
    expect(roomRulesChoice(DEFAULT_ROOM_CONFIG)).toBe("tuned");
    expect(roomRulesChoice(configForLength("battle"))).toBe("tuned");
    expect(roomRulesChoice(oldRoom())).toBe("classic");
    for (const rules of RULES_CHOICES)
      expect(roomRulesChoice(roomConfigSchema.parse({ ...oldRoom(), rules }))).toBe(rules);
    expect(roomConfigSchema.safeParse({ ...oldRoom(), rules: "easy" }).success).toBe(false);
  });

  it("survive a change of game length, also in an old room", () => {
    for (const config of [oldRoom(), { ...DEFAULT_ROOM_CONFIG, rules: "classic" as const }])
      expect(roomRulesChoice(withGameLength(config, "battle"))).toBe("classic");
    expect(withGameLength(DEFAULT_ROOM_CONFIG, "battle")).toEqual(configForLength("battle"));
    // A map the host picked stays; the usual map follows the length.
    const picked = { ...DEFAULT_ROOM_CONFIG, arenaName: "suburb-four" as const };
    expect(withGameLength(picked, "battle").arenaName).toBe("suburb-four");
  });

  it("reach the match as its rules revision, and are read back from it", () => {
    const match = (choice: (typeof RULES_CHOICES)[number]) =>
      createSurvivalMatchState({
        arena: makeOpenArena(),
        formation: "standard",
        length: "melee",
        turnLengthSeconds: 15,
        rulesRevision: rulesRevisionFor(choice),
        teams: [
          {
            id: "a",
            name: "A",
            color: "red",
            side: 1,
            homeSlot: 0,
            roster: formationRoster("standard", "melee"),
          },
        ],
      });
    for (const [choice, rules] of [
      ["tuned", TUNED_RULES],
      ["classic", ORIGINAL_RULES],
    ] as const) {
      const state = match(choice);
      expect(rulesFor(state.config)).toBe(rules);
      expect(rulesetFor(choice)).toBe(rules);
      expect(matchRulesChoice(state.config)).toBe(choice);
      const missile = state.teams[0]!.robots.at(-1)!;
      expect(missile.definition.class).toBe("missile");
      expect([missile.hp, missile.definition.armor]).toEqual([
        rules.robots.missile.armor,
        rules.robots.missile.armor,
      ]);
    }
    for (const rulesRevision of [2, 3, 4, 5] as const)
      expect(matchRulesChoice({ rulesRevision })).toBe("classic");
    expect(matchRulesChoice({})).toBe("classic");
  });

  it("are described with their own numbers", () => {
    expect(RULES_DETAILS.tuned.summary).toContain("22–29");
    expect(RULES_DETAILS.tuned.summary).toContain("120");
    expect(RULES_DETAILS.classic.summary).toContain("10–17");
    expect(RULES_DETAILS.classic.summary).toContain("100");
  });
});
