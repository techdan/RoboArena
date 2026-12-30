/** Turns tactical fields into the marks the board draws on the floor. */

import type { Arena, TileCoord, WeaponId } from "../../engine/types";
import { hitChanceBand } from "../firingHelpers";
import { blastDamageAt, type BlastProfile } from "./blast";
import type { BlastHazard, BlastSource } from "./blastSafety";
import { tileFromIndex, type IntelBoard } from "./board";
import type { CoverageField } from "./coverage";
import type { DangerField } from "./danger";
import { FLOOR_STYLE_IDS, type FloorStyleId } from "./floorStyles";
import { CHANCE_SCALE } from "./odds";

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

/** From this chance on, fire from an enemy seen earlier gets the denser dots. */
const REMEMBERED_HIGH_PERCENT = 50;

const seenStyle = (percent: number): FloorStyleId =>
  DANGER_STYLE[hitChanceBand(percent)] ?? "danger-low";
const rememberedStyle = (percent: number): FloorStyleId =>
  percent >= REMEMBERED_HIGH_PERCENT ? "remembered-high" : "remembered-low";

/** One kind of mark and what it stands for, as the board's key and the Field Guide show it. */
export interface FloorKeyEntry {
  readonly style: FloorStyleId;
  readonly label: string;
}

/** Reads the percentages each style covers back from the function that picks the style. */
const chanceKey = (styleFor: (percent: number) => FloorStyleId): readonly FloorKeyEntry[] => {
  const starts = Array.from({ length: 100 }, (_, index) => index + 1).filter(
    (percent) => percent === 1 || styleFor(percent) !== styleFor(percent - 1),
  );
  return starts.map((from, index) => {
    const next = starts[index + 1];
    return {
      style: styleFor(from),
      label:
        next === undefined
          ? `${from}% or more`
          : index === 0
            ? `Under ${next}%`
            : `${from}–${next - 1}%`,
    };
  });
};

/** Fire from enemies in sight, and from where others were last seen. */
export const DANGER_KEY = chanceKey(seenStyle);
export const REMEMBERED_KEY = chanceKey(rememberedStyle);
export const COVERAGE_KEY = {
  one: { style: "watched-one", label: "One robot" },
  more: { style: "watched-more", label: "Two or more" },
  firing: { style: "watched-firing", label: "Scan & Fire reach" },
} as const satisfies Readonly<Record<string, FloorKeyEntry>>;

const percentOf = (threshold: number) => Math.round((threshold * 100) / CHANCE_SCALE);

/** Fire from enemies in sight wins over fire from where one was last seen. */
export const dangerFloor = (arena: Arena, field: DangerField): FloorPattern =>
  pattern(arena, (index) => {
    const seen = field.seen[index]!;
    if (seen > 0) return seenStyle(percentOf(seen));
    const remembered = field.remembered[index]!;
    return remembered === 0 ? null : rememberedStyle(percentOf(remembered));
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
