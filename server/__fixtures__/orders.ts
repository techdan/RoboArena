/** Test-only orders a room accepts, built from what the player's own page was sent. */

import type { TurnOrders } from "../../src/engine/types";
import type { MatchSnapshotMessage } from "../../src/lib/net/protocol";
import { HOME_CORNER_LABELS } from "../../src/lib/setup/validate";

/** Turn one sends every robot from the dock into its home corner; later turns turn them north. */
export const turnOrders = ({ match, selfPlayerId }: MatchSnapshotMessage): TurnOrders => {
  const team = match.teams.find((candidate) => candidate.id === selfPlayerId)!;
  const home = match.arena.homeAreas.find(
    (area) => area.corner === HOME_CORNER_LABELS[team.homeSlot!],
  )!;
  const open = home.tiles.filter(({ x, y }) => match.arena.tiles[y]![x]!.terrain === "open");
  return {
    turnNumber: match.turnNumber,
    timelines: team.robots.map((robot, index) => ({
      robotId: robot.id,
      segments: [
        match.turnNumber === 1
          ? { kind: "deploy", to: open[index]! }
          : { kind: "set-scan-direction", heading: "N" },
      ],
    })),
  };
};
