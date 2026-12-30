import { describe, expect, it } from "vitest";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset.js";
import { TUNED_RULES } from "../../engine/tunedRules.js";
import { helpTopic as topicFor, helpTopics, type HelpTopicId } from "./content.js";

const HELP_TOPICS = helpTopics(ORIGINAL_RULES);
const ROBOT_HELP = HELP_TOPICS.filter((topic) => topic.tab === "robots");
const ACTION_HELP = HELP_TOPICS.filter((topic) => topic.tab === "actions");
const helpTopic = (id: HelpTopicId, rules: Ruleset = ORIGINAL_RULES) => topicFor(id, rules);

/** A copy of the original's rules with one number replaced. */
const withNumber = (path: string, value: number): Ruleset => {
  const rules = structuredClone(ORIGINAL_RULES);
  const keys = path.split(".");
  const last = keys.pop()!;
  const parent = keys.reduce<Record<string, unknown>>(
    (at, key) => at[key] as Record<string, unknown>,
    rules as unknown as Record<string, unknown>,
  );
  expect(typeof parent[last], path).toBe("number");
  parent[last] = value;
  return rules;
};

describe("the guide under different rules", () => {
  const text = (id: HelpTopicId, rules: Ruleset) => JSON.stringify(helpTopic(id, rules));

  it("gives the armor and weapons of the match's own rules", () => {
    for (const rules of [ORIGINAL_RULES, TUNED_RULES])
      for (const robotClass of ["rifle", "burst", "auto", "missile"] as const) {
        const { facts } = helpTopic(`robot:${robotClass}`, rules);
        expect(facts).toContainEqual({
          label: "Armor",
          value: `${rules.robots[robotClass].armor} HP`,
        });
        expect(facts.find((fact) => fact.label === "Weapons")?.value).toContain(
          rules.weapons[rules.robots[robotClass].primaryWeapon].displayName,
        );
      }
    expect(text("robot:missile", TUNED_RULES)).not.toBe(text("robot:missile", ORIGINAL_RULES));
  });

  it("follows every number it quotes, not only the ones that differ today", () => {
    const changed: readonly (readonly [HelpTopicId, string, number])[] = [
      ["robot:rifle", "weapons.rifle.maxRange", 15],
      ["robot:missile", "weapons.missile-launcher.startingAmmo", 2],
      ["action:movement", "movement.singleTicks", 36],
      ["action:movement", "movement.doubleTicks", 48],
      ["action:movement", "movement.deployTicks", 66],
      ["action:posture", "movement.postureTicks", 36],
      ["action:scan-direction", "movement.scanTurnTicks", 12],
      ["action:aim-fire", "weapons.rifle.firingIntervalTicks", 42],
      ["action:scan-fire", "weapons.rifle.scanFiringIntervalTicks", 42],
      ["action:scan-fire", "scanFire.explosiveMinDistance", 4],
      ["action:zap", "zap.cooldownTicks", 66],
      ["action:zap", "zap.damageRoll.base", 21],
      ["action:place-bomb", "timeBomb.placeTicks", 66],
      ["action:place-bomb", "timeBomb.blast.radius", 3],
      ["action:self-destruct", "selfDestruct.commandTicks", 36],
      ["action:self-destruct", "selfDestruct.impactTicks", 18],
    ];
    for (const [id, path, value] of changed)
      expect(text(id, withNumber(path, value)), path).not.toBe(text(id, ORIGINAL_RULES));
  });
});

describe("Phase 11.5 help content", () => {
  it("exposes every shipped non-Stealth class and omits Stealth", () => {
    expect(ROBOT_HELP.map((topic) => topic.id)).toEqual([
      "robot:rifle",
      "robot:burst",
      "robot:auto",
      "robot:missile",
    ]);
    expect(HELP_TOPICS.map((topic) => String(topic.id))).not.toContain("robot:stealth");
  });

  it("derives movement timing from engine constants", () => {
    const movement = ACTION_HELP.find((topic) => topic.id === "action:movement");
    expect(movement?.facts).toContainEqual({
      label: "One tile",
      value: "0.50s",
    });
  });

  it("covers Zap, Place Bomb and both lobby formations", () => {
    expect(helpTopic("action:zap").facts).toContainEqual({ label: "Duration", value: "1–40s" });
    expect(helpTopic("action:place-bomb").facts).toContainEqual({
      label: "Placing",
      value: "1.00s",
    });
    expect(helpTopic("action:self-destruct").facts).toEqual([
      { label: "Command", value: "0.33s" },
      { label: "Blast", value: "0.17s after start" },
      { label: "Blast radius", value: "4 tiles, every Side" },
    ]);
    const formations = HELP_TOPICS.filter((topic) => topic.tab === "formations");
    expect(formations.map((topic) => topic.id)).toEqual([
      "formation:beginner",
      "formation:standard",
    ]);
  });
});

describe("rules the planner cards rely on", () => {
  const topic = (id: string) => {
    const found = ACTION_HELP.find((entry) => entry.id === id)!;
    return [found.summary, ...found.details, ...found.facts.map((fact) => fact.value)].join(" ");
  };

  it("states that a shorter Scan & Fire distance aims better, with the engine's numbers", () => {
    const scan = topic("action:scan-fire");
    expect(scan).toContain("watching less far aims better");
    expect(scan).toContain("Watching 6 tiles: 94% standing, 81% crouching");
    expect(scan).toContain("Watching 12 tiles: 94% standing, 56% crouching");
    expect(scan).toContain("Watching 18 tiles: 69% standing, 31% crouching");
  });

  it("states how far grenades and missiles can land from their target", () => {
    const aim = topic("action:aim-fire");
    expect(aim).toContain("Grenades land exactly up to 4 tiles away");
    expect(aim).toContain("Missiles land exactly up to 12 tiles away");
  });
});
