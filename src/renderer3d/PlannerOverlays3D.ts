/** Planner overlays for the 3D arena: route ribbons, time pips, destination
 *  rings, targeting heatmaps, scan wedges, aim arcs and last-known markers.
 *
 *  Everything is drawn on (or just above) the arena floor in world units
 *  (1 unit = 1 tile, tile centre at x + 0.5, z + 0.5; see kinematics.ts), so
 *  the overlays read as light projected onto the arena rather than UI pasted
 *  over it. Inputs are plain tile data computed by `src/planner/*`.
 */

import * as THREE from "three";
import type { TileCoord } from "../engine/types";
import { tileCenter } from "./kinematics";

const FLOOR = 0.035;

const additive = (color: THREE.ColorRepresentation, opacity: number) =>
  new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

const flat = (geometry: THREE.BufferGeometry, material: THREE.Material, y = FLOOR) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = y;
  mesh.renderOrder = 5;
  return mesh;
};

const centre = (tile: TileCoord) => {
  const c = tileCenter(tile);
  return new THREE.Vector2(c.x, c.z);
};

/** A flat strip following tile centres with mitred corners. */
const stripGeometry = (points: readonly THREE.Vector2[], width: number) => {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let travelled = 0;
  points.forEach((point, i) => {
    const prev = points[i - 1] ?? point;
    const next = points[i + 1] ?? point;
    const dirIn = point.clone().sub(prev).normalize();
    const dirOut = next.clone().sub(point).normalize();
    const tangent = dirIn.clone().add(dirOut);
    if (tangent.lengthSq() < 1e-6) tangent.copy(dirOut.lengthSq() > 0 ? dirOut : dirIn);
    tangent.normalize();
    const normal = new THREE.Vector2(-tangent.y, tangent.x);
    const segment = dirOut.lengthSq() > 0 ? dirOut : dirIn;
    const miter = 1 / Math.max(0.5, Math.abs(normal.dot(new THREE.Vector2(-segment.y, segment.x))));
    if (i > 0) travelled += point.distanceTo(prev);
    const half = (width / 2) * miter;
    // Strip lies in the XY plane and is rotated onto the floor, so world z = -y.
    positions.push(point.x + normal.x * half, -(point.y + normal.y * half), 0);
    positions.push(point.x - normal.x * half, -(point.y - normal.y * half), 0);
    uvs.push(travelled, 0, travelled, 1);
    if (i > 0) {
      const a = (i - 1) * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  return geometry;
};

/** Soft-edged glowing ribbon: bright core, faded edges, travelling chevrons. */
const ribbonMaterial = (color: THREE.ColorRepresentation, opacity: number) =>
  new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float across = abs(vUv.y - 0.5) * 2.0;
        float core = smoothstep(1.0, 0.15, across);
        float chevron = fract(vUv.x * 2.2 - across * 0.35 - uTime * 0.8);
        float stripe = smoothstep(0.0, 0.12, chevron) * smoothstep(0.55, 0.3, chevron);
        float alpha = uOpacity * (core * 0.55 + stripe * core * 0.75);
        gl_FragColor = vec4(uColor * (0.8 + stripe * 0.9), alpha);
      }`,
  });

export interface RouteOverlay {
  readonly tiles: readonly TileCoord[];
  readonly color: string;
  /** Tile indices where a pip marks each whole second of travel. */
  readonly secondMarks?: readonly number[];
  readonly emphasis?: "selected" | "normal" | "dim";
}

export interface HeatTile {
  readonly tile: TileCoord;
  readonly color: number;
  readonly alpha: number;
  readonly pattern: "none" | "hatch" | "reverse-hatch" | "dim";
}

/** Marks for whole areas of the floor: one small number per tile picks its style. */
export interface FloorPatternOverlay {
  readonly width: number;
  readonly height: number;
  /** 0 leaves the ground bare; n uses `styles[n - 1]`. Row by row from the top. */
  readonly cells: Uint8Array;
  readonly styles: readonly {
    readonly color: string;
    /** The colour of the flat wash under the marks. */
    readonly wash: string;
    readonly tint: number;
    readonly mark: "lines" | "cross" | "dots";
    readonly perTile: number;
    readonly strength: number;
  }[];
  /** Line width and dot radius as a share of the space between marks. */
  readonly markSize: { readonly line: number; readonly dot: number };
}

const MARK_CODE = { lines: 0, cross: 1, dots: 2 } as const;

/**
 * Hatching drawn in world space, so it stays put as the camera moves. Marks too
 * fine for the screen fade into their own average instead of shimmering.
 */
const floorPatternMaterial = (overlay: FloorPatternOverlay) => {
  const { width, height, cells, styles, markSize } = overlay;
  const texture = new THREE.DataTexture(cells, width, height, THREE.RedFormat);
  // Rows are one byte per tile, so odd widths must not be padded to four.
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uCells: { value: texture },
      uSize: { value: new THREE.Vector2(width, height) },
      uMark: { value: new THREE.Vector2(markSize.line, markSize.dot) },
      uColor: { value: styles.map((style) => new THREE.Color(style.color)) },
      uWash: { value: styles.map((style) => new THREE.Color(style.wash)) },
      uStyle: {
        value: styles.map(
          (style) =>
            new THREE.Vector4(style.tint, style.perTile, style.strength, MARK_CODE[style.mark]),
        ),
      },
    },
    vertexShader: /* glsl */ `
      uniform vec2 uSize;
      varying vec2 vTile;
      void main() {
        vTile = vec2(position.x, -position.y) + uSize * 0.5;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uCells;
      uniform vec2 uSize;
      uniform vec2 uMark;
      uniform vec3 uColor[${styles.length}];
      uniform vec3 uWash[${styles.length}];
      uniform vec4 uStyle[${styles.length}];
      varying vec2 vTile;
      // Share of a pixel covered by a mark, and its average once marks get too fine.
      float ink(float distance, float halfWidth, float average, float pixel) {
        float sharp = clamp((halfWidth - distance) / max(pixel, 0.0001) + 0.5, 0.0, 1.0);
        return mix(sharp, average, smoothstep(0.35, 0.7, pixel));
      }
      float line(float along, float pixel) {
        return ink(abs(fract(along) - 0.5), uMark.x * 0.5, uMark.x, pixel);
      }
      void main() {
        vec2 pixel = fwidth(vTile);
        vec2 cell = clamp(floor(vTile), vec2(0.0), uSize - 1.0);
        int id = int(texelFetch(uCells, ivec2(cell), 0).r * 255.0 + 0.5);
        if (id == 0) discard;
        vec4 style = uStyle[id - 1];
        vec2 at = vTile * style.y;
        vec2 fineness = pixel * style.y;
        float marks;
        if (style.w > 1.5) {
          float across = length(fract(at) - 0.5);
          marks = ink(across, uMark.y, 3.1416 * uMark.y * uMark.y, max(fineness.x, fineness.y));
        } else {
          marks = line(at.x + at.y, fineness.x + fineness.y);
          if (style.w > 0.5) marks = max(marks, line(at.x - at.y, fineness.x + fineness.y));
        }
        // The mark laid over the wash, as one colour with one opacity.
        float mark = marks * style.z;
        float alpha = mark + style.x * (1.0 - mark);
        vec3 color = uColor[id - 1] * mark + uWash[id - 1] * style.x * (1.0 - mark);
        gl_FragColor = vec4(color / max(alpha, 0.0001), alpha);
      }`,
  });
  // The texture belongs to this material alone.
  material.addEventListener("dispose", () => texture.dispose());
  return material;
};

/** One floor pattern: a sheet over the whole arena that can be filled again. */
interface FloorSheet {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly shape: string;
}

const floorShape = ({ width, height, styles, markSize }: FloorPatternOverlay): string =>
  JSON.stringify([width, height, styles, markSize]);

const createFloorSheet = (overlay: FloorPatternOverlay): FloorSheet => {
  const { width, height } = overlay;
  const material = floorPatternMaterial(overlay);
  const mesh = flat(new THREE.PlaneGeometry(width, height), material, FLOOR + 0.001);
  mesh.position.x = width / 2;
  mesh.position.z = height / 2;
  // Under routes, rings and targeting, which carry the player's own orders.
  mesh.renderOrder = 3;
  return { mesh, material, shape: floorShape(overlay) };
};

const freeFloorSheet = ({ mesh, material }: FloorSheet): void => {
  mesh.geometry.dispose();
  material.dispose();
};

const solid = (color: THREE.ColorRepresentation, opacity: number) =>
  new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

/**
 * The border of a set of tiles as flat strips just inside it, laid out like
 * `stripGeometry`. `mask` holds 1 for tiles in the set.
 */
const borderGeometry = (mask: Uint8Array, width: number, thickness: number, dashed: boolean) => {
  const height = mask.length / width;
  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;
  const positions: number[] = [];
  const quad = (x0: number, y0: number, x1: number, y1: number) => {
    positions.push(x0, -y0, 0, x1, -y0, 0, x1, -y1, 0, x0, -y0, 0, x1, -y1, 0, x0, -y1, 0);
  };
  const runs = dashed
    ? [
        [0.08, 0.42],
        [0.58, 0.92],
      ]
    : [[0, 1]];
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      if (!inside(x, y)) continue;
      for (const [from, to] of runs as [number, number][]) {
        if (!inside(x, y - 1)) quad(x + from, y, x + to, y + thickness);
        if (!inside(x, y + 1)) quad(x + from, y + 1 - thickness, x + to, y + 1);
        if (!inside(x - 1, y)) quad(x, y + from, x + thickness, y + to);
        if (!inside(x + 1, y)) quad(x + 1 - thickness, y + from, x + 1, y + to);
      }
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
};

export class PlannerOverlays3D {
  readonly group = new THREE.Group();
  /** Hover cursor lives apart from the rest so moving it never rebuilds overlays. */
  readonly cursorGroup = new THREE.Group();
  private cursorMesh: THREE.Mesh | null = null;
  private readonly animated: THREE.ShaderMaterial[] = [];
  private readonly pulses: { mesh: THREE.Object3D; phase: number }[] = [];
  /**
   * Kept through `clear()`. Freeing the last sheet frees its shader too, and
   * building that again on every move of the pointer takes longer than a frame.
   */
  private readonly floorSheets: FloorSheet[] = [];
  private sheetsInUse = 0;
  /** Bumped whenever what the overlays show changes, so the board knows to redraw. */
  version = 0;

  constructor() {
    this.group.name = "PlannerOverlays";
    this.group.add(this.cursorGroup);
    this.group.addEventListener("childadded", () => {
      this.version += 1;
    });
  }

  /** Whether anything on the floor pulses or flows and needs ambient frames. */
  get animating(): boolean {
    return this.animated.length > 0 || this.pulses.length > 0;
  }

  /** Square outline on the hovered tile; null hides it. */
  setCursor(tile: TileCoord | null, color: string): void {
    this.version += 1;
    if (this.cursorMesh === null) {
      const outer = new THREE.Shape();
      outer
        .moveTo(-0.5, -0.5)
        .lineTo(0.5, -0.5)
        .lineTo(0.5, 0.5)
        .lineTo(-0.5, 0.5)
        .lineTo(-0.5, -0.5);
      const hole = new THREE.Path();
      hole
        .moveTo(-0.43, -0.43)
        .lineTo(-0.43, 0.43)
        .lineTo(0.43, 0.43)
        .lineTo(0.43, -0.43)
        .lineTo(-0.43, -0.43);
      outer.holes.push(hole);
      this.cursorMesh = flat(new THREE.ShapeGeometry(outer), additive(color, 0.95), 0);
      this.cursorGroup.add(this.cursorMesh);
    }
    this.cursorMesh.visible = tile !== null;
    if (tile === null) return;
    (this.cursorMesh.material as THREE.MeshBasicMaterial).color.set(color);
    const c = centre(tile);
    this.cursorMesh.position.set(c.x, FLOOR + 0.02, c.y);
  }

  /** Faint team-coloured floor tint over a deployment area. */
  homeArea(tiles: readonly TileCoord[], color: string): void {
    if (tiles.length === 0) return;
    const mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(0.96, 0.96),
      additive(color, 0.16),
      tiles.length,
    );
    this.fillInstances(
      mesh,
      tiles.map((tile) => ({ tile, color: 0xffffff, alpha: 1, pattern: "none" as const })),
      FLOOR,
      false,
    );
    this.group.add(mesh);
  }

  clear(): void {
    this.version += 1;
    for (const child of [...this.group.children]) {
      if (child === this.cursorGroup) continue;
      this.group.remove(child);
      if (this.floorSheets.some((sheet) => sheet.mesh === child)) continue;
      child.traverse((node) => {
        if (node instanceof THREE.Mesh || node instanceof THREE.Line) {
          if (node instanceof THREE.InstancedMesh) node.dispose();
          node.geometry.dispose();
          const materials = Array.isArray(node.material) ? node.material : [node.material];
          for (const material of materials) material.dispose();
        }
      });
    }
    this.sheetsInUse = 0;
    this.animated.length = 0;
    this.pulses.length = 0;
  }

  update(time: number): void {
    for (const material of this.animated) material.uniforms.uTime!.value = time;
    for (const { mesh, phase } of this.pulses) {
      const s = 1 + 0.08 * Math.sin(time * 3 + phase);
      mesh.scale.set(s, s, s);
    }
  }

  dispose(): void {
    this.clear();
    this.floorSheets.splice(0).forEach(freeFloorSheet);
    if (this.cursorMesh !== null) {
      this.cursorMesh.geometry.dispose();
      (this.cursorMesh.material as THREE.Material).dispose();
      this.cursorGroup.clear();
      this.cursorMesh = null;
    }
  }

  /** A planned move: ribbon, a pip per second, and a destination ring. */
  route(route: RouteOverlay): void {
    if (route.tiles.length < 2) return;
    const emphasis = route.emphasis ?? "normal";
    const opacity = emphasis === "selected" ? 1 : emphasis === "dim" ? 0.35 : 0.7;
    const points = route.tiles.map(centre);
    const material = ribbonMaterial(route.color, opacity);
    this.animated.push(material);
    const width = emphasis === "selected" ? 0.26 : 0.18;
    this.group.add(flat(stripGeometry(points, width), material, FLOOR + 0.004));
    for (const index of route.secondMarks ?? []) {
      const tile = route.tiles[index];
      if (tile === undefined) continue;
      const pip = flat(new THREE.CircleGeometry(0.07, 16), additive("#ffffff", 0.85 * opacity));
      const c = centre(tile);
      pip.position.set(c.x, FLOOR + 0.01, c.y);
      this.group.add(pip);
    }
    const end = route.tiles[route.tiles.length - 1]!;
    this.destination(end, route.color, opacity);
  }

  private destination(tile: TileCoord, color: string, opacity: number): void {
    const c = centre(tile);
    const ring = flat(new THREE.RingGeometry(0.36, 0.44, 40), additive(color, 0.9 * opacity));
    ring.position.set(c.x, FLOOR + 0.008, c.y);
    this.group.add(ring);
    const fill = flat(new THREE.CircleGeometry(0.36, 40), additive(color, 0.12 * opacity));
    fill.position.set(c.x, FLOOR + 0.006, c.y);
    this.group.add(fill);
  }

  /** Pulsing selection halo with a soft light column. */
  selection(tile: TileCoord, color: string): void {
    const c = centre(tile);
    const halo = new THREE.Group();
    halo.position.set(c.x, FLOOR + 0.01, c.y);
    const ring = flat(new THREE.RingGeometry(0.46, 0.53, 48), additive(color, 1), 0);
    const inner = flat(new THREE.RingGeometry(0.3, 0.32, 48), additive(color, 0.6), 0);
    halo.add(ring, inner);
    this.group.add(halo);
    this.pulses.push({ mesh: halo, phase: 0 });
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(0.42, 0.5, 2.2, 32, 1, true),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
        uniforms: { uColor: { value: new THREE.Color(color) } },
        vertexShader: /* glsl */ `
          varying float vH;
          void main() { vH = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        // pow() is undefined for a negative base, and 1.0 - vH can land a hair
        // below zero at the top rim on ANGLE/Direct3D. The resulting NaN
        // makes the bloom pass black out the whole board, so clamp it.
        fragmentShader: /* glsl */ `
          uniform vec3 uColor; varying float vH;
          void main() { gl_FragColor = vec4(uColor, pow(clamp(1.0 - vH, 0.0, 1.0), 2.2) * 0.28); }`,
      }),
    );
    column.position.set(c.x, 1.1, c.y);
    this.group.add(column);
  }

  /** Targeting heatmap: lit tiles inside the wedge, darkened tiles outside it. */
  heatmap(tiles: readonly HeatTile[]): void {
    const lit = tiles.filter((t) => t.pattern === "none");
    const shaded = tiles.filter((t) => t.pattern !== "none");
    const geometry = new THREE.PlaneGeometry(0.9, 0.9);
    if (lit.length > 0) {
      const mesh = new THREE.InstancedMesh(
        geometry,
        new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: 0.62,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          toneMapped: false,
        }),
        lit.length,
      );
      this.fillInstances(mesh, lit, FLOOR + 0.002);
      this.group.add(mesh);
    }
    if (shaded.length > 0) {
      const mesh = new THREE.InstancedMesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({
          color: 0x000000,
          transparent: true,
          opacity: 0.42,
          depthWrite: false,
        }),
        shaded.length,
      );
      this.fillInstances(mesh, shaded, FLOOR + 0.001, false);
      this.group.add(mesh);
    }
  }

  private fillInstances(
    mesh: THREE.InstancedMesh,
    tiles: readonly HeatTile[],
    y: number,
    colored = true,
  ): void {
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    const color = new THREE.Color();
    tiles.forEach((tile, i) => {
      const c = centre(tile.tile);
      matrix.compose(new THREE.Vector3(c.x, y, c.y), rotation, new THREE.Vector3(1, 1, 1));
      mesh.setMatrixAt(i, matrix);
      if (colored) mesh.setColorAt(i, color.setHex(tile.color).multiplyScalar(tile.alpha * 1.1));
    });
    mesh.renderOrder = 4;
  }

  /** Scan/fire wedge: two bright rays and the range arc, plus a faint fill. */
  wedge(origin: TileCoord, yaw: number, halfAngle: number, range: number, color: string): void {
    const c = centre(origin);
    const group = new THREE.Group();
    group.position.set(c.x, FLOOR + 0.012, c.y);
    // CircleGeometry sweeps from +X in its XY plane; laid flat, angle a points
    // at world (cos a, -sin a), so world yaw atan2(dx, dz) is a = yaw - PI / 2.
    const start = yaw - Math.PI / 2 - halfAngle;
    const fill = flat(
      new THREE.CircleGeometry(range + 0.5, 64, start, halfAngle * 2),
      additive(color, 0.03),
      0,
    );
    const arc = flat(
      new THREE.RingGeometry(range + 0.42, range + 0.5, 96, 1, start, halfAngle * 2),
      additive(color, 0.95),
      0,
    );
    group.add(fill, arc);
    for (const side of [-1, 1]) {
      const angle = yaw + side * halfAngle;
      // Laid flat, local (x, y) lands on world (x, -y).
      const tip = new THREE.Vector2(Math.sin(angle), -Math.cos(angle)).multiplyScalar(range + 0.5);
      group.add(flat(stripGeometry([new THREE.Vector2(0, 0), tip], 0.05), additive(color, 0.9), 0));
    }
    this.group.add(group);
  }

  /** Aim arc from shooter to target with a reticle on the target tile. */
  aim(from: TileCoord, to: TileCoord, color: string, lob = false): void {
    const a = centre(from);
    const b = centre(to);
    const distance = a.distanceTo(b);
    const height = lob ? Math.max(1.2, distance * 0.35) : 0.15;
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(a.x, 0.75, a.y),
      new THREE.Vector3((a.x + b.x) / 2, 0.75 + height, (a.y + b.y) / 2),
      new THREE.Vector3(b.x, 0.55, b.y),
    );
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 48, 0.025, 6, false),
      additive(color, 0.95),
    );
    this.group.add(tube);
    const reticle = new THREE.Group();
    reticle.position.set(b.x, FLOOR + 0.015, b.y);
    reticle.add(flat(new THREE.RingGeometry(0.42, 0.48, 48), additive(color, 1), 0));
    for (let i = 0; i < 4; i += 1) {
      const tick = flat(new THREE.PlaneGeometry(0.22, 0.05), additive(color, 1), 0);
      const angle = (i * Math.PI) / 2;
      tick.position.set(Math.cos(angle) * 0.6, 0, Math.sin(angle) * 0.6);
      tick.rotation.z = angle;
      reticle.add(tick);
    }
    this.group.add(reticle);
    this.pulses.push({ mesh: reticle, phase: 1.3 });
  }

  /** Enemy contact marker: a red chevron ring. */
  contact(tile: TileCoord, color = "#ff4d4d"): void {
    const c = centre(tile);
    const ring = flat(new THREE.RingGeometry(0.44, 0.5, 6), additive(color, 0.95));
    ring.position.set(c.x, FLOOR + 0.01, c.y);
    this.group.add(ring);
  }

  /** Last-known position: a floor X inside a dashed circle. */
  lastKnown(tile: TileCoord, color = "#ff6b5a"): void {
    const c = centre(tile);
    const group = new THREE.Group();
    group.position.set(c.x, FLOOR + 0.012, c.y);
    for (const angle of [Math.PI / 4, -Math.PI / 4]) {
      const bar = flat(new THREE.PlaneGeometry(0.7, 0.08), additive(color, 0.95), 0);
      bar.rotation.z = angle;
      group.add(bar);
    }
    for (let i = 0; i < 12; i += 1) {
      const dash = flat(
        new THREE.RingGeometry(0.46, 0.5, 6, 1, (i * Math.PI) / 6, Math.PI / 12),
        additive(color, 0.8),
        0,
      );
      group.add(dash);
    }
    this.group.add(group);
  }

  /** One of the player's own armed Time Bombs: an amber disc ringed by its pulse. */
  armedBomb(tile: TileCoord, color = "#ffb347"): void {
    const c = centre(tile);
    const group = new THREE.Group();
    group.position.set(c.x, FLOOR + 0.014, c.y);
    group.add(flat(new THREE.CircleGeometry(0.2, 24), additive("#ff4d3d", 0.9), 0));
    group.add(flat(new THREE.RingGeometry(0.3, 0.36, 32), additive(color, 0.95), 0));
    this.group.add(group);
    this.pulses.push({ mesh: group, phase: 0.4 });
  }

  /** Whole-map marks such as the danger view, drawn as one sheet over the floor. */
  floorPattern(overlay: FloorPatternOverlay): void {
    const place = this.sheetsInUse;
    this.sheetsInUse += 1;
    let sheet = this.floorSheets[place];
    if (sheet?.shape === floorShape(overlay)) {
      const texture = sheet.material.uniforms.uCells!.value as THREE.DataTexture;
      texture.image = { data: overlay.cells, width: overlay.width, height: overlay.height };
      texture.needsUpdate = true;
    } else {
      if (sheet !== undefined) freeFloorSheet(sheet);
      sheet = createFloorSheet(overlay);
      this.floorSheets[place] = sheet;
    }
    this.group.add(sheet.mesh);
  }

  /** Border around a set of tiles; `mask` holds 1 for each tile in it, row by row. */
  areaOutline(mask: Uint8Array, width: number, color: string, dashed = false): void {
    const geometry = borderGeometry(mask, width, 0.09, dashed);
    if (geometry.getAttribute("position").count === 0) {
      geometry.dispose();
      return;
    }
    this.group.add(flat(geometry, solid(color, 0.9), FLOOR + 0.007));
  }

  /** Where a shell can come down: a disc per tile, larger where it is likelier. */
  landings(
    spots: readonly { readonly tile: TileCoord; readonly chance: number }[],
    color: string,
  ): void {
    if (spots.length === 0) return;
    const likeliest = Math.max(...spots.map((spot) => spot.chance));
    const mesh = new THREE.InstancedMesh(
      new THREE.CircleGeometry(0.34, 20),
      solid(color, 0.8),
      spots.length,
    );
    const matrix = new THREE.Matrix4();
    const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    spots.forEach(({ tile, chance }, index) => {
      const c = centre(tile);
      // Area follows the chance; the smallest disc still shows.
      const size = Math.max(0.28, Math.sqrt(chance / likeliest));
      matrix.compose(
        new THREE.Vector3(c.x, FLOOR + 0.009, c.y),
        rotation,
        new THREE.Vector3(size, size, 1),
      );
      mesh.setMatrixAt(index, matrix);
    });
    mesh.renderOrder = 5;
    this.group.add(mesh);
  }

  /** One of the player's own robots inside a blast: a broken ring with inward teeth. */
  blastVictim(tile: TileCoord, color: string): void {
    const c = centre(tile);
    const group = new THREE.Group();
    group.position.set(c.x, FLOOR + 0.016, c.y);
    for (let i = 0; i < 4; i += 1) {
      const middle = (i * Math.PI) / 2 + Math.PI / 4;
      group.add(
        flat(new THREE.RingGeometry(0.58, 0.68, 16, 1, middle - 0.55, 1.1), solid(color, 0.95), 0),
      );
      const tooth = flat(new THREE.CircleGeometry(0.13, 3), solid(color, 0.95), 0);
      tooth.position.set(Math.cos(middle) * 0.5, 0, -Math.sin(middle) * 0.5);
      tooth.rotation.z = middle + Math.PI;
      group.add(tooth);
    }
    this.group.add(group);
  }
}
