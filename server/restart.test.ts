/**
 * The room service is killed while it is resolving a turn and starts again on
 * the same database: the turn is played once, from the seed that was saved, and
 * every player can go on.
 */

import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { resolveTurn } from "../src/engine/resolver";
import type {
  ClientMessage,
  MatchSnapshotMessage,
  RoomSnapshotMessage,
  ServerMessage,
} from "../src/lib/net/protocol";
import type { ClientRequest } from "./__fixtures__/connections";
import { turnOrders } from "./__fixtures__/orders";
import type { Handover, StopMoment } from "./__fixtures__/stopMidTurn";
import { createRoomServer, type RoomServer } from "./index";
import { RoomStorage } from "./storage";

const child = fileURLToPath(new URL("./__fixtures__/stopMidTurn.ts", import.meta.url));

/** Starting a second Node process is slow on a loaded machine. */
const TIMEOUT_MS = 90_000;

const databases: string[] = [];
let server: RoomServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const path of databases.splice(0))
    for (const suffix of ["", "-wal", "-shm", ".handover.json"])
      rmSync(path + suffix, { force: true });
});

/** Play a room in its own process until that process kills itself at `moment`. */
const stopMidTurn = async (moment: StopMoment) => {
  const path = resolve(`test-results/restart-${moment}-${crypto.randomUUID()}.sqlite`);
  databases.push(path);
  const [stdout, stderr] = await new Promise<[string, string]>((done) => {
    // The exit is expected to be a kill, so its error says nothing.
    execFile(
      process.execPath,
      ["--import", "tsx", child, path, moment],
      { timeout: TIMEOUT_MS },
      (_, out, errors) => done([out, errors]),
    );
  });
  expect(stdout, stderr).toBe("stopping");
  const handover = JSON.parse(readFileSync(`${path}.handover.json`, "utf8")) as Handover;
  return { path, ...handover };
};

/** The stored room and the turn rows on disk, read as a fresh process would. */
const onDisk = (path: string, code: string) => {
  const storage = new RoomStorage(path);
  const match = storage.loadRoom(code)!.match!;
  storage.close();
  const database = new DatabaseSync(path);
  const rows = database.prepare("SELECT turn_number FROM match_turns ORDER BY turn_number").all();
  database.close();
  return { match, turnRows: rows.map((row) => Number(row["turn_number"])) };
};

/** A page that lost its connection opens a new one. */
const open = async (port: number) => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((done, failed) => socket.once("open", done).once("error", failed));
  let requests = 0;
  const send = (message: ClientMessage) =>
    new Promise<ServerMessage>((done) => {
      const listen = (data: WebSocket.RawData) => {
        const answer = JSON.parse(data.toString()) as ServerMessage;
        if (answer.requestId !== message.requestId) return;
        socket.off("message", listen);
        done(answer);
      };
      socket.on("message", listen);
      socket.send(JSON.stringify(message));
    });
  const ask = async <Reply extends ServerMessage>(message: ClientRequest) => {
    const requestId = `after-restart-${(requests += 1)}-${crypto.randomUUID()}`;
    const answer = await send({ version: 1, requestId, ...message } as ClientMessage);
    if (answer.kind === "ProtocolError") throw new Error(`${answer.code}: ${answer.message}`);
    return answer as Reply;
  };
  return { send, ask };
};

describe("a turn interrupted by a restart", { timeout: TIMEOUT_MS }, () => {
  it.each<StopMoment>(["before-result", "between-writes", "before-reply"])(
    "plays once and lets everyone go on when the service stops %s",
    async (moment) => {
      const { path, code, matchId, tokens, inFlight } = await stopMidTurn(moment);

      // What the stopped process left: the whole turn, or none of its result.
      const left = onDisk(path, code);
      const saved = moment === "before-reply";
      expect(left.turnRows).toEqual(saved ? [1, 2] : [1]);
      expect(left.match.phase).toBe(saved ? "planning" : "resolving");
      const played = saved ? left.match.turns[1]! : left.match.pendingResolution!;
      // For a pending turn, work out from the saved seed what it has to come to.
      const due = saved
        ? undefined
        : resolveTurn({ state: left.match.state, orders: played.orders, seed: played.seed });
      if (due !== undefined && due.outcome !== "resolved") throw new Error(due.outcome);
      const expected = due ?? { events: left.match.turns[1]!.events, nextState: left.match.state };

      server = createRoomServer(path);
      const { port } = await server.listen(0, "127.0.0.1");
      const [first, second, third] = [await open(port), await open(port), await open(port)];
      const seat = (index: number) => ({ code, token: tokens[index]! });

      // The home page only asks how the room stands.
      const resumed = await first.ask<RoomSnapshotMessage>({ kind: "ResumeRoom", ...seat(0) });
      expect(resumed.matchStatus).toMatchObject({ status: "turn-ready", turnNumber: 2 });

      // A match page asks for the match, and the one that was sending sends again:
      // it is answered, not played a second time.
      for (const [index, page] of [second, third].entries()) {
        const view = await page.ask<MatchSnapshotMessage>({
          kind: "GetMatchState",
          ...seat(index + 1),
        });
        expect(view.status).toBe("turn-ready");
        expect(view.unseenTurns.map((turn) => turn.turnNumber)).toEqual([2]);
      }
      expect(await third.send(inFlight)).toMatchObject({
        kind: "MatchSnapshot",
        match: { turnNumber: 3 },
      });

      const after = onDisk(path, code);
      expect(after.turnRows).toEqual([1, 2]);
      expect(after.match.turns).toHaveLength(2);
      expect(after.match.turns[1]!.seed).toBe(played.seed);
      expect(after.match.turns[1]!.events).toEqual(expected.events);
      expect(after.match.state).toEqual(expected.nextState);

      const pages = [first, second, third];
      for (const [index, page] of pages.entries())
        await page.ask({
          kind: "TurnResultAcknowledged",
          ...seat(index),
          matchId,
          turnNumber: 2,
        });
      for (const [index, page] of pages.entries()) {
        const view = await page.ask<MatchSnapshotMessage>({
          kind: "GetMatchState",
          ...seat(index),
        });
        await page.ask({ kind: "LockOrders", ...seat(index), matchId, orders: turnOrders(view) });
      }
      const next = onDisk(path, code);
      expect(next.turnRows).toEqual([1, 2, 3]);
      expect(next.match.state.turnNumber).toBe(4);
    },
  );
});
