/** Test-only sockets for the shared message handler, without a network. */

import {
  parseServerMessageJson,
  type ClientMessage,
  type ServerMessage,
} from "../../src/lib/net/protocol";
import { createRoomMessageHandler, type ConnectionState } from "../handler";
import type { RoomService } from "../rooms";
import type { RoomStore } from "../store";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type ClientRequest = DistributiveOmit<ClientMessage, "version" | "requestId">;

export class TestSocket {
  readonly received: ServerMessage[] = [];
  readonly raw: string[] = [];
  state: ConnectionState = { messageTimes: [] };

  /** Messages since the last call. */
  take(): ServerMessage[] {
    return this.received.splice(0);
  }
}

export const createTestConnections = (service: RoomService, storage: RoomStore) => {
  const sockets = new Set<TestSocket>();
  const handler = createRoomMessageHandler<TestSocket>(service, storage, {
    send: (socket, payload) => {
      socket.raw.push(payload);
      if (payload.startsWith("{")) socket.received.push(parseServerMessageJson(payload));
    },
    // Attachments are copied on Cloudflare, so hand out copies here as well.
    state: (socket) => structuredClone(socket.state),
    setState: (socket, state) => {
      socket.state = structuredClone(state);
    },
    sockets: () => sockets,
  });
  let requests = 0;
  return {
    connect: () => {
      const socket = new TestSocket();
      sockets.add(socket);
      return socket;
    },
    close: (socket: TestSocket) => {
      handler.handleClose(socket);
      sockets.delete(socket);
    },
    /** Cloudflare can report the end of a socket it still lists. */
    reportClosed: (socket: TestSocket) => handler.handleClose(socket),
    raw: (socket: TestSocket, text: string) => handler.handleMessage(socket, text),
    request: async (
      socket: TestSocket,
      message: ClientRequest,
      requestId = `request-${(requests += 1)}`,
    ): Promise<ServerMessage> => {
      const start = socket.received.length;
      await handler.handleMessage(socket, JSON.stringify({ version: 1, requestId, ...message }));
      const answer = socket.received
        .slice(start)
        .find((candidate) => candidate.requestId === requestId);
      if (answer === undefined) throw new Error(`No answer to ${message.kind}.`);
      return answer;
    },
  };
};
