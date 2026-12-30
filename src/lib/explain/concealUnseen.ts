/**
 * Removes what a shot's result would say about a robot the viewer cannot see.
 *
 * The server tells a player how every shot they can see turned out, including
 * one that hit, or was rolled against, a robot hidden from them, and where that
 * robot stood. Drawing it (dust for a miss, none for a hit) or explaining it
 * would give the robot away. So would any reason but "no-target": the engine
 * only looks at walls, range and angle once a robot stands on the tile. Such a
 * shot is told here as one that came down where it was aimed and met nobody.
 *
 * Everything the movie shows, says or plays starts from these events.
 */

import type { MatchState, TileCoord, WeaponId } from "../../engine/types";
import { buildMovieTimeline, type MovieSnapshot } from "../../renderer/animations";
import type { ParticipantResolutionEvent } from "../net/protocol";

const EXPLOSIVE: ReadonlySet<WeaponId> = new Set(["missile-launcher", "grenade-launcher"]);

const sameTile = (a: TileCoord, b: TileCoord): boolean => a.x === b.x && a.y === b.y;

const someoneSeenOn = (snapshot: MovieSnapshot | undefined, tile: TileCoord): boolean =>
  Object.values(snapshot?.robots ?? {}).some(
    (robot) => robot.position !== "dock" && sameTile(robot.position, tile),
  );

/** With no viewer (a canonical replay) nothing is hidden and nothing changes. */
export const concealUnseen = (
  initialState: MatchState,
  events: readonly ParticipantResolutionEvent[],
  viewerTeamId: string | null,
): readonly ParticipantResolutionEvent[] => {
  if (viewerTeamId === null) return events;
  const timeline = buildMovieTimeline(initialState, events);
  const indexOf = new Map(timeline.ticks.map((tick, index) => [tick, index]));
  const aimed = new Map<string, TileCoord>();
  const shotOf = new Map<string, string>();
  /** Where shots, as "shooter#index", were aimed whose result this tick is not the viewer's to know. */
  let concealed = new Map<string, TileCoord>();
  let tick = -1;

  return events.map((event) => {
    if (event.tick !== tick) {
      tick = event.tick;
      concealed = new Map();
    }
    switch (event.kind) {
      case "projectile-launched":
        aimed.set(event.projectileId, event.target);
        shotOf.set(event.projectileId, `${event.shooterId}#${event.shotIndex}`);
        return event;
      case "projectile-impacted": {
        const at = aimed.get(event.projectileId) ?? event.target;
        const index = indexOf.get(event.tick) ?? 0;
        if (
          EXPLOSIVE.has(event.weapon) ||
          someoneSeenOn(timeline.snapshots[index], event.target) ||
          someoneSeenOn(timeline.snapshots[index - 1], event.target)
        )
          return event;
        const shot = shotOf.get(event.projectileId);
        if (shot !== undefined) concealed.set(shot, at);
        return { ...event, target: at, outcome: "miss" };
      }
      case "shot-missed": {
        const at = concealed.get(`${event.shooterId}#${event.shotIndex}`);
        if (at === undefined) return event;
        return {
          tick: event.tick,
          seq: event.seq,
          kind: event.kind,
          shooterId: event.shooterId,
          shotIndex: event.shotIndex,
          target: at,
          reason: "no-target",
        };
      }
      default:
        return event;
    }
  });
};
