/** Transport-independent room protocol handling shared by the Node and Cloudflare servers. */

import { randomBytes } from "node:crypto";
import { ZodError } from "zod";
import {
  PROTOCOL_VERSION,
  PUSH_REQUEST_ID,
  parseClientMessageJson,
  parseServerMessage,
  type ClientMessage,
  type MatchSnapshotMessage,
  type ProtocolErrorMessage,
  type ProtocolErrorCode,
  type RoomSnapshotMessage,
  type ServerMessage,
} from "../src/lib/net/protocol.js";
import { MatchLifecycleError } from "./matches.js";
import { RoomError, RoomService, SEAT_CODE_SECONDS, hashParticipantToken } from "./rooms.js";
import type { RoomStore } from "./store.js";

export interface ConnectionState {
  roomCode?: string;
  playerId?: string;
  /** Hash of the token this device used, to tell one seat's devices apart. */
  deviceHash?: string;
  /** The movie this connection already received, so updates do not repeat it. */
  movieTurn?: number;
  messageTimes: number[];
}

/** How the handler reaches the sockets of one server; state must survive between messages. */
export interface RoomTransport<S> {
  /** Deliver one serialized message if the socket is still open. */
  send(socket: S, payload: string): void;
  state(socket: S): ConnectionState | undefined;
  setState(socket: S, state: ConnectionState): void;
  sockets(): Iterable<S>;
}

export interface RoomHandlerOptions {
  /**
   * Set when this handler owns exactly one room (a Durable Object): messages for
   * any other code are rejected and CreateRoom takes this code.
   */
  readonly roomCode?: string;
}

export const MAX_CLIENT_MESSAGE_BYTES = 256 * 1024;
export const MESSAGE_RATE_WINDOW_MS = 10_000;
export const MESSAGE_RATE_LIMIT = 60;
/**
 * Pages send this text to notice a dead connection. Cloudflare answers it
 * without waking the room; this handler answers it everywhere else.
 */
export const KEEPALIVE_REQUEST = "ping";
export const KEEPALIVE_RESPONSE = "pong";

export const errorMessage = (requestId: string, error: unknown): ProtocolErrorMessage => {
  if (
    (error instanceof RoomError || error instanceof MatchLifecycleError) &&
    error.code !== "INTERNAL_ERROR"
  ) {
    return {
      version: PROTOCOL_VERSION,
      requestId,
      kind: "ProtocolError",
      code: error.code,
      message: error.message,
    };
  }
  if (
    error instanceof ZodError ||
    (error instanceof Error && error.message === "Message must be valid JSON.")
  ) {
    return {
      version: PROTOCOL_VERSION,
      requestId,
      kind: "ProtocolError",
      code: "INVALID_MESSAGE",
      message: "The message does not match room protocol version 1.",
    };
  }
  const supportId = randomBytes(4).toString("hex").toUpperCase();
  console.error(`[${supportId}] Room request ${requestId} failed:`, error);
  return {
    version: PROTOCOL_VERSION,
    requestId,
    kind: "ProtocolError",
    code: "INTERNAL_ERROR",
    message: `The room service could not complete that request. Support id: ${supportId}.`,
    supportId,
  };
};

type MatchRequest = Extract<
  ClientMessage,
  {
    readonly kind:
      | "SubmitOrders"
      | "LockOrders"
      | "ResignMatch"
      | "TurnResultAcknowledged"
      | "SetPlaybackPosition"
      | "ProposePlayOn"
      | "AgreePlayOn"
      | "ClosePlayOn"
      | "OpenRematch";
  }
>;
type RoomRequest = Exclude<
  ClientMessage,
  | MatchRequest
  | { readonly kind: "GetMatchState" | "GetTurnMovie" | "CreateSeatCode" | "LeaveRoom" }
>;

/** Every change to a match names the match it means. */
const isMatchRequest = (message: MatchRequest | RoomRequest): message is MatchRequest =>
  "matchId" in message;

export interface RoomMessageHandler<S> {
  handleMessage(socket: S, raw: string): Promise<void>;
  handleClose(socket: S): void;
}

