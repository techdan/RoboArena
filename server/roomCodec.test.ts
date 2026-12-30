/** One row per turn, and a safe upgrade from rooms stored as a single JSON row. */

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { verifyReplay } from "../src/engine/replay";
import type { MatchSnapshotMessage } from "../src/lib/net/protocol";
import { seatPlayers, startRoom, type SeatedPlayer } from "./__fixtures__/rooms";
import { canonicalReplay, emptyOrders } from "./matches";
import { RoomService, type RoomRecord } from "./rooms";
import { SqlRoomStorage, type SqlExecutor } from "./sqlStorage";
import { nodeSqlExecutor } from "./storage";
import { encodeStored } from "./store";

const playTurn = async (
  service: RoomService,
  room: { code: string; matchId: string; players: readonly SeatedPlayer[] },
  turnNumber: number,
): Promise<MatchSnapshotMessage[]> => {
  const { code, matchId, players } = room;
  for (const { token } of players)
    await service.lockOrders(code, token, matchId, emptyOrders(turnNumber), `lock-${turnNumber}`);
  return Promise.all(
    players.map(({ token }) =>
      service.acknowledgeTurnResult(code, token, matchId, turnNumber, `ack-${turnNumber}`),
    ),
  );
};

/** Exactly what the service wrote before turns had their own rows. */
const writeLegacyRow = (database: DatabaseSync, room: RoomRecord) => {
  database.exec("DELETE FROM match_turns");
  database
    .prepare("UPDATE rooms SET data_json = ? WHERE code = ?")
    .run(encodeStored(room), room.code);
};

const roomRow = (database: DatabaseSync): Record<string, unknown> =>
  JSON.parse(
    (database.prepare("SELECT data_json FROM rooms").get() as { data_json: string }).data_json,
  ) as Record<string, unknown>;

const turnRows = (database: DatabaseSync): number[] =>
  (
    database.prepare("SELECT turn_number FROM match_turns ORDER BY turn_number").all() as {
      turn_number: number;
    }[]
  ).map((row) => row.turn_number);

