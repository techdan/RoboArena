/** Authoritative Phase 8 room lifecycle and participant ownership. */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { MatchState, TurnOrders } from "../src/engine/types.js";
import type {
  MatchSnapshotMessage,
  ParticipantRoomStatus,
  PublicPlayer,
  PublicRoom,
  ProtocolErrorCode,
  TurnMovieMessage,
} from "../src/lib/net/protocol.js";
import {
  DEFAULT_ROOM_CONFIG,
  HOME_SLOTS,
  PLAYER_COLORS,
  type HomeSlot,
  type PlayerColor,
  type RoomConfig,
} from "../src/lib/setup/validate.js";
import { loadArena } from "../src/lib/arenas/index.js";
import { createSurvivalMatchState, formationRoster } from "../src/lib/setup/matchState.js";
import { roomRulesChoice, rulesRevisionFor } from "../src/lib/setup/rulesChoice.js";
import type { RoomStore } from "./store.js";
import { CODE_ALPHABET, hashSeatCode, randomSeatCode, rematchRoomCode } from "./roomCodes.js";
import {
  acknowledgeTurn,
  activePlayerIds,
  agreeToPlayOn,
  closePlayOnVote,
  createAuthoritativeMatch,
  isSpectating,
  lockParticipantOrders,
  participantStatus,
  proposePlayOn,
  resignParticipant,
  resolvePendingTurn,
  setPlaybackPosition,
  submitParticipantOrders,
  type AuthoritativeMatchRecord,
} from "./matches.js";
import { participantMatchSnapshot, participantTurn } from "./view.js";

export { CODE_ALPHABET } from "./roomCodes.js";
const ID_ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export interface PlayerRecord {
  readonly id: string;
  /** The device that took the seat, or the one that signed the others out. */
  tokenHash: string;
  /** Further devices opened with a seat code. */
  deviceTokenHashes?: string[];
  /** The one unused seat code, as a hash. */
  seatCode?: { readonly hash: string; readonly expiresAt: number };
  name: string;
  color: PlayerColor;
  ready: boolean;
  side?: 1 | 2 | 3 | 4;
  homeSlot?: HomeSlot;
}

export interface RoomRecord {
  readonly code: string;
  hostPlayerId: string;
  phase: "setup" | "active";
  config: RoomConfig;
  readonly players: PlayerRecord[];
  matchId?: string;
  matchState?: MatchState;
  match?: AuthoritativeMatchRecord;
  /** On a finished match: the one rematch its players are invited to. */
  rematch?: { readonly id: string; readonly code: string; readonly openedBy: string };
  /** On the rematch itself: the id its code was derived from. */
  readonly rematchId?: string;
  /** Times of recent wrong seat codes, to stop guessing. */
  seatCodeFailures?: number[];
}

export const SEAT_CODE_SECONDS = 10 * 60;
export const MAX_SEAT_DEVICES = 5;
export const MAX_SEAT_CODE_FAILURES = 10;
export const SEAT_CODE_FAILURE_WINDOW_MS = 10 * 60 * 1000;