export function createRoomMessageHandler<S extends object>(
  service: RoomService,
  storage: RoomStore,
  transport: RoomTransport<S>,
  options: RoomHandlerOptions = {},
): RoomMessageHandler<S> {
  /** Cloudflare can report one socket's end twice, and still list it while it closes. */
  const closed = new WeakSet<S>();

  const send = (socket: S, message: ServerMessage) => {
    transport.send(socket, JSON.stringify(parseServerMessage(message)));
  };

  const subscribe = (
    socket: S,
    access: { readonly room: { readonly code: string }; readonly selfPlayerId: string },
    token: string | undefined,
  ) => {
    const state = transport.state(socket) ?? { messageTimes: [] };
    if (state.playerId !== access.selfPlayerId) {
      if (state.playerId !== undefined) service.markDisconnected(state.playerId);
      service.markConnected(access.selfPlayerId);
      delete state.movieTurn;
    }
    state.roomCode = access.room.code;
    state.playerId = access.selfPlayerId;
    if (token !== undefined) state.deviceHash = hashParticipantToken(token);
    transport.setState(socket, state);
  };

  /** End a seat's connections with a reason, so the page can say what happened. */
  const dropSeat = (
    code: string,
    playerId: string,
    reason: { readonly code: ProtocolErrorCode; readonly message: string } | undefined,
    keepDevice?: string,
  ) => {
    for (const socket of transport.sockets()) {
      const state = transport.state(socket);
      if (state?.roomCode !== code || state.playerId !== playerId) continue;
      if (keepDevice !== undefined && state.deviceHash === keepDevice) continue;
      service.markDisconnected(playerId);
      transport.setState(socket, { messageTimes: state.messageTimes });
      if (reason === undefined) continue;
      send(socket, {
        version: PROTOCOL_VERSION,
        requestId: PUSH_REQUEST_ID,
        kind: "ProtocolError",
        ...reason,
      });
    }
  };

  /**
   * The page showing a seat code learns that it was used. It gets its own code
   * back unasked: an existing message with its existing fields, because the
   * messages are parsed strictly and an open page would refuse anything new.
   */
  const reportUsedSeatCode = (code: string, seatCode: string, playerId: string, usedBy: S) => {
    for (const { socket, playerId: owner } of subscribers(code)) {
      if (socket === usedBy || owner !== playerId) continue;
      send(socket, {
        version: PROTOCOL_VERSION,
        requestId: PUSH_REQUEST_ID,
        kind: "SeatCode",
        seatCode,
        validForSeconds: SEAT_CODE_SECONDS,
        devices: service.seatDevices(code, playerId),
      });
    }
  };

  /** Subscribed sockets with their seats. Empty when the room was closed. */
  const subscribers = (code: string) =>
    [...transport.sockets()].flatMap((socket) => {
      const state = transport.state(socket);
      return state?.roomCode === code && state.playerId !== undefined && !closed.has(socket)
        ? [{ socket, playerId: state.playerId }]
        : [];
    });

  const broadcast = (code: string) => {
    const seats = subscribers(code);
    if (seats.length === 0) return;
    const room = service.publicRoom(code);
    for (const { socket, playerId } of seats) {
      const matchStatus = service.participantRoomStatus(code, playerId);
      send(socket, {
        version: PROTOCOL_VERSION,
        requestId: PUSH_REQUEST_ID,
        kind: "RoomSnapshot",
        room,
        selfPlayerId: playerId,
        ...(matchStatus === undefined ? {} : { matchStatus }),
      });
    }
  };

  /**
   * A movie is by far the largest part of a snapshot. Send each one once per
   * connection; `unseenTurnNumbers` still names it, and a page that asks for its
   * state outright always gets it again.
   */
  const sendMatch = (socket: S, snapshot: MatchSnapshotMessage, repeatMovie: boolean) => {
    const movieTurn = snapshot.unseenTurns[0]?.turnNumber;
    const state = transport.state(socket);
    const alreadySent = movieTurn !== undefined && state?.movieTurn === movieTurn;
    send(socket, alreadySent && !repeatMovie ? { ...snapshot, unseenTurns: [] } : snapshot);
    if (state !== undefined && movieTurn !== undefined && !alreadySent) {
      transport.setState(socket, { ...state, movieTurn });
    }
  };

  const broadcastMatch = (code: string) => {
    for (const { socket, playerId } of subscribers(code)) {
      try {
        const snapshot = service.getMatchSnapshotForPlayer(code, playerId, PUSH_REQUEST_ID);
        sendMatch(socket, snapshot, false);
      } catch (error) {
        // A setup-only subscriber does not have a match snapshot yet. Anything
        // else would silently starve this participant of updates — log it.
        if (!(error instanceof RoomError && error.code === "MATCH_NOT_FOUND")) {
          console.error(`Match broadcast to ${playerId} in ${code} failed:`, error);
        }
      }
    }
  };

  /** Requests answered with a RoomSnapshot. */
  const changeRoom = (message: RoomRequest, issuedParticipantToken?: string) => {
    switch (message.kind) {
      case "CreateRoom":
        return service.createRoom(
          message.name,
          message.color,
          issuedParticipantToken,
          options.roomCode,
        );
      case "JoinRoom":
        return service.joinRoom(message.code, message.name, message.color, issuedParticipantToken);
      case "JoinRematch":
        return service.joinRematch(message, issuedParticipantToken);
      case "RedeemSeatCode":
        return service.redeemSeatCode(message.code, message.seatCode, issuedParticipantToken);
      case "SignOutOtherDevices":
        return service.signOutOtherDevices(message.code, message.token);
      case "ResumeRoom":
        return service.resumeRoom(message.code, message.token);
      case "UpdatePlayer":
        return service.updatePlayer(message.code, message.token, message.name, message.color);
      case "UpdateConfig":
        return service.updateConfig(message.code, message.token, message.config);
      case "SetHomeSlot":
        return service.setHomeSlot(message.code, message.token, message.homeSlot);
      case "SetReady":
        return service.setReady(message.code, message.token, message.ready);
      case "RemovePlayer":
        return service.removePlayer(message.code, message.token, message.playerId);
      case "StartMatch":
        return service.startMatch(message.code, message.token);
    }
  };

  /** Requests answered with a MatchSnapshot that change the match for somebody. */
  const changeMatch = (message: MatchRequest): Promise<MatchSnapshotMessage> => {
    const { code, token, matchId, requestId } = message;
    switch (message.kind) {
      case "SubmitOrders":
        return service.submitOrders(code, token, matchId, message.orders, requestId);
      case "LockOrders":
        return service.lockOrders(code, token, matchId, message.orders, requestId);
      case "ResignMatch":
        return service.resignMatch(code, token, matchId, requestId);
      case "TurnResultAcknowledged":
        return service.acknowledgeTurnResult(code, token, matchId, message.turnNumber, requestId);
      case "SetPlaybackPosition":
        return service.updatePlaybackPosition(
          code,
          token,
          matchId,
          message.turnNumber,
          message.tick,
          requestId,
        );
      case "ProposePlayOn":
        return service.proposePlayOn(code, token, matchId, message, requestId);
      case "AgreePlayOn":
        return service.agreePlayOn(code, token, matchId, message.voteId, requestId);
      case "ClosePlayOn":
        return service.closePlayOn(code, token, matchId, message.voteId, requestId);
      case "OpenRematch":
        return service.openRematch(code, token, matchId, requestId);
    }
  };

  const handleMessage = async (socket: S, raw: string): Promise<void> => {
    if (raw === KEEPALIVE_REQUEST) {
      transport.send(socket, KEEPALIVE_RESPONSE);
      return;
    }
    let requestId = "invalid";
    try {
      try {
        const candidate = JSON.parse(raw) as { readonly requestId?: unknown };
        if (typeof candidate.requestId === "string") requestId = candidate.requestId.slice(0, 64);
      } catch {
        // The strict parser below produces the public validation response.
      }
      const connection = transport.state(socket) ?? { messageTimes: [] };
      const now = Date.now();
      connection.messageTimes = connection.messageTimes.filter(
        (receivedAt) => now - receivedAt < MESSAGE_RATE_WINDOW_MS,
      );
      if (connection.messageTimes.length >= MESSAGE_RATE_LIMIT) {
        send(socket, {
          version: PROTOCOL_VERSION,
          requestId,
          kind: "ProtocolError",
          code: "RATE_LIMITED",
          message: "Wait a moment and try again.",
        });
        return;
      }
      connection.messageTimes.push(now);
      transport.setState(socket, connection);
      const message = parseClientMessageJson(raw);
      requestId = message.requestId;
      if (
        options.roomCode !== undefined &&
        "code" in message &&
        message.code !== options.roomCode
      ) {
        throw new RoomError("ROOM_NOT_FOUND", "Room not found.");
      }
      const token = "token" in message ? message.token : undefined;
      const fingerprint = hashParticipantToken(JSON.stringify(message));
      const principal =
        token === undefined
          ? `anonymous:${message.kind}:${fingerprint}`
          : `${hashParticipantToken(token)}:${fingerprint}`;
      const issuedParticipantToken =
        token === undefined ? storage.participantTokenForRequest(fingerprint) : undefined;
      const cached = storage.getRequestResult(principal, requestId);
      if (cached !== undefined) {
        if (cached.kind === "RoomSnapshot") {
          const matchStatus = service.participantRoomStatus(cached.room.code, cached.selfPlayerId);
          const freshResponse: RoomSnapshotMessage = {
            ...cached,
            room: service.publicRoom(cached.room.code),
            ...(matchStatus === undefined ? {} : { matchStatus }),
            ...(issuedParticipantToken === undefined
              ? {}
              : { participantToken: issuedParticipantToken }),
          };
          subscribe(socket, freshResponse, token ?? issuedParticipantToken);
          send(socket, freshResponse);
          broadcast(freshResponse.room.code);
          return;
        }
        if (cached.kind === "MatchSnapshot") {
          if (token === undefined) throw new RoomError("UNAUTHORIZED", "A seat token is required.");
          subscribe(socket, service.resumeRoom(cached.roomCode, token), token);
          sendMatch(socket, service.getMatchSnapshot(cached.roomCode, token, requestId), true);
          return;
        }
        send(socket, cached);
        return;
      }
      // Reads have no mutation to deduplicate, and a seat code is a secret:
      // none of these replies is stored.
      if (message.kind === "GetMatchState") {
        subscribe(socket, service.resumeRoom(message.code, message.token), token);
        sendMatch(socket, service.getMatchSnapshot(message.code, message.token, requestId), true);
        return;
      }
      if (message.kind === "GetTurnMovie") {
        const { code, matchId, turnNumber } = message;
        send(socket, service.getTurnMovie(code, message.token, matchId, turnNumber, requestId));
        return;
      }
      if (message.kind === "CreateSeatCode") {
        const issued = await service.createSeatCode(message.code, message.token);
        send(socket, { version: PROTOCOL_VERSION, requestId, kind: "SeatCode", ...issued });
        return;
      }
      if (message.kind === "LeaveRoom") {
        const { playerId } = await service.leaveRoom(message.code, message.token);
        const response: ServerMessage = {
          version: PROTOCOL_VERSION,
          requestId,
          kind: "RoomLeft",
          code: message.code,
        };
        storage.saveRequestResult(principal, requestId, response);
        dropSeat(message.code, playerId, undefined);
        send(socket, response);
        broadcast(message.code);
        return;
      }
      if (isMatchRequest(message)) {
        subscribe(socket, service.resumeRoom(message.code, message.token), token);
        const response = await changeMatch(message);
        // A bookmark in a movie is private and frequent: nobody else needs it,
        // and repeating it is harmless.
        if (message.kind === "SetPlaybackPosition") {
          sendMatch(socket, response, false);
          return;
        }
        storage.saveRequestResult(principal, requestId, response);
        sendMatch(socket, response, false);
        broadcast(message.code);
        broadcastMatch(message.code);
        return;
      }
      const access = await changeRoom(message, issuedParticipantToken);
      subscribe(socket, access, token ?? issuedParticipantToken);
      if (message.kind === "RemovePlayer") {
        dropSeat(message.code, message.playerId, {
          code: "SEAT_REMOVED",
          message: "The host removed your team from this room.",
        });
      }
      if (message.kind === "RedeemSeatCode") {
        reportUsedSeatCode(message.code, message.seatCode, access.selfPlayerId, socket);
      }
      if (message.kind === "SignOutOtherDevices") {
        dropSeat(
          message.code,
          access.selfPlayerId,
          { code: "SIGNED_OUT", message: "This seat was signed out from another device." },
          hashParticipantToken(message.token),
        );
      }
      const matchStatus = service.participantRoomStatus(access.room.code, access.selfPlayerId);
      const response: RoomSnapshotMessage = {
        version: PROTOCOL_VERSION,
        requestId,
        kind: "RoomSnapshot",
        room: service.publicRoom(access.room.code),
        selfPlayerId: access.selfPlayerId,
        ...(matchStatus === undefined ? {} : { matchStatus }),
        ...(access.participantToken === undefined
          ? {}
          : { participantToken: access.participantToken }),
      };
      storage.saveRequestResult(principal, requestId, response);
      send(socket, response);
      broadcast(access.room.code);
    } catch (error) {
      send(socket, errorMessage(requestId, error));
    }
  };

  const handleClose = (socket: S): void => {
    if (closed.has(socket)) return;
    closed.add(socket);
    const state = transport.state(socket);
    if (state?.playerId === undefined || state.roomCode === undefined) return;
    service.markDisconnected(state.playerId);
    broadcast(state.roomCode);
  };

  return { handleMessage, handleClose };
}
