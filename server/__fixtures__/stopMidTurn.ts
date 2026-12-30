/**
 * Run as its own process by restart.test.ts. It plays a three-player room on the
 * given database file and kills itself while turn two is being resolved, as a
 * crash or a reboot would: nothing is rolled back, closed or flushed by us.
 *
 *   node --import tsx server/__fixtures__/stopMidTurn.ts <database> <moment>
 */

import { writeFileSync, writeSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { ClientMessage, MatchSnapshotMessage } from "../../src/lib/net/protocol";
import { RoomService } from "../rooms";
import { RoomStorage } from "../storage";
import { createTestConnections, type ClientRequest } from "./connections";
import { turnOrders } from "./orders";
import { startRoom } from "./rooms";

/**
 * `before-result`: the orders and seed are saved, none of the result is.
 * `between-writes`: the turn's row is written, the room row does not count it yet.
 * `before-reply`: the turn is saved, the player who finished it was not told.
 */
export type StopMoment = "before-result" | "between-writes" | "before-reply";

/** What a returning browser would still have: its seat, and the request it was sending. */
export interface Handover {
  readonly code: string;
  readonly matchId: string;
  readonly tokens: readonly string[];
  readonly inFlight: ClientMessage;
}

const [databasePath, moment] = process.argv.slice(2) as [string, StopMoment];

/** From here on, die at the chosen write. Each statement is prepared just before it runs. */
const arm = () => {
  const prepare = DatabaseSync.prototype.prepare;
  let turnRowWritten = false;
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
    const turnRow = sql.includes("INTO match_turns");
    if (
      (moment === "before-result" && turnRow) ||
      (moment === "between-writes" && turnRowWritten && sql.includes("INTO rooms")) ||
      (moment === "before-reply" && sql.includes("INTO request_results"))
    ) {
      writeSync(1, "stopping");
      process.kill(process.pid, "SIGKILL");
    }
    turnRowWritten ||= turnRow;
    return prepare.call(this, sql);
  };
};

const storage = new RoomStorage(databasePath);
const service = new RoomService(storage);
const connections = createTestConnections(service, storage);
const { code, players, matchId } = await startRoom(service, 3);
const sockets = players.map(() => connections.connect());

const request = async (seat: number, message: ClientRequest, requestId: string) => {
  const answer = await connections.request(sockets[seat]!, message, requestId);
  if (answer.kind === "ProtocolError") throw new Error(`${answer.code}: ${answer.message}`);
  return answer;
};

const lock = async (seat: number, turn: number) => {
  const token = players[seat]!.token;
  const view = await request(seat, { kind: "GetMatchState", code, token }, `view-${turn}-${seat}`);
  return {
    kind: "LockOrders",
    code,
    token,
    matchId,
    orders: turnOrders(view as MatchSnapshotMessage),
  } as const;
};

for (const seat of [0, 1, 2]) await request(seat, await lock(seat, 1), `lock-1-${seat}`);
for (const [seat, { token }] of players.entries())
  await request(
    seat,
    { kind: "TurnResultAcknowledged", code, token, matchId, turnNumber: 1 },
    `seen-1-${seat}`,
  );
for (const seat of [0, 1]) await request(seat, await lock(seat, 2), `lock-2-${seat}`);

const last = await lock(2, 2);
const handover: Handover = {
  code,
  matchId,
  tokens: players.map((player) => player.token),
  inFlight: { version: 1, requestId: "lock-2-2", ...last },
};
writeFileSync(`${databasePath}.handover.json`, JSON.stringify(handover));
arm();
await request(2, last, "lock-2-2");
writeSync(1, "survived");
