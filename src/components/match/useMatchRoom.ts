"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TurnOrders } from "../../engine/types";
import {
  forgetRoom,
  rememberRoom,
  roomForMatch,
  roomServerUrl,
  roomToken,
} from "../../lib/net/client";
import type {
  ClientMessage,
  MatchSnapshotMessage,
  ParticipantTurnResult,
  SeatCodeMessage,
} from "../../lib/net/protocol";
import {
  RoomConnection,
  RoomRequestError,
  type ConnectionStatus,
  type RoomRequest,
} from "../../lib/net/roomConnection";
import {
  connectionLostNotice,
  ORDERS_LOCKED_NOTICE,
  OUTDATED_NOTICE,
  RECONNECTED_NOTICE,
  SEAT_OPENED_NOTICE,
  requestNotice,
  seatProblem,
  showsOldState,
  type RoomAction,
  type SeatProblem,
} from "../../lib/presentation/matchNotices";
import { usedSeatCode } from "../../lib/net/seatLink";
import { loadArchivedTurn, saveArchivedTurn } from "../../lib/replays/turnArchive";
import { clearPlannerDraft } from "../../planner/draft";
import { playMatchSound } from "../sound/matchSounds";
import { useNotice } from "./useNotice";

/** A dropped connection usually returns within this time; do not alarm anyone before. */
const QUIET_RECONNECT_MS = 2_500;
const PLAYBACK_SAVE_DELAY_MS = 400;

/** A request about this match; the hook fills in the room, the seat and the match. */
type SeatRequest<K extends ClientMessage["kind"]> = Omit<
  Extract<RoomRequest, { readonly kind: K }>,
  "code" | "token" | "matchId"
>;
type MatchChangeKind =
  | "SubmitOrders"
  | "LockOrders"
  | "ResignMatch"
  | "TurnResultAcknowledged"
  | "ProposePlayOn"
  | "AgreePlayOn"
  | "ClosePlayOn"
  | "OpenRematch";

type MatchRoomState =
  | { readonly kind: "checking" }
  | {
      readonly kind: "open";
      readonly snapshot: MatchSnapshotMessage;
      /** The next unwatched movie. Null while it is being fetched, or when there is none. */
      readonly movie: ParticipantTurnResult | null;
      /** The turn being planned when the match ended under this page. */
      readonly endedWhilePlanning?: number;
    }
  | { readonly kind: "denied"; readonly problem: SeatProblem };

const sameJson = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * Updates arrive for reasons that do not concern this player, such as another
 * team locking. Keep the parts that did not change, so an open planner is not
 * reset by them.
 */
const keepUnchanged = (
  previous: MatchSnapshotMessage | undefined,
  next: MatchSnapshotMessage,
): MatchSnapshotMessage =>
  previous === undefined
    ? next
    : {
        ...next,
        match: sameJson(previous.match, next.match) ? previous.match : next.match,
        ownOrders: sameJson(previous.ownOrders, next.ownOrders)
          ? previous.ownOrders
          : next.ownOrders,
      };

/**
 * One match on this device: an open connection, the latest state the server sent
 * and everything the player can do. The server pushes every change.
 */
