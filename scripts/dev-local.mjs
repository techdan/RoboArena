/** Run both local services with one lifecycle; never take over occupied ports. */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const uiPort = port("UI_PORT", 3000);
const roomPort = port("ROOM_PORT", 3001);
const children = new Set();
let stopping = false;

function port(name, fallback) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} must be an integer between 1 and 65535.`);
  }
  return value;
}

function checkPort(value) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", () =>
      reject(
        new Error(
          `Port ${value} is unavailable. Stop the existing service or set UI_PORT and ROOM_PORT.`,
        ),
      ),
    );
    probe.listen(value, () => probe.close(resolve));
  });
}

async function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  await Promise.all(
    [...children].map(
      (child) =>
        new Promise((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve();
          child.once("exit", resolve);
          if (process.platform === "win32") {
            // Include Next/tsx watcher descendants, but only trees started here.
            const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
              windowsHide: true,
              stdio: "ignore",
            });
            killer.once("error", () => {
              child.kill();
              resolve();
            });
            killer.once("exit", resolve);
          } else {
            child.kill("SIGTERM");
            const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
            timeout.unref();
            child.once("exit", () => clearTimeout(timeout));
          }
        }),
    ),
  );
}

function start(name, args, env) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: "inherit", windowsHide: true });
  children.add(child);
  child.once("error", (error) => {
    children.delete(child);
    console.error(`${name} failed: ${error.message}`);
    void stop(1);
  });
  child.once("exit", (code) => {
    children.delete(child);
    if (!stopping) {
      console.error(`${name} exited; stopping both services.`);
      void stop(code || 1);
    }
  });
}

try {
  if (uiPort === roomPort) throw new Error("UI_PORT and ROOM_PORT must differ.");
  await checkPort(uiPort);
  await checkPort(roomPort);
  process.on("SIGINT", () => void stop(0));
  process.on("SIGTERM", () => void stop(0));
  console.log(
    `Starting UI at http://localhost:${uiPort} and rooms at ws://localhost:${roomPort}. Ctrl+C stops both.`,
  );
  start("Room service", ["node_modules/tsx/dist/cli.mjs", "watch", "server/index.ts"], {
    ...process.env,
    PORT: String(roomPort),
  });
  start("UI", ["node_modules/next/dist/bin/next", "dev", "--port", String(uiPort)], {
    ...process.env,
    NEXT_PUBLIC_ROOM_WS_URL: `ws://localhost:${roomPort}`,
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
