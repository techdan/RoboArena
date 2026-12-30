import { describe, expect, it } from "vitest";
import type { CanonicalTurnRecord } from "../../server/matches";
import { projectSpectatorTurn, projectTurnResult } from "../../server/view";
import type { TileCoord } from "../engine/types";
import { watchedTurns } from "../lib/explain/__fixtures__/turns";
import { buildTurnStory, type TurnStory } from "../lib/explain/turnStory";
import { deserializeMatchState } from "../lib/net/protocol";
import { cuesForBeat } from "../renderer/movieCues";
import type { MovieCue } from "../renderer/movieFeed";
import type { EffectId } from "./catalog";
import { buildSoundCues, type SoundCue } from "./cues";

/** What must be on screen, on the same beat and tile, for each sound a movie can make. */
const SHOWN_BY: Partial<Record<EffectId, MovieCue["kind"]>> = {
  "rifle-shot": "shot",
  "burst-shot": "shot",
  "machine-gun-shot": "shot",
  "missile-launch": "shot",
  "missile-flight": "shot",
  "grenade-launch": "shot",
  "missile-impact": "impact",
  "grenade-impact": "impact",
  "miss-ground": "impact",
  "miss-wall": "impact",
  "armour-hit-light": "damage",
  "armour-hit-heavy": "damage",
  "zap-hit": "damage",
  "robot-destroyed": "destroyed",
  "step-strider": "move",
  "step-hound": "move",
  "step-crab": "move",
  "step-titan": "move",
  "posture-down": "posture",
  "posture-up": "posture",
  "servo-turn": "turn",
  "deploy-fall": "deploy",
  "deploy-landing": "land",
  zap: "zap",
  "bomb-arm": "bomb-placed",
  "bomb-blast": "explosion",
  "self-destruct": "explosion",
};

interface Watched {
  readonly label: string;
  readonly out: boolean;
  readonly story: TurnStory;
  readonly cues: readonly SoundCue[];
}

/** Every turn of a match as each player's own page receives it, in or out of the match. */
const everyScreen = async (players: 2 | 3 | 4, seed: string): Promise<readonly Watched[]> => {
  const truths = new Set((await watchedTurns(players, seed, 12)).map((turn) => turn.truth));
  return [...truths].flatMap((truth) => {
    const playing = truth.initialState.teams
      .filter((team) => team.robots.some((robot) => robot.hp > 0))
      .map((team) => team.id);
    const turn: CanonicalTurnRecord = {
      ...truth,
      participantOrders: Object.fromEntries(playing.map((id) => [id, truth.orders])),
    };
    return truth.initialState.teams.map(({ id }): Watched => {
      const out = !playing.includes(id);
      const sent = out ? projectSpectatorTurn(turn, id) : projectTurnResult(turn, id);
      const story = buildTurnStory(deserializeMatchState(sent.initialState), sent.events, id);
      const cues = [...buildSoundCues(story.timeline, story.initialState.arena).values()].flat();
      return { label: `${players}p ${seed} turn ${turn.turnNumber} as ${id}`, out, story, cues };
    });
  });
};

const sameTile = (a: TileCoord, b: TileCoord): boolean => a.x === b.x && a.y === b.y;

describe("whole matches, on every player's own screen", () => {
  it("makes no sound without something shown on the same beat and tile", async () => {
    const screens = [
      ...(await everyScreen(2, "sound-a")),
      ...(await everyScreen(3, "sound-b")),
      ...(await everyScreen(4, "sound-c")),
      ...(await everyScreen(4, "sound-d")),
    ];
    const unexplained: string[] = [];
    for (const { label, story, cues } of screens) {
      const { timeline } = story;
      const shown = new Map(
        timeline.ticks.map((tick, index) => [
          tick,
          cuesForBeat(timeline, index).map(({ cue }) => cue),
        ]),
      );
      for (const cue of cues) {
        const kind = SHOWN_BY[cue.effect];
        const seen = (shown.get(cue.tick) ?? []).some(
          (other) => other.kind === kind && sameTile(other.at, cue.at),
        );
        if (!seen) unexplained.push(`${label}: ${cue.effect} at tick ${cue.tick}`);
      }
    }
    expect(unexplained).toEqual([]);

    // Enough was heard for that to mean something, by players who were out as well.
    const heard = (list: readonly Watched[]) => list.flatMap((screen) => screen.cues).length;
    expect(heard(screens.filter((screen) => !screen.out))).toBeGreaterThan(2000);
    expect(heard(screens.filter((screen) => screen.out))).toBeGreaterThan(100);
  });
});
