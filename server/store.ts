/** Storage contract shared by the local SQLite file and the Cloudflare Durable Object adapters. */

import type { MatchSnapshotMessage, ServerMessage } from "../src/lib/net/protocol.js";
import type { RoomRecord } from "./rooms.js";

export { decodeStored, encodeStored } from "./roomCodec.js";

export interface LockOrdersInput {
  readonly roomCode: string;
  readonly turnNumber: number;
  readonly playerId: string;
  readonly orders: unknown;
  readonly resolutionNonce: string;
}

/**
 * A retried match request is answered from current state, so only the fact that
 * it already ran is kept. Whole snapshots once made this table grow without end.
 */
export interface MatchReplyMarker {
  readonly kind: "MatchSnapshot";
  readonly roomCode: string;
}
export type StoredReply = Exclude<ServerMessage, MatchSnapshotMessage> | MatchReplyMarker;

/** Durable room state, idempotent request results, and locked orders. */
export interface RoomStore {
  loadRoom(code: string): RoomRecord | undefined;
  saveRoom(room: RoomRecord): void;
  /** Remove a lobby that everyone left, with all of its rows. */
  deleteRoom(code: string): void;
  getRequestResult(principal: string, requestId: string): StoredReply | undefined;
  saveRequestResult(principal: string, requestId: string, response: ServerMessage): void;
  participantTokenForRequest(fingerprint: string): string;
  lockOrders(input: LockOrdersInput): boolean;
  loadLockedOrders(roomCode: string, turnNumber: number): readonly unknown[];
}

/** Table layout both adapters create; one Durable Object holds a single room's rows. */
export const ROOM_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY,
    data_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS match_turns (
    room_code TEXT NOT NULL,
    turn_number INTEGER NOT NULL,
    data_json TEXT NOT NULL,
    PRIMARY KEY (room_code, turn_number)
  );
  CREATE TABLE IF NOT EXISTS request_results (
    principal TEXT NOT NULL,
    request_id TEXT NOT NULL,
    response_json TEXT NOT NULL,
    PRIMARY KEY (principal, request_id)
  );
  CREATE TABLE IF NOT EXISTS service_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS locked_orders (
    room_code TEXT NOT NULL,
    turn_number INTEGER NOT NULL,
    player_id TEXT NOT NULL,
    orders_json TEXT NOT NULL,
    resolution_nonce TEXT NOT NULL,
    PRIMARY KEY (room_code, turn_number, player_id),
    FOREIGN KEY (room_code) REFERENCES rooms(code) ON DELETE CASCADE
  );
`;

/** What a stored reply may contain: never a bearer token, never a match snapshot. */
export const storedReply = (response: ServerMessage): StoredReply => {
  if (response.kind === "MatchSnapshot") {
    return { kind: response.kind, roomCode: response.roomCode };
  }
  return response.kind === "RoomSnapshot" && response.participantToken !== undefined
    ? {
        version: response.version,
        requestId: response.requestId,
        kind: response.kind,
        room: response.room,
        selfPlayerId: response.selfPlayerId,
      }
    : response;
};
