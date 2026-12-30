import { readdirSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { makeMatch, makeOpenArena, makeRobot } from "../../../engine/__fixtures__/match";
import type { MatchState, RobotCommandSegment } from "../../../engine/types";
import { createIntelBoard } from "../../../planner/intel/board";
import { planIntel } from "../../../planner/intel/planIntel";
import { DEFAULT_INTEL_PREFERENCES } from "../../../planner/intel/preferences";
import { shotValueOnEnemies } from "../../../planner/intel/shotValue";
import type { PlannerOverlays3D } from "../../../renderer3d/PlannerOverlays3D";
import { BlastWarnings } from "./BlastWarnings";
import { intelBoardLayers, sightLayer } from "./boardLayers";
import { EnemyCards } from "./EnemyCards";
import { createInspectedTile } from "./inspectedTile";
import { IntelLegend } from "./IntelLegend";
import { IntelToggles } from "./IntelToggles";
import { RobotNotes } from "./RobotNotes";
import { shotSteps, ShotValuePanel } from "./ShotValuePanel";
import { TileInspector } from "./TileInspector";

const arena = makeOpenArena(24, 15);
const board = createIntelBoard(arena);
const thrower = makeRobot("team-1-r1", "team-1", "rifle", { x: 4, y: 7 }, { scanHeading: "E" });
const base = makeMatch({
  arena,
  teamOneRobots: [
    { ...thrower, ammo: { ...thrower.ammo, "grenade-launcher": 3 } },
    makeRobot("team-1-r2", "team-1", "rifle", { x: 6, y: 8 }, { scanHeading: "W" }),
  ],
  teamTwoRobots: [
    makeRobot("team-2-r1", "team-2", "rifle", { x: 12, y: 7 }, { scanHeading: "W", hp: 60 }),
  ],
});
const match: MatchState = {
  ...base,
  config: { ...base.config, formation: "standard", rulesRevision: 5 },
  lastKnownMarkers: new Map([["team-1", [{ enemyId: "team-2-r4", at: { x: 20, y: 13 } }]]]),
};
const shell: readonly RobotCommandSegment[] = [
  { kind: "aim-and-fire", target: { x: 7, y: 7 }, weapon: "grenade-launcher", repeat: false },
];
const intel = planIntel({
  board,
  match,
  playerId: "team-1",
  orders: { turnNumber: 1, timelines: [] },
  draft: { robotId: "team-1-r1", segments: shell },
});
const nameOf = (id: string) => intel.names.get(id) ?? id;
const nothing = () => undefined;
const [seenEnemy] = intel.enemies;
const value = shotValueOnEnemies({
  board,
  enemies: intel.enemies,
  aimAt: { x: 12, y: 7 },
  weapon: "rifle",
  shots: 6,
  shooter: { at: { x: 4, y: 7 }, heading: "E", accuracy: 0 },
})!;

const views = {
  toggles: (
    <IntelToggles preferences={{ ...DEFAULT_INTEL_PREFERENCES, danger: true }} onToggle={nothing} />
  ),
  danger: (
    <IntelLegend
      view="danger"
      posture="ducking"
      onPosture={nothing}
      anySeen
      anyRemembered
      anyBounded
    />
  ),
  coverage: <IntelLegend view="coverage" tick={300} scanning />,
  sight: <IntelLegend view="sight" tile={{ x: 5, y: 7 }} />,
  inspector: (
    <TileInspector
      report={intel.inspect({ x: 8, y: 7 }, "team-1-r1")!}
      robotName={nameOf("team-1-r1")}
      onClose={nothing}
    />
  ),
  shots: <ShotValuePanel value={value.value} targetName={value.enemy.label} />,
  blasts: <BlastWarnings hazards={intel.hazards} nameOf={nameOf} enemyName={nameOf} />,
  notes: <RobotNotes notes={intel.notes} />,
  enemies: <EnemyCards cards={intel.cards} onFocus={nothing} open onOpen={nothing} />,
} as const;
const markup = Object.fromEntries(
  Object.entries(views).map(([name, view]) => [name, renderToStaticMarkup(view)]),
) as Record<keyof typeof views, string>;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("tactical views", () => {
  it("states what the danger view takes for granted", () => {
    expect(text(markup.danger)).toContain("They may move and turn.");
    expect(text(markup.danger)).toContain("ducking");
    expect(text(markup.danger)).toContain("Last seen there: under 50%, 50% or more");
    expect(text(markup.danger)).toContain("As far as it could be by now");
  });

  it("says so when there is no known enemy to shade for", () => {
    const html = renderToStaticMarkup(
      <IntelLegend
        view="danger"
        posture="upright"
        onPosture={nothing}
        anySeen={false}
        anyRemembered={false}
        anyBounded={false}
      />,
    );
    expect(text(html)).toContain("Unseen ones may be anywhere.");
  });

  it("gives the inspected tile's cover, walking time and enemy odds", () => {
    const report = intel.inspect({ x: 8, y: 7 }, "team-1-r1")!;
    const shown = text(markup.inspector);
    expect(shown).toContain("Open ground");
    expect(shown).toContain("Cover crouching");
    const [fire] = report.fire;
    expect(fire!.now?.status).toBe("eligible");
    expect(shown).toContain(`${(fire!.now as { chancePercent: number }).chancePercent}%`);
    expect(shown).toContain(seenEnemy!.label);
    if (report.travel?.kind !== "reachable") throw new Error("the tile should be reachable");
    expect(shown).toContain(`needs ${(report.travel.ticks / 60).toFixed(2)}s`);
  });

  it("shows the exact worth of the shots beside the health they are up against", () => {
    if (value.value.status !== "eligible") throw new Error("the shot should be possible");
    expect(text(markup.shots)).toContain("with 6 shots");
    expect(text(markup.shots)).toContain("of its 60 health");
    expect(shotSteps(1)).toEqual([1]);
    expect(shotSteps(6)).toEqual([1, 2, 3, 4, 5, 6]);
    const many = shotSteps(90);
    expect(many).toHaveLength(12);
    expect([many[0], many.at(-1)]).toEqual([1, 90]);
  });

  it("names every robot in a blast, and only then", () => {
    const exposed = intel.hazards.flatMap((hazard) => hazard.exposures);
    expect(exposed.length).toBeGreaterThan(0);
    for (const { robotId } of exposed) expect(text(markup.blasts)).toContain(nameOf(robotId));
    const clear = intel.hazards.map((hazard) => ({ ...hazard, exposures: [] }));
    const quiet = <BlastWarnings hazards={clear} nameOf={nameOf} enemyName={nameOf} />;
    expect(renderToStaticMarkup(quiet)).toBe("");
    const beside = (
      <BlastWarnings hazards={clear} nameOf={nameOf} enemyName={nameOf} sayWhenClear />
    );
    expect(text(renderToStaticMarkup(beside))).toContain("None of your robots");
  });

  it("marks a remembered enemy's facts as old and leaves out what was never seen", () => {
    const cards = markup.enemies.split("<li>").slice(1);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toContain("60/");
    expect(cards[1]).toContain('data-certainty="remembered"');
    expect(cards[1]).not.toMatch(/\d+\/\d+/);
  });

  it("states facts and never tells the player what to do", () => {
    for (const html of Object.values(markup))
      expect(text(html)).not.toMatch(/\b(should|recommend|better|avoid|try|consider|must|safe)\b/i);
  });

  it("gives everything clickable a pointer and a name", () => {
    for (const html of Object.values(markup))
      for (const tag of html.match(/<(button|label|input)\b[^>]*>/g) ?? [])
        expect(tag).toContain("cursor-pointer");
    for (const button of markup.toggles.match(/<button\b.*?<\/button>/g) ?? [])
      expect(/aria-label="[^"]+"/.test(button) || text(button).trim() !== "").toBe(true);
  });

  it("keeps type at 12px or more and touch targets at 44px", () => {
    const css = readFileSync(new URL("../../../app/planner-intel.css", import.meta.url), "utf8");
    const sizes = [...css.matchAll(/font-size: ([\d.]+)rem/g)].map(
      (match) => Number(match[1]) * 16,
    );
    expect(sizes.length).toBeGreaterThan(5);
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(12);
    const touch = css.slice(css.indexOf("(pointer: coarse)"));
    for (const target of [".intel-toggle-row button", ".intel-postures button", ".enemy-card"])
      expect(touch).toContain(target);
    expect(touch).toContain("min-height: 44px");
  });
});

describe("board layers", () => {
  const recorder = () => {
    const calls: string[] = [];
    const overlays = new Proxy(
      {},
      {
        get:
          (_, name) =>
          (...given: unknown[]) =>
            calls.push(`${String(name)}:${given.length}`),
      },
    ) as PlannerOverlays3D;
    return { calls, overlays };
  };
  const layersFor = (changes: Partial<Parameters<typeof intelBoardLayers>[0]> = {}) =>
    intelBoardLayers({
      board,
      intel,
      revision: 1,
      preferences: DEFAULT_INTEL_PREFERENCES,
      dangerPosture: "upright",
      previewTick: 0,
      focusedEnemyId: null,
      hazards: [],
      ...changes,
    });
  const only = (view: "danger" | "coverage") => ({
    preferences: { ...DEFAULT_INTEL_PREFERENCES, [view]: true },
  });

  it("draws nothing on the board until a view is switched on", () => {
    expect(layersFor()).toEqual([]);
  });

  it("only ever adds marks", () => {
    for (const layers of [
      layersFor(only("danger")),
      layersFor(only("coverage")),
      [sightLayer(board, { x: 8, y: 7 })],
      layersFor({ hazards: intel.hazards }),
      layersFor({ focusedEnemyId: seenEnemy!.id }),
    ]) {
      const { calls, overlays } = recorder();
      for (const layer of layers) layer.draw(overlays);
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.join()).not.toMatch(/clear|setCursor/);
    }
  });

  it("redraws only when something it shows has changed", () => {
    const keys = (layers: ReturnType<typeof layersFor>) =>
      layers.map(({ id, revision }) => `${id}@${revision}`);
    const danger = keys(layersFor(only("danger")));
    expect(keys(layersFor({ ...only("danger"), previewTick: 90 }))).toEqual(danger);
    expect(keys(layersFor({ ...only("danger"), dangerPosture: "ducking" }))).not.toEqual(danger);
    // Nobody moves or turns while standing by, so scrubbing changes nothing.
    const coverage = keys(layersFor({ ...only("coverage"), previewTick: 600 }));
    expect(keys(layersFor({ ...only("coverage"), previewTick: 660 }))).toEqual(coverage);
    const sight = keys([sightLayer(board, { x: 8, y: 7 })]);
    expect(keys([sightLayer(board, { x: 8, y: 7 })])).toEqual(sight);
    expect(keys([sightLayer(board, { x: 1, y: 1 })])).not.toEqual(sight);
  });

  it("hides blast marks when warnings are off", () => {
    const off = { ...DEFAULT_INTEL_PREFERENCES, warnings: false };
    expect(layersFor({ hazards: intel.hazards, preferences: off })).toEqual([]);
  });
});

