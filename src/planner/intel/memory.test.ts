import { describe, expect, it } from "vitest";
import { projectMatchState, projectTurnResult } from "../../../server/view";
import { FORMATION_SETUPS } from "../../engine/formations";
import { ORIGINAL_RULES } from "../../engine/ruleset";
import type { MatchState } from "../../engine/types";
import { loadArena } from "../../lib/arenas";
import { runAutoplayMatch } from "../../sim/autoplay";
import { enemyCards } from "./enemyCards";
import { knownEnemies, ticksSinceSeen } from "./knowledge";
import {
  EMPTY_SIGHTINGS,
  loadSightings,
  rememberSnapshot,
  rememberTurn,
  saveSightings,
  sightingsKey,
} from "./memory";

const PLAYER = "p1";
/** The squad the server gives every team in a Standard battle. */
const robots = [...FORMATION_SETUPS.standard.rosters.battle];
const arena = await loadArena("rubble-three");

/** One bot match as the first player got to see it: snapshots and movies. */
const watch = (seed: string) => {
  const played = runAutoplayMatch(
    {
      seed,
      arena: "rubble-three",
      maxTurns: 8,
      teams: [
        { id: "p1", color: "red", robots },
        { id: "p2", color: "blue", robots },
      ],
    },
    arena,
  );
  const states = [played.initialState, ...played.turns.map((turn) => turn.stateAfter)];
  return {
    states,
    views: states.map((state) => projectMatchState(state, PLAYER)),
    movies: played.turns.map((turn, index) =>
      projectTurnResult(
        {
          turnNumber: turn.turnNumber,
          seed: turn.seed,
          resolutionNonce: "",
          orders: turn.orders,
          participantOrders: {},
          initialState: states[index]!,
          events: turn.events,
          eventDigest: "",
          nextStateDigest: "",
        },
        PLAYER,
      ),
    ),
  };
};
const matches = ["memory-1", "memory-2", "memory-3", "memory-4"].map(watch);
const { views } = matches[0]!;

const robotOf = (state: MatchState, robotId: string) =>
  state.teams.flatMap((team) => team.robots).find((robot) => robot.id === robotId)!;

describe("remembering where enemies were last seen", () => {
  it("agrees with the server about every living enemy, and dates each sighting", () => {
    let dated = 0;
    let wrecks = 0;
    let diedUnseen = 0;
    for (const { states, views, movies } of matches) {
      let memory = rememberSnapshot(EMPTY_SIGHTINGS, views[0]!, PLAYER);
      movies.forEach((movie, index) => {
        const view = views[index + 1]!;
        memory = rememberSnapshot(rememberTurn(memory, movie, PLAYER), view, PLAYER);
        const alive = (id: string) => robotOf(states[index + 1]!, id).hp > 0;
        const markers = new Map(
          (view.lastKnownMarkers.get(PLAYER) ?? []).map((marker) => [marker.enemyId, marker.at]),
        );
        const sightings = Object.values(memory.sightings);
        expect(
          sightings.filter(({ enemyId }) => alive(enemyId)).map(({ enemyId, at }) => [enemyId, at]),
        ).toEqual(expect.arrayContaining([...markers].filter(([enemyId]) => alive(enemyId))));

        for (const sighting of sightings) {
          // A robot that died out of sight is still "last seen": the player cannot know.
          if (!alive(sighting.enemyId)) diedUnseen += 1;
          else expect(markers.get(sighting.enemyId)).toEqual(sighting.at);
          expect(sighting.turn).toBeLessThanOrEqual(movie.turnNumber);
          expect(sighting.tick).not.toBeNull();
          expect(sighting.hp).toBeGreaterThan(0);
        }
        const remembered = knownEnemies(view, PLAYER, memory).filter(
          (enemy) => enemy.certainty === "remembered",
        );
        expect(remembered.map(({ id }) => id).sort()).toEqual(
          sightings.map(({ enemyId }) => enemyId).sort(),
        );
        for (const enemy of remembered) {
          // The class the movie showed is the one the public roster gives.
          const slot = Number(enemy.id.split("-r")[1]);
          expect(enemy.kind!.robotClass).toBe(robots[slot - 1]);
          dated += 1;
        }
        // The server's old marker outlives a robot this player watched being destroyed.
        for (const id of memory.destroyed) {
          expect(alive(id)).toBe(false);
          expect(remembered.map((enemy) => enemy.id)).not.toContain(id);
          if (markers.has(id)) wrecks += 1;
        }
      });
    }
    // The match has to contain all three, or the comparison proves little.
    expect(dated).toBeGreaterThan(5);
    expect(wrecks).toBeGreaterThan(0);
    expect(diedUnseen).toBeGreaterThan(0);
  });

  const withMarker = (turnNumber: number) =>
    ({
      ...views[0]!,
      turnNumber,
      lastKnownMarkers: new Map([[PLAYER, [{ enemyId: "p2-r3", at: { x: 4, y: 4 } }]]]),
    }) as const;

  it("dates a marker to last turn when the movie was not seen on this device", () => {
    const before = rememberSnapshot(
      EMPTY_SIGHTINGS,
      { ...views[0]!, turnNumber: 4, lastKnownMarkers: new Map() },
      PLAYER,
    );
    const after = rememberSnapshot(before, withMarker(5), PLAYER);
    expect(after.sightings["p2-r3"]).toMatchObject({ turn: 4, tick: null });
    const [enemy] = knownEnemies(withMarker(5), PLAYER, after);
    // Somewhere in turn 4, so at most the whole of it.
    expect(ticksSinceSeen(enemy!, withMarker(5), 900)).toBe(900);
    // Still there two turns on: the date does not move forward.
    const later = rememberSnapshot(after, withMarker(6), PLAYER);
    expect(later.sightings["p2-r3"]).toMatchObject({ turn: 4 });
  });

  it("admits it does not know when this device joins late", () => {
    const memory = rememberSnapshot(EMPTY_SIGHTINGS, withMarker(5), PLAYER);
    expect(memory.sightings["p2-r3"]).toMatchObject({ turn: null });
    const enemies = knownEnemies(withMarker(5), PLAYER, memory);
    const [card] = enemyCards(enemies, withMarker(5), 900, ORIGINAL_RULES);
    expect(card).toMatchObject({
      certainty: "remembered",
      lastSeen: "Last seen in an earlier turn",
      health: null,
      facing: null,
      tilesSince: null,
    });
  });

  it("survives storage, and a damaged store", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    const key = sightingsKey("match", PLAYER);
    const memory = rememberSnapshot(EMPTY_SIGHTINGS, withMarker(2), PLAYER);
    expect(memory.sightings["p2-r3"]).toMatchObject({ turn: 1 });
    saveSightings(storage, key, memory);
    expect(loadSightings(storage, key)).toEqual(memory);
    for (const damaged of ["{", "null", "[]", '{"version":2}', '{"version":1}'])
      expect(loadSightings({ getItem: () => damaged }, key)).toEqual(EMPTY_SIGHTINGS);
    expect(
      loadSightings(
        { getItem: () => '{"version":1,"snapshotTurn":2,"sightings":{"p2-r1":{"at":null}}}' },
        key,
      ).sightings,
    ).toEqual({});
  });
});
