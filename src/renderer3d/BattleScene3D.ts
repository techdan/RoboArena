/** The 3D turn movie: a lit, post-processed arena that plays a deterministic
 *  movie timeline with legged robots, projectiles and a cinematic camera.
 *
 *  It consumes exactly what the 2D Pixi renderer consumes — `MovieTimeline`
 *  snapshots and their per-tick resolution events. MoviePlayer chooses which
 *  snapshot is next and how long its beat lasts; this scene's `MovieClock` times
 *  that beat, so a kill's slow motion holds the movie too. Interpolation inside
 *  a beat is presentation only.
 */

import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { arenaArtEnabled, beamMaterial } from "./arenaArt";
import {
  frameBoard,
  nearPlaneAt,
  PLANNER_LENS,
  stillFramed,
  type CameraPose,
  type GroundRect,
  type PlannerCameraView,
} from "./cameraFraming";
import { CopyShader } from "three/examples/jsm/shaders/CopyShader.js";
import type {
  Heading,
  MatchState,
  Posture,
  RobotClass,
  TileCoord,
  WeaponId,
} from "../engine/types";
import type { ParticipantResolutionEvent } from "../lib/net/protocol";
import {
  projectileFlightSeconds,
  type MovieSnapshot,
  type MovieTimeline,
} from "../renderer/animations";
import { buildImpactForces, TYPICAL_IMPACT, type ImpactForces } from "../renderer/impactForces";
import { killHoldSeconds, mayHold } from "../renderer/killHold";
import { planMovement } from "../renderer/motion";
import { MovieClock } from "../renderer/movieClock";
import { paceOf } from "../renderer/moviePace";
import { cuesForBeat, DEPLOY_DROP_SECONDS, landsBy } from "../renderer/movieCues";
import type { MovieCue } from "../renderer/movieFeed";
import type { ScreenAnchor } from "../renderer/movieStage";
import { buildArena, type ArenaBuild } from "./ArenaBuilder";
import { distanceForFrame, keepOnBoard, shotAt, type CameraPlan } from "./movieDirector";
import { PlannerOverlays3D } from "./PlannerOverlays3D";
import { Effects3D } from "./Effects3D";
import {
  grenadeFlightSeconds,
  hash01,
  headingYaw,
  landThrow,
  missileFlightSeconds,
  tileCenter,
  tracerFlightSeconds,
} from "./kinematics";
import {
  DEFAULT_ROBOT_FAMILY,
  loadModelLibrary,
  type ModelLibrary,
  type RobotFamily,
} from "./models";
import { RobotRig } from "./RobotRig";
import {
  GRAPHICS_QUALITIES,
  GRAPHICS_QUALITY_EVENT,
  GRAPHICS_QUALITY_KEY,
  graphicsPixelRatio,
  isGraphicsQuality,
  preferredGraphicsQuality,
} from "./quality";
import { ARENA_THEMES, DEFAULT_ARENA_THEME, type ArenaTheme, type ArenaThemeId } from "./themes";
import { urlNumber } from "./urlNumber";

/** A robot pose for the planner board (see `syncRobots`). */
export interface PlannedRobotPose {
  readonly id: string;
  readonly robotClass: RobotClass;
  readonly color: string;
  readonly position: TileCoord | "dock";
  readonly posture: Posture;
  readonly scanHeading: Heading;
  readonly hp?: number;
  readonly armor?: number;
}

export type CameraMode = "director" | "free" | "overview";

export interface RenderOptions {
  readonly animate: boolean;
  readonly speed: number;
  readonly reducedMotion: boolean;
  /** The movie jumped here: show it as it stands, with nothing playing out. */
  readonly jump?: boolean;
}

/** Scratch for `anchor`, which runs for every robot on every frame. */
const tmpAnchor = new THREE.Vector3();
/**
 * Slow motion starts this long after the blast: past the white flash, as the
 * turret flies clear and the fireball opens up.
 */
const KILL_HOLD_LEAD_SECONDS = 0.22;
/** The planner's quicker drop when a robot is first placed or rehearsed in. */
const PLANNER_DROP_SECONDS = 0.45;

const EXPLOSIVES: ReadonlySet<WeaponId> = new Set(["missile-launcher", "grenade-launcher"]);