export function useMatchRoom(matchId: string) {
  const [state, setState] = useState<MatchRoomState>({ kind: "checking" });
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [notice, setNotice] = useNotice();
  /** The seat code another device last used, so the window showing it can close. */
  const [usedCode, setUsedCode] = useState<string>();
  const [lost, setLost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveAcknowledgement, setSaveAcknowledgement] = useState<{
    readonly revision: string;
    readonly orders: TurnOrders;
  } | null>(null);
  const connectionRef = useRef<RoomConnection | null>(null);
  const seatRef = useRef<{ readonly code: string; readonly token: string } | null>(null);
  const openRef = useRef<Extract<MatchRoomState, { kind: "open" }> | null>(null);

  const deny = useCallback(
    (problem: SeatProblem) => {
      const seat = seatRef.current;
      if (seat !== null && problem !== "not-started" && problem !== "other-match") {
        forgetRoom(seat.code);
      }
      seatRef.current = null;
      openRef.current = null;
      connectionRef.current?.close();
      setNotice(null);
      setLost(false);
      setState({ kind: "denied", problem });
    },
    [setNotice],
  );

  const show = useCallback(
    (snapshot: MatchSnapshotMessage, pushed: boolean, action?: RoomAction) => {
      if (snapshot.matchId !== matchId) {
        deny("other-match");
        return;
      }
      const previous = openRef.current;
      const before = previous?.snapshot;
      const nextTurn = snapshot.unseenTurnNumbers?.[0];
      // Keep the movie object while it is the same turn, so playback never restarts.
      const movie =
        previous?.movie?.turnNumber === nextTurn
          ? (previous?.movie ?? null)
          : (snapshot.unseenTurns.find((turn) => turn.turnNumber === nextTurn) ?? null);
      const planning = before?.status === "planning";
      const endedAt =
        planning && snapshot.status === "finished" && pushed
          ? before.match.turnNumber
          : previous?.endedWhilePlanning;
      const next: Extract<MatchRoomState, { kind: "open" }> = {
        kind: "open",
        snapshot: keepUnchanged(before, snapshot),
        movie,
        ...(endedAt === undefined ? {} : { endedWhilePlanning: endedAt }),
      };
      openRef.current = next;
      setState(next);
      playMatchSound(matchId, before, snapshot, action === "lock");
      if (pushed && planning && snapshot.locked) setNotice(ORDERS_LOCKED_NOTICE);
      if (snapshot.status === "finished") {
        try {
          clearPlannerDraft(window.localStorage, matchId, snapshot.selfPlayerId);
        } catch {
          // Storage may be unavailable; the draft is inert either way.
        }
      }
      if (movie !== null && movie !== previous?.movie) void saveArchivedTurn(matchId, movie);
    },
    [deny, matchId, setNotice],
  );

  /** Add this seat to a request and send it. */
  const ask = useCallback(
    <K extends ClientMessage["kind"]>(request: SeatRequest<K>) => {
      const connection = connectionRef.current;
      const seat = seatRef.current;
      if (connection === null || seat === null) {
        return Promise.reject(new RoomRequestError("UNAUTHORIZED", "This device has no seat."));
      }
      const { kind } = request as { readonly kind: ClientMessage["kind"] };
      const namesMatch = kind !== "CreateSeatCode" && kind !== "SignOutOtherDevices";
      return connection.request<K>({
        ...request,
        ...seat,
        ...(namesMatch && kind !== "GetMatchState" ? { matchId } : {}),
      } as unknown as Extract<RoomRequest, { readonly kind: K }>);
    },
    [matchId],
  );

  const refresh = useCallback(async () => {
    try {
      show(await ask<"GetMatchState">({ kind: "GetMatchState" }), true);
    } catch (caught) {
      const problem = seatProblem(caught);
      if (problem === undefined) setNotice(requestNotice(caught));
      else deny(problem);
    }
  }, [ask, deny, setNotice, show]);

  const fail = useCallback(
    (caught: unknown, action: RoomAction) => {
      const problem = seatProblem(caught);
      if (problem !== undefined) {
        deny(problem);
        return;
      }
      setNotice(requestNotice(caught, action));
      if (showsOldState(caught)) void refresh();
    },
    [deny, refresh, setNotice],
  );

  /** Send a change and show its result. Resolves to undefined after a failure. */
  const change = useCallback(
    async <K extends MatchChangeKind>(
      request: SeatRequest<K>,
      action: RoomAction = "other",
    ): Promise<MatchSnapshotMessage | undefined> => {
      setBusy(true);
      setNotice(null);
      try {
        const snapshot = (await ask<K>(request)) as MatchSnapshotMessage;
        show(snapshot, false, action);
        return snapshot;
      } catch (caught) {
        fail(caught, action);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [ask, fail, setNotice, show],
  );

  useEffect(() => {
    const code = roomForMatch(matchId);
    const token = code === null ? null : roomToken(code);
    setRoomCode(code);
    openRef.current = null;
    if (code === null || token === null) {
      setState({ kind: "denied", problem: "no-seat" });
      return;
    }
    setState({ kind: "checking" });
    seatRef.current = { code, token };
    const connection = new RoomConnection({ url: roomServerUrl({ code }) });
    connectionRef.current = connection;
    connection.subscribe((message) => {
      const used = usedSeatCode(message);
      if (used !== undefined) {
        setUsedCode(used);
        setNotice(SEAT_OPENED_NOTICE);
      } else if (message.kind === "MatchSnapshot") show(message, true);
      else if (message.kind === "ProtocolError") {
        fail(new RoomRequestError(message.code, message.message, message.supportId), "other");
      }
    });
    connection.subscribeStatus(setStatus);
    setStatus(connection.status);
    const wake = () => {
      if (document.visibilityState === "visible") connection.retryNow();
    };
    window.addEventListener("online", wake);
    window.addEventListener("pageshow", wake);
    document.addEventListener("visibilitychange", wake);
    connection.open(() => ({ kind: "GetMatchState", code, token }));
    return () => {
      window.removeEventListener("online", wake);
      window.removeEventListener("pageshow", wake);
      document.removeEventListener("visibilitychange", wake);
      connection.close();
      if (connectionRef.current === connection) connectionRef.current = null;
    };
  }, [fail, matchId, setNotice, show]);

  // Say nothing about a brief drop; say when a longer one is over.
  useEffect(() => {
    if (status === "retrying") {
      const timer = window.setTimeout(() => setLost(true), QUIET_RECONNECT_MS);
      return () => window.clearTimeout(timer);
    }
    if (status === "live" && lost) {
      setLost(false);
      setNotice(RECONNECTED_NOTICE);
    }
    return undefined;
  }, [lost, setNotice, status]);

  // The server sends each movie once per connection. Fetch one this page still lacks.
  const nextTurn = state.kind === "open" ? state.snapshot.unseenTurnNumbers?.[0] : undefined;
  const missingMovie = state.kind === "open" && nextTurn !== undefined && state.movie === null;
  useEffect(() => {
    if (!missingMovie || nextTurn === undefined || status !== "live") return;
    let cancelled = false;
    void ask<"GetTurnMovie">({ kind: "GetTurnMovie", turnNumber: nextTurn })
      .then(({ turn }) => {
        const current = openRef.current;
        if (cancelled || current === null || current.movie !== null) return;
        const next = { ...current, movie: turn };
        openRef.current = next;
        setState(next);
        void saveArchivedTurn(matchId, turn);
      })
      .catch((caught: unknown) => {
        if (!cancelled) fail(caught, "other");
      });
    return () => {
      cancelled = true;
    };
  }, [ask, fail, matchId, missingMovie, nextTurn, status]);

  const playbackTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(playbackTimer.current), []);

  const actions = useMemo(
    () => ({
      saveOrders: async (orders: TurnOrders) => {
        const snapshot = await change<"SubmitOrders">({ kind: "SubmitOrders", orders }, "save");
        if (snapshot !== undefined) {
          setSaveAcknowledgement({ revision: snapshot.revision, orders: snapshot.ownOrders });
        }
      },
      lockOrders: async (orders: TurnOrders) => {
        const snapshot = await change<"LockOrders">({ kind: "LockOrders", orders }, "lock");
        if (snapshot === undefined) return;
        // The server now holds the canonical submission; a stale local draft
        // would otherwise look like an unsynced conflict on the next turn.
        try {
          clearPlannerDraft(window.localStorage, matchId, snapshot.selfPlayerId);
        } catch {
          // Storage may be unavailable; the draft is inert either way.
        }
      },
      finishMovie: (turnNumber: number) =>
        change<"TurnResultAcknowledged">({ kind: "TurnResultAcknowledged", turnNumber }, "watched"),
      resign: () => change<"ResignMatch">({ kind: "ResignMatch" }),
      proposePlayOn: (turnNumber: number, absentPlayerIds: readonly string[]) =>
        change<"ProposePlayOn">({
          kind: "ProposePlayOn",
          turnNumber,
          absentPlayerIds: [...absentPlayerIds],
        }),
      agreePlayOn: (voteId: string) => change<"AgreePlayOn">({ kind: "AgreePlayOn", voteId }),
      closePlayOn: (voteId: string) => change<"ClosePlayOn">({ kind: "ClosePlayOn", voteId }),
      openRematch: () => change<"OpenRematch">({ kind: "OpenRematch" }),
      createSeatCode: (): Promise<SeatCodeMessage> =>
        ask<"CreateSeatCode">({ kind: "CreateSeatCode" }),
      signOutOtherDevices: async () => {
        await ask<"SignOutOtherDevices">({ kind: "SignOutOtherDevices" });
        const seat = seatRef.current;
        if (seat !== null) rememberRoom(seat.code, seat.token);
      },
      /** A bookmark only; losing one costs the player a few seconds of rewinding. */
      savePlaybackPosition: (turnNumber: number, tick: number) => {
        window.clearTimeout(playbackTimer.current);
        playbackTimer.current = window.setTimeout(() => {
          void ask<"SetPlaybackPosition">({ kind: "SetPlaybackPosition", turnNumber, tick }).catch(
            () => undefined,
          );
        }, PLAYBACK_SAVE_DELAY_MS);
      },
      /** An earlier turn, from this browser if it is here and from the server otherwise. */
      loadTurn: async (turnNumber: number): Promise<ParticipantTurnResult | null> => {
        const archived = await loadArchivedTurn(matchId, turnNumber);
        if (archived !== null) return archived;
        try {
          const { turn } = await ask<"GetTurnMovie">({ kind: "GetTurnMovie", turnNumber });
          void saveArchivedTurn(matchId, turn);
          return turn;
        } catch (caught) {
          fail(caught, "other");
          return null;
        }
      },
      retry: () => {
        setNotice(null);
        connectionRef.current?.retryNow();
        void refresh();
      },
      dismissNotice: () => setNotice(null),
    }),
    [ask, change, fail, matchId, refresh, setNotice],
  );

  const shownNotice =
    status === "outdated"
      ? OUTDATED_NOTICE
      : lost && state.kind === "open"
        ? connectionLostNotice(typeof navigator === "undefined" || navigator.onLine)
        : notice;
  return { state, roomCode, busy, notice: shownNotice, usedCode, saveAcknowledgement, actions };
}

export type MatchRoomActions = ReturnType<typeof useMatchRoom>["actions"];
