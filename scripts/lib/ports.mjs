/** Port probing for the local launcher. */
import { createServer } from "node:net";

/**
 * Loopback and wildcard, for both address families. Windows lets a bind succeed
 * while another process holds the same port on a different one of these (a
 * default `::` bind misses a server on 127.0.0.1), so each is tried in turn.
 */
const HOSTS = ["127.0.0.1", "0.0.0.0", "::1", "::"];

/** A machine without IPv6 cannot be running a server on it. */
const MISSING_ADDRESS = new Set(["EADDRNOTAVAIL", "EAFNOSUPPORT"]);

function probe(host, port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (error) => {
      if (MISSING_ADDRESS.has(error.code)) resolve();
      else reject(error);
    });
    server.listen({ host, port }, () => server.close(resolve));
  });
}

/** Resolves when `port` is free and rejects when something already holds it. */
export async function checkPort(port) {
  // One at a time: the probes would otherwise collide with each other.
  for (const host of HOSTS) {
    try {
      await probe(host, port);
    } catch (error) {
      throw new Error(
        `Port ${port} is unavailable (${error.code} on ${host}). ` +
          "Stop the existing service or set UI_PORT and ROOM_PORT.",
        { cause: error },
      );
    }
  }
}
