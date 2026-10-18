import { describe, expect, it } from "vitest";
import { arenaArtEnabled } from "./arenaArt";

describe("arenaArtEnabled", () => {
  it("is the default look for Floodlit Coliseum", () => {
    expect(arenaArtEnabled("coliseum", "")).toBe(true);
  });

  it("returns Coliseum to the old look with ?art=old", () => {
    expect(arenaArtEnabled("coliseum", "?art=old")).toBe(false);
  });

  it("leaves the other themes on the old look until they are rolled out", () => {
    expect(arenaArtEnabled("factory", "")).toBe(false);
    expect(arenaArtEnabled("neon", "")).toBe(false);
    expect(arenaArtEnabled("scrapyard", "")).toBe(false);
  });

  it("still previews the new look on any theme with ?art=next", () => {
    expect(arenaArtEnabled("factory", "?art=next")).toBe(true);
  });
});
