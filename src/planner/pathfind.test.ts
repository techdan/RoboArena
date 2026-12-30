import { describe, expect, it } from "vitest";
import { ORIGINAL_RULES } from "../engine/ruleset";
import type { Arena, Terrain } from "../engine/types";
import { findPath, reachableTiles, tileKey } from "./pathfind";

const arenaWith = (rows: readonly (readonly Terrain[])[]): Arena => ({
  type: "rubble",
  sizeName: "Planner Test",
  width: rows[0]?.length ?? 0,
  height: rows.length,
  tiles: rows.map((row) => row.map((terrain) => ({ terrain }))),
  homeAreas: [],
});

describe("planner A*", () => {
  it("cached hover reachability agrees with routing across blocked, slow and diagonal terrain", () => {
    const arena = arenaWith([
      ["open", "wall", "open", "wall", "open"],
      ["wall", "open", "rough", "wall", "open"],
      ["open", "bush", "open", "wall", "open"],
      ["open", "open", "open", "wall", "open"],
    ]);
    for (const posture of ["upright", "ducking", "crouching"] as const) {
      const start = { x: 0, y: 0 };
      const reached = reachableTiles(arena, start, posture);
      for (let y = 0; y < arena.height; y += 1) {
        for (let x = 0; x < arena.width; x += 1) {
          const goal = { x, y };
          expect(reached.has(tileKey(goal))).toBe(
            findPath(arena, start, goal, posture, ORIGINAL_RULES).kind === "path",
          );
        }
      }
    }
  });
  it("finds a deterministic direct route across open ground", () => {
    const arena = arenaWith(Array.from({ length: 5 }, () => Array<Terrain>(5).fill("open")));
    expect(findPath(arena, { x: 0, y: 0 }, { x: 4, y: 4 }, "upright", ORIGINAL_RULES)).toEqual({
      kind: "path",
      steps: [
        { x: 1, y: 1 },
        { x: 2, y: 2 },
        { x: 3, y: 3 },
        { x: 4, y: 4 },
      ],
    });
  });

  it("routes around walls and reports blocked/out-of-bounds destinations", () => {
    const arena = arenaWith([
      ["open", "open", "wall", "open", "open"],
      ["open", "open", "wall", "open", "open"],
      ["open", "open", "wall", "open", "open"],
      ["open", "open", "open", "open", "open"],
    ]);
    const route = findPath(arena, { x: 0, y: 0 }, { x: 4, y: 0 }, "upright", ORIGINAL_RULES);
    expect(route.kind).toBe("path");
    if (route.kind === "path") expect(route.steps).toContainEqual({ x: 2, y: 3 });
    expect(findPath(arena, { x: 0, y: 0 }, { x: 2, y: 0 }, "upright", ORIGINAL_RULES)).toEqual({
      kind: "error",
      reason: "blocked",
    });
    expect(findPath(arena, { x: 0, y: 0 }, { x: 5, y: 0 }, "upright", ORIGINAL_RULES)).toEqual({
      kind: "error",
      reason: "out-of-bounds",
    });
  });

  it("respects crouching traversal restrictions", () => {
    const arena = arenaWith([["open", "rough", "open"]]);
    expect(findPath(arena, { x: 0, y: 0 }, { x: 2, y: 0 }, "crouching", ORIGINAL_RULES)).toEqual({
      kind: "error",
      reason: "unreachable",
    });
  });

  it("hugs the straight line between equal-cost routes across open ground", () => {
    const arena = arenaWith(Array.from({ length: 9 }, () => Array<Terrain>(11).fill("open")));
    const route = findPath(arena, { x: 1, y: 4 }, { x: 9, y: 4 }, "upright", ORIGINAL_RULES);
    expect(route.kind).toBe("path");
    if (route.kind === "path") {
      expect(route.steps.every((step) => step.y === 4)).toBe(true);
    }
  });

  it("prefers the lowest tick-cost route over an equally short slow route", () => {
    const arena = arenaWith(
      Array.from({ length: 7 }, (_, y) =>
        Array.from({ length: 5 }, (_, x) => (x === 2 && y > 0 && y < 6 ? "rough" : "open")),
      ),
    );
    const route = findPath(arena, { x: 2, y: 6 }, { x: 2, y: 0 }, "upright", ORIGINAL_RULES);
    expect(route.kind).toBe("path");
    if (route.kind === "path") {
      expect(route.steps).toHaveLength(6);
      expect(
        route.steps.slice(0, -1).every((step) => arena.tiles[step.y]?.[step.x]?.terrain === "open"),
      ).toBe(true);
    }
  });
});
