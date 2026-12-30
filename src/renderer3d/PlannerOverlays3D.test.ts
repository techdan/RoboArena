import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { PlannerOverlays3D } from "./PlannerOverlays3D";

const shaderMaterials = (root: THREE.Object3D): THREE.ShaderMaterial[] => {
  const found: THREE.ShaderMaterial[] = [];
  root.traverse((object) => {
    const material = (object as THREE.Mesh).material;
    for (const entry of material === undefined ? [] : [material].flat())
      if (entry instanceof THREE.ShaderMaterial) found.push(entry);
  });
  return found;
};

/** Every `pow(` call's base argument, up to its first top-level comma. */
const powBases = (source: string): string[] => {
  const bases: string[] = [];
  for (let at = source.indexOf("pow("); at !== -1; at = source.indexOf("pow(", at + 4)) {
    let depth = 0;
    let end = at + 4;
    for (; end < source.length; end += 1) {
      const char = source[end];
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      else if (char === "," && depth === 0) break;
    }
    bases.push(source.slice(at + 4, end).trim());
  }
  return bases;
};

describe("PlannerOverlays3D", () => {
  it("clamps the selection column's pow base so the bloom pass never sees NaN", () => {
    // GLSL pow(x, y) is undefined for x < 0. On ANGLE/Direct3D, 1.0 - vH can
    // interpolate a hair below zero at the column top; the NaN that pow then
    // returns lands in the HDR target and UnrealBloom smears it over the
    // whole board, which turned the planner black on selecting a robot.
    const overlays = new PlannerOverlays3D();
    overlays.selection({ x: 4, y: 4 }, "#ff1a14");

    const sources = shaderMaterials(overlays.group).map((material) => material.fragmentShader);
    const bases = sources.flatMap(powBases);

    expect(bases.length).toBeGreaterThan(0);
    for (const base of bases) expect(base).toMatch(/^(clamp|max)\(/);
  });

  describe("area marks", () => {
    const styles = [
      { color: "#ffcf8a", wash: "#ffcf8a", tint: 0.1, mark: "lines", perTile: 1, strength: 0.6 },
      { color: "#dfe4f2", wash: "#4a7fd0", tint: 0.05, mark: "dots", perTile: 2, strength: 0.6 },
    ] as const;
    const markSize = { line: 0.26, dot: 0.24 };
    const positionsOf = (mesh: THREE.Mesh) => {
      mesh.updateWorldMatrix(true, false);
      const position = mesh.geometry.getAttribute("position");
      return Array.from({ length: position.count }, (_, index) =>
        new THREE.Vector3().fromBufferAttribute(position, index).applyMatrix4(mesh.matrixWorld),
      );
    };
    const added = (overlays: PlannerOverlays3D) =>
      overlays.group.children.filter((child) => child !== overlays.cursorGroup);

    it("covers the arena exactly and frees its texture at the end", () => {
      const overlays = new PlannerOverlays3D();
      const before = overlays.version;
      overlays.floorPattern({
        width: 7,
        height: 5,
        cells: new Uint8Array(35).fill(1),
        styles,
        markSize,
      });
      expect(overlays.version).toBeGreaterThan(before);
      const [sheet] = added(overlays) as THREE.Mesh[];
      const corners = positionsOf(sheet!);
      expect([Math.min(...corners.map((c) => c.x)), Math.max(...corners.map((c) => c.x))]).toEqual([
        0, 7,
      ]);
      expect(Math.min(...corners.map((c) => c.z))).toBeCloseTo(0, 6);
      expect(Math.max(...corners.map((c) => c.z))).toBeCloseTo(5, 6);

      const [material] = shaderMaterials(sheet!);
      const texture = material!.uniforms.uCells!.value as THREE.DataTexture;
      // Seven bytes a row: the default padding to four would shear the pattern.
      expect(texture.unpackAlignment).toBe(1);
      let freed = false;
      texture.addEventListener("dispose", () => (freed = true));
      overlays.clear();
      expect(added(overlays)).toEqual([]);
      overlays.dispose();
      expect(freed).toBe(true);
    });

    it("refills the same sheet on a redraw, so its shader is built once", () => {
      const overlays = new PlannerOverlays3D();
      const draw = (width: number, cell: number) => {
        const cells = new Uint8Array(width * 2).fill(cell);
        overlays.floorPattern({ width, height: 2, cells, styles, markSize });
      };
      draw(3, 1);
      draw(3, 2);
      const first = shaderMaterials(overlays.group);
      const discarded: number[] = [];
      first.forEach((material, index) =>
        material.addEventListener("dispose", () => discarded.push(index)),
      );
      overlays.clear();
      const cleared = overlays.version;
      draw(3, 2);
      expect(overlays.version).toBeGreaterThan(cleared);
      const [redrawn, ...others] = shaderMaterials(overlays.group);
      expect(redrawn).toBe(first[0]);
      expect(others).toEqual([]);
      expect(discarded).toEqual([]);
      const texture = redrawn!.uniforms.uCells!.value as THREE.DataTexture;
      expect([...texture.image.data!]).toEqual([2, 2, 2, 2, 2, 2]);
      // Another arena size needs another sheet, and the old one is not leaked.
      overlays.clear();
      draw(4, 1);
      expect(shaderMaterials(overlays.group)[0]).not.toBe(first[0]);
      expect(discarded).toEqual([0]);
      overlays.dispose();
      expect(discarded).toEqual([0, 1]);
    });

    it("puts tile rows and columns the right way round", () => {
      const overlays = new PlannerOverlays3D();
      const cells = new Uint8Array(12);
      cells[1 * 4 + 3] = 2;
      overlays.floorPattern({ width: 4, height: 3, cells, styles, markSize });
      const [sheet] = added(overlays) as THREE.Mesh[];
      sheet!.updateWorldMatrix(true, false);
      // The shader's tile coordinate, computed as the vertex shader does.
      const local = sheet!.worldToLocal(new THREE.Vector3(3.5, 0, 1.5));
      const tile = { x: Math.floor(local.x + 2), y: Math.floor(-local.y + 1.5) };
      expect(tile).toEqual({ x: 3, y: 1 });
      expect(cells[tile.y * 4 + tile.x]).toBe(2);
    });

    it("draws a border only where the set ends, inside its own tiles", () => {
      const overlays = new PlannerOverlays3D();
      const mask = new Uint8Array(5 * 4);
      for (const [x, y] of [
        [1, 1],
        [2, 1],
        [2, 2],
      ] as const)
        mask[y * 5 + x] = 1;
      overlays.areaOutline(mask, 5, "#ffffff");
      const [border] = added(overlays) as THREE.Mesh[];
      const points = positionsOf(border!);
      // Three tiles in an L have eight open sides, two triangles each.
      expect(points).toHaveLength(8 * 6);
      for (const point of points) {
        const on = [
          [1, 1],
          [2, 1],
          [2, 2],
        ].some(
          ([x, y]) =>
            point.x >= x! - 1e-6 &&
            point.x <= x! + 1 + 1e-6 &&
            point.z >= y! - 1e-6 &&
            point.z <= y! + 1 + 1e-6,
        );
        expect(on).toBe(true);
      }
      overlays.clear();
      overlays.areaOutline(new Uint8Array(20), 5, "#ffffff");
      expect(added(overlays)).toEqual([]);
    });

    it("sizes landing marks by how likely each tile is", () => {
      const overlays = new PlannerOverlays3D();
      overlays.landings(
        [
          { tile: { x: 2, y: 3 }, chance: 0.5 },
          { tile: { x: 4, y: 3 }, chance: 0.125 },
          { tile: { x: 5, y: 3 }, chance: 0.0001 },
        ],
        "#ffc46b",
      );
      const [marks] = added(overlays) as THREE.InstancedMesh[];
      const read = [0, 1, 2].map((index) => {
        const matrix = new THREE.Matrix4();
        marks!.getMatrixAt(index, matrix);
        const [position, scale] = [new THREE.Vector3(), new THREE.Vector3()];
        matrix.decompose(position, new THREE.Quaternion(), scale);
        return { x: position.x, z: position.z, size: scale.x };
      });
      expect(read[0]).toMatchObject({ x: 2.5, z: 3.5 });
      expect(read.map(({ size }) => Number(size.toFixed(2)))).toEqual([1, 0.5, 0.28]);
    });

    it("keeps every pow base safe in the new shaders too", () => {
      const overlays = new PlannerOverlays3D();
      overlays.floorPattern({ width: 2, height: 2, cells: new Uint8Array(4), styles, markSize });
      overlays.blastVictim({ x: 1, y: 1 }, "#ffc46b");
      for (const material of shaderMaterials(overlays.group))
        for (const base of powBases(material.fragmentShader))
          expect(base).toMatch(/^(clamp|max)\(/);
    });
  });
});
