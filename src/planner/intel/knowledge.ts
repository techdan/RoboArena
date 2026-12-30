/**
 * What this player is allowed to know about the other teams, and nothing more.
 *
 * The only input is the player's own projected match state plus what their
 * device remembers from earlier turns. A visible enemy's leftover ammunition,
 * carried Time Bombs and damage state are secrets even when the state happens
 * to contain them, so they are never read: weapons come from the class and
 * formation, which both sides agreed on at setup.
 */

import { isSupportedFormation } from "../../engine/formations";
import { ORIGINAL_RULES, type Ruleset } from "../../engine/ruleset";
import type {
  AccuracyTier,
  Heading,
  LastKnownMarker,
  MatchState,
  Posture,
  RobotClass,
  TeamState,
  TileCoord,
  WeaponId,
} from "../../engine/types";
import { participantRobotDisplayName } from "../presentation";
import { sightingAt, type SightingMemory } from "./memory";

export type LastSeen =
  | { readonly kind: "now" }
  /** `tick` is null when only the turn is known. */
  | { readonly kind: "earlier"; readonly turn: number; readonly tick: number | null }
  | { readonly kind: "unknown" };

interface EnemyIdentity {
  readonly id: string;
  readonly teamId: string;
  readonly teamName: string;
  readonly teamColor: string;
  readonly label: string;
  /** Where it is, or where it was last seen. */
  readonly at: TileCoord;
  readonly lastSeen: LastSeen;
}

/** Fighting values that follow from the class, which is public. */
export interface EnemyClass {
  readonly robotClass: RobotClass;
  readonly accuracy: AccuracyTier;
  readonly armor: number;
  readonly weapons: readonly WeaponId[];
}

export interface SeenEnemy extends EnemyIdentity {
  readonly certainty: "seen";
  readonly kind: EnemyClass;
  readonly hp: number;
  readonly posture: Posture;
  readonly heading: Heading;
}

export interface RememberedEnemy extends EnemyIdentity {
  readonly certainty: "remembered";
  /** Null only for robots outside the public formation rosters. */
  readonly kind: EnemyClass | null;
  /** Health and posture at the last sighting, when this device saw it. */
  readonly hp: number | null;
  readonly posture: Posture | null;
}

export type KnownEnemy = SeenEnemy | RememberedEnemy;

const enemyClass = (
  match: Pick<MatchState, "config">,
  robotClass: RobotClass,
  rules: Ruleset,
): EnemyClass => {
  const definition = rules.robots[robotClass];
  const { formation } = match.config;
  const grenades = isSupportedFormation(formation) && rules.formations[formation].grenades > 0;
  return {
    robotClass,
    accuracy: definition.accuracy,
    armor: definition.armor,
    weapons: [
      definition.primaryWeapon,
      ...(definition.secondaryWeapons ?? []),
      ...(grenades ? (["grenade-launcher"] as const) : []),
    ],
  };
};

/** Every Team starts with the formation's roster, so a roster slot gives away the class. */
const classFromRoster = (
  match: Pick<MatchState, "config">,
  robotId: string,
  rules: Ruleset,
): RobotClass | null => {
  const { formation, length } = match.config;
  const slot = /-r([1-9]\d*)$/.exec(robotId)?.[1];
  if (slot === undefined || !isSupportedFormation(formation)) return null;
  return rules.formations[formation].rosters[length][Number(slot) - 1] ?? null;
};

const teamOfRobot = (teams: readonly TeamState[], robotId: string): TeamState | undefined =>
  teams.find((team) => robotId.startsWith(`${team.id}-r`));

