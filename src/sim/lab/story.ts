/** One match as text: what happened, turn by turn (docs/balance-lab.md). */

import type { MatchState, ResolutionEvent } from "../../engine/types";

/** Lines for one turn: first sightings, damage totals, kills and bombs. */
export const tellTurn = (
  before: MatchState,
  events: readonly ResolutionEvent[],
): readonly string[] => {
  const names = new Map(
    before.teams.flatMap((team) =>
      team.robots.map((robot) => [robot.id, `${robot.id} (${robot.definition.class})`] as const),
    ),
  );
  const name = (id: string): string => names.get(id) ?? id;
  const at = (tick: number): string => `${(tick / 60).toFixed(1).padStart(5)}s`;
  const lines: string[] = [];
  const seen = new Set<string>();
  const damage = new Map<string, number>();
  const lastHit = new Map<string, string>();
  for (const event of events) {
    switch (event.kind) {
      case "enemy-spotted":
        if (seen.has(event.enemyId)) break;
        seen.add(event.enemyId);
        lines.push(`${at(event.tick)}  ${event.teamId} spots ${name(event.enemyId)}`);
        break;
      case "damaged": {
        const pair = `${name(event.sourceId)} hits ${name(event.targetId)}`;
        damage.set(pair, (damage.get(pair) ?? 0) + event.damage);
        lastHit.set(event.targetId, event.sourceId);
        break;
      }
      case "destroyed": {
        const killer = lastHit.get(event.robotId);
        lines.push(
          `${at(event.tick)}  ${name(event.robotId)} is destroyed${killer === undefined ? "" : ` by ${name(killer)}`}`,
        );
        break;
      }
      case "bomb-placed":
        lines.push(`${at(event.tick)}  ${name(event.robotId)} places a Time Bomb`);
        break;
      case "bomb-exploded":
        lines.push(`${at(event.tick)}  the Time Bomb of ${name(event.ownerId)} goes off`);
        break;
      case "self-destructed":
        lines.push(`${at(event.tick)}  ${name(event.robotId)} self-destructs`);
        break;
      default:
        break;
    }
  }
  return [
    ...lines,
    ...[...damage].map(([pair, amount]) => `        ${pair} for ${amount} in total`),
  ];
};
