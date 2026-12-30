/** What a release would upload from this checkout, and why it must not. */
import { execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** NUL-separated git output, so paths with spaces stay whole. */
const gitList = (root, ...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);

const gitText = (root, ...args) => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  } catch {
    return "";
  }
};

export function inspectCheckout(root) {
  return {
    commit: gitText(root, "log", "-1", "--format=%h %s"),
    branch: gitText(root, "rev-parse", "--abbrev-ref", "HEAD"),
    /** Commits on this branch and on origin/main that the other lacks. */
    againstOrigin: gitText(root, "rev-list", "--left-right", "--count", "HEAD...origin/main"),
    changed: gitList(root, "status", "--porcelain", "--untracked-files=all", "-z"),
    ignoredInPublic: gitList(
      root,
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "-z",
      "--",
      "public",
    ),
    envFiles: readdirSync(root).filter(
      (name) => /^\.env(\..+)?$/.test(name) && name !== ".env.example",
    ),
    publicFiles: gitList(root, "ls-files", "-z", "--", "public"),
  };
}

const listed = (paths) => {
  const shown = paths.slice(0, 20).map((path) => `    ${path}`);
  if (paths.length > shown.length) shown.push(`    …and ${paths.length - shown.length} more`);
  return shown.join("\n");
};

/**
 * Tracked, but generated: `next dev` points it at .next/dev and the build points
 * it back, so a local session alone must not block a release.
 */
const REWRITTEN_BY_NEXT = " M next-env.d.ts";

/** One message per reason to stop; none means the checkout is safe to release. */
export function releaseBlockers({ changed, ignoredInPublic, envFiles }) {
  const blockers = [];
  const uncommitted = changed.filter((entry) => entry !== REWRITTEN_BY_NEXT);
  if (uncommitted.length > 0) {
    blockers.push(
      `There are uncommitted changes. Commit or discard them first:\n${listed(uncommitted)}`,
    );
  }
  if (ignoredInPublic.length > 0) {
    blockers.push(
      "public/ holds git-ignored files that the build would upload. " +
        `Move them out of public/ first:\n${listed(ignoredInPublic)}`,
    );
  }
  if (envFiles.length > 0) {
    blockers.push(
      "Local env files would be compiled into the deployed Worker. " +
        `Move them aside first:\n${listed(envFiles)}`,
    );
  }
  return blockers;
}

export function publicSize(root, files) {
  return files.reduce((total, path) => total + statSync(join(root, path)).size, 0);
}
