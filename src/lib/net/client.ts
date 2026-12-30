/** Where the room service lives, one-off requests, and seats remembered on this device. */

import type { ClientMessage } from "./protocol";
import { RoomConnection, type ReplyTo, type RoomRequest } from "./roomConnection";

const DEFAULT_ROOM_SERVER = "ws://localhost:3001";
const ROOM_TOKEN_PREFIX = "roboarena.room-token.";
const RECENT_ROOMS_KEY = "roboarena.recent-rooms";
const MATCH_ROOM_PREFIX = "roboarena.match-room.";
const PLANNER_DRAFT_PREFIX = "roboarena.planner-draft";

/**
 * Sent with ResumeRoom by a page that has no seat, to learn whether the room
 * exists: the server answers ROOM_NOT_FOUND if not, and UNAUTHORIZED if it does.
 */
export const NO_SEAT_TOKEN = "no-seat-".repeat(4);

/**
 * Each room is served at its own path so the deployed service can route it to
 * that room's Durable Object; the local Node server accepts any path. A
 * CreateRoom connects before its code exists, so it routes by request id.
 */
export const roomServerUrl = (route: RoomRoute): string => {
  const base = (process.env.NEXT_PUBLIC_ROOM_WS_URL ?? DEFAULT_ROOM_SERVER).replace(/\/+$/, "");
  return "code" in route
    ? `${base}/rooms/${encodeURIComponent(route.code)}`
    : `${base}/rooms/new/${encodeURIComponent(route.createRequestId)}`;
};

export type RoomRoute = { readonly code: string } | { readonly createRequestId: string };

export const roomToken = (code: string): string | null =>
  window.localStorage.getItem(`${ROOM_TOKEN_PREFIX}${code}`);

export const rememberRoom = (code: string, token: string): void => {
  window.localStorage.setItem(`${ROOM_TOKEN_PREFIX}${code}`, token);
  const current = recentRooms().filter((remembered) => remembered !== code);
  window.localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify([code, ...current].slice(0, 8)));
};

export const forgetRoom = (code: string): void => {
  window.localStorage.removeItem(`${ROOM_TOKEN_PREFIX}${code}`);
  window.localStorage.setItem(
    RECENT_ROOMS_KEY,
    JSON.stringify(recentRooms().filter((remembered) => remembered !== code)),
  );
};

export const rememberMatch = (matchId: string, roomCode: string): void => {
  window.localStorage.setItem(`${MATCH_ROOM_PREFIX}${matchId}`, roomCode);
};

export const roomForMatch = (matchId: string): string | null =>
  window.localStorage.getItem(`${MATCH_ROOM_PREFIX}${matchId}`);

export const recentRooms = (): readonly string[] => {
  try {
    const value = JSON.parse(window.localStorage.getItem(RECENT_ROOMS_KEY) ?? "[]") as unknown;
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
};

/** Clear only room identity, match routing, and planner drafts owned by RoboArena. */
export const resetLocalGameData = (): number => {
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (
        key !== null &&
        (key.startsWith(ROOM_TOKEN_PREFIX) ||
          key === RECENT_ROOMS_KEY ||
          key.startsWith(MATCH_ROOM_PREFIX) ||
          key.startsWith(PLANNER_DRAFT_PREFIX))
      ) {
        keys.push(key);
      }
    }
    keys.forEach((key) => window.localStorage.removeItem(key));
    return keys.length;
  } catch {
    return 0;
  }
};

/**
 * Ask one question over a short-lived connection. Pages that stay open hold a
 * `RoomConnection` instead. A failed attempt is reported at once, not retried.
 */
export const requestOnce = async <K extends ClientMessage["kind"]>(
  request: Extract<RoomRequest, { readonly kind: K }>,
): Promise<ReplyTo<K>> => {
  const requestId = crypto.randomUUID();
  const route = "code" in request ? { code: request.code } : { createRequestId: requestId };
  const connection = new RoomConnection({ url: roomServerUrl(route), reconnect: false });
  try {
    connection.open();
    return await connection.request<K>(request, requestId);
  } finally {
    connection.close();
  }
};
