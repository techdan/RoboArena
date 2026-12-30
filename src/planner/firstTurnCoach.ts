/**
 * First-turn coach: the ordered steps that walk a new player through planning
 * a real turn, and the rule that decides which step is current.
 *
 * Steps advance only on things the player actually did (orders in the draft,
 * using the command bar, Rehearse running), never on a timer, so the guide
 * cannot run ahead of the player. Pure data; the planner supplies the facts.
 */

import type { RobotCommandSegment } from "../engine/types";

export type CoachStepId =
  "deploy" | "move" | "orders" | "facing" | "aim" | "squad" | "rehearse" | "lock";

export interface CoachStep {
  readonly id: CoachStepId;
  readonly title: string;
  readonly body: string;
  /** Steps a player may reasonably be unable to do right now (no shot in sight). */
  readonly skippable: boolean;
}

export const COACH_STEPS: readonly CoachStep[] = [
  {
    id: "deploy",
    title: "Drop in your first robot",
    body: "Your robots start off the field. Tap a marked tile in your home corner to place the selected robot there.",
    skippable: false,
  },
  {
    id: "move",
    title: "Give it somewhere to go",
    body: "Tap any open floor tile. The robot takes the quickest route, drawn as light on the floor. Moving uses part of its {seconds} seconds.",
    skippable: false,
  },
  {
    id: "orders",
    title: "Meet the order bar",
    body: "Everything this robot can do is in the bar above the timeline. Try one: Duck and Crouch make it harder to hit.",
    skippable: false,
  },
  {
    id: "facing",
    title: "Point it the right way",
    body: "A robot only sees and shoots at enemies in front of it, and it starts out facing the middle. Press Face in the bar and pick a direction.",
    skippable: true,
  },
  {
    id: "aim",
    title: "Get it shooting",
    body: "Scan & fire shoots at any enemy that comes into view: best when you can't see one yet. Aim & fire shoots one tile you pick, seen or not. Add either.",
    skippable: true,
  },
  {
    id: "squad",
    title: "Plan the rest of the squad",
    body: "Pick each robot on the left, or press its number, and give it orders. They all act at the same time.",
    skippable: true,
  },
  {
    id: "rehearse",
    title: "Rehearse the turn",
    body: "Press Rehearse to watch your squad play out its {seconds} seconds. Drag the time marker to check any moment. Enemy plans stay secret.",
    skippable: false,
  },
  {
    id: "lock",
    title: "Lock your orders",
    body: "Happy with the plan? Press Lock orders at the top. Once every player has locked, the turn plays as a movie for everyone.",
    skippable: false,
  },
];

/** What the planner has seen the player do so far. */
export interface CoachFacts {
  /** The current draft's command segments for each robot that can still act. */
  readonly timelines: readonly (readonly RobotCommandSegment[])[];
  readonly ordersOpened: boolean;
  /** The player picked a direction, even the one the robot already faces. */
  readonly facingChosen: boolean;
  readonly rehearsed: boolean;
  readonly skipped: ReadonlySet<CoachStepId>;
}

const anySegment = (facts: CoachFacts, kinds: readonly RobotCommandSegment["kind"][]) =>
  facts.timelines.some((segments) => segments.some((segment) => kinds.includes(segment.kind)));

export const isCoachStepDone = (id: CoachStepId, facts: CoachFacts): boolean => {
  if (facts.skipped.has(id)) return true;
  switch (id) {
    case "deploy":
      return anySegment(facts, ["deploy"]);
    case "move":
      return anySegment(facts, ["move"]);
    case "orders":
      return facts.ordersOpened;
    case "facing":
      return facts.facingChosen || anySegment(facts, ["set-scan-direction"]);
    case "aim":
      return anySegment(facts, ["aim-and-fire", "scan-and-fire"]);
    case "squad":
      return facts.timelines.length > 0 && facts.timelines.every((segments) => segments.length > 0);
    case "rehearse":
      return facts.rehearsed;
    case "lock":
      // Locking leaves the planner; the last step is dismissed by the player.
      return false;
  }
};

/**
 * The first step not yet done, in order. Earlier steps stay the gate: a
 * player who aims before moving is still asked to move first, because undo
 * can take orders back out of the draft.
 */
export const currentCoachStep = (facts: CoachFacts): CoachStep =>
  COACH_STEPS.find((step) => !isCoachStepDone(step.id, facts)) ?? COACH_STEPS.at(-1)!;

export const COACH_STORAGE_KEY = "roboarena.firstTurnCoach";

export const coachFinished = (storage: Pick<Storage, "getItem"> | undefined): boolean => {
  try {
    return storage?.getItem(COACH_STORAGE_KEY) === "done";
  } catch {
    return false;
  }
};

export const rememberCoach = (
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined,
  finished: boolean,
): void => {
  try {
    if (finished) storage?.setItem(COACH_STORAGE_KEY, "done");
    else storage?.removeItem(COACH_STORAGE_KEY);
  } catch {
    // Storage blocked: the guide simply shows again next time.
  }
};
