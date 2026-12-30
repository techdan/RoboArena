import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { inspectCheckout, releaseBlockers } from "./release.mjs";

const scratch = [];
after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

const write = (root, path, text = "x") => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

/** A throwaway repository shaped like this one: tracked assets, ignored strays. */
function checkout(tracked = {}) {
  const root = mkdtempSync(join(tmpdir(), "roboarena-release-"));
  scratch.push(root);
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "--quiet", "--initial-branch=main");
  write(root, ".gitignore", "public/spike/\npublic/compare-*.png\n.env.local\n");
  write(root, "public/assets/robot.glb");
  write(root, ".env.example");
  for (const [path, text] of Object.entries(tracked)) write(root, path, text);
  git("add", ".");
  const author = ["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid"];
  git(...author, "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture");
  return root;
}

const blockersAfter = (change) => {
  const root = checkout();
  change(root);
  return releaseBlockers(inspectCheckout(root)).join("\n");
};

test("lets a clean checkout through", () => {
  assert.equal(
    blockersAfter(() => {}),
    "",
  );
});

test("refuses edited and untracked files", () => {
  assert.match(
    blockersAfter((root) => write(root, "public/assets/robot.glb", "edited")),
    /uncommitted[\s\S]*public\/assets\/robot\.glb/,
  );
  assert.match(
    blockersAfter((root) => write(root, "src/new file.ts")),
    /uncommitted[\s\S]*src\/new file\.ts/,
  );
});

test("overlooks next-env.d.ts, which `next dev` rewrites and the build restores", () => {
  const root = checkout({ "next-env.d.ts": 'import "./.next/types/routes.d.ts";' });
  write(root, "next-env.d.ts", 'import "./.next/dev/types/routes.d.ts";');
  assert.deepEqual(releaseBlockers(inspectCheckout(root)), []);
});

test("refuses git-ignored files under public/, which a build would upload", () => {
  const blockers = blockersAfter((root) => {
    write(root, "public/spike/terrain.png");
    write(root, "public/compare-walls.png");
  });
  assert.match(blockers, /git-ignored[\s\S]*public\/compare-walls\.png/);
  assert.match(blockers, /public\/spike\/terrain\.png/);
});

test("refuses local env files, which OpenNext compiles into the Worker", () => {
  assert.match(
    blockersAfter((root) => write(root, ".env.local", "SECRET=1")),
    /\.env\.local/,
  );
});
