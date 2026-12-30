import { describe, expect, it } from "vitest";
import { TUNED_RULES } from "../../engine/tunedRules";
import type { MatchState, RobotClass } from "../../engine/types";
import { loadArena } from "../../lib/arenas";
import { projectMatchState } from "../../../server/view";
import { createBot } from "./bot";
import { createMatch, playMatch, playTurns, type MatchSpec } from "./match";
import { isBlastSource } from "./record";
import { changeRules } from "./rulesFile";
import { COMPETENT_STYLES, STYLES, SWITCHABLE_TRAITS, parseStyle } from "./styles";

const FULL: readonly RobotClass[] = ["rifle", "burst", "auto", "missile"];
const arena = await loadArena("rubble-two");

const spec = (seed: string, first: string, second = first): MatchSpec => ({
  seed,
  arena: "rubble-two",
  formation: "standard",
  turnLengthSeconds: 15,
  maxTurns: 30,
  explosives: true,
  teams: [
    { style: first, roster: FULL, homeSlot: 0 },
    { style: second, roster: FULL, homeSlot: 2 },
  ],
});

/** A match a few turns in, with robots of both Teams on the map. */
const midMatch = (style: string): MatchState => {
  const played = playMatch({ ...spec("mid", "hold"), maxTurns: 2 }, arena);
  expect(played.turns.length, style).toBe(2);
  return played.turns.at(-1)!.after;
};

describe("balance-lab bots", () => {
  it("plan the same orders wherever hidden enemies are", { timeout: 60_000 }, () => {
    for (const style of Object.keys(STYLES)) {
      const state = midMatch(style);
      const visible = new Set(
        projectMatchState(state, "t1").teams.flatMap((team) =>
          team.robots.map((robot) => robot.id),
        ),
      );
      const hidden = state.teams[1]!.robots.filter((robot) => !visible.has(robot.id));
      expect(hidden.length).toBeGreaterThan(0);
      const moved: MatchState = {
        ...state,
        teams: [
          state.teams[0]!,
          {
            ...state.teams[1]!,
            robots: state.teams[1]!.robots.map((robot) =>
              visible.has(robot.id)
                ? robot
                : { ...robot, position: { x: 1, y: 22 }, hp: 1, posture: "crouching" as const },
            ),
          },
        ],
      };
      const plan = (from: MatchState): string =>
        JSON.stringify(
          createBot({ teamId: "t1", style, seed: "fair" }).plan(projectMatchState(from, "t1")),
        );
      // The visibility of the moved robots is recomputed, so compare the views first.
      const view = (from: MatchState): string =>
        JSON.stringify(projectMatchState(from, "t1").teams);
      if (view(moved) === view(state)) expect(plan(moved), style).toBe(plan(state));
      else throw new Error("Moving a hidden robot made it visible; pick another tile.");
    }
  });

  it("never plan an illegal command, and finish most matches", { timeout: 60_000 }, () => {
    let undecided = 0;
    let matches = 0;
    for (const first of Object.keys(STYLES))
      for (const second of Object.keys(STYLES)) {
        const played = playMatch(spec(`legal/${first}/${second}`, first, second), arena);
        expect(played.droppedSegments, `${first} vs ${second}`).toBe(0);
        matches += 1;
        if (played.record.winner === null) undecided += 1;
      }
    expect(undecided / matches).toBeLessThan(0.2);
  });

  it("keep to a launcher's own range when a ruleset shortens it", { timeout: 60_000 }, () => {
    const rules = changeRules(TUNED_RULES, "short launchers", {
      "weapons.missile-launcher.maxRange": 6,
      "weapons.grenade-launcher.maxRange": 6,
    });
    for (const style of COMPETENT_STYLES)
      for (let seed = 0; seed < 4; seed += 1) {
        const played = playMatch(spec(`short/${seed}`, style), arena, rules);
        expect(played.droppedSegments, style).toBe(0);
      }
  });

  it("use launchers without mostly hitting their own side", { timeout: 60_000 }, () => {
    let own = 0;
    let enemy = 0;
    for (const style of COMPETENT_STYLES)
      for (let seed = 0; seed < 6; seed += 1) {
        const { record } = playMatch(spec(`blast/${seed}`, style), arena);
        for (const team of record.teams) {
          for (const [source, amount] of Object.entries(team.damage))
            if (isBlastSource(source)) enemy += amount;
          for (const [source, amount] of Object.entries(team.friendlyDamage))
            if (isBlastSource(source)) own += amount;
        }
      }
    expect(enemy).toBeGreaterThan(500);
    expect(own / (own + enemy)).toBeLessThan(0.25);
  });

  it("depend on the seed and nothing else", { timeout: 60_000 }, () => {
    const record = (seed: string): string =>
      JSON.stringify(playMatch(spec(seed, "cover", "rush"), arena).record);
    expect(record("a")).toBe(record("a"));
    expect(record("a")).not.toBe(record("b"));
  });

  it("lose the habit a style name takes away", { timeout: 60_000 }, () => {
    expect(parseStyle("cover-no-posture-no-scan")).toEqual({
      ...STYLES.cover,
      posture: false,
      scan: false,
    });
    expect(() => parseStyle("rush-no-cover")).toThrow("does not use");
    expect(parseStyle("hold@8")).toEqual({ ...STYLES.hold, fixedScan: 8 });
    expect(() => parseStyle("hold@far")).toThrow("whole number");
    expect(() => parseStyle("camper")).toThrow("Unknown style");
    for (const style of COMPETENT_STYLES)
      for (const trait of SWITCHABLE_TRAITS.filter((entry) => STYLES[style][entry])) {
        const orders = [style, `${style}-no-${trait}`].map((name) => {
          const { turns } = playTurns({
            initialState: createMatch(spec("trait", name), arena),
            planners: ["t1", "t2"].map(
              (teamId) => createBot({ teamId, style: name, seed: "trait" }).plan,
            ),
            seed: "trait",
            maxTurns: 8,
          });
          return JSON.stringify(turns.map((turn) => turn.orders));
        });
        // Aim & Fire needs an enemy in view at the start of a turn, which is rare.
        if (trait !== "aim") expect(orders[0], `${style}/${trait}`).not.toBe(orders[1]);
      }
  });
});
