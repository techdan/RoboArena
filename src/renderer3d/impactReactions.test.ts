/** Robots, wrecks and thrown turrets must move the way the hit pushed them. */

import * as THREE from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Effects3D } from "./Effects3D";
import { landThrow, THROW_REACH } from "./kinematics";
import type { RobotModel } from "./models";
import { RobotRig } from "./RobotRig";

const strider = (): RobotModel => ({
  robotClass: "rifle",
  hull: new THREE.Object3D(),
  turret: new THREE.Object3D(),
  barrel: new THREE.Object3D(),
  legUpper: new THREE.Object3D(),
  legLower: new THREE.Object3D(),
  foot: new THREE.Object3D(),
  hips: [new THREE.Vector3(0.19, 0, -0.02), new THREE.Vector3(-0.19, 0, -0.02)],
  turretMount: new THREE.Vector3(),
  barrelMount: new THREE.Vector3(),
  muzzles: [],
  hullHeight: 0.66,
  upperLength: 0.36,
  lowerLength: 0.42,
  locomotion: "upright",
  restReach: 0.62,
});

const originalDocument = globalThis.document;
beforeAll(() => {
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => null }),
  };
});
afterAll(() => {
  (globalThis as { document?: unknown }).document = originalDocument;
});

/** World-space drift of a point 1 above the hull centre, i.e. which way the hull tips. */
const tip = (rig: RobotRig) => {
  rig.root.updateMatrixWorld(true);
  const top = rig.hull.localToWorld(new THREE.Vector3(0, 1, 0));
  return top.sub(rig.hull.getWorldPosition(new THREE.Vector3()));
};
const FACINGS = { south: 0, east: Math.PI / 2, north: Math.PI, west: -Math.PI / 2 };

describe("flinch", () => {
  for (const [name, yaw] of Object.entries(FACINGS)) {
    it(`tips and shoves a robot facing ${name} away from the hit`, () => {
      const rig = new RobotRig("r", strider(), "#3fa7ff");
      rig.place({ x: 2, y: 2 }, 0);
      rig.faceYaw(yaw, false);
      rig.flinch({ x: 1, y: 0 }, 0.9);
      let lean = 0;
      let shove = 0;
      for (let frame = 1; frame <= 9; frame += 1) {
        rig.update(frame / 60, 1 / 60, 1);
        lean = Math.max(lean, tip(rig).x);
        const hull = rig.hull.getWorldPosition(new THREE.Vector3());
        shove = Math.max(shove, hull.x - 2.5);
        expect(Math.abs(tip(rig).z)).toBeLessThan(0.01);
      }
      expect(lean).toBeGreaterThan(0.01);
      // A typical hit must read at the game's zoom without sliding the robot.
      expect(shove).toBeGreaterThan(0.04);
      expect(shove).toBeLessThan(0.15);
    });
  }

  it("jolts straight up when the hit has no direction", () => {
    const rig = new RobotRig("r", strider(), "#3fa7ff");
    rig.place({ x: 2, y: 2 }, 0);
    rig.update(0, 0, 1);
    const rest = rig.hull.position.y;
    rig.flinch(null, 0.9);
    let rise = 0;
    for (let frame = 1; frame <= 9; frame += 1) {
      rig.update(frame / 60, 1 / 60, 1);
      rise = Math.max(rise, rig.hull.position.y - rest);
      expect(Math.hypot(rig.hull.position.x, rig.hull.position.z)).toBeLessThan(1e-6);
    }
    expect(rise).toBeGreaterThan(0.01);
  });

  it("keeps the feet planted through the hardest hit", () => {
    for (const away of [{ x: 1, y: 0 }, { x: 0, y: -1 }, null]) {
      const rig = new RobotRig("r", strider(), "#3fa7ff");
      rig.place({ x: 2, y: 2 }, 0);
      rig.update(0, 0, 1);
      const feet: THREE.Object3D[] = [];
      rig.hull.children.forEach((hip) => {
        const foot = hip.children[0]?.children.at(-1)?.children.at(-1);
        if (hip !== rig.turret && foot !== undefined) feet.push(foot);
      });
      expect(feet).toHaveLength(2);
      const at = (foot: THREE.Object3D) => foot.getWorldPosition(new THREE.Vector3());
      rig.root.updateMatrixWorld(true);
      const before = feet.map(at);
      rig.flinch(away, 1.9);
      for (let frame = 1; frame <= 40; frame += 1) {
        rig.update(frame / 60, 1 / 60, 1);
        rig.root.updateMatrixWorld(true);
        feet.forEach((foot, index) => {
          expect(Math.abs(at(foot).y - before[index]!.y)).toBeLessThan(0.06);
        });
      }
    }
  });
});

