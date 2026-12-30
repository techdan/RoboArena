/** Which links a rendered page offers, and whether the build serves them. */

/** Paths on this site that a page's anchors point to, without query or fragment. */
export function internalLinks(html) {
  const paths = new Set();
  for (const [, href] of html.matchAll(/<a\s[^>]*?href="([^"]*)"/g)) {
    if (!href.startsWith("/") || href.startsWith("//")) continue;
    paths.add(href.split(/[?#]/)[0]);
  }
  return [...paths].sort();
}

/**
 * Paths on this site that a component's source links to: `href="/x"`, an `href`
 * built from a template, and `router.push(...)`. An interpolated part becomes
 * `*`, which only a dynamic route segment serves.
 */
export function sourceLinks(source) {
  const paths = new Set();
  const link = /(?:href=\{?|router\.(?:push|replace)\()\s*(["'`])(\/(?!\/).*?)\1/g;
  for (const [, , target] of source.matchAll(link)) {
    paths.add(target.replace(/\$\{[^}]*\}/g, "*").split(/[?#]/)[0]);
  }
  return [...paths].sort();
}

/**
 * Whether one of Next's routes (`/room/[code]`) serves the path. Catch-all
 * segments are not handled: the app has none.
 */
export function isServed(path, routes) {
  const parts = path.split("/");
  return routes.some((route) => {
    const pattern = route.split("/");
    return (
      pattern.length === parts.length &&
      pattern.every((segment, index) =>
        segment.startsWith("[") ? parts[index] !== "" : segment === parts[index],
      )
    );
  });
}
