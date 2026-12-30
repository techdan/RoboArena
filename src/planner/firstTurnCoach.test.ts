import { describe, expect, it } from "vitest";
import type { RobotCommandSegment } from "../engine/types";
import {
  COACH_STEPS,
  coachFinished,
  currentCoachStep,
  rememberCoach,
  type CoachFacts,
  type CoachStepId,
} from "./firstTurnCoach";

const deploy: RobotCommandSegment = { kind: "deploy", to: { x: 2, y: 2 } };
const move: RobotCommandSegment = { kind: "move", path: [], posture: "upright" };
const face: RobotCommandSegment = { kind: "set-scan-direction", heading: "E" };
const aim: RobotCommandSegment = {
  kind: "aim-and-fire",
  target: { x: 6, y: 6 },
  weapon: "rifle",
  repeat: false,
};

const facts = (overrides: Partial<CoachFacts> = {}): CoachFacts => ({
  timelines: [[], []],
  ordersOpened: false,
  facingChosen: false,
  rehearsed: false,
  skipped: new Set<CoachStepId>(),
  ...overrides,
});

describe("first-turn coach", () => {
  it("walks deploy, move, orders, facing, aim, squad, rehearse and lock in order", () => {
    expect(COACH_STEPS.map((step) => step.id)).toEqual([
      "deploy",
      "move",
      "orders",
      "facing",
      "aim",
      "squad",
      "rehearse",
      "lock",
    ]);
    expect(currentCoachStep(facts()).id).toBe("deploy");
    expect(currentCoachStep(facts({ timelines: [[deploy], []] })).id).toBe("move");
    expect(currentCoachStep(facts({ timelines: [[deploy, move], []] })).id).toBe("orders");
    expect(
      currentCoachStep(facts({ timelines: [[deploy, move], []], ordersOpened: true })).id,
    ).toBe("facing");
    expect(
      currentCoachStep(facts({ timelines: [[deploy, move, face], []], ordersOpened: true })).id,
    ).toBe("aim");
    expect(
      currentCoachStep(facts({ timelines: [[deploy, move, face, aim], []], ordersOpened: true }))
        .id,
    ).toBe("squad");
    expect(
      currentCoachStep(
        facts({ timelines: [[deploy, move, face, aim], [deploy]], ordersOpened: true }),
      ).id,
    ).toBe("rehearse");
    expect(
      currentCoachStep(
        facts({
          timelines: [[deploy, move, face, aim], [deploy]],
          ordersOpened: true,
          rehearsed: true,
        }),
      ).id,
    ).toBe("lock");
  });

  it("goes back to an earlier step when undo removes the order it was waiting for", () => {
    const ahead = facts({ timelines: [[deploy, move], []], ordersOpened: true, rehearsed: true });
    expect(currentCoachStep(ahead).id).toBe("facing");
    expect(currentCoachStep({ ...ahead, timelines: [[deploy], []] }).id).toBe("move");
  });

  it("lets the player skip steps they cannot do yet, but only those", () => {
    const stuck = facts({ timelines: [[deploy, move], []], ordersOpened: true });
    expect(currentCoachStep({ ...stuck, skipped: new Set(["facing", "aim"]) }).id).toBe("squad");
    expect(COACH_STEPS.filter((step) => step.skippable).map((step) => step.id)).toEqual([
      "facing",
      "aim",
      "squad",
    ]);
  });

  it("counts picking the direction a robot already faces as facing it", () => {
    const facing = facts({ timelines: [[deploy, move], []], ordersOpened: true });
    expect(currentCoachStep({ ...facing, facingChosen: true }).id).toBe("aim");
  });

  it("introduces Scan & Fire beside Aim & Fire, and either one finishes the step", () => {
    const step = COACH_STEPS.find((candidate) => candidate.id === "aim")!;
    expect(step.body).toContain("Scan & fire");
    expect(step.body).toContain("Aim & fire");
    const scan: RobotCommandSegment = {
      kind: "scan-and-fire",
      weapon: "rifle",
      maxDistance: 18,
      seconds: 5,
    };
    for (const fire of [aim, scan])
      expect(
        currentCoachStep(facts({ timelines: [[deploy, move, face, fire], []], ordersOpened: true }))
          .id,
      ).toBe("squad");
  });

  it("uses plain words", () => {
    for (const step of COACH_STEPS)
      expect(`${step.title} ${step.body}`).not.toMatch(
        /selector|segment|heading|cone|acquire|playhead|rail|program/i,
      );
  });

  it("remembers that the guide is finished and tolerates blocked storage", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    expect(coachFinished(storage)).toBe(false);
    rememberCoach(storage, true);
    expect(coachFinished(storage)).toBe(true);
    rememberCoach(storage, false);
    expect(coachFinished(storage)).toBe(false);
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(coachFinished(blocked)).toBe(false);
    expect(() => rememberCoach(blocked, true)).not.toThrow();
  });
});
