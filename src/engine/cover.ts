/**
 * Posture/terrain cover classification from RoboSport's seg87 trace (RE §15).
 *
 * Line-of-sight blocking follows the original sight walk. Cover itself is local to the
 * target endpoint: the target tile, the major-axis neighbor toward the shooter,
 * and—only for exact or near diagonals—the corner neighbor toward the shooter.
 */

import { sightWalkTiles, targetCoverSamples } from "./geometry.js";
import { ORIGINAL_RULES, type Ruleset } from "./ruleset.js";
import type { ArenaTile, CoverClass, Posture, Terrain, TileCoord } from "./types.js";

export { targetCoverSamples } from "./geometry.js";

export type CoverResolution =
  | { readonly outcome: "blocked"; readonly stoppedAt: TileCoord }
  | { readonly outcome: "cover"; readonly coverClass: CoverClass };

const terrainHeight = (terrain: Terrain): 2 | 3 | 4 => {
  if (terrain === "low-wall") return 3;
  if (terrain === "wall" || terrain === "outer-wall") return 4;
  return 2;
};

const coverClassForEffectiveHeight = (
  posture: Posture,
  effectiveHeight: 2 | 3,
  hasBush: boolean,
  rules: Ruleset,
): CoverClass =>
  rules.cover[effectiveHeight === 3 ? "lowWall" : hasBush ? "bush" : "open"][posture];

export const coverClassForTerrain = (
  posture: Posture,
  terrain: Terrain,
  rules: Ruleset = ORIGINAL_RULES,
): CoverClass | "blocked" => {
  if (terrain === "wall" || terrain === "outer-wall") return "blocked";
  return coverClassForEffectiveHeight(
    posture,
    terrain === "low-wall" ? 3 : 2,
    terrain === "bush",
    rules,
  );
};

export const resolveCover = (input: {
  readonly from: TileCoord;
  readonly to: TileCoord;
  readonly targetPosture: Posture;
  readonly arenaTileAt: (tile: TileCoord) => ArenaTile | undefined;
  readonly rules?: Ruleset;
}): CoverResolution => {
  const { from, to, targetPosture, arenaTileAt } = input;
  if (from.x === to.x && from.y === to.y) {
    return { outcome: "cover", coverClass: 4 };
  }

  // The separate sight gate (seg87:0x19E3, checked by the seg76 validator)
  // rejects a Wall on the original sight walk, or enough Bush/Low Wall
  // samples to bring the 16-point sight value to 0.
  let sight = 16;
  for (const tileCoord of sightWalkTiles(from, to)) {
    const terrain = arenaTileAt(tileCoord)?.terrain;
    if (terrain === undefined || terrain === "wall" || terrain === "outer-wall") {
      return { outcome: "blocked", stoppedAt: tileCoord };
    }
    if (terrain === "low-wall" || terrain === "bush") {
      sight -= 3;
      if (sight <= 0) return { outcome: "blocked", stoppedAt: tileCoord };
    }
  }

  const samples = targetCoverSamples(from, to);
  const centerTerrain = arenaTileAt(samples.center)?.terrain ?? "open";
  const centerHeight = terrainHeight(centerTerrain);
  const majorTerrain =
    samples.major === undefined ? undefined : arenaTileAt(samples.major)?.terrain;
  const diagonalTerrain =
    samples.diagonal === undefined ? undefined : arenaTileAt(samples.diagonal)?.terrain;

  let effectiveHeight: 2 | 3 = centerHeight === 3 ? 3 : 2;
  if (majorTerrain !== undefined) {
    const height = terrainHeight(majorTerrain);
    if (height > centerHeight && height !== 4) effectiveHeight = 3;
  }
  if (effectiveHeight === 2 && diagonalTerrain !== undefined) {
    const height = terrainHeight(diagonalTerrain);
    if (height > centerHeight && height !== 4) effectiveHeight = 3;
  }

  const hasBush = centerTerrain === "bush" || majorTerrain === "bush" || diagonalTerrain === "bush";
  return {
    outcome: "cover",
    coverClass: coverClassForEffectiveHeight(
      targetPosture,
      effectiveHeight,
      hasBush,
      input.rules ?? ORIGINAL_RULES,
    ),
  };
};
