/**
 * What the match and lobby pages say when something did not go to plan. Every
 * message names what happened, what it means for the player's work, and what
 * happens next. Nothing here falls back to "reconnecting" for other problems.
 */

import { NoAnswerError, RoomRequestError, ServerProtocolError } from "../net/roomConnection";

export interface MatchNotice {
  readonly tone: "problem" | "good";
  readonly title: string;
  readonly detail: string;
  /** Offered as a button. Everything else resolves by itself. */
  readonly action?: "retry" | "reload";
  /** Good news leaves by itself after a moment, or after this long. */
  readonly showForMs?: number;
}

const UNEXPLAINED = "That did not work";

/** What the player was doing, for messages about their work. */
export type RoomAction = "save" | "lock" | "watched" | "other";

const KEPT: Readonly<Record<RoomAction, string>> = {
  save: "Your draft is kept in this browser. Save it again once this page is reconnected.",
  lock: "Your orders are not locked. They are kept in this browser, so you can lock them again once this page is reconnected.",
  watched: "You can carry on watching. Press the button again once this page is reconnected.",
  other: "Nothing was changed. Try again once this page is reconnected.",
};

export const OUTDATED_NOTICE: MatchNotice = {
  tone: "problem",
  title: "This page is out of date",
  detail: "The game was updated while this page was open. Reload to carry on; your match is safe.",
  action: "reload",
};

export const RECONNECTED_NOTICE: MatchNotice = {
  tone: "good",
  title: "Reconnected",
  detail: "This page is up to date again.",
};

/** Stays longer than other good news: the player is looking at the other device. */
export const SEAT_OPENED_NOTICE: MatchNotice = {
  tone: "good",
  title: "Your seat is open on another device",
  detail: "This device keeps it too, so you can go back and forth.",
  showForMs: 12_000,
};

/** The planner closed because the turn was locked on another device, or before a dropped connection. */
export const ORDERS_LOCKED_NOTICE: MatchNotice = {
  tone: "good",
  title: "Orders locked",
  detail: "The server has your orders for this turn.",
};

export const connectionLostNotice = (online: boolean): MatchNotice =>
  online
    ? {
        tone: "problem",
        title: "Connection lost",
        detail: "This page keeps trying to reconnect. Your seat and saved orders are safe.",
        action: "retry",
      }
    : {
        tone: "problem",
        title: "This device is offline",
        detail: "The page reconnects as soon as the network is back. Your seat is safe.",
      };

export const requestNotice = (error: unknown, action: RoomAction = "other"): MatchNotice => {
  if (error instanceof ServerProtocolError) return OUTDATED_NOTICE;
  if (error instanceof NoAnswerError) {
    return error.sent
      ? {
          tone: "problem",
          title: "No answer from the game server yet",
          detail:
            "It may have received your request. This page shows the saved state as soon as the server answers.",
          action: "retry",
        }
      : {
          tone: "problem",
          title: "Can’t reach the game server",
          detail: KEPT[action],
          action: "retry",
        };
  }
  if (error instanceof RoomRequestError) {
    switch (error.code) {
      case "STALE_TURN":
        return {
          tone: "problem",
          title: "That turn has already been played",
          detail: "This page now shows the current one.",
        };
      case "WRONG_PHASE":
        return { tone: "problem", title: "The match has moved on", detail: error.message };
      case "ROOM_STARTED":
        return { tone: "problem", title: "The match has already started", detail: error.message };
      case "ORDERS_LOCKED":
        return {
          tone: "problem",
          title: "This turn is already locked",
          detail: "Locked orders cannot change. They may have been locked on another device.",
        };
      case "INVALID_ORDERS":
        return {
          tone: "problem",
          title: "These orders can’t be locked",
          detail: `${error.message} Your draft is kept, so you can change it and try again.`,
        };
      case "PLAY_ON_CHANGED":
        return { tone: "problem", title: "The vote has changed", detail: error.message };
      case "ROOM_NOT_FOUND":
        return {
          tone: "problem",
          title: "There is no room with this code",
          detail: "Check it with whoever sent it.",
        };
      case "RATE_LIMITED":
        return {
          tone: "problem",
          title: "Too many requests",
          detail: `${error.message} Nothing was lost.`,
        };
      case "INVALID_MESSAGE":
        return OUTDATED_NOTICE;
      case "INTERNAL_ERROR":
        return {
          tone: "problem",
          title: "The game server had a problem",
          detail: `Your match and your draft are safe. Try again.${
            error.supportId === undefined ? "" : ` If it keeps happening, quote ${error.supportId}.`
          }`,
        };
      default:
        return { tone: "problem", title: UNEXPLAINED, detail: error.message };
    }
  }
  return {
    tone: "problem",
    title: UNEXPLAINED,
    detail: "Something went wrong in this page. Reload to carry on; your match is safe.",
    action: "reload",
  };
};

