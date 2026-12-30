/**
 * Reads the route manifest of a finished `next build` and fails if a developer
 * page is in it, a page that players reach is missing, or the home page links
 * to something the build does not serve. Run after the build.
 */
import { readFileSync } from "node:fs";
import { internalLinks, isServed, sourceLinks } from "./lib/routes.mjs";

/** Named `page.dev.tsx`, so only `next dev` sees them (see next.config.ts). */
const DEVELOPMENT_ONLY = ["/graphics-demo", "/planner-concept", "/movie/[id]"];

const PLAYER = [
  "/",
  "/boot-camp",
  "/movie/demo",
  "/preview",
  "/room/[code]",
  "/match/[id]/edit",
  "/match/[id]/movie",
  "/match/[id]/results",
];

const manifest = new URL("../.next/app-path-routes-manifest.json", import.meta.url);
const built = new Set(Object.values(JSON.parse(readFileSync(manifest, "utf8"))));

// The home page's links, read twice: from the page as the build rendered it,
// which includes child components, and from HomeSetup.tsx itself, which also
// has the links that only appear once the page runs (recent rooms).
const home = new URL("../.next/server/app/index.html", import.meta.url);
const component = new URL("../src/components/setup/HomeSetup.tsx", import.meta.url);
const links = [
  ...new Set([
    ...internalLinks(readFileSync(home, "utf8")),
    ...sourceLinks(readFileSync(component, "utf8")),
  ]),
].sort();

const problems = [
  ...links
    .filter((path) => !isServed(path, [...built]))
    .map((path) => `The home page links to ${path}, which the production build does not serve`),
  ...(links.length === 0 ? ["Found no links on the built home page, so none were checked"] : []),
  ...DEVELOPMENT_ONLY.filter((route) => built.has(route)).map(
    (route) => `${route} is a developer page and is in the production build`,
  ),
  ...PLAYER.filter((route) => !built.has(route)).map(
    (route) => `${route} is a player page and is missing from the production build`,
  ),
];

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(
  `Production routes are as expected: ${PLAYER.length} player pages, no developer pages, and every home page link resolves (${links.join(", ")}).`,
);
