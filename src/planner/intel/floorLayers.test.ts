import { describe, expect, it } from "vitest";
import { makeMatch, makeOpenArena, makeRobot } from "../../engine/__fixtures__/match";
import type { Arena, MatchState, Terrain, TileCoord } from "../../engine/types";
import { createIntelBoard, tileFromIndex } from "./board";
import {
  blastReach,
  coverageFloor,
  dangerFloor,
  floorStyleAt,
  sightFloor,
  unionMask,
} from "./floorLayers";
import {
  FLOOR_STYLE_IDS,
  FLOOR_STYLES,
  floorSwatch,
  MARK_SIZE,
  type FloorStyleId,
} from "./floorStyles";
import { planIntel } from "./planIntel";

const walls: readonly (readonly [number, number, Terrain])[] = [
  [9, 6, "wall"],
  [9, 7, "wall"],
  [9, 8, "low-wall"],
  [13, 5, "bush"],
  [6, 9, "rough"],
];
const arena: Arena = (() => {
  const open = makeOpenArena(24, 15);
  return {
    ...open,
    tiles: open.tiles.map((row, y) =>
      row.map((tile, x) => {
        const spot = walls.find(([wx, wy]) => wx === x && wy === y);
        return spot === undefined ? tile : { terrain: spot[2] };
      }),
    ),
  };
})();
const thrower = makeRobot("team-1-r1", "team-1", "rifle", { x: 4, y: 7 }, { scanHeading: "E" });
const base = makeMatch({
  arena,
  teamOneRobots: [
    { ...thrower, ammo: { ...thrower.ammo, "grenade-launcher": 3 } },
    makeRobot("team-1-r2", "team-1", "rifle", { x: 4, y: 11 }, { scanHeading: "E" }),
  ],
  teamTwoRobots: [
    makeRobot("team-2-r1", "team-2", "rifle", { x: 18, y: 7 }, { scanHeading: "W" }),
    makeRobot("team-2-r2", "team-2", "burst", { x: 14, y: 3 }, { scanHeading: "S" }),
  ],
});
const match: MatchState = {
  ...base,
  config: { ...base.config, formation: "standard", rulesRevision: 5 },
  lastKnownMarkers: new Map([["team-1", [{ enemyId: "team-2-r4", at: { x: 20, y: 13 } }]]]),
};
const board = createIntelBoard(arena);
const intel = planIntel({
  board,
  match,
  playerId: "team-1",
  orders: {
    turnNumber: 1,
    timelines: [
      {
        robotId: "team-1-r1",
        segments: [{ kind: "scan-and-fire", weapon: "rifle", maxDistance: 5, seconds: 5 }],
      },
    ],
  },
});
const everyTile = Array.from({ length: board.tileCount }, (_, index) =>
  tileFromIndex(arena, index),
);

describe("floor marks", () => {
  it("shades each tile the way its details read", () => {
    const floor = dangerFloor(arena, intel.danger("ducking"));
    const seenStyles = new Set<FloorStyleId | null>();
    for (const tile of everyTile) {
      const report = intel.inspect(tile, null, "ducking")!;
      const chances = (certainty: "seen" | "remembered") =>
        report.fire
          .filter((fire) => fire.enemy.certainty === certainty)
          .map((fire) => (fire.now?.status === "eligible" ? fire.now.chancePercent : 0));
      const seen = Math.max(0, ...chances("seen"));
      const remembered = Math.max(0, ...chances("remembered"));
      const expected: FloorStyleId | null =
        seen >= 75
          ? "danger-severe"
          : seen >= 50
            ? "danger-high"
            : seen >= 25
              ? "danger-medium"
              : seen > 0
                ? "danger-low"
                : remembered >= 50
                  ? "remembered-high"
                  : remembered > 0
                    ? "remembered-low"
                    : null;
      const actual = floorStyleAt(floor, tile);
      expect({ tile, style: actual }).toEqual({ tile, style: expected });
      seenStyles.add(actual);
    }
    // The setup has to exercise more than one level and bare ground.
    expect(seenStyles.has(null)).toBe(true);
    expect(seenStyles.size).toBeGreaterThanOrEqual(4);
  });

  it("tells one watcher, several and Scan & Fire reach apart, and leaves the rest bare", () => {
    const floor = coverageFloor(board, intel.coverage(0));
    expect(floorStyleAt(floor, { x: 7, y: 7 })).toBe("watched-firing");
    expect(floorStyleAt(floor, { x: 12, y: 11 })).toBe("watched-more");
    expect(floorStyleAt(floor, { x: 1, y: 7 })).toBeNull();
    expect(floorStyleAt(floor, { x: 9, y: 6 })).toBeNull();
    const styles = new Set(everyTile.map((tile) => floorStyleAt(floor, tile)));
    expect(styles).toEqual(new Set([null, "watched-one", "watched-more", "watched-firing"]));
  });

  it("shades what a tile can see and nothing behind a wall", () => {
    const from = { x: 8, y: 6 };
    const floor = sightFloor(board, from);
    expect(floorStyleAt(floor, { x: 2, y: 6 })).toBe("sight");
    expect(floorStyleAt(floor, { x: 12, y: 6 })).toBeNull();
    for (const tile of everyTile)
      if (floorStyleAt(floor, tile) !== null)
        expect(board.sightBetween(from, tile)).toBeGreaterThan(0);
  });

  it("answers one tile of sight the same with and without the whole field", () => {
    const from = { x: 15, y: 9 };
    const cold = createIntelBoard(arena);
    const single = everyTile.map((tile) => cold.sightBetween(from, tile));
    expect(single).toEqual(Array.from(board.sightFrom(from)));
    board.sightFrom(from);
    expect(everyTile.map((tile) => board.sightBetween(from, tile))).toEqual(single);
  });

  it("outlines at least every tile where a robot is warned", () => {
    const at: TileCoord = { x: 6, y: 7 };
    const risky = planIntel({
      board,
      match,
      playerId: "team-1",
      orders: { turnNumber: 1, timelines: [] },
      draft: {
        robotId: "team-1-r1",
        segments: [{ kind: "aim-and-fire", target: at, weapon: "grenade-launcher", repeat: false }],
      },
    });
    const [hazard] = risky.hazards;
    const reach = blastReach(board, hazard!);
    expect(reach[at.y * arena.width + at.x]).toBe(1);
    expect(reach[6 * arena.width + 9]).toBe(0);
    expect(hazard!.exposures.length).toBeGreaterThan(0);
    for (const exposure of hazard!.exposures)
      expect(reach[exposure.at.y * arena.width + exposure.at.x]).toBe(1);
    expect(Array.from(unionMask(3, [Uint8Array.of(1, 0, 0), Uint8Array.of(0, 0, 1)]))).toEqual([
      1, 0, 1,
    ]);
  });
});

