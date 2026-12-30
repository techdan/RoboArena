/** The tactical views as extra floor markings for the planner's board. */

import type { Posture, TileCoord } from "../../../engine/types";
import type { BlastHazard } from "../../../planner/intel/blastSafety";
import { tileIndex, type IntelBoard } from "../../../planner/intel/board";
import { coverageKey } from "../../../planner/intel/coverage";
import {
  blastReach,
  coverageFloor,
  dangerFloor,
  sightFloor,
  unionMask,
  type FloorPattern,
} from "../../../planner/intel/floorLayers";
import {
  BLAST_COLOR,
  FLOOR_STYLE_IDS,
  FLOOR_STYLES,
  MARK_SIZE,
  REACH_COLOR,
} from "../../../planner/intel/floorStyles";
import type { PlanIntel } from "../../../planner/intel/planIntel";
import type { IntelPreferences } from "../../../planner/intel/preferences";
import type { PlannerOverlays3D } from "../../../renderer3d/PlannerOverlays3D";

/** Same shape as the board's own `PlannerBoardLayer`. */
export interface IntelBoardLayer {
  readonly id: string;
  readonly revision: string;
  readonly live?: boolean;
  readonly draw: (overlays: PlannerOverlays3D) => void;
}

const STYLES = FLOOR_STYLE_IDS.map((id) => FLOOR_STYLES[id]);

const drawFloor = (overlays: PlannerOverlays3D, floor: FloorPattern): void =>
  overlays.floorPattern({ ...floor, styles: STYLES, markSize: MARK_SIZE });

export const intelBoardLayers = (input: {
  readonly board: IntelBoard;
  readonly intel: PlanIntel;
  /** Changes whenever `intel` does. */
  readonly revision: string | number;
  readonly preferences: IntelPreferences;
  readonly dangerPosture: Posture;
  readonly previewTick: number;
  readonly sightTile: TileCoord | null;
  /** An enemy picked out in the list: only its reach is outlined. */
  readonly focusedEnemyId: string | null;
  /** The blasts to draw, usually those of the order being set up. */
  readonly hazards: readonly BlastHazard[];
}): readonly IntelBoardLayer[] => {
  const { board, intel, preferences, previewTick, sightTile, focusedEnemyId, hazards } = input;
  const { width } = board.arena;
  const layers: IntelBoardLayer[] = [];
  if (preferences.danger)
    layers.push({
      id: "intel-danger",
      revision: `${input.revision}:${input.dangerPosture}`,
      draw: (overlays) =>
        drawFloor(overlays, dangerFloor(board.arena, intel.danger(input.dangerPosture))),
    });
  if (preferences.danger || focusedEnemyId !== null)
    layers.push({
      id: "intel-reach",
      revision: `${input.revision}:${focusedEnemyId ?? "all"}`,
      draw: (overlays) => {
        const reaches = intel.whereabouts();
        const focused = focusedEnemyId === null ? undefined : reaches.get(focusedEnemyId);
        const masks =
          focusedEnemyId === null ? reaches.values() : focused === undefined ? [] : [focused];
        overlays.areaOutline(unionMask(board.tileCount, masks), width, REACH_COLOR, true);
        const enemy = intel.enemies.find((entry) => entry.id === focusedEnemyId);
        if (enemy !== undefined) overlays.contact(enemy.at, REACH_COLOR);
      },
    });
  if (preferences.coverage) {
    const tracks = [...intel.tracks.values()];
    layers.push({
      id: "intel-coverage",
      revision: `${input.revision}:${coverageKey(tracks, previewTick)}`,
      draw: (overlays) => drawFloor(overlays, coverageFloor(board, intel.coverage(previewTick))),
    });
  }
  if (preferences.sight && sightTile !== null)
    layers.push({
      id: "intel-sight",
      revision: `${sightTile.x},${sightTile.y}`,
      live: true,
      draw: (overlays) => {
        drawFloor(overlays, sightFloor(board, sightTile));
        const here = new Uint8Array(board.tileCount);
        here[tileIndex(board.arena, sightTile)] = 1;
        overlays.areaOutline(here, width, FLOOR_STYLES.sight.color);
      },
    });
  if (preferences.warnings && hazards.length > 0)
    layers.push({
      id: "intel-blast",
      revision: `${input.revision}:${hazards.map((hazard) => hazard.id).join(",")}`,
      live: true,
      draw: (overlays) => {
        overlays.areaOutline(
          unionMask(
            board.tileCount,
            hazards.map((hazard) => blastReach(board, hazard)),
          ),
          width,
          BLAST_COLOR,
        );
        const victims = new Map<string, TileCoord>();
        for (const hazard of hazards) {
          overlays.landings(hazard.landings, BLAST_COLOR);
          for (const { at } of hazard.exposures) victims.set(`${at.x},${at.y}`, at);
        }
        for (const tile of victims.values()) overlays.blastVictim(tile, BLAST_COLOR);
      },
    });
  return layers;
};
