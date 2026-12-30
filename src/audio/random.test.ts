import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { between, createSoundRandom, vary } from "./random";

const folder = fileURLToPath(new URL(".", import.meta.url));

describe("the sound's own dice", () => {
  it("never touches the engine's random source, which decides hits", () => {
    const sources = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter(
      (name) => /\.tsx?$/.test(name) && !name.includes(".test."),
    );
    expect(sources.length).toBeGreaterThan(10);
    for (const name of sources)
      expect(readFileSync(join(folder, name), "utf8"), name).not.toMatch(/engine\/rng|createRng/);
  });

  it("repeats for a seed and stays inside its limits", () => {
    const [first, second] = [createSoundRandom("a#1"), createSoundRandom("a#1")];
    for (let index = 0; index < 500; index += 1) {
      const value = first();
      expect(second()).toBe(value);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
      const shifted = vary(first, 100, 0.1);
      expect(shifted).toBeGreaterThanOrEqual(90);
      expect(shifted).toBeLessThanOrEqual(110);
      expect(between(first, 2, 3)).toBeGreaterThanOrEqual(2);
      second();
      second();
    }
  });
});
