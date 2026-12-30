import { describe, expect, it } from "vitest";
import { canTraverse } from "../../engine/traversal";
import type { Posture } from "../../engine/types";
import { loadArena } from "../../lib/arenas";
import { planMovement } from "../segments";
import { RULESETS } from "./__fixtures__/changedRules";
import { createIntelBoard, tileFromIndex, tileIndex } from "./board";
import { UNREACHABLE } from "./travel";

const arena = await loadArena("rubble-two");

describe("travel times", () => {
  it.each(
    RULESETS.flatMap(([name, rules]) =>
      (["upright", "crouching"] as const).map((posture) => [posture, name, rules] as const),
    ),
  )(
    "equal the cost of the route the planner would order, %s, under %s",
    (posture: Posture, _, rules) => {
      const board = createIntelBoard(arena, rules);
      const starts = Array.from({ length: board.tileCount }, (_, index) =>
        tileFromIndex(board.arena, index),
      )
        .filter((tile) => canTraverse(posture, board.tileAt(tile)!.terrain))
        .filter((_, index) => index % 97 === 0);
      expect(starts.length).toBeGreaterThan(2);
      const { singleTicks, doubleTicks } = board.rules.movement;
      for (const from of starts) {
        const field = board.travelFrom(from, posture);
        for (let index = 0; index < board.tileCount; index += 7) {
          const to = tileFromIndex(board.arena, index);
          const plan = planMovement(board.arena, from, to, posture, rules);
          const cost =
            plan.kind === "error"
              ? UNREACHABLE
              : plan.segment.path.reduce(
                  (sum, step) => sum + (step.via === undefined ? singleTicks : doubleTicks),
                  0,
                );
          expect(field[index], `${from.x},${from.y} → ${to.x},${to.y}`).toBe(cost);
        }
        expect(field[tileIndex(board.arena, from)]).toBe(0);
      }
    },
  );
});