/** The same as one line, for a message beside the form it belongs to. */
export const requestReason = (error: unknown): string => {
  const { title, detail } = requestNotice(error);
  return title === UNEXPLAINED ? detail : `${title}. ${detail}`;
};

/** Refusals that mean this page is showing an old state. */
export const showsOldState = (error: unknown): boolean =>
  error instanceof RoomRequestError &&
  ["STALE_TURN", "WRONG_PHASE", "ORDERS_LOCKED", "PLAY_ON_CHANGED"].includes(error.code);

/** Why this page cannot show the match at all. */
export type SeatProblem =
  "no-seat" | "seat-invalid" | "signed-out" | "room-missing" | "not-started" | "other-match";

/** Refusals that end this page's access, whichever request they answer. */
export const seatProblem = (error: unknown): SeatProblem | undefined => {
  if (!(error instanceof RoomRequestError)) return undefined;
  switch (error.code) {
    case "UNAUTHORIZED":
      return "seat-invalid";
    case "SIGNED_OUT":
      return "signed-out";
    case "ROOM_NOT_FOUND":
      return "room-missing";
    case "MATCH_NOT_FOUND":
      return "not-started";
    default:
      return undefined;
  }
};

export const seatProblemCopy = (
  problem: SeatProblem,
): { readonly title: string; readonly detail: string } => {
  switch (problem) {
    case "no-seat":
      return {
        title: "This device has no seat in this match",
        detail:
          "Match links open only for the teams in the match. If someone sent you this one to invite you, ask them for the room link. If you play on another device, choose “Use on another device” there and open its link here.",
      };
    case "seat-invalid":
      return {
        title: "This seat is no longer signed in here",
        detail:
          "Another device may have signed it out. To play here again, choose “Use on another device” on a device that has your seat.",
      };
    case "signed-out":
      return {
        title: "You signed this device out",
        detail:
          "Your seat is still open on the device you used to do that. Choose “Use on another device” there to come back here.",
      };
    case "room-missing":
      return {
        title: "This room no longer exists",
        detail: "It was closed, or the address has a typing mistake.",
      };
    case "not-started":
      return {
        title: "This match has not started",
        detail: "The room is still in its lobby. The match opens there once the host starts it.",
      };
    case "other-match":
      return {
        title: "This is not that room’s match",
        detail: "Open the room to see the match your seat belongs to.",
      };
  }
};

/** "A", "A and B", "A, B and C". */
export const listNames = (names: readonly string[]): string =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** The match ended while this player's planner was open. */
export const endedWhilePlanning = (
  turnNumber: number,
  resignedNames: readonly string[],
): { readonly title: string; readonly detail: string } => ({
  title: "The match ended while you were planning",
  detail:
    resignedNames.length === 0
      ? `Your orders for Turn ${turnNumber} are not needed any more.`
      : `${listNames(resignedNames)} resigned, so your orders for Turn ${turnNumber} are not needed any more.`,
});

/** Turns the others played on without this player. */
export const playedWithoutYouCopy = (
  turns: readonly {
    readonly turnNumber: number;
    readonly placedRobots: number;
    readonly lostRobots: number;
  }[],
): { readonly title: string; readonly detail: string } => {
  const first = turns[0]?.turnNumber ?? 0;
  const last = turns.at(-1)?.turnNumber ?? 0;
  const placed = turns.reduce((total, turn) => total + turn.placedRobots, 0);
  const lost = turns.reduce((total, turn) => total + turn.lostRobots, 0);
  const robots = (count: number) => (count === 1 ? "1 robot" : `${count} robots`);
  return {
    title:
      turns.length === 1
        ? `Turn ${first} was played without your orders`
        : `${turns.length} turns were played without your orders (Turns ${first} to ${last})`,
    detail: [
      "The other teams agreed to play on while you were away.",
      placed === 0
        ? "Your robots held still."
        : `${robots(placed)} of yours entered in your home corner, and your team held still.`,
      lost === 0 ? "You lost none." : `You lost ${robots(lost)}.`,
    ].join(" "),
  };
};

/** What giving up a lobby seat means, for the confirmation. */
export const leaveLobbyPoints = (input: {
  readonly isHost: boolean;
  /** The other seated teams, in the order they joined. */
  readonly otherNames: readonly string[];
}): readonly string[] => {
  const [next] = input.otherNames;
  if (next === undefined) {
    return [
      "You are the only team here, so the room closes and its code stops working.",
      "You can create a new room at any time.",
    ];
  }
  return [
    "Your seat opens for someone else. Your team name, colour and corner are given up.",
    ...(input.isHost ? [`${next} becomes the host and can change the match settings.`] : []),
    "You can join again with the same link until the match starts, if a seat is free.",
  ];
};
