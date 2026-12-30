/**
 * Frozen behaviour corpus for the default rules.
 *
 * Digests of autoplay turns recorded from the engine as it was before rulesets
 * became swappable (commit 53f28f7). Any change to the default rules, the order
 * of RNG draws, or the planner helpers the bots use shows up here. It covers
 * every rules revision, both formations, 2-4 Teams, and the Zap, Time Bomb and
 * Self Destruct commands that the autoplay bots never program themselves.
 *
 * Regenerate only for a deliberate rules change, never to make a refactor pass:
 *   UPDATE_RULES_CORPUS=1 npx vitest run src/sim/rulesCorpus.test.ts
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { CORPUS_CASES, playCorpusCase } from "./rulesCorpus";

const CORPUS_PATH = fileURLToPath(new URL("./__golden__/rules-corpus-v1.json", import.meta.url));

const updating = process.env.UPDATE_RULES_CORPUS === "1";
const recorded: Record<string, readonly string[]> = updating
  ? {}
  : (JSON.parse(readFileSync(CORPUS_PATH, "utf8")) as Record<string, readonly string[]>);

describe("default rules corpus", () => {
  const seenKinds = new Set<string>();

  for (const corpusCase of CORPUS_CASES) {
    it(`matches the recorded digests: ${corpusCase.name}`, { timeout: 30_000 }, async () => {
      const { replay, kinds } = await playCorpusCase(corpusCase);
      const digests = replay.turns.map((turn) => `${turn.eventDigest}:${turn.nextStateDigest}`);
      for (const kind of kinds) seenKinds.add(kind);
      if (updating) recorded[corpusCase.name] = digests;
      else expect(digests).toEqual(recorded[corpusCase.name]);
    });
  }

  it("exercises every weapon, fire mode and special command", () => {
    for (const kind of [
      ...["rifle", "burst-gun", "auto-rifle", "missile-launcher", "grenade-launcher"].flatMap(
        (weapon) => [`fired:${weapon}:aim`, `fired:${weapon}:scan`],
      ),
      "bomb-placed",
      "bomb-exploded",
      "zapped",
      "self-destructed",
      "destroyed",
    ]) {
      expect(seenKinds, kind).toContain(kind);
    }
  });

  afterAll(() => {
    if (updating) writeFileSync(CORPUS_PATH, `${JSON.stringify(recorded, null, 2)}\n`);
  });
});
