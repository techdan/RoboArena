import { describe, expect, it } from "vitest";
import { ROBOT_DEFINITIONS, WEAPONS } from "../../engine/catalog.js";
import { ACTION_HELP, HELP_TOPICS, ROBOT_HELP, helpTopic, helpTopicsForTab } from "./content.js";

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

  it("derives robot and weapon facts from canonical catalogs", () => {
    const rifle = helpTopic("robot:rifle");
    expect(rifle.facts).toContainEqual({
      label: "Armor",
      value: `${ROBOT_DEFINITIONS.rifle.armor} HP`,
    });
    expect(rifle.facts.find((fact) => fact.label === "Weapons")?.value).toContain(
      WEAPONS.rifle.displayName,
    );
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
    expect(helpTopicsForTab("formations").map((topic) => topic.id)).toEqual([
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
