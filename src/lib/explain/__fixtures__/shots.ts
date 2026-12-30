/** Test-only: one hand-built shot, rolled at the score the planner would show. */

import { ORIGINAL_RULES } from "../../../engine/ruleset";
import { makeMatch, makeOpenArena, makeRobot } from "../../../engine/__fixtures__/match";
import type { Arena, Posture, Terrain, TileCoord, WeaponId } from "../../../engine/types";
import { previewAim } from "../../../planner/firingHelpers";
import type { ParticipantResolutionEvent } from "../../net/protocol";
import { buildTurnStory, type MissReason, type TurnStory } from "../turnStory";

export const arenaWith = (
  terrain: readonly { readonly at: TileCoord; readonly terrain: Terrain }[] = [],
): Arena => {
  const open = makeOpenArena(24, 12);
  return {
    ...open,
    tiles: open.tiles.map((row, y) =>
      row.map((tile, x) => {
        const other = terrain.find(({ at }) => at.x === x && at.y === y);
        return other === undefined ? tile : { terrain: other.terrain };
      }),
    ),
  };
};

export interface ShotSetup {
  readonly arena?: Arena;
  readonly weapon?: WeaponId;
  readonly fireMode?: "aim" | "scan";
  /** The scan distance the player set. */
  readonly maxDistance?: number;
  readonly enemyAt?: TileCoord;
  readonly enemyPosture?: Posture;
  readonly aimedAt?: TileCoord;
  readonly landedAt?: TileCoord;
  readonly reason?: MissReason;
  /** Put before the shot at tick 60. */
  readonly before?: readonly ParticipantResolutionEvent[];
  /** Damage done to the enemy instead of a miss. */
  readonly damage?: number;
  readonly shots?: number;
}

export const SHOOTER_AT: TileCoord = { x: 2, y: 5 };

/** The viewer's rifle robot "me-r1" at SHOOTER_AT fires east at an enemy. */
export const shotStory = (setup: ShotSetup = {}): TurnStory => {
  const arena = setup.arena ?? arenaWith();
  const weapon = setup.weapon ?? "rifle";
  const fireMode = setup.fireMode ?? "aim";
  const enemyAt = setup.enemyAt ?? { x: 12, y: 5 };
  const aimedAt = setup.aimedAt ?? enemyAt;
  const shooter = makeRobot("me-r1", "team-1", "rifle", SHOOTER_AT);
  const posture = setup.enemyPosture ?? "upright";
  const initialState = makeMatch({
    arena,
    teamOneRobots: [shooter],
    teamTwoRobots: [makeRobot("foe-r2", "team-2", "auto", enemyAt, { posture })],
  });
  const score = previewAim(
    {
      arena,
      shooter,
      target: aimedAt,
      weapon,
      authorizedContacts: [],
      assumedPostures: [posture],
      fireMode,
      ...(setup.maxDistance === undefined ? {} : { maxDistance: setup.maxDistance }),
    },
    ORIGINAL_RULES,
  ).estimates[0]?.score;
  const explosive = weapon === "missile-launcher" || weapon === "grenade-launcher";
  const reason = setup.reason ?? "hit-roll";
  const landedAt = setup.landedAt ?? aimedAt;
  let seq = 100;
  const next = () => (seq += 1);
  const events: ParticipantResolutionEvent[] = [...(setup.before ?? [])];
  for (let shot = 0; shot < (setup.shots ?? 1); shot += 1) {
    const tick = 60 + shot * 40;
    const projectileId = `p${shot}`;
    events.push(
      {
        tick,
        seq: next(),
        kind: "fired",
        shooterId: "me-r1",
        commandIndex: 0,
        weapon,
        target: aimedAt,
        fireMode,
      },
      {
        tick,
        seq: next(),
        kind: "projectile-launched",
        projectileId,
        shooterId: "me-r1",
        shotIndex: shot,
        weapon,
        from: SHOOTER_AT,
        target: landedAt,
      },
      {
        tick: tick + 5,
        seq: next(),
        kind: "projectile-impacted",
        projectileId,
        weapon,
        target: landedAt,
        outcome: explosive ? "blast" : setup.damage === undefined ? "miss" : "hit",
      },
    );
    if (setup.damage !== undefined)
      events.push({
        tick: tick + 5,
        seq: next(),
        kind: "damaged",
        damageKind: explosive ? "blast" : "direct",
        sourceId: "me-r1",
        shotIndex: shot,
        targetId: "foe-r2",
        damage: setup.damage,
      });
    else if (!explosive)
      events.push({
        tick: tick + 5,
        seq: next(),
        kind: "shot-missed",
        shooterId: "me-r1",
        shotIndex: shot,
        target: landedAt,
        reason,
        ...(reason === "hit-roll" && score !== undefined ? { score } : {}),
      });
  }
  return buildTurnStory(initialState, events, "team-1");
};