const VignetteShader = {
  uniforms: {
    tDiffuse: { value: null },
    strength: { value: 0.32 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float strength;
    varying vec2 vUv;
    void main() {
      vec4 color = texture2D(tDiffuse, vUv);
      vec2 d = vUv - 0.5;
      float v = smoothstep(0.85, 0.25, length(d) * 1.25);
      color.rgb *= mix(1.0 - strength, 1.0, v);
      gl_FragColor = color;
    }
  `,
};

/** Camera height above the ground, in radians: following, and the whole arena. */
const FOLLOW_ELEVATION = 0.86;
const OVERVIEW_ELEVATION = 0.98;
/** Viewer seconds the camera takes to swing between two framings, roughly halved. */
const CAMERA_SMOOTH_SECONDS = 0.55;
/** Viewer seconds to hand the camera back after the viewer has moved it. */
const HAND_BACK_SECONDS = 0.9;

/** One value eased toward a goal without a jolt at either end (a critically damped spring). */
class Glide {
  value = 0;
  private velocity = 0;

  snap(goal: number): void {
    this.value = goal;
    this.velocity = 0;
  }

  update(goal: number, smooth: number, dt: number): void {
    const omega = 2 / smooth;
    const x = omega * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = this.value - goal;
    const push = (this.velocity + omega * change) * dt;
    this.velocity = (this.velocity - omega * push) * decay;
    this.value = goal + (change + push) * decay;
  }
}

/** Vertical sky gradient (zenith, mid, horizon) used as the scene background. */
const skyTexture = (stops: readonly [string, string, string]): THREE.Texture => {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 256;
  const context = canvas.getContext("2d");
  if (context !== null) {
    const gradient = context.createLinearGradient(0, 0, 0, 256);
    // The camera looks down on the arena, so only the top of the frame shows
    // sky: put the bright horizon band there and let it fall off into night.
    gradient.addColorStop(0, stops[1]);
    gradient.addColorStop(0.3, stops[2]);
    gradient.addColorStop(1, stops[0]);
    context.fillStyle = gradient;
    context.fillRect(0, 0, 4, 256);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
};

/** Keep 4x MSAA on geometry, resolving it once before full-screen image passes.
 * Multisampling bloom/AO/vignette quads adds bandwidth without adding edge detail.
 */
class AntialiasedScenePass extends RenderPass {
  private readonly target = new THREE.WebGLRenderTarget(1, 1, {
    samples: 4,
    type: THREE.HalfFloatType,
  });
  private readonly copy = new ShaderPass(CopyShader);

  constructor(scene: THREE.Scene, camera: THREE.Camera) {
    super(scene, camera);
    this.copy.material.blending = THREE.NoBlending;
    this.copy.material.depthTest = false;
    this.copy.material.depthWrite = false;
  }

  override setSize(width: number, height: number): void {
    this.target.setSize(width, height);
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
    deltaTime: number,
    maskActive: boolean,
  ): void {
    super.render(renderer, writeBuffer, this.target, deltaTime, maskActive);
    this.copy.render(renderer, readBuffer, this.target, deltaTime, maskActive);
  }

  override dispose(): void {
    this.target.dispose();
    this.copy.dispose();
  }
}

/** GTAO's normal pass ignores alphaTest, so alpha-card foliage would occlude as
 * solid quads. Objects flagged `userData.noAO` are hidden from that pass only.
 * Wraps the installed pass's runtime visibility hooks (`_overrideVisibility`
 * in three r186; the bundled typings still name them without the underscore). */
const hideFlaggedFromAO = (pass: GTAOPass): void => {
  const hooks = pass as unknown as {
    _overrideVisibility?: () => void;
    _restoreVisibility?: () => void;
  };
  const override = hooks._overrideVisibility?.bind(pass);
  const restore = hooks._restoreVisibility?.bind(pass);
  if (override === undefined || restore === undefined) return;
  const hidden: THREE.Object3D[] = [];
  hooks._overrideVisibility = () => {
    override();
    pass.scene.traverse((object) => {
      if (object.userData["noAO"] === true && object.visible) {
        object.visible = false;
        hidden.push(object);
      }
    });
  };
  hooks._restoreVisibility = () => {
    restore();
    for (const object of hidden) object.visible = true;
    hidden.length = 0;
  };
};

/**
 * Art upgrade: tiles are 75% larger relative to robots, so every robot stands
 * in clear floor. The board stays in tile units; robots are drawn at 1/1.75 of
 * their tile size and every default camera stands 1.75x closer, so robots keep
 * the owner's preferred 1.15 on-screen size and the arena grows past the
 * viewport (pan and zoom reach the rest). For review, `?tile=` sets the
 * growth and `?robotScale=` the on-screen robot size in today's units.
 */
const ART_TILE_ROOM = 1.75;
const ART_ROBOT_SIZE = 1.15;
const ART_ROBOT_GLOW = 0.4;
/** Optic lenses and eyes are a few pixels tall; far above the bloom threshold
 * they flare on frames that sample them and vanish on frames that miss them.
 * Below the threshold they read as steady coloured slits. */
const ART_OPTIC_EMISSION = 0.9;

/** Art upgrade: mirror-like robot steel catches every floodlight as glare;
 * a satin finish keeps form shading without hot specular flashes. */
const satinRobotMetal = (library: ModelLibrary | null): void => {
  const done = new Set<THREE.Material>();
  for (const model of library?.robots.values() ?? [])
    for (const part of Object.values(model))
      if (part instanceof THREE.Object3D)
        part.traverse((child) => {
          if (!(child instanceof THREE.Mesh)) return;
          for (const material of Array.isArray(child.material)
            ? child.material
            : [child.material]) {
            if (!(material instanceof THREE.MeshStandardMaterial) || done.has(material)) continue;
            done.add(material);
            if (material.name === "Steel" || material.name === "Gunmetal")
              material.roughness = Math.max(material.roughness, 0.5);
            if (material.name === "TeamPaint")
              material.roughness = Math.max(material.roughness, 0.5);
            if (material.name === "Optic")
              material.emissiveIntensity = Math.min(material.emissiveIntensity, ART_OPTIC_EMISSION);
          }
        });
};

/** Frame rate for pulsing route and target overlays while planning. */
const PLANNING_AMBIENT_FPS = 20;
/** Failed frames in a row, about half a second, before the scene gives up. */
const FAILED_FRAMES_LIMIT = 30;

export class BattleScene3D {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly ao: GTAOPass;
  private readonly environmentTarget: THREE.WebGLRenderTarget;
  private readonly controls: OrbitControls;
  private readonly effects = new Effects3D();
  private readonly rigs = new Map<string, RobotRig>();
  private readonly posed = new Map<string, TileCoord>();
  /** Planner robots last shown in the dock, so their deploy can drop in. */
  private readonly docked = new Set<string>();
  private readonly sun: THREE.DirectionalLight;
  private arena: ArenaBuild | null = null;
  private library: ModelLibrary | null = null;
  private frame = 0;
  private lastTime = 0;
  /** Opt-in local diagnostics, readable without accessing private match data. */
  private readonly diagnostics =
    typeof window !== "undefined" &&
    (new URLSearchParams(window.location.search).has("capture") ||
      new URLSearchParams(window.location.search).has("profile"));
  private frameSamples: number[] = [];
  private disposeGpuProfile: (() => void) | undefined;
  private interactionObserver: PerformanceObserver | undefined;
  private gpuFence: WebGLSync | null = null;
  private pendingCursorAt: number | undefined;
  private submittedCursorAt: number | undefined;
  private quality = preferredGraphicsQuality();
  private readonly qualityChanged = (event: Event) => {
    if (event instanceof StorageEvent && event.key !== null && event.key !== GRAPHICS_QUALITY_KEY)
      return;
    const requested = event instanceof CustomEvent ? event.detail : null;
    const next = isGraphicsQuality(requested) ? requested : preferredGraphicsQuality();
    if (next === this.quality) return;
    this.quality = next;
    this.frameSamples = [];
    this.resize();
  };
  /** Scene time, which a kill slows down; the player's beats run on it too. */
  private readonly clock = new MovieClock();
  /** Viewer time, for what must stay brisk in slow motion: the camera's kick. */
  private viewerNow = 0;
  private speed = 1;
  private reducedMotion = false;
  private renderedIndex: number | null = null;
  private cameraMode: CameraMode = "director";
  /** Arena art upgrade: default for rolled-out themes (see `arenaArtEnabled`). */
  private readonly art: boolean;
  private readonly tileRoom = urlNumber("tile", ART_TILE_ROOM, 1, 4);
  private readonly robotSize = urlNumber("robotScale", ART_ROBOT_SIZE, 0.5, 2);
  private plan: CameraPlan | null = null;
  /** Scene time at which the snapshot on screen came up. */
  private beatAt = 0;
  private readonly glide = {
    x: new Glide(),
    z: new Glide(),
    distance: new Glide(),
    elevation: new Glide(),
  };
  /** Take the next framing at once: the first picture, a jump, less motion. */
  private cutCamera = true;
  /** Where the viewer left the camera, and how much of that is still left. */
  private readonly handBack = {
    left: 0,
    position: new THREE.Vector3(),
    look: new THREE.Vector3(),
  };
  private readonly cameraGoal = new THREE.Vector3();
  private readonly lookGoal = new THREE.Vector3();
  /** The rigs' own health bars, which mark the spot above each robot. */
  private readonly healthBars = new Map<string, THREE.Object3D>();
  private hostSize = { width: 1, height: 1 };
  /** Called straight after each drawn frame. */
  onFrame: (() => void) | null = null;
  /** Told what the viewer sees, as they see it. */
  onCue: ((cue: MovieCue) => void) | null = null;
  /** Told each frame how fast the movie's time runs, 1 outside slow motion. */
  onPace: ((pace: number) => void) | null = null;
  /** Shake offset applied around one render, then removed. */
  private readonly shakeOffset = new THREE.Vector3();
  private readonly lookCurrent = new THREE.Vector3();
  private disposed = false;
  private readonly beams: THREE.Mesh[] = [];
  private readonly scheduled: { at: number; run: () => void }[] = [];
  /** Capture mode: no rAF loop; frames advance only through `advance()`. */
  private manualClock = false;
  private namesOverlaid = false;
  onCameraModeChange: ((mode: CameraMode) => void) | null = null;
  /** The scene cannot be drawn any more and has stopped; show something else. */
  onFailure: ((error: unknown) => void) | null = null;
  /** Frames that failed since the last one that was drawn. */
  private failedFrames = 0;

  private readonly theme: ArenaTheme;
  private robotFamily: RobotFamily = DEFAULT_ROBOT_FAMILY;
  private motes: THREE.Points | null = null;
  private readonly ghosts: RobotRig[] = [];
  private cameraTween: {
    fromPos: THREE.Vector3;
    fromTarget: THREE.Vector3;
    toPos: THREE.Vector3;
    toTarget: THREE.Vector3;
    start: number;
    duration: number;
  } | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private viewInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  /** Where `planView` last sent the camera. */
  private planPose: CameraPose | null = null;
  private readonly floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  /**
   * While planning nothing moves on its own, so frames are drawn on demand:
   * after input, overlay or robot changes, camera motion, and at a low
   * ambient rate for pulsing overlays. Drawing every frame kept integrated
   * GPUs saturated, which queued pointer input and made the cursor trail.
   */
  private planning = false;
  private drawRequested = true;
  private drawUntil = 0;
  private shadowsUntil = 0;
  private lastDraw = -Infinity;
  private overlayVersion = -1;
  /** Planner overlays (routes, heatmaps, wedges) projected onto the floor. */
  readonly overlays = new PlannerOverlays3D();
  readonly targetingOverlays = new PlannerOverlays3D();
  readonly aimOverlays = new PlannerOverlays3D();

  private readonly forces: ImpactForces;
  /** Tick of the last kill that got slow motion, so holds never stack. */
  private lastHeldTick: number | null = null;
  /** Review dial: 0 for no slow motion on kills, up to 1 for the full length. */
  private readonly killHold = urlNumber("killHold", 1, 0, 1);

  private constructor(
    private readonly host: HTMLElement,
    private readonly state: MatchState,
    private readonly timeline: MovieTimeline,
    themeId: ArenaThemeId,
  ) {
    this.forces = buildImpactForces(timeline);
    this.theme = ARENA_THEMES[themeId];
    this.art = arenaArtEnabled(themeId, window.location.search);
    const theme = this.theme;
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: new URLSearchParams(window.location.search).has("capture"),
    });
    this.renderer.shadowMap.enabled = true;
    // RenderPass and GTAO both render the scene. Refresh shadows once per frame,
    // then reuse that identical map for the normal/AO pass.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = theme.exposure;
    this.canvas = this.renderer.domElement;
    this.canvas.dataset.movieCanvas = "true";
    this.canvas.dataset.movieRenderer = "3d";
    if (this.diagnostics) {
      const gl = this.renderer.getContext();
      const debug = gl.getExtension("WEBGL_debug_renderer_info");
      this.canvas.dataset.gpu = String(
        gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
      );
      this.renderer.info.autoReset = false;
      if (
        typeof PerformanceObserver !== "undefined" &&
        PerformanceObserver.supportedEntryTypes.includes("event")
      ) {
        this.interactionObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.name !== "keydown" && entry.name !== "click") continue;
            // Event Timing includes browser input delay, handling, and the next
            // presentation. Browsers quantize duration to 8 ms for privacy.
            this.canvas.dataset.inputPaintMs = String(entry.duration);
            this.canvas.dataset.inputEvent = entry.name;
            const timing = entry as PerformanceEventTiming;
            this.canvas.dataset.inputDelayMs = (timing.processingStart - timing.startTime).toFixed(
              1,
            );
            this.canvas.dataset.inputHandlerMs = (
              timing.processingEnd - timing.processingStart
            ).toFixed(1);
          }
        });
        this.interactionObserver.observe({
          type: "event",
          durationThreshold: 16,
        } as PerformanceObserverInit);
      }
    }
    this.canvas.setAttribute("aria-label", "RoboArena 3D turn movie");
    this.canvas.setAttribute("role", "img");
    this.canvas.style.display = "block";
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    host.appendChild(this.canvas);

    const { width, height } = state.arena;
    this.camera = new THREE.PerspectiveCamera(38, 16 / 10, 0.1, 400);
    this.camera.position.set(width / 2, Math.max(width, height) * 0.95, height * 1.32);
    this.lookCurrent.set(width / 2, 0, height / 2);
    this.camera.lookAt(this.lookCurrent);

    this.scene.background = skyTexture(theme.sky);
    this.scene.fog = new THREE.Fog(
      theme.fog.color,
      Math.max(theme.fog.near, Math.max(width, height) * 1.1),
      Math.max(theme.fog.far, Math.max(width, height) * 3),
    );
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const environment = new RoomEnvironment();
    this.environmentTarget = pmrem.fromScene(environment, 0.04);
    this.scene.environment = this.environmentTarget.texture;
    environment.dispose();
    this.scene.environmentIntensity = theme.environment;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight(theme.hemi.sky, theme.hemi.ground, theme.hemi.intensity);
    this.scene.add(hemi);
    this.sun = new THREE.DirectionalLight(theme.sun.color, theme.sun.intensity);
    const sunDistance = 30;
    this.sun.position.set(
      width / 2 + Math.cos(theme.sun.azimuth) * Math.cos(theme.sun.elevation) * sunDistance,
      Math.sin(theme.sun.elevation) * sunDistance,
      height / 2 + Math.sin(theme.sun.azimuth) * Math.cos(theme.sun.elevation) * sunDistance,
    );
    this.sun.target.position.set(width / 2, 0, height / 2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const span = Math.max(width, height) * 0.8;
    Object.assign(this.sun.shadow.camera, {
      left: -span,
      right: span,
      top: span,
      bottom: -span,
      near: 1,
      far: 90,
    });
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.sun, this.sun.target);
    const rim = new THREE.DirectionalLight(theme.rim.color, theme.rim.intensity);
    rim.position.set(width + 10, 14, height + 12);
    rim.target.position.set(width / 2, 0, height / 2);
    this.scene.add(rim, rim.target);
    this.scene.add(this.effects.group);
    this.scene.add(this.overlays.group);
    this.scene.add(this.targetingOverlays.group, this.aimOverlays.group);

    this.composer = new EffectComposer(
      this.renderer,
      new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }),
    );
    this.composer.addPass(new AntialiasedScenePass(this.scene, this.camera));
    // Ambient occlusion grounds robots and props: contact shadows in every crease.
    this.ao = new GTAOPass(this.scene, this.camera, 1, 1);
    hideFlaggedFromAO(this.ao);
    this.ao.blendIntensity = 0.9;
    this.ao.updateGtaoMaterial({ radius: 0.5, distanceExponent: 1.5, thickness: 1, scale: 1 });
    this.composer.addPass(this.ao);
    // Art upgrade: bloom only for genuine light sources, not sunlit highlights.
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(1, 1),
      this.art ? theme.bloom.strength * 0.7 : theme.bloom.strength,
      theme.bloom.radius,
      this.art ? Math.max(theme.bloom.threshold, 0.96) : theme.bloom.threshold,
    );
    this.composer.addPass(this.bloom);
    const vignette = new ShaderPass(VignetteShader);
    vignette.uniforms["strength"]!.value = theme.vignette;
    this.composer.addPass(vignette);
    this.composer.addPass(new OutputPass());
    if (new URLSearchParams(window.location.search).has("gpuProfile")) this.profileGpuPasses();

    this.controls = new OrbitControls(this.camera, this.canvas);
    // No inertia: the view stops when the drag ends. Damping decays per
    // update, and draw-on-demand updates an idle scene far below 60 fps, so a
    // short drag kept gliding for seconds.
    this.controls.enableDamping = false;
    // Plain drag pans across the (now larger than the screen) arena; rotating
    // takes the right button or two fingers, and the wheel or pinch zooms.
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    this.controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
    this.controls.screenSpacePanning = false;
    this.controls.maxPolarAngle = Math.PI * 0.46;
    this.controls.minDistance = 3 / (this.art ? this.tileRoom : 1);
    this.controls.maxDistance = Math.max(width, height) * 2.2;
    this.controls.target.copy(this.lookCurrent);
    this.controls.addEventListener("start", () => this.setCameraMode("free"));
    this.controls.addEventListener("change", () => {
      this.fitPlanningDepth();
      this.requestDraw();
    });
    window.addEventListener(GRAPHICS_QUALITY_EVENT, this.qualityChanged);
    window.addEventListener("storage", this.qualityChanged);
  }

  /** Asks for a fresh frame, and keeps drawing for `seconds` while things settle. */
  private requestDraw(seconds = 0): void {
    this.drawRequested = true;
    this.drawUntil = Math.max(this.drawUntil, this.now + seconds);
  }

  /** Loads models, builds the arena and starts the render loop. */
  static async create(
    host: HTMLElement,
    state: MatchState,
    timeline: MovieTimeline,
    options: {
      readonly manualClock?: boolean;
      readonly theme?: ArenaThemeId;
      readonly robotFamily?: RobotFamily;
      /** Name tags with health are drawn over the picture (see `anchorOf`). */
      readonly namesOverlaid?: boolean;
    } = {},
  ): Promise<BattleScene3D> {
    const scene = new BattleScene3D(host, state, timeline, options.theme ?? DEFAULT_ARENA_THEME);
    scene.robotFamily = options.robotFamily ?? DEFAULT_ROBOT_FAMILY;
    if (options.manualClock === true) scene.manualClock = true;
    scene.namesOverlaid = options.namesOverlaid === true;
    try {
      await scene.initialize();
    } catch (error) {
      scene.dispose();
      throw error;
    }
    return scene;
  }

  private async initialize(): Promise<void> {
    this.library = await loadModelLibrary(this.theme.id, this.robotFamily);
    if (this.disposed) return;
    this.arena = buildArena(
      this.state.arena,
      this.library,
      this.renderer,
      this.theme,
      this.art,
      this.art
        ? {
            robotScale: this.robotSize / this.tileRoom,
            tileWalls: new URLSearchParams(window.location.search).get("walls") === "tile",
            blockLowWalls: new URLSearchParams(window.location.search).get("lowWall") === "block",
          }
        : null,
    );
    this.scene.add(this.arena.group);
    if (this.theme.floodlights !== null) this.addFloodlightBeams(this.arena.floodlights);
    // Art upgrade: no drifting motes; constant twinkle across the board distracts.
    if (!this.art) this.addMotes();
    if (this.art) satinRobotMetal(this.library);
    // Warm up the hover material too: first input must not compile its shader.
    this.resize();
    this.overlays.setCursor({ x: 0, y: 0 }, "#e8ffd0");
    await this.renderer.compileAsync(this.scene, this.camera);
    this.overlays.setCursor(null, "#e8ffd0");
    if (this.disposed) return;
    this.lastTime = performance.now() / 1000;
    if (this.manualClock) return;
    const loop = () => {
      if (this.disposed) return;
      this.frame = requestAnimationFrame(loop);
      try {
        this.tick();
      } catch (error) {
        this.frameFailed(error);
      }
    };
    this.frame = requestAnimationFrame(loop);
  }

  private addFloodlightBeams(lights: readonly THREE.Vector3[]): void {
    if (this.arena === null) return;
    const center = this.arena.center;
    for (const light of lights) {
      const length = light.distanceTo(center) * 0.9;
      const geometry = new THREE.ConeGeometry(2.6, length, 24, 1, true);
      geometry.translate(0, -length / 2, 0);
      const flood = this.theme.floodlights;
      const material = this.art
        ? beamMaterial(flood?.color ?? 0xfff1d0, flood?.beam ?? 0.022)
        : new THREE.MeshBasicMaterial({
            color: flood?.color ?? 0xfff1d0,
            transparent: true,
            opacity: flood?.beam ?? 0.022,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide,
          });
      const beam = new THREE.Mesh(geometry, material);
      beam.position.copy(light);
      beam.lookAt(center);
      beam.rotateX(-Math.PI / 2);
      this.scene.add(beam);
      this.beams.push(beam);
      const spot = new THREE.SpotLight(
        flood?.color ?? 0xfff0d8,
        flood?.intensity ?? 10,
        length * 1.6,
        0.5,
        0.9,
        1.2,
      );
      spot.position.copy(light);
      spot.target.position.copy(center);
      this.scene.add(spot, spot.target);
    }
  }

  /** Slow drifting motes (dust, embers, data sparks) that give the air depth. */
  private addMotes(): void {
    const motes = this.theme.motes;
    if (motes === null) return;
    const { width, height } = this.state.arena;
    const positions = new Float32Array(motes.count * 3);
    for (let i = 0; i < motes.count; i += 1) {
      positions[i * 3] = hash01("mote-x", i) * (width + 8) - 4;
      positions[i * 3 + 1] = 0.2 + hash01("mote-y", i) * 4;
      positions[i * 3 + 2] = hash01("mote-z", i) * (height + 8) - 4;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      color: motes.color,
      size: motes.additive ? 0.06 : 0.05,
      transparent: true,
      opacity: motes.additive ? 0.8 : 0.55,
      depthWrite: false,
      blending: motes.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.motes = new THREE.Points(geometry, material);
    this.motes.frustumCulled = false;
    this.scene.add(this.motes);
  }

  setCameraMode(mode: CameraMode): void {
    if (mode === this.cameraMode) return;
    this.handBack.left = 1;
    this.handBack.position.copy(this.camera.position);
    this.handBack.look.copy(this.lookCurrent);
    this.cameraMode = mode;
    this.controls.enabled = true;
    if (mode !== "free") {
      this.cutCamera = true;
      this.controls.target.copy(this.lookCurrent);
    }
    this.onCameraModeChange?.(mode);
  }

  /** The movie's shots for this turn, planned ahead (see `movieDirector`). */
  setCameraPlan(plan: CameraPlan): void {
    this.plan = plan;
  }

  /** Movie seconds, at 1x, of the picture on screen. */
  private get movieSeconds(): number {
    const times = this.plan?.times ?? [];
    const from = times[this.renderedIndex ?? 0] ?? 0;
    const to = times[(this.renderedIndex ?? 0) + 1] ?? from;
    return Math.min(to, from + (this.now - this.beatAt) * this.speed);
  }

  /** Moves the camera toward (factor < 1) or away from its look target. */
  dolly(factor: number): void {
    this.setCameraMode("free");
    const offset = this.camera.position.clone().sub(this.controls.target).multiplyScalar(factor);
    const distance = THREE.MathUtils.clamp(
      offset.length(),
      this.controls.minDistance,
      this.controls.maxDistance,
    );
    this.camera.position.copy(this.controls.target).add(offset.setLength(distance));
    this.requestDraw();
  }

  get mode(): CameraMode {
    return this.cameraMode;
  }

  /** Opt-in latency evidence for the cursor's submitted GPU frame. */
  recordCursorInput(at: number): void {
    if (this.diagnostics) this.pendingCursorAt = at;
  }

  resize(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.hostSize = { width, height };
    const ratio = graphicsPixelRatio(this.quality, width, height, window.devicePixelRatio);
    this.renderer.setPixelRatio(ratio);
    this.composer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    this.composer.setSize(width, height);
    const aoScale = GRAPHICS_QUALITIES[this.quality].aoScale;
    this.ao.setSize(
      Math.max(1, Math.floor(width * ratio * aoScale)),
      Math.max(1, Math.floor(height * ratio * aoScale)),
    );
    this.canvas.dataset.graphicsQuality = this.quality;
    this.bloom.resolution.set(width, height);
    this.camera.aspect = width / height;
    const { top, right, bottom, left } = this.viewInsets;
    // Shift the lens centre into the area not covered by overlaid UI.
    if (top + right + bottom + left > 0)
      this.camera.setViewOffset(
        width,
        height,
        (right - left) / 2,
        (bottom - top) / 2,
        width,
        height,
      );
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.requestDraw();
  }

  /** CSS pixels of the canvas hidden behind overlaid UI; framing avoids them. */
  setViewInsets(insets: { top: number; right: number; bottom: number; left: number }): void {
    this.viewInsets = { ...insets };
    this.resize();
  }

  private rigFor(
    id: string,
    robot: Pick<MovieSnapshot["robots"][string], "robotClass" | "teamColor">,
  ): RobotRig | undefined {
    const existing = this.rigs.get(id);
    if (existing !== undefined) return existing;
    const model = this.library?.robots.get(robot.robotClass);
    if (model === undefined) return undefined;
    const rig = new RobotRig(
      id,
      model,
      robot.teamColor,
      {
        onFootfall: (at, heavy) => {
          if (!this.reducedMotion) this.effects.footfall(at, heavy);
        },
        onDetachTurret: (turret, velocity) => {
          const from = turret.getWorldPosition(new THREE.Vector3());
          const standing = [...this.rigs.values()]
            .filter((other) => other.id !== id && other.root.visible && !other.destroyed)
            .map((other) => other.groundPosition());
          const { x, z } = landThrow(
            from,
            velocity,
            (tx, tz) => this.obstructed(tx, tz),
            [...(this.arena?.crates ?? []), ...standing],
            (this.forces.killingBlows.get(id)?.away ?? null) === null,
          );
          this.effects.throwPart(turret, new THREE.Vector3(x, velocity.y, z));
        },
      },
      this.art ? this.theme.robotGlow * ART_ROBOT_GLOW : this.theme.robotGlow,
      this.art ? this.robotSize / this.tileRoom : undefined,
    );
    this.rigs.set(id, rig);
    this.scene.add(rig.root);
    const bar = rig.root.children.find((child) => child instanceof THREE.Sprite);
    if (bar !== undefined) {
      this.healthBars.set(id, bar);
      // The movie's name tags carry the health; the planner still uses the bars.
      if (this.namesOverlaid && bar instanceof THREE.Sprite) bar.material.visible = false;
    }
    return rig;
  }

  private worldOf(tile: TileCoord, y = 0.35): THREE.Vector3 {
    const centre = tileCenter(tile);
    return new THREE.Vector3(centre.x, y, centre.z);
  }

  /** True when a point is inside the picture, clear of its very edge. */
  private inView(point: THREE.Vector3): boolean {
    this.camera.updateMatrixWorld();
    const at = point.clone().project(this.camera);
    return Math.abs(at.x) < 0.95 && Math.abs(at.y) < 0.95 && at.z < 1;
  }

  /** True where a thrown turret could not lie: walls, rubble, off the board. */
  private obstructed(x: number, z: number): boolean {
    const terrain = this.state.arena.tiles[Math.floor(z)]?.[Math.floor(x)]?.terrain;
    return terrain === undefined || terrain === "wall" || terrain === "low-wall";
  }

  /** Seconds the scene has played: slow in a kill hold, late when frames are skipped. */
  get now(): number {
    return this.clock.now;
  }

  /**
   * Runs `run` after `seconds` of scene time, so a kill's slow motion holds the
   * movie as well. Returns a function that cancels it.
   */
  startBeat(seconds: number, run: () => void): () => void {
    return this.clock.startBeat(seconds, run);
  }

  private after(seconds: number, run: () => void): void {
    if (seconds <= 0) run();
    else this.scheduled.push({ at: this.now + seconds, run });
  }

  /** Presents snapshot `index`; `animate` plays the beat, otherwise it snaps. */
  render(index: number, options: RenderOptions): void {
    const snapshot = this.timeline.snapshots[index];
    if (snapshot === undefined || this.library === null) return;
    const advanced =
      options.jump !== true && this.renderedIndex !== null && index === this.renderedIndex + 1;
    const previous =
      this.renderedIndex === null ? undefined : this.timeline.snapshots[this.renderedIndex];
    this.renderedIndex = index;
    this.speed = Math.max(0.01, options.speed);
    this.reducedMotion = options.reducedMotion;
    const animate = options.animate && advanced && !options.reducedMotion;
    const secs = (seconds: number) => seconds / this.speed;

    if (!advanced) {
      this.clock.release();
      this.lastHeldTick = null;
      this.effects.clear();
      this.scheduled.length = 0;
      this.effects.clearDecals();
      if (this.cameraMode !== "free") this.cutCamera = true;
    }
    this.beatAt = this.now;

    // Robots: visibility, posture, scan heading, position, HP, death.
    for (const rig of this.rigs.values()) rig.visible = false;
    for (const robot of Object.values(snapshot.robots)) {
      const rig = this.rigFor(robot.id, robot);
      if (rig === undefined) continue;
      const before = previous?.robots[robot.id];
      rig.visible = robot.position !== "dock";
      rig.root.visible = rig.visible;
      if (robot.position === "dock") continue;
      rig.setHp(robot.hp, robot.armor);
      if (robot.hp !== 0) rig.setPosture(robot.posture, animate);
      rig.setScanYaw(headingYaw(robot.scanHeading), animate);
      const from = before?.position;
      const plan =
        animate && from !== undefined && from !== "dock"
          ? planMovement(from, robot.position, this.speed)
          : null;
      if (plan !== null) {
        rig.moveTo(
          robot.position,
          plan.durationMs / 1000,
          plan.kind === "double-straight",
          this.now,
        );
      } else if (
        !animate ||
        from === undefined ||
        from === "dock" ||
        from.x !== robot.position.x ||
        from.y !== robot.position.y
      ) {
        rig.place(robot.position, this.now);
      }
      if (!animate) {
        if (!robot.destroyed && rig.destroyed) this.effects.releaseThrown(rig.turret);
        const blow = this.forces.killingBlows.get(robot.id) ?? null;
        rig.setDestroyed(robot.destroyed, false, blow);
      }
      if (robot.destroyed && !animate && rig.destroyed) {
        // Keep wrecks smouldering when the viewer lands on a later tick.
        const at = () => rig.chestWorld();
        this.effects.burn(at, this.now + 6, 0.6);
      }
    }
    // Robots missing from the snapshot (lost from sight) disappear.
    for (const [id, rig] of this.rigs) {
      if (snapshot.robots[id] === undefined) rig.root.visible = false;
    }

    // Armed bombs hold their tiles until the snapshot that sees them explode.
    this.effects.syncBombs(
      snapshot.bombs.map((bomb) => ({ id: bomb.id, at: this.worldOf(bomb.at, 0) })),
    );

    if (advanced) this.announce(index, secs);
    if (options.reducedMotion) return;
    this.playEvents(this.timeline.eventsByTick.get(snapshot.tick) ?? [], snapshot, animate, secs);
  }

  /** Tells listeners what this beat shows, each thing as the viewer sees it. */
  private announce(index: number, secs: (seconds: number) => number): void {
    if (this.onCue === null) return;
    for (const { cue, delay } of cuesForBeat(this.timeline, index))
      this.after(secs(delay), () => this.onCue?.(cue));
  }

  /**
   * Plays the opening snapshot's beat when playback starts on it. The first
   * snapshot is shown statically on load, so without this its tick-0 events
   * (every robot deploying, under rules revision 5) would never animate.
   */
  playOpening(speed: number): void {
    if (this.renderedIndex !== 0) return;
    const snapshot = this.timeline.snapshots[0];
    if (snapshot === undefined) return;
    this.speed = Math.max(0.01, speed);
    const secs = (seconds: number) => seconds / this.speed;
    this.beatAt = this.now;
    this.announce(0, secs);
    if (this.reducedMotion) return;
    this.playEvents(this.timeline.eventsByTick.get(snapshot.tick) ?? [], snapshot, true, secs);
  }

  private playEvents(
    events: readonly ParticipantResolutionEvent[],
    snapshot: MovieSnapshot,
    animate: boolean,
    secs: (seconds: number) => number,
  ): void {
    const launches = new Map<string, number>();
    const flightByShot = new Map<string, number>();
    const rigOf = (id: string) => this.rigs.get(id);

    for (const event of events) {
      if (event.kind !== "projectile-launched") continue;
      const tiles = Math.hypot(event.target.x - event.from.x, event.target.y - event.from.y);
      // A projectile that lands on a later tick (rules revision 4) flies until
      // then; its impact event plays on arrival with no further delay.
      const seconds =
        projectileFlightSeconds(this.timeline.projectileImpactTicks, event) ??
        (event.weapon === "missile-launcher"
          ? missileFlightSeconds(tiles)
          : event.weapon === "grenade-launcher"
            ? grenadeFlightSeconds(tiles)
            : tracerFlightSeconds(tiles));
      launches.set(event.projectileId, secs(seconds));
      // Shot numbers repeat: only a round that also lands now delays its result.
      if (landsBy(this.timeline, event.projectileId, event.tick))
        flightByShot.set(`${event.shooterId}#${event.shotIndex}`, secs(seconds));
    }

    for (const event of events) {
      switch (event.kind) {
        case "fired": {
          const rig = rigOf(event.shooterId);
          if (rig === undefined) break;
          rig.snapAim(this.worldOf(event.target));
          break;
        }
        case "projectile-launched": {
          const rig = rigOf(event.shooterId);
          const to = this.worldOf(event.target, 0.3);
          const from = rig?.muzzleWorld(event.shotIndex) ?? this.worldOf(event.from, 0.5);
          const flight = launches.get(event.projectileId) ?? secs(0.2);
          const heavy = EXPLOSIVES.has(event.weapon);
          if (animate) {
            const stagger = secs((event.shotIndex % 3) * 0.05);
            this.after(stagger, () => {
              const muzzle = rig?.muzzleWorld(event.shotIndex) ?? from;
              this.effects.muzzleFlash(muzzle, to.clone().sub(muzzle), heavy);
              rig?.fireKick(heavy);
              if (event.weapon === "missile-launcher") {
                this.effects.launchMissile(muzzle, to.setY(0.15), flight, () => undefined);
              } else if (event.weapon === "grenade-launcher") {
                this.effects.lobGrenade(muzzle, to.setY(0.1), flight, () => undefined);
              } else {
                const color =
                  event.weapon === "auto-rifle"
                    ? 0xffb060
                    : event.weapon === "burst-gun"
                      ? 0x9fe8ff
                      : 0xffe3a0;
                this.effects.tracer(muzzle, to, flight, color);
              }
            });
          }
          break;
        }
        case "projectile-impacted": {
          const delay = launches.get(event.projectileId) ?? 0;
          const at = this.worldOf(event.target, 0.15);
          this.after(animate ? delay : 0, () => {
            if (event.outcome === "blast" || EXPLOSIVES.has(event.weapon)) {
              this.effects.explosion(at, event.weapon === "missile-launcher" ? 1.1 : 0.9);
            } else if (event.outcome === "miss") {
              this.effects.dust(at.setY(0.05), 0.8);
            }
          });
          break;
        }
        case "shot-missed": {
          if (event.reason === "out-of-range" || event.reason === "no-target") break;
          const delay = flightByShot.get(`${event.shooterId}#${event.shotIndex}`) ?? 0;
          const jitter = (hash01(`${event.shooterId}${event.tick}`, event.shotIndex) - 0.5) * 0.7;
          const at = this.worldOf(event.target, 0.05).add(
            new THREE.Vector3(jitter, 0, -jitter * 0.6),
          );
          if (animate) this.after(delay, () => this.effects.dust(at, 0.6));
          break;
        }
        case "damaged": {
          const rig = rigOf(event.targetId);
          if (rig === undefined) break;
          const force = this.forces.byEvent.get(event);
          const delay = flightByShot.get(`${event.sourceId ?? "?"}#${event.shotIndex}`) ?? 0;
          if (!animate || force === undefined) break;
          this.after(delay, () => {
            if (event.damageKind === "direct") {
              const back =
                force.away === null ? null : new THREE.Vector3(-force.away.x, 0, -force.away.y);
              this.effects.hitSparks(rig.chestWorld(), back, force.strength / TYPICAL_IMPACT);
            }
            if (event.damageKind === "zap") this.effects.zapArc(rig.chestWorld());
            rig.flinch(force.away, force.strength);
          });
          break;
        }
        case "destroyed": {
          const rig = rigOf(event.robotId);
          if (rig === undefined) break;
          // Deaths land after whatever shot caused them reaches the robot.
          let delay = 0;
          for (const other of events) {
            if (other.kind === "damaged" && other.targetId === event.robotId) {
              delay = Math.max(
                delay,
                flightByShot.get(`${other.sourceId ?? "?"}#${other.shotIndex}`) ?? 0,
              );
            }
          }
          const blow = this.forces.killingBlows.get(event.robotId) ?? null;
          if (!animate) {
            rig.setDestroyed(true, false, blow);
            break;
          }
          this.after(delay + secs(0.08), () => {
            const at = rig.chestWorld();
            // Lit from above the thrown turret, which would otherwise graze the light.
            this.effects.explosion(at, 1.35, 1.2);
            rig.setDestroyed(true, true, blow);
            this.effects.burn(() => rig.chestWorld(), this.now + 14, 1);
            if (mayHold(event.tick, this.lastHeldTick) && this.inView(at)) {
              this.lastHeldTick = event.tick;
              this.after(secs(KILL_HOLD_LEAD_SECONDS), () =>
                this.clock.hold(killHoldSeconds(this.speed) * this.killHold),
              );
            }
          });
          break;
        }
        case "scan-target-acquired": {
          const target = rigOf(event.targetId);
          if (target !== undefined && animate)
            this.effects.lockOn(target.groundPosition().setY(0.04));
          break;
        }
        case "zapped":
          if (animate) this.effects.zapArc(this.worldOf(event.at, 0.35));
          break;
        case "bomb-placed":
          if (animate) this.effects.footfall(this.worldOf(event.at, 0), false);
          break;
        case "bomb-exploded": {
          const at = this.worldOf(event.at, 0.15);
          if (!animate) break;
          this.effects.explosion(at, 2);
          break;
        }
        case "self-destructed": {
          // The Time Bomb's blast, a touch larger: the robot is the bomb.
          const at = this.worldOf(event.at, 0.35);
          if (!animate) break;
          this.effects.explosion(at, 2.4);
          break;
        }
        case "enemy-lost":
          if (animate) this.effects.ghostMarker(this.worldOf(event.lastSeenAt, 0.03));
          break;
        case "last-known-marker":
          if (animate) this.effects.ghostMarker(this.worldOf(event.at, 0.03));
          break;
        case "deployed": {
          const rig = rigOf(event.robotId);
          if (rig !== undefined && animate) {
            // Drop-in from the sky through a beacon, with a heavy landing.
            const at = this.worldOf(event.to, 0);
            const color = snapshot.robots[event.robotId]?.teamColor ?? 0x6fe0ff;
            const fall = secs(DEPLOY_DROP_SECONDS);
            rig.dropIn(event.to, fall, this.now);
            this.effects.deployBeam(at, color, fall);
            this.after(fall, () => this.effects.deployLanding(at, color));
          }
          break;
        }
        default:
          break;
      }
    }
    void snapshot;
  }

  /**
   * Deterministic frame stepping for automated captures: software GL in CI is
   * far too slow for real-time playback, so tests advance scene time in fixed
   * steps and render once at the end.
   */
  enableManualClock(): void {
    this.manualClock = true;
    cancelAnimationFrame(this.frame);
  }

  advance(seconds: number, step = 1 / 60): void {
    for (let t = 0; t < seconds - 1e-6; t += step) this.tick(step, false);
    this.renderer.shadowMap.needsUpdate = true;
    this.composer.render(step);
  }

  /** Faces a live robot's chassis toward a world yaw (planner poses). */
  faceRobot(id: string, yaw: number): void {
    this.rigs.get(id)?.faceYaw(yaw, false);
  }

  /** Host-relative CSS pixel position of a point above a tile (HTML anchoring). */
  screenOf(tile: TileCoord, height = 0.8): { x: number; y: number } {
    const point = this.worldOf(tile, height).project(this.camera);
    const rect = this.host.getBoundingClientRect();
    return { x: ((point.x + 1) / 2) * rect.width, y: ((1 - point.y) / 2) * rect.height };
  }

  /** Where a world point was in the last drawn picture (overwrites `point`). */
  private anchor(point: THREE.Vector3): ScreenAnchor {
    const { width, height } = this.hostSize;
    const depth = tmpAnchor.copy(point).applyMatrix4(this.camera.matrixWorldInverse).z;
    point.project(this.camera);
    const tile = height / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * Math.max(0.1, -depth));
    return {
      x: ((point.x + 1) / 2) * width,
      y: ((1 - point.y) / 2) * height,
      tile,
      inside: Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1 && depth < 0,
    };
  }

  /** Just above a robot, for its name tag; null while it is not drawn. */
  anchorOf(robotId: string): ScreenAnchor | null {
    const bar = this.healthBars.get(robotId);
    if (bar === undefined || this.rigs.get(robotId)?.root.visible !== true) return null;
    return this.anchor(bar.getWorldPosition(new THREE.Vector3()));
  }

  pointOf(tile: TileCoord): ScreenAnchor {
    return this.anchor(this.worldOf(tile, 0.35));
  }

  /** Adds a hologram of a robot class at a tile: a planned destination. */
  addGhost(
    robotClass: RobotClass,
    color: string,
    tile: TileCoord,
    yaw: number,
    posture: Posture = "upright",
    opacity = 0.32,
  ): void {
    const model = this.library?.robots.get(robotClass);
    if (model === undefined) return;
    const ghost = new RobotRig(`ghost-${this.ghosts.length}`, model, color, {}, 0);
    ghost.place(tile, this.now);
    ghost.faceYaw(yaw, false);
    ghost.setScanYaw(yaw, false);
    ghost.setPosture(posture, false);
    ghost.makeHologram(color, opacity);
    this.ghosts.push(ghost);
    this.scene.add(ghost.root);
  }

  clearGhosts(): void {
    for (const ghost of this.ghosts) ghost.dispose();
    this.ghosts.length = 0;
  }

  /**
   * Planner camera presets. "top" looks straight down through a narrow lens so
   * the grid stays square; "tilt" leans back 35 degrees to read cover; "orbit"
   * also turns freely. `quarter` rotates the board in 90 degree steps (0 =
   * engine North at the top of the screen). With a `region` the view opens
   * close up on it (`tileRoom` times nearer than the whole board, backed off
   * only if the region needs it); null shows the whole board.
   */
  planView(
    view: PlannerCameraView,
    quarter = 0,
    animate = true,
    region: GroundRect | null = null,
  ): void {
    this.setCameraMode("free");
    const controls = this.controls;
    const orbit = view === "orbit";
    controls.enableRotate = orbit;
    controls.zoomToCursor = !orbit;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: orbit ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN,
    };
    controls.touches = {
      ONE: THREE.TOUCH.PAN,
      TWO: orbit ? THREE.TOUCH.DOLLY_ROTATE : THREE.TOUCH.DOLLY_PAN,
    };
    controls.screenSpacePanning = !orbit;
    this.setFov(PLANNER_LENS[view].fov);
    const { distance, target } = frameBoard({
      board: this.state.arena,
      canvas: { width: this.host.clientWidth, height: this.host.clientHeight },
      insets: this.viewInsets,
      view,
      quarter,
      region: this.art ? region : null,
      closeUp: this.tileRoom,
    });
    controls.maxDistance = Math.max(controls.maxDistance, distance * 1.2);
    // Straight down, the tiny polar offset toward `yaw` keeps that edge at the
    // bottom of the screen, so board North stays up for quarter 0.
    const polar = Math.max(0.0005, PLANNER_LENS[view].polar);
    const yaw = (quarter * Math.PI) / 2;
    const position = new THREE.Vector3(
      target.x + Math.sin(yaw) * Math.sin(polar) * distance,
      Math.cos(polar) * distance,
      target.z + Math.cos(yaw) * Math.sin(polar) * distance,
    );
    const lookAt = new THREE.Vector3(target.x, 0, target.z);
    this.planPose = { position: position.clone(), target: lookAt.clone() };
    this.moveCamera(position, lookAt, animate);
    this.fitPlanningDepth();
  }

  /** Keeps depth precise at any planning height; the movie's camera stays as it is. */
  private fitPlanningDepth(): void {
    if (this.planPose === null) return;
    const near = nearPlaneAt(this.camera.position.distanceTo(this.controls.target));
    if (Math.abs(near - this.camera.near) < near * 0.02) return;
    this.camera.near = near;
    this.camera.updateProjectionMatrix();
  }

  /** Whether the planning camera is where `planView` left it, not moved by the player since. */
  get planViewUntouched(): boolean {
    return (
      this.planPose !== null &&
      stillFramed({ position: this.camera.position, target: this.controls.target }, this.planPose)
    );
  }

  private moveCamera(position: THREE.Vector3, target: THREE.Vector3, animate: boolean): void {
    if (!animate || this.reducedMotion) {
      this.cameraTween = null;
      this.camera.position.copy(position);
      this.controls.target.copy(target);
      this.controls.update();
      this.requestDraw();
      return;
    }
    this.cameraTween = {
      fromPos: this.camera.position.clone(),
      fromTarget: this.controls.target.clone(),
      toPos: position,
      toTarget: target,
      start: this.now,
      duration: 0.45,
    };
  }

  private stepCameraTween(): void {
    const tween = this.cameraTween;
    if (tween === null) return;
    const t = Math.min(1, (this.now - tween.start) / tween.duration);
    const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
    this.camera.position.lerpVectors(tween.fromPos, tween.toPos, e);
    this.controls.target.lerpVectors(tween.fromTarget, tween.toTarget, e);
    if (t >= 1) this.cameraTween = null;
  }

  /** Board tile under a client-space point, or null off the board. */
  tileAtClient(clientX: number, clientY: number): TileCoord | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.floorPlane, new THREE.Vector3());
    if (hit === null) return null;
    const tile = { x: Math.floor(hit.x), y: Math.floor(hit.z) };
    const { width, height } = this.state.arena;
    return tile.x < 0 || tile.y < 0 || tile.x >= width || tile.y >= height ? null : tile;
  }

  /**
   * Shows exactly these robots, posed directly (planner board, not a movie).
   * Robots absent from the list are hidden.
   */
  syncRobots(robots: readonly PlannedRobotPose[], animate: boolean): void {
    // Robots step, settle their posture and kick up dust for a moment.
    this.requestDraw(1.5);
    this.shadowsUntil = this.now + 1.5;
    const seen = new Set<string>();
    for (const robot of robots) {
      const rig = this.rigFor(robot.id, { robotClass: robot.robotClass, teamColor: robot.color });
      if (rig === undefined) continue;
      seen.add(robot.id);
      rig.visible = robot.position !== "dock";
      rig.root.visible = rig.visible;
      if (robot.position === "dock") {
        this.docked.add(robot.id);
        this.posed.delete(robot.id);
        continue;
      }
      if (robot.hp !== 0) rig.setPosture(robot.posture, animate);
      rig.setScanYaw(headingYaw(robot.scanHeading), animate);
      const previous = this.posed.get(robot.id);
      const moved =
        previous === undefined ||
        previous.x !== robot.position.x ||
        previous.y !== robot.position.y;
      if (moved) {
        if (animate && previous !== undefined) rig.moveTo(robot.position, 0.22, false, this.now);
        else if (animate && this.docked.has(robot.id)) {
          rig.dropIn(robot.position, PLANNER_DROP_SECONDS, this.now, 3);
          this.effects.deployBeam(
            this.worldOf(robot.position, 0),
            robot.color,
            PLANNER_DROP_SECONDS,
          );
        } else rig.place(robot.position, this.now);
        this.docked.delete(robot.id);
        this.posed.set(robot.id, robot.position);
      }
      if (!animate || previous === undefined) rig.faceYaw(headingYaw(robot.scanHeading), false);
      if (robot.hp !== undefined && robot.armor !== undefined) rig.setHp(robot.hp, robot.armor);
      rig.setDestroyed(robot.hp === 0, false);
    }
    for (const [id, rig] of this.rigs) {
      if (seen.has(id)) continue;
      rig.visible = false;
      rig.root.visible = false;
      this.posed.delete(id);
    }
  }

  /** Planning look: drops the floodlight haze and dust so the floor reads cleanly. */
  setPlanningLook(on: boolean): void {
    this.planning = on;
    // Shadows refresh manually; draw one fresh shadow map for the new look.
    this.renderer.shadowMap.needsUpdate = true;
    this.requestDraw();
    for (const beam of this.beams) beam.visible = !on;
    if (this.motes !== null) this.motes.visible = !on;
    // Floodlight glare is drama for the movie; while planning it hides the board.
    this.bloom.strength = this.theme.bloom.strength * (this.art ? 0.7 : 1) * (on ? 0.35 : 1);
    // A narrow top-down lens sits much further out than the movie camera.
    const { width, height } = this.state.arena;
    this.controls.maxDistance = Math.max(width, height) * (on ? 4.5 : 2.2);
    // Keep fog off the board when the camera stands far overhead.
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = Math.max(width, height) * (on ? 4 : 1.1);
      this.scene.fog.far = Math.max(width, height) * (on ? 9 : 3);
    }
  }

  /** Narrows or widens the lens; a narrow lens keeps top-down views nearly flat. */
  setFov(degrees: number): void {
    this.camera.fov = degrees;
    this.camera.updateProjectionMatrix();
  }

  /** Places the free camera (captures and debugging). */
  lookFrom(position: THREE.Vector3Like, target: THREE.Vector3Like): void {
    this.setCameraMode("free");
    this.camera.position.set(position.x, position.y, position.z);
    this.controls.target.set(target.x, target.y, target.z);
    this.controls.update();
  }

  /** Optional pass timing. Use ?gpuProfile separately: queries can perturb frame pacing. */
  private profileGpuPasses(): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2") as {
      TIME_ELAPSED_EXT: number;
      GPU_DISJOINT_EXT: number;
    } | null;
    if (ext === null) return;
    const queries = new Set<WebGLQuery>();
    const labels = ["geometry", "ao", "bloom", "vignette", "output"];
    this.composer.passes.forEach((pass, index) => {
      const render = pass.render.bind(pass);
      let pending: WebGLQuery | null = null;
      pass.render = (...args) => {
        if (pending !== null && gl.getQueryParameter(pending, gl.QUERY_RESULT_AVAILABLE)) {
          if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) {
            this.canvas.dataset[`gpu${labels[index]}`] = (
              Number(gl.getQueryParameter(pending, gl.QUERY_RESULT)) / 1e6
            ).toFixed(2);
          }
          queries.delete(pending);
          gl.deleteQuery(pending);
          pending = null;
        }
        const query = pending === null ? gl.createQuery() : null;
        if (query !== null) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
        render(...args);
        if (query !== null) {
          gl.endQuery(ext.TIME_ELAPSED_EXT);
          queries.add(query);
          pending = query;
        }
      };
    });
    this.disposeGpuProfile = () => {
      for (const query of queries) gl.deleteQuery(query);
      queries.clear();
    };
  }

  /**
   * One bad frame passes unseen, but a scene that keeps failing is a frozen
   * picture, and no React error page can catch what a frame loop throws.
   */
  private frameFailed(error: unknown): void {
    if (this.failedFrames === 0) console.error("The 3D view could not draw a frame.", error);
    this.failedFrames += 1;
    // While planning, frames are drawn on request, and the failed one used it up.
    this.drawRequested = true;
    if (this.failedFrames < FAILED_FRAMES_LIMIT) return;
    cancelAnimationFrame(this.frame);
    this.onFailure?.(error);
  }

  private tick(fixedDt?: number, draw = true): void {
    // Do not queue stale frames faster than an older GPU can finish them.
    // A zero-timeout fence poll yields to input instead of blocking or building
    // a backlog. The next submitted frame uses the latest cursor and camera.
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (draw && fixedDt === undefined && this.gpuFence !== null) {
      if (gl.clientWaitSync(this.gpuFence, 0, 0) === gl.TIMEOUT_EXPIRED) return;
      if (this.submittedCursorAt !== undefined) {
        this.canvas.dataset.cursorGpuReadyMs = (performance.now() - this.submittedCursorAt).toFixed(
          1,
        );
        this.submittedCursorAt = undefined;
      }
      gl.deleteSync(this.gpuFence);
      this.gpuFence = null;
    }
    const cpuStart = this.diagnostics ? performance.now() : 0;
    let dt = fixedDt ?? 0;
    if (fixedDt === undefined) {
      const wall = performance.now() / 1000;
      if (this.diagnostics) {
        this.frameSamples.push((wall - this.lastTime) * 1000);
        if (this.frameSamples.length >= 60) {
          const samples = this.frameSamples.sort((a, b) => a - b);
          this.canvas.dataset.frameMedianMs = samples[30]!.toFixed(1);
          this.canvas.dataset.frameP95Ms = samples[57]!.toFixed(1);
          this.frameSamples = [];
        }
      }
      dt = Math.min(0.1, Math.max(0, wall - this.lastTime));
      this.lastTime = wall;
    }
    this.viewerNow += dt;
    const sceneDt = this.clock.advance(dt);
    this.onPace?.(paceOf(dt, sceneDt));

    for (let i = this.scheduled.length - 1; i >= 0; i -= 1) {
      const item = this.scheduled[i];
      if (item !== undefined && item.at <= this.now) {
        this.scheduled.splice(i, 1);
        item.run();
      }
    }
    for (const rig of this.rigs.values()) rig.update(this.now, sceneDt, this.speed);
    for (const ghost of this.ghosts) ghost.update(this.now, sceneDt, this.speed);
    this.overlays.update(this.now);
    this.targetingOverlays.update(this.now);
    this.aimOverlays.update(this.now);
    this.stepCameraTween();
    const pace = Math.min(2, Math.max(0.5, this.speed));
    this.effects.update(sceneDt * pace, dt * pace);
    this.updateCamera(dt);
    if (!draw || (fixedDt === undefined && !this.wantsDraw())) return;
    if (this.diagnostics) this.renderer.info.reset();
    // Shadows refresh manually (see the constructor). The arena never moves while
    // planning, so there they re-render only while robots settle.
    if (!this.planning || this.now < this.shadowsUntil) this.renderer.shadowMap.needsUpdate = true;
    this.drawRequested = false;
    this.lastDraw = this.now;
    this.camera.position.add(this.shakeOffset);
    this.composer.render(dt);
    this.camera.position.sub(this.shakeOffset);
    this.onFrame?.();
    this.failedFrames = 0;
    if (fixedDt === undefined) {
      this.gpuFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      this.submittedCursorAt = this.pendingCursorAt;
      this.pendingCursorAt = undefined;
      gl.flush();
    }
    if (this.diagnostics) {
      this.canvas.dataset.drawCalls = String(this.renderer.info.render.calls);
      this.canvas.dataset.triangles = String(this.renderer.info.render.triangles);
      this.canvas.dataset.cpuFrameMs = (performance.now() - cpuStart).toFixed(1);
    }
  }

  /** Movie frames always draw; planning frames only when something changed. */
  private wantsDraw(): boolean {
    if (!this.planning) return true;
    const layers = [this.overlays, this.targetingOverlays, this.aimOverlays];
    const overlayVersion = layers.reduce((sum, layer) => sum + layer.version, 0);
    if (overlayVersion !== this.overlayVersion) {
      this.overlayVersion = overlayVersion;
      return true;
    }
    if (this.drawRequested || this.now < this.drawUntil || this.cameraTween !== null) return true;
    if (this.effects.particleCount > 0) return true;
    return (
      layers.some((layer) => layer.animating) &&
      this.now - this.lastDraw >= 1 / PLANNING_AMBIENT_FPS
    );
  }

  /** The lens as it is inside the part of the picture no panel covers. */
  private clearLens(): { readonly fov: number; readonly aspect: number } {
    const { width, height } = this.hostSize;
    const { top, right, bottom, left } = this.viewInsets;
    const clear = {
      width: Math.max(1, width - left - right),
      height: Math.max(1, height - top - bottom),
    };
    const half = Math.tan((this.camera.fov * Math.PI) / 360) * (clear.height / height);
    return { fov: 2 * Math.atan(half), aspect: clear.width / clear.height };
  }

  private updateCamera(dt: number): void {
    if (this.arena === null) return;
    const { width, height } = this.state.arena;

    if (this.cameraMode === "free") {
      this.controls.update(dt);
      this.lookCurrent.copy(this.controls.target);
    } else {
      // Following the action: hold the planned framing, and swing to the next.
      const shot =
        this.cameraMode === "director" && this.plan !== null
          ? shotAt(this.plan, this.movieSeconds)
          : undefined;
      const frame = keepOnBoard(
        shot?.frame ?? { x: width / 2, z: height / 2, halfX: width / 2, halfZ: height / 2 },
        { width, height },
      );
      const elevation = shot === undefined ? OVERVIEW_ELEVATION : FOLLOW_ELEVATION;
      const distance = distanceForFrame(frame, {
        ...this.clearLens(),
        elevation,
      });
      const goals = { x: frame.x, z: frame.z, distance, elevation };
      const smooth = CAMERA_SMOOTH_SECONDS / Math.min(2, Math.max(1, this.speed));
      const cut = this.cutCamera || this.reducedMotion;
      this.cutCamera = false;
      for (const key of ["x", "z", "distance", "elevation"] as const) {
        if (cut) this.glide[key].snap(goals[key]);
        else this.glide[key].update(goals[key], smooth, dt);
      }
      const reach = this.glide.distance.value;
      const angle = this.glide.elevation.value;
      this.lookGoal.set(this.glide.x.value, 0, this.glide.z.value);
      // A fixed heading from the south, so the board never turns under the viewer.
      this.cameraGoal.set(
        this.lookGoal.x,
        Math.sin(angle) * reach,
        this.lookGoal.z + Math.cos(angle) * reach,
      );
      this.handBack.left = this.reducedMotion
        ? 0
        : Math.max(0, this.handBack.left - dt / HAND_BACK_SECONDS);
      const kept = this.handBack.left * this.handBack.left * (3 - 2 * this.handBack.left);
      this.camera.position.lerpVectors(this.cameraGoal, this.handBack.position, kept);
      this.lookCurrent.lerpVectors(this.lookGoal, this.handBack.look, kept);
      this.camera.lookAt(this.lookCurrent);
      this.controls.target.copy(this.lookCurrent);
    }

    // A big blast's brief kick: applied around the render only (see tick),
    // so it can never accumulate into the camera's resting position.
    if (this.reducedMotion) this.shakeOffset.set(0, 0, 0);
    else this.shakeOffset.copy(this.effects.shake.offset(this.viewerNow));
    if (this.motes !== null) {
      const positions = this.motes.geometry.getAttribute("position") as THREE.BufferAttribute;
      for (let i = 0; i < positions.count; i += 1) {
        const y = positions.getY(i) + dt * (0.05 + (i % 7) * 0.012);
        positions.setY(i, y > 4.2 ? 0.2 : y);
        positions.setX(i, positions.getX(i) + Math.sin(this.now * 0.4 + i) * dt * 0.08);
      }
      positions.needsUpdate = true;
    }
    for (const beam of this.beams) {
      // Art upgrade: steady beams; a pulsing light reads as flicker.
      const opacity = this.art ? 0.02 : 0.02 + Math.sin(this.now * 0.7 + beam.id) * 0.004;
      const material = beam.material as THREE.MeshBasicMaterial | THREE.ShaderMaterial;
      if (material instanceof THREE.ShaderMaterial) material.uniforms["uOpacity"]!.value = opacity;
      else material.opacity = opacity;
    }
  }

  /** Exposes a few live numbers for automated visual checks. */
  stats(): { robots: number; particles: number; drawCalls: number; triangles: number } {
    return {
      robots: [...this.rigs.values()].filter((rig) => rig.root.visible).length,
      particles: this.effects.particleCount,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener(GRAPHICS_QUALITY_EVENT, this.qualityChanged);
    window.removeEventListener("storage", this.qualityChanged);
    cancelAnimationFrame(this.frame);
    this.controls.dispose();
    for (const rig of this.rigs.values()) rig.dispose();
    this.rigs.clear();
    this.clearGhosts();
    for (const beam of this.beams) {
      beam.geometry.dispose();
      (beam.material as THREE.Material).dispose();
    }
    this.motes?.geometry.dispose();
    (this.motes?.material as THREE.Material | undefined)?.dispose();
    this.effects.dispose();
    this.overlays.dispose();
    this.targetingOverlays.dispose();
    this.aimOverlays.dispose();
    this.arena?.dispose();
    this.disposeGpuProfile?.();
    this.interactionObserver?.disconnect();
    if (this.gpuFence !== null)
      (this.renderer.getContext() as WebGL2RenderingContext).deleteSync(this.gpuFence);
    for (const pass of this.composer.passes) pass.dispose();
    this.composer.dispose();
    this.sun.shadow.dispose();
    if (this.scene.background instanceof THREE.Texture) this.scene.background.dispose();
    this.environmentTarget.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
