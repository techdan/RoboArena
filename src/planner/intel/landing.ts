/**
 * Where a grenade or missile can come down, and how likely each tile is.
 *
 * The engine scatters a shell with up to four dice and then lets Walls and Low
 * Walls cut its path short (docs/spec.md §8). Every dice result is run through
 * the engine's own functions here, so the odds are exact.
 */

import {
  explosiveFlightTicks,
  explosivePathAttempt,
  explosivePathTiles,
  scatterGrenade,
  scatterMissile,
} from "../../engine/originalTiming";
import type { Ruleset } from "../../engine/ruleset";
import type { Heading, TileCoord } from "../../engine/types";
import { tileFromIndex, tileIndex, type IntelBoard } from "./board";
import { CHANCE_SCALE } from "./odds";

export type ExplosiveWeapon = "grenade-launcher" | "missile-launcher";

export const isExplosiveWeapon = (weapon: string): weapon is ExplosiveWeapon =>
  weapon === "grenade-launcher" || weapon === "missile-launcher";

export interface ExplosiveShot {
  readonly weapon: ExplosiveWeapon;
  readonly from: TileCoord;
  readonly heading: Heading;
  /** The aimed tile, or the acquired robot's tile in Scan & Fire. */
  readonly target: TileCoord;
}

export interface Landing {
  readonly tile: TileCoord;
  readonly chance: number;
  /** Ticks from firing to the blast. */
  readonly flightTicks: number;
}

/** Scatter only ever reads the low three bits of a draw. */
const DRAW_VALUES = 8;

const scatterOdds = (
  shot: ExplosiveShot,
  rules: Ruleset,
): readonly { readonly tile: TileCoord; readonly chance: number }[] => {
  const scatter = shot.weapon === "grenade-launcher" ? scatterGrenade : scatterMissile;
  const throwWith = (draw: () => number): TileCoord =>
    scatter({ shooter: shot.from, heading: shot.heading, target: shot.target, draw, rules });
  let draws = 0;
  throwWith(() => {
    draws += 1;
    return 0;
  });
  const outcomes = DRAW_VALUES ** draws;
  const odds = new Map<string, { tile: TileCoord; chance: number }>();
  for (let outcome = 0; outcome < outcomes; outcome += 1) {
    let rest = outcome;
    const tile = throwWith(() => {
      const value = rest % DRAW_VALUES;
      rest = Math.floor(rest / DRAW_VALUES);
      return value;
    });
    const key = `${tile.x},${tile.y}`;
    const known = odds.get(key);
    if (known === undefined) odds.set(key, { tile, chance: 1 / outcomes });
    else known.chance += 1 / outcomes;
  }
  return [...odds.values()];
};

interface PathOutcome {
  readonly landing: TileCoord;
  readonly ok: boolean;
  readonly chance: number;
}

/** Chance out of 256 to clear each Low Wall on the way, in the order the engine rolls them. */
const lowWallRolls = (board: IntelBoard, from: TileCoord, to: TileCoord): readonly number[] => {
  const { arena, rules } = board;
  const { lowWallPass } = rules.explosives;
  const clamped = {
    x: Math.max(0, Math.min(arena.width - 1, to.x)),
    y: Math.max(0, Math.min(arena.height - 1, to.y)),
  };
  const rolls: number[] = [];
  for (const [index, tile] of explosivePathTiles(from, clamped).entries()) {
    const terrain = board.tileAt(tile)?.terrain;
    if (terrain === undefined || terrain === "wall" || terrain === "outer-wall") break;
    if (terrain === "low-wall")
      rolls.push(lowWallPass[Math.min(index, lowWallPass.length - 1)] ?? 0);
  }
  return rolls;
};

/** One flight: it either clears every Low Wall or is stopped by one of them. */
const pathOdds = (board: IntelBoard, from: TileCoord, to: TileCoord): readonly PathOutcome[] => {
  const rolls = lowWallRolls(board, from, to);
  const flyUntil = (stopAt: number) => {
    let roll = 0;
    return explosivePathAttempt({
      arena: board.arena,
      from,
      to,
      // 0 always clears a Low Wall and 255 is stopped by any that can stop a shell.
      draw: () => (roll++ === stopAt ? CHANCE_SCALE - 1 : 0),
      rules: board.rules,
    });
  };
  const outcomes: PathOutcome[] = [];
  let stillFlying = 1;
  rolls.forEach((pass, index) => {
    const stopped = stillFlying * (1 - Math.min(1, pass / CHANCE_SCALE));
    if (stopped > 0) outcomes.push({ ...flyUntil(index), chance: stopped });
    stillFlying -= stopped;
  });
  if (stillFlying > 0) outcomes.push({ ...flyUntil(rolls.length), chance: stillFlying });
  return outcomes;
};

/** Every tile the shell can land on, most likely first. Chances sum to 1. */
export const landingOdds = (board: IntelBoard, shot: ExplosiveShot): readonly Landing[] =>
  board.remember(
    `landing:${shot.weapon}:${shot.heading}:${tileIndex(board.arena, shot.from)}:${tileIndex(board.arena, shot.target)}`,
    () => {
      const chances = new Map<number, number>();
      const land = (tile: TileCoord, chance: number): void => {
        const index = tileIndex(board.arena, tile);
        chances.set(index, (chances.get(index) ?? 0) + chance);
      };
      // A shell that is stopped too early is thrown again at the exact aim point.
      const secondThrow = pathOdds(board, shot.from, shot.target);
      for (const scattered of scatterOdds(shot, board.rules))
        for (const first of pathOdds(board, shot.from, scattered.tile)) {
          const chance = scattered.chance * first.chance;
          if (first.ok) land(first.landing, chance);
          else for (const second of secondThrow) land(second.landing, chance * second.chance);
        }
      return [...chances]
        .map(([index, chance]) => {
          const tile = tileFromIndex(board.arena, index);
          return {
            tile,
            chance,
            flightTicks: explosiveFlightTicks(shot.weapon, shot.from, tile, board.rules),
          };
        })
        .sort((a, b) => b.chance - a.chance);
    },
  );
