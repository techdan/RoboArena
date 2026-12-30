/** Codes players read, type and share. */

import { createHash, randomBytes } from "node:crypto";

export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SEAT_CODE_LENGTH = 8;

/** 32 symbols divide 256 evenly, so every symbol is equally likely. */
const symbols = (bytes: Uint8Array): string =>
  [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");

/** Forty random bits: with ten guesses per ten minutes, not worth trying. */
export const randomSeatCode = (): string => symbols(randomBytes(SEAT_CODE_LENGTH));

/** Bound to the room, so the same code means nothing anywhere else. */
export const hashSeatCode = (roomCode: string, seatCode: string): string =>
  createHash("sha256").update(`roboarena-seat:${roomCode}:${seatCode}`).digest("hex");

/**
 * Where a rematch lives. The finished room stores only the random id. Anyone it
 * invites, and the new room itself, can work out or check the same code, so the
 * two rooms never have to contact each other.
 */
export const rematchRoomCode = (rematchId: string): string =>
  symbols(createHash("sha256").update(`roboarena-rematch:${rematchId}`).digest().subarray(0, 6));
