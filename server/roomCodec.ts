/**
 * How one room becomes database rows, and back.
 *
 * Format 1 kept the whole match in `rooms.data_json`, so the row grew with
 * every turn and each turn repeated the arena. Format 2 keeps one `match_turns`
 * row per resolved turn and one copy of the arena. Format 1 rows still load; a
 * room converts the next time it is saved.
 */

import type { Arena, MatchState } from "../src/engine/types.js";
import type { AuthoritativeMatchRecord, CanonicalTurnRecord } from "./matches.js";
import type { RoomRecord } from "./rooms.js";

/** `null` stands for "the same arena as the match's initial state". */
type StoredState = Omit<MatchState, "arena"> & { readonly arena: Arena | null };
type StoredTurn = Omit<CanonicalTurnRecord, "initialState"> & {
  readonly initialState: StoredState;
};
type StoredMatch = Omit<AuthoritativeMatchRecord, "turns" | "state"> & {
  readonly state: StoredState;
  /** Turns committed with this row. Later `match_turns` rows are leftovers of an interrupted save. */
  readonly turnCount: number;
};
interface StoredRoom extends Omit<RoomRecord, "match" | "matchState"> {
  readonly storageFormat: 2;
  readonly match: StoredMatch;
}

export const encodeStored = (value: unknown): string =>
  JSON.stringify(value, (_key, nested: unknown) =>
    nested instanceof Map ? { __roboArenaMap: [...nested.entries()] } : nested,
  );

export const decodeStored = <T>(value: string): T =>
  JSON.parse(value, (_key, nested: unknown) => {
    if (
      typeof nested === "object" &&
      nested !== null &&
      "__roboArenaMap" in nested &&
      Array.isArray((nested as { __roboArenaMap: unknown }).__roboArenaMap)
    ) {
      return new Map((nested as { __roboArenaMap: readonly [unknown, unknown][] }).__roboArenaMap);
    }
    return nested;
  }) as T;

const withoutArena = (state: MatchState, shared: Arena): StoredState => ({
  ...state,
  arena:
    state.arena === shared || JSON.stringify(state.arena) === JSON.stringify(shared)
      ? null
      : state.arena,
});

const withArena = (state: StoredState, shared: Arena): MatchState => ({
  ...state,
  arena: state.arena ?? shared,
});

/** The `rooms.data_json` value. Turns are encoded separately with `encodeTurn`. */
export const encodeRoom = (room: RoomRecord): string => {
  const { match, matchState, ...rest } = room;
  if (match === undefined) {
    return encodeStored(matchState === undefined ? rest : { ...rest, matchState });
  }
  const { turns, state, ...matchRest } = match;
  const stored: StoredRoom = {
    ...rest,
    storageFormat: 2,
    match: {
      ...matchRest,
      state: withoutArena(state, match.initialState.arena),
      turnCount: turns.length,
    },
  };
  return encodeStored(stored);
};

export const encodeTurn = (turn: CanonicalTurnRecord, shared: Arena): string => {
  const stored: StoredTurn = { ...turn, initialState: withoutArena(turn.initialState, shared) };
  return encodeStored(stored);
};

export const decodeTurn = (json: string, shared: Arena): CanonicalTurnRecord => {
  const stored = decodeStored<StoredTurn>(json);
  return { ...stored, initialState: withArena(stored.initialState, shared) };
};

/**
 * `loadTurns` returns the first `count` turn rows, oldest first. A missing row
 * is an error: carrying on would silently shorten the match's history.
 */
export const decodeRoom = (
  json: string,
  loadTurns: (count: number, shared: Arena) => readonly CanonicalTurnRecord[],
): RoomRecord => {
  const value = decodeStored<RoomRecord | StoredRoom>(json);
  if (!("storageFormat" in value)) return value;
  const { match: stored, ...room } = value;
  delete (room as { storageFormat?: unknown }).storageFormat;
  const { turnCount, state, ...matchRest } = stored;
  const shared = stored.initialState.arena;
  const turns = loadTurns(turnCount, shared);
  if (turns.length !== turnCount) {
    throw new Error(`Room ${room.code} has ${turns.length} of ${turnCount} stored turns.`);
  }
  const matchState = withArena(state, shared);
  return { ...room, matchState, match: { ...matchRest, state: matchState, turns: [...turns] } };
};

/**
 * Turn rows never change once written, so each process decodes a room's
 * history once instead of on every message. Bounded, because the local server
 * can hold many rooms.
 */
export class TurnCache {
  static readonly MAX_ROOMS = 16;
  readonly #rooms = new Map<string, readonly CanonicalTurnRecord[]>();

  read(
    code: string,
    count: number,
    load: () => readonly CanonicalTurnRecord[],
  ): readonly CanonicalTurnRecord[] {
    const cached = this.#rooms.get(code);
    if (cached !== undefined && cached.length === count) {
      this.remember(code, cached);
      return cached;
    }
    const turns = load();
    this.remember(code, turns);
    return turns;
  }

  remember(code: string, turns: readonly CanonicalTurnRecord[]): void {
    this.#rooms.delete(code);
    this.#rooms.set(code, turns);
    const oldest = this.#rooms.keys().next();
    if (this.#rooms.size > TurnCache.MAX_ROOMS && !oldest.done) this.#rooms.delete(oldest.value);
  }

  forget(code: string): void {
    this.#rooms.delete(code);
  }
}