export class RoomError extends Error {
  constructor(
    readonly code: ProtocolErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface RoomAccess {
  readonly room: PublicRoom;
  readonly selfPlayerId: string;
  readonly participantToken?: string;
}

export interface IssuedSeatCode {
  readonly seatCode: string;
  readonly validForSeconds: number;
  readonly devices: number;
}

export interface RoomServiceOptions {
  /** Wall clock for seat codes; tests move it. */
  readonly now?: () => number;
}

const randomId = (length: number, alphabet: string): string => {
  const bytes = randomBytes(length);
  return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
};

export const hashParticipantToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

const hashesMatch = (left: string, right: string): boolean => {
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
};

/** Every device that holds this seat. */
const seatTokenHashes = (player: PlayerRecord): readonly string[] => [
  player.tokenHash,
  ...(player.deviceTokenHashes ?? []),
];

/** A turn's private seed and nonce. */
const freshResolutionSecrets = (): [seed: string, nonce: string] => [
  randomBytes(32).toString("hex"),
  randomBytes(16).toString("hex"),
];

/** The lowest-numbered corner no seated player occupies. Never full with ≤4 seats. */
const lowestFreeHomeSlot = (players: readonly PlayerRecord[], exceptId?: string): HomeSlot => {
  const taken = new Set(
    players.filter((player) => player.id !== exceptId).map((player) => player.homeSlot),
  );
  const free = HOME_SLOTS.find((slot) => !taken.has(slot));
  if (free === undefined) throw new RoomError("ROOM_FULL", "Every home corner is taken.");
  return free;
};

/**
 * v1 online free-for-all is unique-Side only: no player may share a Side or a
 * Home corner. This rejects any 2v2/3v1/allied seating before the match starts.
 * Alliance seating is deliberately deferred to v2 (Phase 13.5).
 */
export const assertUniqueV1Seating = (players: readonly PlayerRecord[]): void => {
  const sides = players.map((player) => player.side);
  const slots = players.map((player) => player.homeSlot);
  if (new Set(sides).size !== sides.length) {
    throw new RoomError("INVALID_CONFIG", "v1 free-for-all requires one unique Side per player.");
  }
  if (new Set(slots).size !== slots.length) {
    throw new RoomError("INVALID_CONFIG", "Each team must hold a distinct Home corner.");
  }
};

export class RoomService {
  readonly #connected = new Map<string, number>();
  readonly #locks = new Map<string, Promise<void>>();
  readonly #now: () => number;

  constructor(
    readonly storage: RoomStore,
    options: RoomServiceOptions = {},
  ) {
    this.#now = options.now ?? Date.now;
  }

  /**
   * `fixedCode` is set when the room's code was chosen before the request
   * arrived (a Durable Object owns exactly one code); it is never reused.
   */
  createRoom(
    name: string,
    color: PlayerColor,
    participantToken?: string,
    fixedCode?: string,
  ): RoomAccess {
    let code = fixedCode ?? randomId(6, CODE_ALPHABET);
    if (fixedCode !== undefined && this.storage.loadRoom(fixedCode) !== undefined) {
      throw new RoomError("INTERNAL_ERROR", "That room code is already in use. Try again.");
    }
    while (this.storage.loadRoom(code) !== undefined) code = randomId(6, CODE_ALPHABET);
    return this.#openRoom(code, name, color, DEFAULT_ROOM_CONFIG, participantToken);
  }

  async joinRoom(
    code: string,
    name: string,
    color: PlayerColor,
    participantToken?: string,
  ): Promise<RoomAccess> {
    return this.#withLock(code, () =>
      this.#addPlayer(this.#requireRoom(code), name, color, participantToken),
    );
  }

  /**
   * Take a seat in a rematch, creating its room if this is the first player
   * there. Every invited player sends the same id and code, so however many
   * press the button at once, one room results and its first player hosts it.
   */
  async joinRematch(
    input: {
      readonly code: string;
      readonly rematchId: string;
      readonly config: RoomConfig;
      readonly name: string;
      readonly color: PlayerColor;
    },
    participantToken?: string,
  ): Promise<RoomAccess> {
    const { code, rematchId, name, color } = input;
    return this.#withLock(code, () => {
      const room = this.storage.loadRoom(code);
      if (
        rematchRoomCode(rematchId) !== code ||
        (room !== undefined && room.rematchId !== rematchId)
      )
        throw new RoomError("ROOM_NOT_FOUND", "That rematch invitation does not match this room.");
      return room === undefined
        ? this.#openRoom(code, name, color, input.config, participantToken, rematchId)
        : this.#addPlayer(room, name, color, participantToken);
    });
  }

  /** Invite the players of a finished match to one new room with the same settings. */
  async openRematch(
    code: string,
    token: string,
    matchId: string,
    requestId: string,
  ): Promise<MatchSnapshotMessage> {
    return this.#withLock(code, () => {
      const { room, player, match } = this.#requireSeatInMatch(code, token, matchId);
      if (participantStatus(match, player.id) !== "finished")
        throw new RoomError("WRONG_PHASE", "A rematch can be opened once the match is over.");
      if (room.rematch === undefined) {
        const id = randomUUID();
        room.rematch = { id, code: rematchRoomCode(id), openedBy: player.id };
        this.storage.saveRoom(room);
      }
      return this.#matchSnapshot(room, match, player.id, requestId);
    });
  }

  /** The host frees a seat before the start. The code still works if they come back. */
  async removePlayer(code: string, token: string, playerId: string): Promise<RoomAccess> {
    return this.#withLock(code, () => {
      const room = this.#requireSetupRoom(code);
      const player = this.#authenticate(room, token);
      this.#assertHost(room, player);
      if (playerId === player.id)
        throw new RoomError("INVALID_CONFIG", "Leave the room to give up your own seat.");
      this.#vacateSeat(room, playerId);
      this.storage.saveRoom(room);
      return { room: this.publicRoom(room), selfPlayerId: player.id };
    });
  }

  /** Give up a lobby seat. The next player hosts; the last one out closes the room. */
  async leaveRoom(code: string, token: string): Promise<{ readonly playerId: string }> {
    return this.#withLock(code, () => {
      const room = this.#requireSetupRoom(code);
      const player = this.#authenticate(room, token);
      this.#vacateSeat(room, player.id);
      const [next] = room.players;
      if (next === undefined) {
        this.storage.deleteRoom(code);
      } else {
        if (room.hostPlayerId === player.id) room.hostPlayerId = next.id;
        this.storage.saveRoom(room);
      }
      return { playerId: player.id };
    });
  }

  /** Replaces any earlier unused code for this seat. Only its hash is stored. */
  async createSeatCode(code: string, token: string): Promise<IssuedSeatCode> {
    return this.#withLock(code, () => {
      const room = this.#requireRoom(code);
      const player = this.#authenticate(room, token);
      const devices = seatTokenHashes(player).length;
      if (devices >= MAX_SEAT_DEVICES)
        throw new RoomError(
          "SEAT_LIMIT",
          `This seat is already open on ${MAX_SEAT_DEVICES} devices. Sign out the others first.`,
        );
      const seatCode = randomSeatCode();
      player.seatCode = {
        hash: hashSeatCode(code, seatCode),
        expiresAt: this.#now() + SEAT_CODE_SECONDS * 1000,
      };
      this.storage.saveRoom(room);
      return { seatCode, validForSeconds: SEAT_CODE_SECONDS, devices };
    });
  }

  /** Open a seat on another device. The device that made the code keeps the seat too. */
  async redeemSeatCode(
    code: string,
    seatCode: string,
    participantToken?: string,
  ): Promise<RoomAccess> {
    return this.#withLock(code, () => {
      const room = this.#requireRoom(code);
      const now = this.#now();
      const failures = (room.seatCodeFailures ?? []).filter(
        (failedAt) => now - failedAt < SEAT_CODE_FAILURE_WINDOW_MS,
      );
      if (failures.length >= MAX_SEAT_CODE_FAILURES)
        throw new RoomError(
          "RATE_LIMITED",
          "Too many wrong seat codes were tried in this room. Try again in ten minutes.",
        );
      const hash = hashSeatCode(code, seatCode);
      const player = room.players.find(
        (candidate) =>
          candidate.seatCode !== undefined &&
          candidate.seatCode.expiresAt > now &&
          hashesMatch(candidate.seatCode.hash, hash),
      );
      if (player === undefined || seatTokenHashes(player).length >= MAX_SEAT_DEVICES) {
        room.seatCodeFailures = [...failures, now];
        this.storage.saveRoom(room);
        // One answer for wrong, used and expired codes, so a guess learns nothing.
        throw new RoomError(
          "SEAT_CODE_INVALID",
          "That seat code does not work. Codes last ten minutes and open one device. Make a new one on the device that has your seat.",
        );
      }
      const token = participantToken ?? randomBytes(32).toString("base64url");
      delete player.seatCode;
      player.deviceTokenHashes = [...(player.deviceTokenHashes ?? []), hashParticipantToken(token)];
      this.storage.saveRoom(room);
      return { room: this.publicRoom(room), selfPlayerId: player.id, participantToken: token };
    });
  }

  /** How many devices hold this seat. */
  seatDevices(code: string, playerId: string): number {
    const player = this.#requireRoom(code).players.find((candidate) => candidate.id === playerId);
    if (player === undefined)
      throw new RoomError("UNAUTHORIZED", "That participant does not own a seat.");
    return seatTokenHashes(player).length;
  }

  async signOutOtherDevices(code: string, token: string): Promise<RoomAccess> {
    return this.#withLock(code, () => {
      const room = this.#requireRoom(code);
      const player = this.#authenticate(room, token);
      player.tokenHash = hashParticipantToken(token);
      delete player.deviceTokenHashes;
      delete player.seatCode;
      this.storage.saveRoom(room);
      return { room: this.publicRoom(room), selfPlayerId: player.id };
    });
  }

  resumeRoom(code: string, token: string): RoomAccess {
    const room = this.#requireRoom(code);
    const player = this.#authenticate(room, token);
    // A service that stopped mid-turn left it pending. A page that only asks
    // for the room's status would otherwise call it locked for good.
    if (room.match !== undefined) this.#finishPendingTurn(room, room.match);
    return { room: this.publicRoom(room), selfPlayerId: player.id };
  }

  participantRoomStatus(code: string, playerId: string): ParticipantRoomStatus | undefined {
    const room = this.#requireRoom(code);
    if (!room.players.some((player) => player.id === playerId)) {
      throw new RoomError("UNAUTHORIZED", "That participant does not own a seat.");
    }
    if (room.match === undefined) return undefined;
    const status = participantStatus(room.match, playerId);
    return {
      status,
      turnNumber:
        status === "turn-ready"
          ? (room.match.acknowledgedThrough[playerId] ?? 0) + 1
          : room.match.state.turnNumber,
      waitingForPlayers: Math.max(
        0,
        activePlayerIds(room.match).length - room.match.lockedPlayerIds.length,
      ),
      ...(isSpectating(room.match, playerId) ? { spectating: true as const } : {}),
      ...(status === "finished" && room.rematch !== undefined
        ? { rematchRoom: room.rematch.code }
        : {}),
    };
  }

  async updatePlayer(
    code: string,
    token: string,
    name: string,
    color: PlayerColor,
  ): Promise<RoomAccess> {
    return this.#withLock(code, () => {
      const room = this.#requireSetupRoom(code);
      const player = this.#authenticate(room, token);
      this.#assertUniqueIdentity(room, name, color, player.id);
      player.name = name;
      player.color = color;
      player.ready = false;
      this.storage.saveRoom(room);
      return { room: this.publicRoom(room), selfPlayerId: player.id };
    });
  }

  async updateConfig(code: string, token: string, config: RoomConfig): Promise<RoomAccess> {
    return this.#withLock(code, () => {
      const room = this.#requireSetupRoom(code);
      const player = this.#authenticate(room, token);
      this.#assertHost(room, player);
      room.config = config;
      for (const participant of room.players) participant.ready = false;
      this.storage.saveRoom(room);
      return { room: this.publicRoom(room), selfPlayerId: player.id };
    });
  }

  async setHomeSlot(code: string, token: string, homeSlot: HomeSlot): Promise<RoomAccess> {
    return this.#withLock(code, () => {
      const room = this.#requireSetupRoom(code);
      const player = this.#authenticate(room, token);
      // Requesting a held corner swaps seats with its occupant, so selection
      // never deadlocks in a full room where every corner is taken.
      const previous = player.homeSlot;
      const occupant = room.players.find(
        (other) => other.id !== player.id && other.homeSlot === homeSlot,
      );
      player.homeSlot = homeSlot;
      if (occupant !== undefined) {
        // Legacy records may lack a corner; assigned after the requester's
        // move so the vacated target is never handed straight back.
        occupant.homeSlot = previous ?? lowestFreeHomeSlot(room.players, occupant.id);
        occupant.ready = false;
      }
      // Changing a corner is a setup identity change: re-confirm readiness.
      player.ready = false;
      this.storage.saveRoom(room);
      return { room: this.publicRoom(room), selfPlayerId: player.id };
    });
  }

  async setReady(code: string, token: string, ready: boolean): Promise<RoomAccess> {
    return this.#withLock(code, () => {
      const room = this.#requireSetupRoom(code);
      const player = this.#authenticate(room, token);
      player.ready = ready;
      this.storage.saveRoom(room);
      return { room: this.publicRoom(room), selfPlayerId: player.id };
    });
  }

  async startMatch(code: string, token: string): Promise<RoomAccess> {
    return this.#withLock(code, async () => {
      const room = this.#requireSetupRoom(code);
      const player = this.#authenticate(room, token);
      this.#assertHost(room, player);
      if (room.players.length < 2 || room.players.some((participant) => !participant.ready)) {
        throw new RoomError(
          "NOT_READY",
          "A match needs at least two teams, and every seated team has to be ready.",
        );
      }
      room.players.forEach((participant, index) => {
        participant.side = (index + 1) as 1 | 2 | 3 | 4;
        // Keep each player's chosen corner; never derive it from the compacted
        // teams[] index. Legacy records without a corner fall back defensively.
        if (participant.homeSlot === undefined) {
          participant.homeSlot = lowestFreeHomeSlot(room.players, participant.id);
        }
      });
      assertUniqueV1Seating(room.players);
      room.matchId = randomId(10, ID_ALPHABET);
      room.matchState = await this.#createMatchState(room);
      room.match = createAuthoritativeMatch(
        room.matchState,
        room.players.map((participant) => participant.id),
      );
      room.phase = "active";
      this.storage.saveRoom(room);
      return { room: this.publicRoom(room), selfPlayerId: player.id };
    });
  }

  getMatchState(code: string, token: string): MatchState {
    const room = this.#requireRoom(code);
    this.#authenticate(room, token);
    if (room.matchState === undefined)
      throw new RoomError("ROOM_STARTED", "The match has not started.");
    return room.matchState;
  }

  getMatchSnapshot(code: string, token: string, requestId: string): MatchSnapshotMessage {
    const room = this.#requireRoom(code);
    return this.getMatchSnapshotForPlayer(code, this.#authenticate(room, token).id, requestId);
  }

  getMatchSnapshotForPlayer(
    code: string,
    playerId: string,
    requestId: string,
  ): MatchSnapshotMessage {
    const room = this.#requireRoom(code);
    if (!room.players.some((player) => player.id === playerId)) {
      throw new RoomError("UNAUTHORIZED", "That participant does not own a seat.");
    }
    const match = this.#requireMatch(room);
    this.#finishPendingTurn(room, match);
    return this.#matchSnapshot(room, match, playerId, requestId);
  }

  /** Any resolved turn as this player may see it, for devices that never received it. */
  getTurnMovie(
    code: string,
    token: string,
    matchId: string,
    turnNumber: number,
    requestId: string,
  ): TurnMovieMessage {
    const { player, match } = this.#requireSeatInMatch(code, token, matchId);
    const turn = match.turns.find((candidate) => candidate.turnNumber === turnNumber);
    if (turn === undefined) throw new RoomError("STALE_TURN", "That turn has not been played.");
    return {
      version: 1,
      requestId,
      kind: "TurnMovie",
      matchId,
      turn: participantTurn(match, turn, player.id),
    };
  }

  async submitOrders(
    code: string,
    token: string,
    matchId: string,
    orders: TurnOrders,
    requestId: string,
  ): Promise<MatchSnapshotMessage> {
    return this.#changeMatch(code, token, matchId, requestId, (match, playerId) =>
      submitParticipantOrders(match, playerId, orders),
    );
  }

  async lockOrders(
    code: string,
    token: string,
    matchId: string,
    orders: TurnOrders,
    requestId: string,
  ): Promise<MatchSnapshotMessage> {
    return this.#changeMatch(code, token, matchId, requestId, (match, playerId) =>
      lockParticipantOrders(match, playerId, orders, ...freshResolutionSecrets()),
    );
  }

  async acknowledgeTurnResult(
    code: string,
    token: string,
    matchId: string,
    turnNumber: number,
    requestId: string,
  ): Promise<MatchSnapshotMessage> {
    return this.#changeMatch(code, token, matchId, requestId, (match, playerId) =>
      acknowledgeTurn(match, playerId, turnNumber),
    );
  }

  async resignMatch(
    code: string,
    token: string,
    matchId: string,
    requestId: string,
  ): Promise<MatchSnapshotMessage> {
    // Resigning may have been the last thing a turn awaited.
    return this.#changeMatch(code, token, matchId, requestId, (match, playerId) =>
      resignParticipant(match, playerId, ...freshResolutionSecrets()),
    );
  }

  async proposePlayOn(
    code: string,
    token: string,
    matchId: string,
    proposal: { readonly turnNumber: number; readonly absentPlayerIds: readonly string[] },
    requestId: string,
  ): Promise<MatchSnapshotMessage> {
    return this.#changeMatch(code, token, matchId, requestId, (match, playerId) =>
      proposePlayOn(
        match,
        playerId,
        { ...proposal, voteId: randomId(10, ID_ALPHABET) },
        ...freshResolutionSecrets(),
      ),
    );
  }

  async agreePlayOn(
    code: string,
    token: string,
    matchId: string,
    voteId: string,
    requestId: string,
  ): Promise<MatchSnapshotMessage> {
    return this.#changeMatch(code, token, matchId, requestId, (match, playerId) =>
      agreeToPlayOn(match, playerId, voteId, ...freshResolutionSecrets()),
    );
  }

  async closePlayOn(
    code: string,
    token: string,
    matchId: string,
    voteId: string,
    requestId: string,
  ): Promise<MatchSnapshotMessage> {
    return this.#changeMatch(code, token, matchId, requestId, (match, playerId) =>
      closePlayOnVote(match, playerId, voteId),
    );
  }

  async updatePlaybackPosition(
    code: string,
    token: string,
    matchId: string,
    turnNumber: number,
    tick: number,
    requestId: string,
  ): Promise<MatchSnapshotMessage> {
    return this.#changeMatch(code, token, matchId, requestId, (match, playerId) =>
      setPlaybackPosition(match, playerId, turnNumber, tick),
    );
  }

  markConnected(playerId: string): void {
    this.#connected.set(playerId, (this.#connected.get(playerId) ?? 0) + 1);
  }

  markDisconnected(playerId: string): void {
    const next = (this.#connected.get(playerId) ?? 1) - 1;
    if (next <= 0) this.#connected.delete(playerId);
    else this.#connected.set(playerId, next);
  }

  publicRoom(roomOrCode: RoomRecord | string): PublicRoom {
    const room = typeof roomOrCode === "string" ? this.#requireRoom(roomOrCode) : roomOrCode;
    return {
      code: room.code,
      phase: room.phase,
      hostPlayerId: room.hostPlayerId,
      config: room.config,
      players: room.players.map((player): PublicPlayer => ({
        id: player.id,
        name: player.name,
        color: player.color,
        ready:
          room.phase === "active"
            ? (room.match?.lockedPlayerIds.includes(player.id) ?? false)
            : player.ready,
        connected: this.#connected.has(player.id),
        isHost: player.id === room.hostPlayerId,
        ...(player.side === undefined ? {} : { side: player.side }),
        ...(player.homeSlot === undefined ? {} : { homeSlot: player.homeSlot }),
      })),
      ...(room.matchId === undefined ? {} : { matchId: room.matchId }),
      ...(room.rematchId === undefined ? {} : { rematch: true as const }),
    };
  }

  #openRoom(
    code: string,
    name: string,
    color: PlayerColor,
    config: RoomConfig,
    participantToken?: string,
    rematchId?: string,
  ): RoomAccess {
    const room: RoomRecord = {
      code,
      hostPlayerId: "",
      phase: "setup",
      config,
      players: [],
      ...(rematchId === undefined ? {} : { rematchId }),
    };
    return this.#addPlayer(room, name, color, participantToken);
  }

  /** Seat a new player and save. The first player of a room hosts it. */
  #addPlayer(
    room: RoomRecord,
    name: string,
    color: PlayerColor,
    participantToken?: string,
  ): RoomAccess {
    if (room.phase !== "setup")
      throw new RoomError("ROOM_STARTED", "New teams can join only before the start.");
    if (room.players.length >= 4)
      throw new RoomError("ROOM_FULL", "All four seats in this room are taken.");
    this.#assertUniqueIdentity(room, name, color);
    const token = participantToken ?? randomBytes(32).toString("base64url");
    const player: PlayerRecord = {
      id: randomId(10, ID_ALPHABET),
      tokenHash: hashParticipantToken(token),
      name,
      color,
      ready: false,
      homeSlot: lowestFreeHomeSlot(room.players),
    };
    if (room.players.length === 0) room.hostPlayerId = player.id;
    room.players.push(player);
    this.storage.saveRoom(room);
    return { room: this.publicRoom(room), selfPlayerId: player.id, participantToken: token };
  }

  #vacateSeat(room: RoomRecord, playerId: string): void {
    const index = room.players.findIndex((candidate) => candidate.id === playerId);
    if (index < 0) throw new RoomError("UNAUTHORIZED", "That seat is already free.");
    room.players.splice(index, 1);
  }

  #requireSeatInMatch(code: string, token: string, matchId: string) {
    const room = this.#requireRoom(code);
    const player = this.#authenticate(room, token);
    return { room, player, match: this.#requireMatch(room, matchId) };
  }

  /** Apply one player's change, save it, finish the turn if that completed it, and answer. */
  async #changeMatch(
    code: string,
    token: string,
    matchId: string,
    requestId: string,
    change: (match: AuthoritativeMatchRecord, playerId: string) => void,
  ): Promise<MatchSnapshotMessage> {
    return this.#withLock(code, () => {
      const { room, player, match } = this.#requireSeatInMatch(code, token, matchId);
      change(match, player.id);
      // Persist the seed, nonce, and immutable combined orders before the pure
      // resolver runs. A restart can deterministically finish this phase.
      this.storage.saveRoom(room);
      this.#finishPendingTurn(room, match);
      return this.#matchSnapshot(room, match, player.id, requestId);
    });
  }

  #finishPendingTurn(room: RoomRecord, match: AuthoritativeMatchRecord): void {
    if (!resolvePendingTurn(match)) return;
    room.matchState = match.state;
    this.storage.saveRoom(room);
  }

  #matchSnapshot(
    room: RoomRecord,
    match: AuthoritativeMatchRecord,
    playerId: string,
    requestId: string,
  ): MatchSnapshotMessage {
    return participantMatchSnapshot({
      requestId,
      roomCode: room.code,
      matchId: room.matchId!,
      playerId,
      match,
      arenaTheme: room.config.arenaTheme,
      rematch: room.rematch === undefined ? undefined : { ...room.rematch, config: room.config },
    });
  }

  #requireRoom(code: string): RoomRecord {
    const room = this.storage.loadRoom(code);
    if (room === undefined) throw new RoomError("ROOM_NOT_FOUND", "Room not found.");
    return room;
  }

  #requireSetupRoom(code: string): RoomRecord {
    const room = this.#requireRoom(code);
    if (room.phase !== "setup")
      throw new RoomError("ROOM_STARTED", "The room can no longer be changed.");
    return room;
  }

  #requireMatch(room: RoomRecord, matchId?: string): AuthoritativeMatchRecord {
    if (room.match === undefined && room.matchState !== undefined && room.matchId !== undefined) {
      room.match = createAuthoritativeMatch(
        room.matchState,
        room.players.map((player) => player.id),
      );
      this.storage.saveRoom(room);
    }
    if (
      room.match === undefined ||
      room.matchId === undefined ||
      (matchId !== undefined && room.matchId !== matchId)
    ) {
      throw new RoomError("MATCH_NOT_FOUND", "Match not found for this room.");
    }
    return room.match;
  }

  #authenticate(room: RoomRecord, token: string): PlayerRecord {
    const hash = hashParticipantToken(token);
    const player = room.players.find((candidate) =>
      seatTokenHashes(candidate).some((held) => hashesMatch(held, hash)),
    );
    if (player === undefined)
      throw new RoomError("UNAUTHORIZED", "That rejoin token does not own a seat.");
    return player;
  }

  #assertHost(room: RoomRecord, player: PlayerRecord): void {
    if (player.id !== room.hostPlayerId)
      throw new RoomError("HOST_ONLY", "Only the host can do that.");
  }

  #assertUniqueIdentity(
    room: RoomRecord,
    name: string,
    color: PlayerColor,
    exceptId?: string,
  ): void {
    const others = room.players.filter((player) => player.id !== exceptId);
    const namesake = others.find(
      (player) => player.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    const colorTaken = others.some((player) => player.color === color);
    const free = PLAYER_COLORS.filter((choice) => others.every((player) => player.color !== choice))
      .join(", ")
      .replace(/, (?=\w+$)/, " or ");
    if (namesake !== undefined) {
      const called = `Another team is already called ${namesake.name}`;
      throw new RoomError(
        "DUPLICATE_NAME",
        colorTaken && namesake.color === color
          ? `${called} and plays in ${color}. Pick another name, and ${free}.`
          : `${called}. Pick another name.`,
      );
    }
    if (colorTaken) {
      throw new RoomError("DUPLICATE_COLOR", `Another team plays in ${color}. Pick ${free}.`);
    }
  }

  async #createMatchState(room: RoomRecord): Promise<MatchState> {
    const arena = await loadArena(room.config.arenaName);
    const roster = formationRoster(room.config.formation, room.config.gameLength);
    return createSurvivalMatchState({
      arena,
      formation: room.config.formation,
      length: room.config.gameLength,
      turnLengthSeconds: room.config.turnLengthSeconds,
      rulesRevision: rulesRevisionFor(roomRulesChoice(room.config)),
      teams: room.players.map((player) => ({
        id: player.id,
        name: player.name,
        color: player.color,
        side: player.side!,
        homeSlot: player.homeSlot!,
        roster,
      })),
    });
  }

  async #withLock<T>(code: string, action: () => T | Promise<T>): Promise<T> {
    const previous = this.#locks.get(code) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = previous.catch(() => undefined).then(() => gate);
    this.#locks.set(code, chain);
    await previous.catch(() => undefined);
    try {
      return await action();
    } finally {
      release();
      if (this.#locks.get(code) === chain) this.#locks.delete(code);
    }
  }
}
