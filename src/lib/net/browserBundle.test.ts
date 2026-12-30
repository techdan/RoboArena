import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Next.js cannot resolve the engine's runtime `./x.js` imports to `x.ts`, while
 * Vitest can. A page that reaches one builds for nobody but passes every other
 * test, so follow each page's runtime imports the way the bundler does.
 */
const ROOT = resolve(__dirname, "../../..");
const PAGES = ["HomeSetup", "RoomSetup", "MatchGate"].map((name) =>
  resolve(ROOT, `src/components/setup/${name}.tsx`),
);

/** Relative imports left after type-only ones are dropped. */
const runtimeImports = (file: string): readonly string[] => {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
      isolatedModules: true,
    },
  });
  return ts
    .preProcessFile(outputText, true, true)
    .importedFiles.map((entry) => entry.fileName)
    .filter((name) => name.startsWith("."));
};

const locate = (from: string, name: string): string | undefined =>
  ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
    .map((suffix) => resolve(dirname(from), `${name}${suffix}`))
    .find((path) => /\.tsx?$/.test(path) && existsSync(path));

describe("pages in the browser bundle", () => {
  it("never reach a runtime import the site cannot resolve", () => {
    const arrivedFrom = new Map<string, string | undefined>(PAGES.map((page) => [page, undefined]));
    const queue = [...PAGES];
    const unresolvable: string[] = [];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      for (const name of runtimeImports(file)) {
        if (name.endsWith(".js")) {
          const trail = [name];
          for (let at: string | undefined = file; at !== undefined; at = arrivedFrom.get(at))
            trail.unshift(relative(ROOT, at).replaceAll("\\", "/"));
          unresolvable.push(trail.join(" -> "));
          continue;
        }
        const next = locate(file, name);
        if (next === undefined || arrivedFrom.has(next)) continue;
        arrivedFrom.set(next, file);
        queue.push(next);
      }
    }
    expect(unresolvable).toEqual([]);
    expect(arrivedFrom.size).toBeGreaterThan(40);
  }, 30_000);
});
