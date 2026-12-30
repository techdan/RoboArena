/** Which changes in a match are heard: orders locked, a movie ready, and a win. */

import type { MatchSnapshotMessage } from "../../lib/net/protocol";
import { playInterfaceSound, type InterfaceSound } from "./useSound";

type MatchMoment = Pick<
  MatchSnapshotMessage,
  "status" | "locked" | "outcome" | "winningSide" | "selfPlayerId"
> & {
  readonly match: { readonly teams: readonly { readonly id: string; readonly side: number }[] };
};

type MatchSound = Extract<InterfaceSound, "locked-in" | "turn-ready" | "victory">;

const hasWon = (now: MatchMoment): boolean =>
  now.outcome === "won" &&
  now.match.teams.some((team) => team.id === now.selfPlayerId && team.side === now.winningSide);

/**
 * The sound for going from one server answer to the next, at most one.
 * `lockReply` marks the answer to this page's own lock: when that lock was the
 * last one needed, it already holds the movie, and must not be heard as two.
 */
export const soundForChange = (
  before: MatchMoment | undefined,
  now: MatchMoment,
  lockReply = false,
): MatchSound | null => {
  // Whatever was already so when the page opened is not news.
  if (before === undefined || before.status === now.status) return null;
  if (now.status === "finished") return hasWon(now) ? "victory" : null;
  const locked = lockReply || (now.status === "waiting" && now.locked);
  if (before.status === "planning" && locked) return "locked-in";
  return now.status === "turn-ready" ? "turn-ready" : null;
};

/** The last match whose win was heard here, so a second tab does not repeat it. */
const VICTORY_KEY = "roboarena.victoryHeard";

const victoryHeard = (): string | null => {
  try {
    return window.localStorage.getItem(VICTORY_KEY);
  } catch {
    return null;
  }
};

const rememberVictory = (matchId: string): void => {
  try {
    window.localStorage.setItem(VICTORY_KEY, matchId);
  } catch {
    // Storage may be blocked. The sound still needs the match to end under this page.
  }
};

export const playMatchSound = (
  matchId: string,
  before: MatchMoment | undefined,
  now: MatchMoment,
  lockReply = false,
): void => {
  const sound = soundForChange(before, now, lockReply);
  if (sound === null) return;
  if (sound === "victory" && victoryHeard() === matchId) return;
  // A tab in the background makes no sound, so it does not use up the win.
  const heard = playInterfaceSound(sound);
  if (heard && sound === "victory") rememberVictory(matchId);
};
