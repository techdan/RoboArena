/**
 * Links that open a seat on another device. The secret sits in the URL fragment,
 * which browsers never send, so it reaches no request line, log or referrer.
 */

import { PUSH_REQUEST_ID, type ServerMessage } from "./protocol";

const SEAT_CODE_LENGTH = 8;

export const seatLink = (origin: string, roomCode: string, seatCode: string): string =>
  `${origin}/room/${encodeURIComponent(roomCode)}#seat=${encodeURIComponent(seatCode)}`;

/** Upper case without the spaces and dashes people type, or undefined if it cannot be a code. */
export const parseSeatCode = (text: string): string | undefined => {
  const code = text.replace(/[\s-]/g, "").toUpperCase();
  return code.length === SEAT_CODE_LENGTH && /^[A-HJ-NP-Z2-9]+$/.test(code) ? code : undefined;
};

export const seatCodeFromHash = (hash: string): string | undefined => {
  const value = new URLSearchParams(hash.replace(/^#/, "")).get("seat");
  return value === null ? undefined : parseSeatCode(value);
};

/** ABCD-EFGH: two short groups are easier to read out and type. */
export const formatSeatCode = (seatCode: string): string =>
  `${seatCode.slice(0, SEAT_CODE_LENGTH / 2)}-${seatCode.slice(SEAT_CODE_LENGTH / 2)}`;

/**
 * The seat code that another device just used, if that is what this message says.
 * A late answer to this page's own request for a code says nothing of the kind.
 */
export const usedSeatCode = (message: ServerMessage): string | undefined =>
  message.kind === "SeatCode" && message.requestId === PUSH_REQUEST_ID
    ? message.seatCode
    : undefined;