describe("floor styles", () => {
  const ids = (prefix: string) => FLOOR_STYLE_IDS.filter((id) => id.startsWith(prefix));

  it.each([["danger-"], ["remembered-"], ["watched-"]])(
    "tells every %s level apart without colour",
    (prefix) => {
      const marks = ids(prefix).map((id) => `${FLOOR_STYLES[id].mark}:${FLOOR_STYLES[id].perTile}`);
      expect(new Set(marks).size).toBe(marks.length);
    },
  );

  it("draws seen and remembered fire with different kinds of mark", () => {
    const kinds = (prefix: string) => new Set(ids(prefix).map((id) => FLOOR_STYLES[id].mark));
    for (const kind of kinds("remembered-")) expect(kinds("danger-").has(kind)).toBe(false);
  });

  it("never covers the ground more than faintly between the marks", () => {
    for (const id of FLOOR_STYLE_IDS) {
      expect(FLOOR_STYLES[id].tint).toBeLessThanOrEqual(0.2);
      expect(Number.isInteger(FLOOR_STYLES[id].perTile)).toBe(true);
    }
  });

  it("gives the key the same colour as the board", () => {
    for (const id of FLOOR_STYLE_IDS)
      expect(floorSwatch(id, 20).backgroundImage).toContain(FLOOR_STYLES[id].color);
  });

  it("stand out on bare ground and on every team's home, and never darken it", () => {
    // The floor as the board shows it without a view, measured on screen.
    const ground = {
      bare: "#38332e",
      red: "#87443f",
      blue: "#475982",
      green: "#477450",
      yellow: "#89733f",
    };
    const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
    const mix = (under: readonly number[], over: readonly number[], share: number) =>
      under.map((value, index) => value + (over[index]! - value) * share);
    const luminance = (color: readonly number[]) => {
      const [r, g, b] = color.map((value) =>
        value > 0.04045 ? ((value + 0.055) / 1.055) ** 2.4 : value / 12.92,
      );
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const share = {
      lines: MARK_SIZE.line,
      cross: 1 - (1 - MARK_SIZE.line) ** 2,
      dots: Math.PI * MARK_SIZE.dot ** 2,
    };
    for (const [home, hex] of Object.entries(ground))
      for (const id of FLOOR_STYLE_IDS) {
        const { color, wash, tint, mark, strength } = FLOOR_STYLES[id];
        const floor = rgb(hex);
        const gap = mix(floor, rgb(wash), tint);
        const line = mix(gap, rgb(color), strength);
        const contrast = (luminance(line) + 0.05) / (luminance(gap) + 0.05);
        expect(contrast, `${id} on ${home}`).toBeGreaterThan(id === "danger-severe" ? 2.3 : 1.75);
        expect(luminance(mix(gap, line, share[mark])), `${id} on ${home}`).toBeGreaterThan(
          luminance(floor),
        );
      }
  });
});
