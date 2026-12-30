/**
 * Local room storage: the Durable Object adapter running on a `node:sqlite`
 * file, so both servers share one set of statements and one upgrade path.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RoomRecord } from "./rooms.js";
import { SqlRoomStorage, type SqlExecutor } from "./sqlStorage.js";

/** The `ctx.storage.sql.exec` shape: multi-statement scripts, bindings, `rowsWritten`. */
export const nodeSqlExecutor = (database: DatabaseSync): SqlExecutor => ({
  exec(query, ...bindings) {
    if (bindings.length === 0 && query.trim().replace(/;\s*$/, "").includes(";")) {
      database.exec(query);
      return { toArray: () => [], rowsWritten: 0 };
    }
    const statement = database.prepare(query);
    if (/^\s*SELECT/i.test(query)) {
      const rows = statement.all(...bindings) as Record<string, string | number | null>[];
      return { toArray: () => rows, rowsWritten: 0 };
    }
    const result = statement.run(...bindings);
    return { toArray: () => [], rowsWritten: Number(result.changes) };
  },
});

export class RoomStorage extends SqlRoomStorage {
  readonly #database: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const database = new DatabaseSync(path);
    database.exec(
      "PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;",
    );
    super(nodeSqlExecutor(database));
    this.#database = database;
  }

  override saveRoom(room: RoomRecord): void {
    this.#transaction(room.code, () => super.saveRoom(room));
  }

  override deleteRoom(code: string): void {
    this.#transaction(code, () => super.deleteRoom(code));
  }

  close(): void {
    this.#database.close();
  }

  #transaction(code: string, action: () => void): void {
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      action();
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      this.forgetTurns(code);
      throw error;
    }
  }
}
