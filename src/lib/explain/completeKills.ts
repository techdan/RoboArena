/**
 * Puts back the end of a kill the viewer watched.
 *
 * A robot drops out of its enemies' sight the moment its health reaches zero,
 * but is only destroyed a step later, so the server never sends that step to
 * the player who shot it: their movie shows the robot blink out as if it had
 * walked behind a wall. The damage they were sent already says it is dead, so
 * here it goes down where it stood and its wreck stays.
 */

import type { MatchState } from "../../engine/types";
import type { ParticipantResolutionEvent } from "../net/protocol";

export const completeKills = (
  initialState: MatchState,
  events: readonly ParticipantResolutionEvent[],
): readonly ParticipantResolutionEvent[] => {
  const hp = new Map(
    initialState.teams.flatMap((team) => team.robots.map((robot) => [robot.id, robot.hp])),
  );
  const told = new Set(
    events.flatMap((event) => (event.kind === "destroyed" ? [event.robotId] : [])),
  );
  return events.flatMap((event): readonly ParticipantResolutionEvent[] => {
    switch (event.kind) {
      case "enemy-spotted":
        if (event.contact !== undefined) hp.set(event.enemyId, event.contact.hp);
        return [event];
      case "damaged": {
        const left = hp.get(event.targetId);
        if (left !== undefined) hp.set(event.targetId, Math.max(0, left - event.damage));
        return [event];
      }
      case "enemy-lost":
        if (hp.get(event.enemyId) !== 0) return [event];
        return told.has(event.enemyId)
          ? []
          : [{ tick: event.tick, seq: event.seq, kind: "destroyed", robotId: event.enemyId }];
      default:
        return [event];
    }
  });
};
