import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { checkPort } from "./ports.mjs";

const listen = (host, port = 0) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ host, port }, () => resolve(server));
  });

const close = (server) => new Promise((resolve) => server.close(resolve));

// Windows lets a second socket bind `::` while another holds 127.0.0.1, so
// each address family and wildcard has to be probed on its own.
for (const host of ["127.0.0.1", "0.0.0.0", "::1", "::"]) {
  test(`reports a port already served on ${host}`, async () => {
    const server = await listen(host);
    try {
      await assert.rejects(checkPort(server.address().port), /unavailable/);
    } finally {
      await close(server);
    }
  });
}

test("accepts a free port and leaves it free", async () => {
  const server = await listen("127.0.0.1");
  const { port } = server.address();
  await close(server);
  await checkPort(port);
  await close(await listen("127.0.0.1", port));
});
