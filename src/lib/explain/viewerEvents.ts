/**
 * The events one player's movie is made of: what the server sent them, without
 * what a shot's result gives away about a robot they cannot see, and with the
 * end of every kill they watched. The picture, the sound, the names, the log
 * and the recap all start here, so they always tell the same turn.
 */

import type { MatchState } from "../../engine/types";
import type { ParticipantResolutionEvent } from "../net/protocol";
import { completeKills } from "./completeKills";
import { concealUnseen } from "./concealUnseen";

/** With no viewer (a canonical replay) nothing is hidden and nothing changes. */
export const viewerEvents = (
  initialState: MatchState,
  sent: readonly ParticipantResolutionEvent[],
  viewerTeamId: string | null,
): readonly ParticipantResolutionEvent[] =>
  viewerTeamId === null
    ? sent
    : concealUnseen(initialState, completeKills(initialState, sent), viewerTeamId);
