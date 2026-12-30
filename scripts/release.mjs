/**
 * Releases RoboArena to Cloudflare: the room Worker, then the site.
 *
 *   npm run release        both, in order
 *   npm run deploy:rooms   room Worker only
 *   npm run deploy         site only
 *
 * Add `-- --dry-run` to run the checks and print the plan without building or
 * uploading, or `-- --yes` to skip the typed confirmation.
 *
 * Everything that can fail (the checks, the site build, the room bundle) runs
 * before the first upload, so a broken build never leaves the two halves at
 * different versions.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { inspectCheckout, publicSize, releaseBlockers } from "./lib/release.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

// NEXT_PUBLIC_ROOM_WS_URL is baked into the client bundle at build time; without
// it the build falls back to ws://localhost:3001 and nobody can create or join a
// room. An exported value still wins.
const PRODUCTION_ROOM_WS_URL = "wss://roboarena-rooms.manheim.workers.dev";
const roomUrl = process.env.NEXT_PUBLIC_ROOM_WS_URL || PRODUCTION_ROOM_WS_URL;

const [target = "all", ...flags] = process.argv.slice(2);
const dryRun = flags.includes("--dry-run");
const confirmed = flags.includes("--yes");
if (!["all", "rooms", "site"].includes(target)) {
  console.error(`Unknown target "${target}". Use all, rooms or site.`);
  process.exit(2);
}
const rooms = target !== "site";
const site = target !== "rooms";

const workerName = (config) =>
  /"name":\s*"([^"]+)"/.exec(readFileSync(new URL(`../${config}`, import.meta.url), "utf8"))?.[1];

const checkout = inspectCheckout(root);
const blockers = releaseBlockers(checkout);
if (blockers.length > 0) {
  console.error(`Not releasing.\n\n${blockers.join("\n\n")}`);
  process.exit(1);
}

const [ahead = "?", behind = "?"] = checkout.againstOrigin.split(/\s+/);
const steps = [
  site && ["Build the site", ["opennextjs-cloudflare", "build"]],
  rooms && [
    "Check the room Worker bundles",
    ["wrangler", "deploy", "-c", "worker/wrangler.jsonc", "--dry-run"],
  ],
  rooms && ["DEPLOY the room Worker", ["wrangler", "deploy", "-c", "worker/wrangler.jsonc"]],
  site && ["DEPLOY the site", ["opennextjs-cloudflare", "deploy"]],
].filter(Boolean);

console.log(`
RoboArena release
  Commit    ${checkout.commit}
  Branch    ${checkout.branch} (${ahead} ahead of origin/main, ${behind} behind)`);
if (rooms) {
  console.log(`  Rooms     Worker "${workerName("worker/wrangler.jsonc")}"
            Open rooms keep their state; connected players are reconnected.`);
}
if (site) {
  const megabytes = (publicSize(root, checkout.publicFiles) / 1024 / 1024).toFixed(1);
  console.log(`  Site      Worker "${workerName("wrangler.jsonc")}"
            ${checkout.publicFiles.length} files in public/ (${megabytes} MB)
            Talks to ${roomUrl}`);
}
console.log(`\n${steps.map(([label], index) => `  ${index + 1}. ${label}`).join("\n")}\n`);

if (dryRun) {
  console.log("Dry run: nothing was built or uploaded.");
  process.exit(0);
}

if (!confirmed) {
  if (!process.stdin.isTTY) {
    console.error("Not releasing: there is no terminal to confirm on. Pass --yes to proceed.");
    process.exit(1);
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('Type "deploy" to continue: ');
  prompt.close();
  if (answer.trim() !== "deploy") {
    console.log("Nothing was deployed.");
    process.exit(1);
  }
}

const env = { ...process.env, NEXT_PUBLIC_ROOM_WS_URL: roomUrl };
for (const [label, command] of steps) {
  console.log(`\n── ${label}`);
  const result = spawnSync("npx", command, {
    cwd: root,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    console.error(`\nStopped at "${label}". Later steps did not run.`);
    process.exit(result.status ?? 1);
  }
}

if (rooms) {
  console.log(`\nCheck the room service: ${roomUrl.replace(/^ws/, "http")}/health`);
}