describe("inspected tile", () => {
  it("tells listeners once per change and lets go when the pointer leaves the board", () => {
    const inspected = createInspectedTile();
    const listener = vi.fn();
    const stop = inspected.subscribe(listener);
    inspected.point({ x: 2, y: 3 });
    inspected.point({ x: 2, y: 3 });
    expect(inspected.get()).toEqual({ x: 2, y: 3 });
    expect(listener).toHaveBeenCalledTimes(1);
    inspected.point(null);
    expect(inspected.get()).toBeNull();
    stop();
    inspected.point({ x: 4, y: 4 });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("puts a closed card away until a tile is pointed at again, the same one included", () => {
    const inspected = createInspectedTile();
    inspected.point({ x: 2, y: 3 });
    inspected.close();
    expect(inspected.getOpen()).toBeNull();
    // The sight view still shows this tile, and its key still names it.
    expect(inspected.get()).toEqual({ x: 2, y: 3 });
    inspected.point({ x: 2, y: 3 });
    expect(inspected.getOpen()).toEqual({ x: 2, y: 3 });
  });
});

describe("module boundaries", () => {
  it("keeps the tactical maths free of React and the renderer", () => {
    const folder = new URL("../../../planner/intel/", import.meta.url);
    for (const file of readdirSync(folder).filter((name) => /^[a-zA-Z]+\.ts$/.test(name)))
      expect(readFileSync(new URL(file, folder), "utf8")).not.toMatch(
        /from "(react|three|.*renderer3d.*|.*components.*)"/,
      );
  });
});
