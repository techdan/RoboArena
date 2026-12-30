import assert from "node:assert/strict";
import { test } from "node:test";
import { internalLinks, isServed, sourceLinks } from "./routes.mjs";

const ROUTES = ["/", "/movie/demo", "/room/[code]", "/match/[id]/edit"];

test("collects each page of this site once, without query or fragment", () => {
  const html = `
    <link href="/_next/static/chunks/a.css" rel="stylesheet">
    <a class="wordmark" href="/">Home</a>
    <a href="/movie/demo?t=4">Replay</a>
    <a href="/movie/demo#top">Replay again</a>
    <a href="#after">Skip</a>
    <a href="https://example.com/">Elsewhere</a>
    <a href="//example.com/">Elsewhere too</a>`;
  assert.deepEqual(internalLinks(html), ["/", "/movie/demo"]);
});

test("reads the links a component is written with, also ones built at run time", () => {
  const source = `
    router.push(\`/room/\${response.room.code}\`);
    <Link
      href={\`/room/\${room.code}\`}
    >
    <Link href="/movie/demo?t=4">
    <a href="#after">
    <a href="https://example.com/">`;
  assert.deepEqual(sourceLinks(source), ["/movie/demo", "/room/*"]);
});

test("serves fixed and dynamic routes, and nothing else", () => {
  for (const path of ["/", "/movie/demo", "/room/ABC234", "/match/7/edit"]) {
    assert.equal(isServed(path, ROUTES), true, path);
  }
  for (const path of ["/movie/showcase", "/room/", "/room/ABC234/extra", "/preview"]) {
    assert.equal(isServed(path, ROUTES), false, path);
  }
});