describe("wrecks", () => {
  const wreck = (animate: boolean) => {
    let thrown: THREE.Vector3 | undefined;
    const rig = new RobotRig("wreck", strider(), "#3fa7ff", {
      onDetachTurret: (_turret, velocity) => {
        thrown = velocity;
      },
    });
    rig.place({ x: 2, y: 2 }, 0);
    rig.faceYaw(Math.PI / 2, false);
    rig.setDestroyed(true, animate, { away: { x: 0, y: 1 }, strength: 1.8 });
    for (let frame = 1; frame <= 120; frame += 1) rig.update(frame / 60, 1 / 60, 1);
    return { lean: tip(rig), thrown };
  };

  it("lean and throw the turret away from the killing blow", () => {
    const { lean, thrown } = wreck(true);
    expect(lean.z).toBeGreaterThan(Math.abs(lean.x));
    expect(thrown!.z).toBeGreaterThan(Math.abs(thrown!.x) * 2);
  });

  it("lean the same way when scrubbed to", () => {
    const watched = wreck(true).lean;
    const scrubbed = wreck(false).lean;
    expect(scrubbed.distanceTo(watched)).toBeLessThan(0.005);
  });
});

describe("thrown turrets", () => {
  it("keep their size when they leave a scaled robot", () => {
    const effects = new Effects3D();
    const robot = new THREE.Group();
    robot.scale.setScalar(0.66);
    const turret = new THREE.Group();
    robot.add(turret);
    robot.updateMatrixWorld(true);
    effects.throwPart(turret, new THREE.Vector3(0, 4.2, 0));
    expect(turret.getWorldScale(new THREE.Vector3()).x).toBeCloseTo(0.66);
  });

  it("rest about where the wall check expects", () => {
    const effects = new Effects3D();
    const turret = new THREE.Group();
    turret.position.set(0, 0.45, 0);
    effects.throwPart(turret, new THREE.Vector3(1.3, 4.2, 0));
    for (let frame = 0; frame < 240; frame += 1) effects.update(1 / 60);
    expect(turret.position.x / 1.3).toBeGreaterThan(THROW_REACH - 0.15);
    expect(turret.position.x / 1.3).toBeLessThan(THROW_REACH + 0.05);
  });

  const from = { x: 2.5, z: 2.5 };
  const east = { x: 1.3, z: 0 };
  const rest = (v: { x: number; z: number }) => ({
    x: from.x + v.x * THROW_REACH,
    z: from.z + v.z * THROW_REACH,
  });

  it("are left alone over open floor", () => {
    expect(landThrow(from, east, () => false)).toEqual({ x: expect.closeTo(1.3), z: 0 });
  });

  it("stop short of a wall that fills the way ahead", () => {
    const landed = rest(landThrow(from, east, (x) => x >= 3));
    expect(landed.x).toBeLessThanOrEqual(2.75);
  });

  it("veer round a wall's corner but still away from the blow", () => {
    const wall = (x: number, z: number) => x >= 3 && x < 4 && z >= 2 && z < 3;
    const thrown = landThrow(from, { x: 1.126, z: 0.65 }, wall);
    expect(Math.hypot(thrown.x, thrown.z)).toBeCloseTo(1.3, 1);
    expect(Math.atan2(thrown.z, thrown.x)).toBeGreaterThan(Math.PI / 6);
    expect(wall(rest(thrown).x, rest(thrown).z)).toBe(false);
  });

  it("veer no more than 40 degrees when the blow has a direction", () => {
    const fan = (x: number, z: number) => Math.abs(Math.atan2(z - 2.5, x - 2.5)) < 0.75 && x > 2.9;
    const thrown = landThrow(from, east, fan);
    if (Math.hypot(thrown.x, thrown.z) > 0)
      expect(Math.abs(Math.atan2(thrown.z, thrown.x))).toBeLessThan(0.71);
  });

  it("go any way clear of a robot sharing the tile when the blow has none", () => {
    const sharing = { x: 2.8, z: 2.5 };
    const thrown = landThrow(from, { x: 0.5, z: 0 }, () => false, [sharing], true);
    const landed = rest(thrown);
    expect(Math.hypot(landed.x - sharing.x, landed.z - sharing.z)).toBeGreaterThanOrEqual(0.45);
  });

  it("never land on a crate or a standing robot", () => {
    const crate = { x: 4, z: 2.5 };
    const landed = rest(landThrow(from, east, () => false, [crate]));
    expect(Math.hypot(landed.x - crate.x, landed.z - crate.z)).toBeGreaterThanOrEqual(0.45);
  });
});