export const knownEnemies = (
  match: MatchState,
  playerId: string,
  memory: SightingMemory | null = null,
  rules: Ruleset = ORIGINAL_RULES,
): readonly KnownEnemy[] => {
  const own = match.teams.find((team) => team.id === playerId);
  if (own === undefined) return [];
  const rivals = match.teams.filter((team) => team.side !== own.side);
  const seen = rivals.flatMap((team) =>
    team.robots.flatMap((robot): SeenEnemy[] =>
      robot.position === "dock" || robot.hp <= 0
        ? []
        : [
            {
              certainty: "seen",
              id: robot.id,
              teamId: team.id,
              teamName: team.name,
              teamColor: team.color,
              label: participantRobotDisplayName(team.name, robot.id, robot.definition.class),
              at: robot.position,
              lastSeen: { kind: "now" },
              kind: enemyClass(match, robot.definition.class, rules),
              hp: robot.hp,
              posture: robot.posture,
              heading: robot.scanHeading,
            },
          ],
    ),
  );
  // In sight, or watched being destroyed: either way an old marker says nothing.
  const accountedFor = new Set([
    ...seen.map((enemy) => enemy.id),
    ...(memory === null ? [] : memory.destroyed),
  ]);
  // Memory already weighed this turn's markers; without it the markers are all there is.
  const lastSeenAt: readonly LastKnownMarker[] =
    memory?.snapshotTurn === match.turnNumber
      ? Object.values(memory.sightings)
      : (match.lastKnownMarkers.get(playerId) ?? []);
  const remembered = lastSeenAt.flatMap((marker): RememberedEnemy[] => {
    const team = teamOfRobot(rivals, marker.enemyId);
    if (team === undefined || accountedFor.has(marker.enemyId)) return [];
    const sighting = memory === null ? null : sightingAt(memory, marker);
    const robotClass = sighting?.robotClass ?? classFromRoster(match, marker.enemyId, rules);
    return [
      {
        certainty: "remembered",
        id: marker.enemyId,
        teamId: team.id,
        teamName: team.name,
        teamColor: team.color,
        label: participantRobotDisplayName(team.name, marker.enemyId, robotClass ?? "rifle"),
        at: marker.at,
        lastSeen:
          sighting === null || sighting.turn === null
            ? { kind: "unknown" }
            : { kind: "earlier", turn: sighting.turn, tick: sighting.tick },
        kind: robotClass === null ? null : enemyClass(match, robotClass, rules),
        hp: sighting?.hp ?? null,
        posture: sighting?.posture ?? null,
      },
    ];
  });
  return [...seen, ...remembered];
};

export const isSeen = (enemy: KnownEnemy): enemy is SeenEnemy => enemy.certainty === "seen";

/**
 * The longest a remembered enemy can have been moving since it was last seen,
 * up to the start of the turn being planned. Null when that is not known.
 */
export const ticksSinceSeen = (
  enemy: KnownEnemy,
  match: Pick<MatchState, "turnNumber">,
  turnTicks: number,
): number | null => {
  const { lastSeen } = enemy;
  if (lastSeen.kind === "now") return 0;
  if (lastSeen.kind === "unknown") return null;
  const wholeTurns = Math.max(0, match.turnNumber - 1 - lastSeen.turn);
  return wholeTurns * turnTicks + Math.max(0, turnTicks - (lastSeen.tick ?? 0));
};

/** An X on the board: an enemy was last seen here and is out of sight now. */
export interface LastSeenMark {
  readonly at: TileCoord;
  readonly label: string;
}

/**
 * Where to draw the X marks, one to a tile, dated by the latest sighting there.
 *
 * They follow what this player's device remembers, never the server's own
 * markers: those go missing when an enemy dies out of sight.
 */
export const lastSeenMarks = (enemies: readonly KnownEnemy[]): readonly LastSeenMark[] => {
  const turnAt = new Map<string, { readonly at: TileCoord; readonly turn: number | null }>();
  for (const { certainty, at, lastSeen } of enemies) {
    if (certainty === "seen") continue;
    const turn = lastSeen.kind === "earlier" ? lastSeen.turn : null;
    const key = `${at.x},${at.y}`;
    const other = turnAt.get(key);
    if (other === undefined || (turn ?? 0) > (other.turn ?? 0)) turnAt.set(key, { at, turn });
  }
  return [...turnAt.values()].map(({ at, turn }) => ({
    at,
    label: turn === null ? "Last seen" : `Last seen turn ${turn}`,
  }));
};
