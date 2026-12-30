/** Showcase movie for the debug movie route: one turn of a real, seeded
 *  four-team autoplay match (see scripts/generate-showcase.ts). Unlike the
 *  hand-written canned movie it exercises every robot class, missiles, mass
 *  casualties and simultaneous fire. Non-authoritative; nothing here touches a room.
 */

import type { MatchState, ResolutionEvent } from "../../engine/types";
import { deserializeMatchState, type SerializedMatchState } from "../net/protocol";
import showcase from "./showcase.json";

export interface ShowcaseMovie {
  readonly initialState: MatchState;
  readonly events: readonly ResolutionEvent[];
  readonly turnNumber: number;
  readonly arenaName: string;
  readonly destroyed: number;
  readonly hits: number;
}

export function createShowcaseMovie(): ShowcaseMovie {
  const events = showcase.events as unknown as readonly ResolutionEvent[];
  const initialState = deserializeMatchState(
    showcase.initialState as unknown as SerializedMatchState,
  );
  return {
    initialState,
    events,
    turnNumber: showcase.source.turn,
    arenaName: initialState.arena.sizeName,
    destroyed: events.filter((event) => event.kind === "destroyed").length,
    hits: events.filter((event) => event.kind === "damaged").length,
  };
}

const LINEUP_CLASSES = ["rifle", "burst", "auto", "missile"] as const;

/**
 * Model-sheet lineup for art review: one robot of each class standing in a
 * cleared strip of the showcase arena, facing the south camera, with no events.
 * All four play for one team, because colour means team and never class; Boot
 * Camp's portraits are photographed here (`scripts/capture-squad-portraits.mjs`).
 */
export function createLineupMovie(): ShowcaseMovie {
  const base = createShowcaseMovie().initialState;
  const [squad, ...others] = base.teams;
  if (squad === undefined) throw new Error("The showcase match has no teams.");
  const tiles = base.arena.tiles.map((row, y) =>
    row.map((tile, x) =>
      y >= 10 && y <= 20 && x >= 4 && x <= 19 ? { ...tile, terrain: "open" as const } : tile,
    ),
  );
  const robots = LINEUP_CLASSES.flatMap((robotClass, index) => {
    const robot = squad.robots.find((candidate) => candidate.definition.class === robotClass);
    if (robot === undefined) return [];
    return [
      {
        ...robot,
        position: { x: 8 + index * 2, y: 12 },
        posture: "upright" as const,
        scanHeading: "S" as const,
      },
    ];
  });
  const teams = [{ ...squad, robots }, ...others.map((team) => ({ ...team, robots: [] }))];
  return {
    initialState: { ...base, arena: { ...base.arena, tiles }, teams },
    events: [],
    turnNumber: 0,
    arenaName: base.arena.sizeName,
    destroyed: 0,
    hits: 0,
  };
}

/** Terrain types in Field Guide order, as laid out by `createTerrainSheetMovie`. */
export const TERRAIN_SHEET = [
  "open",
  "rough",
  "low-wall",
  "wall",
  "bush",
  "crevice",
  "outer-wall",
] as const;

/**
 * Terrain sheet for the Field Guide's tile pictures: a cleared band of the
 * showcase arena with one 2×2 patch of each terrain type, three tiles apart,
 * and no robots. `scripts/capture-terrain-tiles.mjs` photographs each patch.
 */
export function createTerrainSheetMovie(): ShowcaseMovie {
  const base = createShowcaseMovie().initialState;
  const tiles = base.arena.tiles.map((row, y) =>
    row.map((tile, x) => {
      if (y < 8 || y > 15) return tile;
      const slot = Math.floor((x - 1) / 3);
      const inPatch = x >= 1 && (x - 1) % 3 < 2 && y >= 11 && y <= 12;
      const terrain = inPatch ? TERRAIN_SHEET[slot] : undefined;
      return { ...tile, terrain: terrain ?? ("open" as const) };
    }),
  );
  return {
    initialState: {
      ...base,
      arena: { ...base.arena, tiles },
      teams: base.teams.map((team) => ({ ...team, robots: [] })),
    },
    events: [],
    turnNumber: 0,
    arenaName: base.arena.sizeName,
    destroyed: 0,
    hits: 0,
  };
}
