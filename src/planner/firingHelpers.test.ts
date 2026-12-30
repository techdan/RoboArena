import { describe, expect, it } from "vitest";
import { ORIGINAL_RULES, type Ruleset } from "../engine/ruleset";
import { TUNED_RULES } from "../engine/tunedRules";
import { makeOpenArena, makeRobot } from "../engine/__fixtures__/match";
import { LIVE_FIRE_HIT_THRESHOLDS } from "../engine/constants";
import { resolveCover } from "../engine/cover";
import { calculateLiveFireScore } from "../engine/firing";
import type { Arena, WeaponId } from "../engine/types";
import {
  availableWeapons,
  defaultScanSettings,
  previewAim,
  previewTargetingTiles,
  scanDistanceFor,
  targetingOpportunityTicks,
} from "./firingHelpers";

describe("authorized firing previews", () => {
  it("uses each weapon's real aim and scan opportunity cadence", () => {
    expect(targetingOpportunityTicks("burst-gun", "aim", ORIGINAL_RULES)).toBe(15);
    expect(targetingOpportunityTicks("burst-gun", "scan", ORIGINAL_RULES)).toBe(15);
    expect(targetingOpportunityTicks("missile-launcher", "aim", ORIGINAL_RULES)).toBe(30);
    expect(targetingOpportunityTicks("missile-launcher", "scan", ORIGINAL_RULES)).toBe(70);
  });

  it("surfaces angle, range, and line-of-sight gates without rolling", () => {
    const base = makeOpenArena(30, 5);
    const shooter = makeRobot("r1", "t1", "rifle", { x: 5, y: 2 }, { scanHeading: "E" });
    expect(
      previewAim(
        {
          arena: base,
          shooter,
          target: { x: 4, y: 2 },
          weapon: "rifle",
          authorizedContacts: [],
        },
        ORIGINAL_RULES,
      ).status,
    ).toBe("angle-blocked");
    expect(
      previewAim(
        {
          arena: base,
          shooter,
          target: { x: 29, y: 2 },
          weapon: "rifle",
          authorizedContacts: [],
        },
        ORIGINAL_RULES,
      ).status,
    ).toBe("out-of-range");
    const tiles = base.tiles.map((row) => [...row]);
    tiles[2]![8] = { terrain: "wall" };
    const walled: Arena = { ...base, tiles };
    const blocked = previewAim(
      {
        arena: walled,
        shooter,
        target: { x: 10, y: 2 },
        weapon: "rifle",
        authorizedContacts: [],
      },
      ORIGINAL_RULES,
    );
    expect(blocked).toMatchObject({ status: "sight-blocked", stoppedAt: { x: 8, y: 2 } });
    expect(blocked).not.toHaveProperty("roll");
  });

  it("matches the engine score table and reveals only explicitly authorized contacts", () => {
    const arena = makeOpenArena(20, 5);
    const shooter = makeRobot("r1", "t1", "rifle", { x: 2, y: 2 }, { scanHeading: "E" });
    const target = { x: 7, y: 2 };
    const anonymous = previewAim(
      {
        arena,
        shooter,
        target,
        weapon: "rifle",
        authorizedContacts: [],
      },
      ORIGINAL_RULES,
    );
    expect(anonymous.authorizedContact).toBeNull();
    expect(anonymous.estimates).toHaveLength(3);
    const cover = resolveCover({
      from: shooter.position as { x: number; y: number },
      to: target,
      targetPosture: "upright",
      arenaTileAt: (tile) => arena.tiles[tile.y]?.[tile.x],
    });
    expect(cover.outcome).toBe("cover");
    if (cover.outcome !== "cover") return;
    const score = calculateLiveFireScore({
      accuracy: shooter.definition.accuracy,
      distance: 5,
      coverClass: cover.coverClass,
      targetInFrontArc: true,
    });
    expect(anonymous.estimates[0]).toMatchObject({
      posture: "upright",
      score,
      threshold: LIVE_FIRE_HIT_THRESHOLDS[score],
    });
    const authorized = previewAim(
      {
        arena,
        shooter,
        target,
        weapon: "rifle",
        authorizedContacts: [
          { id: "visible", label: "Visible contact", tile: target, posture: "ducking" },
        ],
      },
      ORIGINAL_RULES,
    );
    expect(authorized.authorizedContact?.label).toBe("Visible contact");
    expect(authorized.estimates.map((entry) => entry.posture)).toEqual(["ducking"]);
  });

  it("identifies whether partial cover is on the target or immediately adjacent", () => {
    const base = makeOpenArena(10, 5);
    const tiles = base.tiles.map((row) => [...row]);
    tiles[2]![4] = { terrain: "low-wall" };
    const arena: Arena = { ...base, tiles };
    const shooter = makeRobot("r1", "t1", "rifle", { x: 1, y: 2 }, { scanHeading: "E" });

    expect(
      previewAim(
        {
          arena,
          shooter,
          target: { x: 4, y: 2 },
          weapon: "rifle",
          authorizedContacts: [],
          assumedPostures: ["upright"],
        },
        ORIGINAL_RULES,
      ).estimates[0],
    ).toMatchObject({
      coverClass: 3,
      coverSource: "target-low-wall",
      targetTerrain: "low-wall",
    });
    expect(
      previewAim(
        {
          arena,
          shooter,
          target: { x: 5, y: 2 },
          weapon: "rifle",
          authorizedContacts: [],
          assumedPostures: ["upright"],
        },
        ORIGINAL_RULES,
      ).estimates[0],
    ).toMatchObject({
      coverClass: 3,
      coverSource: "adjacent-low-wall",
      targetTerrain: "open",
    });
    expect(
      previewAim(
        {
          arena,
          shooter,
          target: { x: 6, y: 2 },
          weapon: "rifle",
          authorizedContacts: [],
          assumedPostures: ["upright"],
        },
        ORIGINAL_RULES,
      ).estimates[0],
    ).toMatchObject({
      coverClass: 4,
      coverSource: "none",
      targetTerrain: "open",
    });
  });

  it("explains blast weapons without inventing a direct-fire hit score", () => {
    const arena = makeOpenArena(20, 5);
    const shooter = makeRobot("r1", "t1", "missile", { x: 2, y: 2 }, { scanHeading: "E" });
    const preview = previewAim(
      {
        arena,
        shooter,
        target: { x: 7, y: 2 },
        weapon: "missile-launcher",
        authorizedContacts: [],
      },
      ORIGINAL_RULES,
    );
    expect(preview).toMatchObject({ status: "eligible", resolution: "blast", estimates: [] });
  });

  it("projects finite ammunition and reserves runtime-dependent fire", () => {
    const robot = makeRobot("r1", "t1", "missile", { x: 1, y: 1 });
    const shot = {
      kind: "aim-and-fire",
      target: { x: 2, y: 1 },
      weapon: "missile-launcher",
      repeat: false,
    } as const;
    expect(availableWeapons(robot)).toEqual(["missile-launcher", "rifle"]);
    expect(availableWeapons(robot, [shot, shot])).toEqual(["missile-launcher", "rifle"]);
    expect(availableWeapons(robot, [shot, shot, shot])).toEqual(["rifle"]);
    expect(
      availableWeapons(robot, [
        {
          kind: "scan-and-fire",
          weapon: "missile-launcher",
          maxDistance: 18,
          seconds: 1,
        },
      ]),
    ).toEqual(["rifle"]);
  });

  it("offers a Standard robot's grenades until its three are programmed", () => {
    const base = makeRobot("r1", "t1", "rifle", { x: 1, y: 1 });
    const robot = {
      ...base,
      definition: { ...base.definition, secondaryWeapons: ["grenade-launcher" as const] },
      ammo: { ...base.ammo, "grenade-launcher": 3 },
    };
    const lob = {
      kind: "aim-and-fire",
      target: { x: 4, y: 1 },
      weapon: "grenade-launcher",
      repeat: false,
    } as const;
    expect(availableWeapons(robot)).toEqual(["rifle", "grenade-launcher"]);
    expect(availableWeapons(robot, [lob, lob])).toEqual(["rifle", "grenade-launcher"]);
    expect(availableWeapons(robot, [lob, lob, lob])).toEqual(["rifle"]);
  });

  it("suggests a 12-tile scan for guns and the whole seconds that are left", () => {
    for (const rules of [ORIGINAL_RULES, TUNED_RULES]) {
      const defaults = (weapon: WeaponId, ticks: number) =>
        defaultScanSettings(weapon, ticks, rules);
      expect(defaults("rifle", 685)).toEqual({ maxDistance: 12, seconds: 11 });
      expect(defaults("burst-gun", 870)).toEqual({ maxDistance: 12, seconds: 14 });
      expect(defaults("auto-rifle", 60)).toEqual({ maxDistance: 12, seconds: 1 });
      // The lab never varied these two, so they keep their full range.
      expect(defaults("grenade-launcher", 0)).toEqual({ maxDistance: 18, seconds: 1 });
      expect(defaults("missile-launcher", 0)).toEqual({ maxDistance: 18, seconds: 1 });
    }
  });

  it("never suggests scanning farther than the gun reaches", () => {
    const { rifle } = ORIGINAL_RULES.weapons;
    const short: Ruleset = {
      ...ORIGINAL_RULES,
      weapons: { ...ORIGINAL_RULES.weapons, rifle: { ...rifle, maxRange: 9 } },
    };
    expect(defaultScanSettings("rifle", 600, short).maxDistance).toBe(9);
  });

  it("follows a change of weapon until the player picks a distance", () => {
    const after = (weapon: WeaponId, before: WeaponId, maxDistance: number) =>
      scanDistanceFor(weapon, { weapon: before, maxDistance }, ORIGINAL_RULES);
    expect(after("rifle", "missile-launcher", 18)).toBe(12);
    expect(after("missile-launcher", "rifle", 12)).toBe(18);
    expect(after("rifle", "missile-launcher", 9)).toBe(9);
    expect(after("missile-launcher", "rifle", 15)).toBe(15);
    const { rifle } = ORIGINAL_RULES.weapons;
    const short: Ruleset = {
      ...ORIGINAL_RULES,
      weapons: { ...ORIGINAL_RULES.weapons, rifle: { ...rifle, maxRange: 9 } },
    };
    const kept = { weapon: "missile-launcher", maxDistance: 14 } as const;
    expect(scanDistanceFor("rifle", kept, short)).toBe(9);
  });

  it("builds Scan overlays from exact sight strength and the front-arc rank penalty", () => {
    const open = makeOpenArena(7, 7);
    const tiles = open.tiles.map((row) => [...row]);
    tiles[3]![4] = { terrain: "bush" };
    tiles[3]![5] = { terrain: "bush" };
    const arena: Arena = { ...open, tiles };
    const shooter = makeRobot("r1", "t1", "rifle", { x: 3, y: 3 }, { scanHeading: "N" });
    const previews = previewTargetingTiles(
      {
        arena,
        shooter,
        weapon: "rifle",
        authorizedContacts: [],
        fireMode: "scan",
        maxDistance: 4,
        assumedPosture: "upright",
      },
      ORIGINAL_RULES,
    );
    const boundary = previews.find((entry) => entry.tile.x === 5 && entry.tile.y === 3);
    expect(boundary).toMatchObject({
      status: "eligible",
      scanRankPenalized: true,
      scanStrength: 10,
      fireMode: "scan",
    });
    const behind = previews.find((entry) => entry.tile.x === 3 && entry.tile.y === 5);
    expect(behind?.status).toBe("angle-blocked");
    expect(boundary?.estimates).toHaveLength(1);
    expect(boundary?.estimates[0]?.posture).toBe("upright");
    expect(boundary?.chancePercent).toEqual(expect.any(Number));
    const cover = resolveCover({
      from: shooter.position as { x: number; y: number },
      to: { x: 5, y: 3 },
      targetPosture: "upright",
      arenaTileAt: (tile) => arena.tiles[tile.y]?.[tile.x],
    });
    expect(cover.outcome).toBe("cover");
    if (cover.outcome !== "cover") return;
    expect(boundary?.estimates[0]?.score).toBe(
      calculateLiveFireScore({
        accuracy: shooter.definition.accuracy,
        distance: 2,
        coverClass: cover.coverClass,
        targetInFrontArc: false,
        fireMode: "scan",
        scanStrength: 10,
        scanMaxDistance: 4,
      }),
    );
  });

  it("uses an explicit hypothetical posture and observed posture without averaging", () => {
    const arena = makeOpenArena(8, 5);
    const shooter = makeRobot("r1", "t1", "rifle", { x: 1, y: 2 }, { scanHeading: "E" });
    const target = { x: 5, y: 2 };
    const hypothetical = previewTargetingTiles(
      {
        arena,
        shooter,
        weapon: "rifle",
        authorizedContacts: [],
        fireMode: "aim",
        maxDistance: 18,
        assumedPosture: "crouching",
      },
      ORIGINAL_RULES,
    ).find((entry) => entry.tile.x === target.x && entry.tile.y === target.y);
    expect(hypothetical?.estimates.map((entry) => entry.posture)).toEqual(["crouching"]);
    expect(hypothetical?.chancePercent).toBe(hypothetical?.estimates[0]?.chancePercent);

    const observed = previewTargetingTiles(
      {
        arena,
        shooter,
        weapon: "rifle",
        authorizedContacts: [
          { id: "visible", label: "Visible contact", tile: target, posture: "ducking" },
        ],
        fireMode: "aim",
        maxDistance: 18,
        assumedPosture: "crouching",
      },
      ORIGINAL_RULES,
    ).find((entry) => entry.tile.x === target.x && entry.tile.y === target.y);
    expect(observed?.estimates.map((entry) => entry.posture)).toEqual(["ducking"]);
    expect(observed?.authorizedContact?.label).toBe("Visible contact");
  });
});