describe("room storage format", () => {
  it("keeps each turn in its own row and reads the same match back", async () => {
    const database = new DatabaseSync(":memory:");
    const storage = new SqlRoomStorage(nodeSqlExecutor(database));
    const room = await startRoom(new RoomService(storage), 2);
    await playTurn(new RoomService(storage), room, 1);
    const roomBytes = JSON.stringify(roomRow(database)).length;
    await playTurn(new RoomService(storage), room, 2);
    expect(turnRows(database)).toEqual([1, 2]);
    // The room row no longer grows with the number of turns played.
    expect(JSON.stringify(roomRow(database)).length - roomBytes).toBeLessThan(200);

    const live = storage.loadRoom(room.code)!;
    const reread = new SqlRoomStorage(nodeSqlExecutor(database)).loadRoom(room.code)!;
    expect(reread).toEqual(live);
    expect(reread.match!.turns[0]!.initialState.arena).toEqual(reread.match!.initialState.arena);
    expect(verifyReplay(canonicalReplay(reread.match!))).toEqual({ ok: true });
  });

  it("upgrades a room saved in the old format without changing the match", async () => {
    const database = new DatabaseSync(":memory:");
    const storage = new SqlRoomStorage(nodeSqlExecutor(database));
    const room = await startRoom(new RoomService(storage), 3);
    await playTurn(new RoomService(storage), room, 1);
    await playTurn(new RoomService(storage), room, 2);
    const before = storage.loadRoom(room.code)!;
    writeLegacyRow(database, before);
    expect(turnRows(database)).toEqual([]);

    const upgraded = new SqlRoomStorage(nodeSqlExecutor(database));
    const service = new RoomService(upgraded);
    // Reading alone changes nothing on disk.
    expect(upgraded.loadRoom(room.code)).toEqual(before);
    expect(roomRow(database)).not.toHaveProperty("storageFormat");
    for (const player of room.players)
      expect(service.resumeRoom(room.code, player.token).selfPlayerId).toBe(player.id);

    await playTurn(service, room, 3);
    expect(turnRows(database)).toEqual([1, 2, 3]);
    expect(roomRow(database)).toHaveProperty("storageFormat", 2);
    const after = new SqlRoomStorage(nodeSqlExecutor(database)).loadRoom(room.code)!;
    expect(after.match!.turns.slice(0, 2)).toEqual(before.match!.turns);
    expect(verifyReplay(canonicalReplay(after.match!))).toEqual({ ok: true });
  });

  it("loads rooms and lobbies saved before newer optional fields existed", async () => {
    const database = new DatabaseSync(":memory:");
    const storage = new SqlRoomStorage(nodeSqlExecutor(database));
    const host = new RoomService(storage).createRoom("Old Host", "red");
    const old = structuredClone(storage.loadRoom(host.room.code)!);
    delete (old.config as { arenaTheme?: unknown }).arenaTheme;
    writeLegacyRow(database, old);
    const service = new RoomService(new SqlRoomStorage(nodeSqlExecutor(database)));
    const joined = await service.joinRoom(host.room.code, "New Guest", "blue");
    expect(joined.room.players).toHaveLength(2);
  });

  it("keeps Classic for a lobby and a match saved before the rules could be chosen", async () => {
    const database = new DatabaseSync(":memory:");
    const storage = new SqlRoomStorage(nodeSqlExecutor(database));
    const { code, players } = await seatPlayers(new RoomService(storage), 2);
    const old = structuredClone(storage.loadRoom(code)!);
    delete (old.config as { rules?: unknown }).rules;
    writeLegacyRow(database, old);
    const reopened = () => new SqlRoomStorage(nodeSqlExecutor(database));
    const service = new RoomService(reopened());
    for (const { token } of players) await service.setReady(code, token, true);
    const matchId = (await service.startMatch(code, players[0]!.token)).room.matchId!;
    expect(reopened().loadRoom(code)!.match!.state.config.rulesRevision).toBe(5);

    // Whatever the room says later, the match goes on with the rules it started with.
    const started = structuredClone(reopened().loadRoom(code)!);
    writeLegacyRow(database, { ...started, config: { ...started.config, rules: "tuned" } });
    const room = { code, matchId, players };
    await playTurn(new RoomService(reopened()), room, 1);
    await playTurn(new RoomService(reopened()), room, 2);
    const { match } = reopened().loadRoom(code)!;
    expect(match!.turns).toHaveLength(2);
    expect(match!.state.config.rulesRevision).toBe(5);
    expect(verifyReplay(canonicalReplay(match!))).toEqual({ ok: true });
  });

  it("keeps the old room in charge when an upgrade is interrupted", async () => {
    const database = new DatabaseSync(":memory:");
    const real = nodeSqlExecutor(database);
    const storage = new SqlRoomStorage(real);
    const room = await startRoom(new RoomService(storage), 2);
    await playTurn(new RoomService(storage), room, 1);
    const before = storage.loadRoom(room.code)!;
    writeLegacyRow(database, before);

    // The turn rows are written, then the room row fails.
    const failing: SqlExecutor = {
      exec: (query, ...bindings) => {
        if (query.trimStart().startsWith("INSERT INTO rooms")) throw new Error("disk full");
        return real.exec(query, ...bindings);
      },
    };
    const interrupted = new RoomService(new SqlRoomStorage(failing));
    await expect(
      interrupted.lockOrders(
        room.code,
        room.players[0]!.token,
        room.matchId,
        emptyOrders(2),
        "lock",
      ),
    ).rejects.toThrow("disk full");
    expect(turnRows(database)).toEqual([1]);

    const recovered = new SqlRoomStorage(nodeSqlExecutor(database));
    expect(recovered.loadRoom(room.code)).toEqual(before);
    await playTurn(new RoomService(recovered), room, 2);
    expect(turnRows(database)).toEqual([1, 2]);
  });

  it("ignores a turn row that its room row never counted", async () => {
    const database = new DatabaseSync(":memory:");
    const room = await startRoom(new RoomService(new SqlRoomStorage(nodeSqlExecutor(database))), 2);
    database
      .prepare("INSERT INTO match_turns (room_code, turn_number, data_json) VALUES (?, 1, ?)")
      .run(room.code, JSON.stringify({ turnNumber: 1, leftover: true }));
    const storage = new SqlRoomStorage(nodeSqlExecutor(database));
    expect(storage.loadRoom(room.code)!.match!.turns).toEqual([]);
    await playTurn(new RoomService(storage), room, 1);
    const reread = new SqlRoomStorage(nodeSqlExecutor(database)).loadRoom(room.code)!;
    expect(reread.match!.turns[0]).not.toHaveProperty("leftover");
    expect(verifyReplay(canonicalReplay(reread.match!))).toEqual({ ok: true });
  });

  it("refuses to continue a match whose history has gone missing", async () => {
    const database = new DatabaseSync(":memory:");
    const storage = new SqlRoomStorage(nodeSqlExecutor(database));
    const room = await startRoom(new RoomService(storage), 2);
    await playTurn(new RoomService(storage), room, 1);
    database.exec("DELETE FROM match_turns");
    expect(() => new SqlRoomStorage(nodeSqlExecutor(database)).loadRoom(room.code)).toThrow(
      /0 of 1 stored turns/,
    );
  });
});
