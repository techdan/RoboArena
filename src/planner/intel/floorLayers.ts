/** Turns tactical fields into the marks the board draws on the floor. */

import type { Arena, TileCoord, WeaponId } from "../../engine/types";
import { hitChanceBand } from "../firingHelpers";
import { blastDamageAt } from "./blast";
import type { BlastHazard, BlastSource } from "./blastSafety";
import { tileFromIndex, type IntelBoard } from "./board";
import type { CoverageField } from "./coverage";
import type { DangerField } from "./danger";
import { FLOOR_STYLE_IDS, type FloorStyleId } from "./floorStyles";
import { CHANCE_SCALE } from "./odds";
import type { BlastProfile } from "./rules";

export interface FloorPattern {
  readonly width: number;
  readonly height: number;
  /** 0 for bare ground, otherwise 1 + the style's place in `FLOOR_STYLE_IDS`. */
  readonly cells: Uint8Array;
}

const CELL_VALUE = Object.fromEntries(
  FLOOR_STYLE_IDS.map((id, index) => [id, index + 1]),
) as Readonly<Record<FloorStyleId, number>>;

const pattern = (arena: Arena, styleAt: (index: number) => FloorStyleId | null): FloorPattern => {
  const cells = new Uint8Array(arena.width * arena.height);
  for (let index = 0; index < cells.length; index += 1) {
    const style = styleAt(index);
    if (style !== null) cells[index] = CELL_VALUE[style];
  }
  return { width: arena.width, height: arena.height, cells };
};

/** The style on one tile, for tests and for reading a pattern back. */
export const floorStyleAt = (floor: FloorPattern, tile: TileCoord): FloorStyleId | null =>
  FLOOR_STYLE_IDS[(floor.cells[tile.y * floor.width + tile.x] ?? 0) - 1] ?? null;

const DANGER_STYLE = {
  zero: null,
  poor: "danger-low",
  risky: "danger-medium",
  good: "danger-high",
  excellent: "danger-severe",
} as const satisfies Readonly<Record<ReturnType<typeof hitChanceBand>, FloorStyleId | null>>;

const band = (threshold: number) => hitChanceBand(Math.round((threshold * 100) / CHANCE_SCALE));

/** Fire from enemies in sight wins over fire from where one was last seen. */
export const dangerFloor = (arena: Arena, field: DangerField): FloorPattern =>
  pattern(arena, (index) => {
    const seen = field.seen[index]!;
    if (seen > 0) return DANGER_STYLE[band(seen)] ?? "danger-low";
    const remembered = field.remembered[index]!;
    if (remembered === 0) return null;
    return remembered * 2 >= CHANCE_SCALE ? "remembered-high" : "remembered-low";
  });

export const coverageFloor = (board: IntelBoard, field: CoverageField): FloorPattern =>
  pattern(board.arena, (index) => {
    if (field.watchers[index] === 0 || !isGround(board, index)) return null;
    if (field.firing[index] === 1) return "watched-firing";
    return field.watchers[index]! > 1 ? "watched-more" : "watched-one";
  });

/** Everything in line of sight from a tile, whichever way a robot there faces. */
export const sightFloor = (board: IntelBoard, from: TileCoord): FloorPattern => {
  const sight = board.sightFrom(from);
  return pattern(board.arena, (index) =>
    sight[index]! > 0 && isGround(board, index) ? "sight" : null,
  );
};

/** Nobody can stand on or in these, so marking them would only add noise. */
const isGround = (board: IntelBoard, index: number): boolean => {
  const terrain = board.tileAt(tileFromIndex(board.arena, index))?.terrain;
  return terrain !== "wall" && terrain !== "outer-wall" && terrain !== "crevice";
};

const SHELL_WEAPON = {
  grenade: "grenade-launcher",
  missile: "missile-launcher",
} as const satisfies Partial<Record<BlastSource, WeaponId>>;

const blastProfile = (board: IntelBoard, source: BlastSource): BlastProfile | undefined => {
  if (source === "grenade" || source === "missile")
    return board.rules.weapons[SHELL_WEAPON[source]].blast;
  // A Self Destruct goes off like a Time Bomb.
  return board.rules.timeBomb.blast;
};

/** 1 for every tile where some landing of this blast would hurt a standing robot. */
export const blastReach = (board: IntelBoard, hazard: BlastHazard): Uint8Array => {
  const reach = new Uint8Array(board.tileCount);
  const blast = blastProfile(board, hazard.source);
  if (blast === undefined) return reach;
  const { width, height } = board.arena;
  for (const { tile } of hazard.landings)
    for (let y = tile.y - blast.radius; y <= tile.y + blast.radius; y += 1)
      for (let x = tile.x - blast.radius; x <= tile.x + blast.radius; x += 1) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const index = y * width + x;
        if (reach[index] === 1 || !isGround(board, index)) continue;
        if (blastDamageAt(board, blast, tile, { x, y }, "upright") !== null) reach[index] = 1;
      }
  return reach;
};

/** Every tile at least one of these masks covers. */
export const unionMask = (tileCount: number, masks: Iterable<Uint8Array>): Uint8Array => {
  const union = new Uint8Array(tileCount);
  for (const mask of masks)
    for (let index = 0; index < tileCount; index += 1) if (mask[index] === 1) union[index] = 1;
  return union;
};
