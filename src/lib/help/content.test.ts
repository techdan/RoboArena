import { describe, expect, it } from "vitest";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset.js";
import { TUNED_RULES } from "../../engine/tunedRules.js";
import { FLOOR_STYLE_IDS } from "../../planner/intel/floorStyles";
import { hitChancePercent } from "./bootCamp.js";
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
      ["view:tile-details", "robots.rifle.accuracy", 0],
      ["view:tile-details", "directFire.coverScore.1", 2],
      ["view:destroy-chance", "robots.rifle.armor", 100],
      ["view:destroy-chance", "weapons.rifle.damageRoll.base", 40],
      ["view:blast-warnings", "weapons.grenade-launcher.blast.radius", 1],
      ["view:blast-warnings", "weapons.missile-launcher.blast.radius", 1],
      ["view:blast-warnings", "timeBomb.blast.radius", 3],
      ["view:blast-warnings", "explosives.grenade.exactDistance", 3],
      ["view:blast-warnings", "explosives.missile.exactDistance", 3],
      ["view:last-seen", "movement.doubleTicks", 60],
    ];
    for (const [id, path, value] of changed)
      expect(text(id, withNumber(path, value)), path).not.toBe(text(id, ORIGINAL_RULES));
  });
});

describe("the pages on the tactical views", () => {
  const VIEW_HELP = HELP_TOPICS.filter((topic) => topic.tab === "views");

  it("cover every view the planner offers", () => {
    expect(VIEW_HELP.map((topic) => topic.id)).toEqual([
      "view:danger",
      "view:coverage",
      "view:sight",
      "view:tile-details",
      "view:destroy-chance",
      "view:blast-warnings",
      "view:last-seen",
    ]);
  });

  it("show the marks the board draws, with the chances they stand for", () => {
    const [inSight, earlier] = helpTopic("view:danger").facts;
    expect(inSight!.value).toBe("Under 25% · 25–49% · 50–74% · 75% or more");
    expect(earlier!.value).toBe("Under 50% · 50% or more");
    const shown = VIEW_HELP.flatMap(({ facts }) => facts.flatMap(({ marks }) => marks ?? []));
    expect(shown.map(({ style }) => style).sort()).toEqual([...FLOOR_STYLE_IDS].sort());
  });

  it("quote for each cover the odds of a Rifle facing its target", () => {
    for (const rules of [ORIGINAL_RULES, TUNED_RULES]) {
      const { value } = helpTopic("view:tile-details", rules).facts[0]!;
      const quoted = [...value.matchAll(/(None|Light|Good|Best) (\d+)%/g)].map((match) =>
        Number(match[2]),
      );
      expect(quoted).toEqual(
        ([4, 3, 2, 1] as const).map((coverClass) =>
          hitChancePercent({ robotClass: "rifle", distance: 12, coverClass }, rules),
        ),
      );
    }
  });

  it("give the example the aim card would give", () => {
    const shots = (rules: Ruleset) =>
      [
        ...helpTopic("view:destroy-chance", rules).facts[0]!.value.matchAll(/with (\d+) shots/g),
      ].map((match) => Number(match[1]));
    const classic = shots(ORIGINAL_RULES);
    const tuned = shots(TUNED_RULES);
    expect(classic[1]).toBeGreaterThan(classic[0]!);
    // The Rifle hits harder under RoboArena's own rules, so fewer shots do it.
    expect(tuned[0]).toBeLessThan(classic[0]!);
  });

  it("type in no number of their own: every digit follows the rules or is the example's", () => {
    for (const { id, summary, details } of VIEW_HELP)
      expect([summary, ...details].join(" "), id).not.toMatch(/\d/);
  });

  it("state facts and never advise", () => {
    for (const { id, summary, details } of VIEW_HELP)
      expect([summary, ...details].join(" "), id).not.toMatch(
        /\b(should|recommend|best to|avoid|try to|better to|make sure)\b/i,
      );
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
