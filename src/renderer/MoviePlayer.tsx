"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Application, Texture } from "pixi.js";
import {
  Box,
  Clapperboard,
  FastForward,
  ListChecks,
  Map as MapIcon,
  Move3d,
  Square,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { MovieControls, SPEEDS, type MovieSpeed } from "../components/MovieControls";
import { LeadInCard, PlayCard } from "../components/replay/MovieCards";
import { MovieOverlay } from "../components/replay/MovieOverlay";
import { TurnLog } from "../components/replay/TurnLog";
import { TurnRecap } from "../components/replay/TurnRecap";
import { formatClock } from "../lib/explain/events";
import { buildRecap } from "../lib/explain/recap";
import { indexAtTick, type TurnStory } from "../lib/explain/turnStory";
import { planCamera } from "../renderer3d/movieDirector";
import type { BattleScene3D, CameraMode } from "../renderer3d/BattleScene3D";
import {
  MOVIE_2D_CHOICE_ENABLED,
  preferredMovieRenderer,
  type MovieRendererKind,
} from "../renderer3d/support";
import { GraphicsQualityControl } from "../components/GraphicsQualityControl";
import { DEFAULT_ARENA_THEME, isArenaThemeId, type ArenaThemeId } from "../renderer3d/themes";
import type { Terrain, TileCoord } from "../engine/types";
import type { ParticipantResolutionEvent } from "../lib/net/protocol";
import {
  EFFECT_ASSET_URLS,
  highResSvg,
  MOVIE_MARKER_ASSET_URLS,
  TERRAIN_ASSETS,
  TERRAIN_ASSET_URLS,
} from "./assets";
import { ANIMATION_CUES, presentationDelayMs } from "./animations";
import { clampContentOffset, fitTransform } from "../lib/fitTransform";
import { renderMovieEffects } from "./effects/effects";
import { drawBombMarker } from "./effects/bombMarker";
import { cuesForBeat } from "./movieCues";
import type { MovieFeedSource, MovieStatus } from "./movieFeed";
import { openingFor, rememberPaused, setsOff, wasPaused, type Playhead } from "./movieOpening";
import type { MovieStage, ScreenAnchor } from "./movieStage";
import { applyRobotReactions, resetRobotReactions } from "./reactions";
import {
  movedBeyondGestureThreshold,
  pointDistance,
  transformForPinch,
  type Point,
} from "../lib/input/pointerGestures";
import { loadRobotTextures, robotTextureKey } from "./robotTextures";
import {
  createRobotSprite,
  MOVIE_TILE_SIZE,
  type RobotVisual,
  updateRobotSprite,
} from "./RobotSprite";

export interface MoviePlayerProps {
  /** The turn as this viewer may know it. */
  readonly story: TurnStory;
  /** The server's own events, for the log's technical view. */
  readonly sent: readonly ParticipantResolutionEvent[];
  /** Announces what is on screen and when; sound listens here too. */
  readonly feed: MovieFeedSource;
  /** Tells this movie from others when remembering that it was paused. */
  readonly movieKey: string;
  readonly fps?: number;
  readonly initialTick?: number;
  readonly onTickChange?: (tick: number) => void;
  /** Overrides the remembered/auto-detected renderer (tests, debug routes). */
  readonly renderer?: MovieRendererKind;
  /** The room's arena look for the 3D movie, chosen by the host in the lobby. */
  readonly arenaTheme?: ArenaThemeId | undefined;
}

/** What lies over the picture: the turn's title, a play button, or the recap. */
type Curtain = "none" | "lead-in" | "play" | "recap";

/** The camera buttons lie along the top of the picture; framings stay below them. */
const TOOLBAR_INSET = { top: 58, right: 0, bottom: 0, left: 0 };
const LEAD_IN_MS = 1700;
/** The last picture stays this long before the recap covers it. */
const END_HOLD_MS = 1600;

/** Zoom bounds shared by buttons, wheel, and pinch clamping. */
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
/** Multiplier applied per zoom-in/out button press. */
const ZOOM_STEP = 1.25;

/**
 * Added to every 3D beat. Beats used to run on a browser timer, which took about
 * this much longer than asked; keeping it keeps the movie's familiar pace.
 */
const BEAT_SETTLE_SECONDS = 0.02;

/** Out as far as the whole arena, however large it is. */
const clampZoom = (scale: number, fit: number): number =>
  Math.min(MAX_ZOOM, Math.max(Math.min(MIN_ZOOM, fit), scale));

interface ViewTransform {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

interface Size {
  readonly width: number;
  readonly height: number;
}

/** Holds the arena against the viewport edges so panning cannot open dead
 *  background beside the board. Zoomed out below fit there is no covering pan,
 *  so the arena centers instead. */
const clampView = (view: ViewTransform, content: Size, viewport: Size): ViewTransform => ({
  scale: view.scale,
  x: clampContentOffset(view.x, content.width * view.scale, viewport.width),
  y: clampContentOffset(view.y, content.height * view.scale, viewport.height),
});

/** The whole arena in the middle of the picture, never enlarged past its drawn size. */
const wholeArena = (content: Size, viewport: Size): ViewTransform => {
  const fit = fitTransform(viewport.width, viewport.height, content.width, content.height);
  return clampView({ x: 0, y: 0, scale: Math.min(1, fit.scale) }, content, viewport);
};

export function MoviePlayer({
  story,
  sent,
  feed,
  movieKey,
  fps = 12,
  initialTick = 0,
  onTickChange,
  renderer: rendererOverride,
  arenaTheme: roomArenaTheme,
}: MoviePlayerProps) {
  const { initialState, timeline, turnNumber } = story;
  const [rendererKind, setRendererKind] = useState<MovieRendererKind | null>(
    rendererOverride ?? null,
  );
  const [cameraMode, setCameraMode] = useState<CameraMode>("director");
  const [arenaTheme, setArenaTheme] = useState<ArenaThemeId>(roomArenaTheme ?? DEFAULT_ARENA_THEME);
  const sceneRef = useRef<BattleScene3D | null>(null);
  const is3d = rendererKind === "3d";
  const is3dRef = useRef(is3d);
  is3dRef.current = is3d;
  // The 3D movie is the default wherever WebGL2 is available; the choice is
  // remembered per browser. Decided after mount so server HTML stays stable.
  useEffect(() => {
    setRendererKind(rendererOverride ?? preferredMovieRenderer());
  }, [rendererOverride]);
  // The room host picks the arena look in the lobby; `?theme=` lets art-review
  // links on the debug movie routes preview the others.
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("theme");
    setArenaTheme(isArenaThemeId(requested) ? requested : (roomArenaTheme ?? DEFAULT_ARENA_THEME));
  }, [roomArenaTheme]);
  const chooseRenderer = useCallback((kind: MovieRendererKind) => {
    setRendererKind(kind);
    try {
      window.localStorage.setItem("roboarena.movieRenderer", kind);
    } catch {
      // Storage can be unavailable (private mode); the choice just isn't remembered.
    }
  }, []);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const appRef = useRef<Application | null>(null);
  const shellRef = useRef<HTMLElement>(null);
  const renderSnapshotRef = useRef<(index: number, animate: boolean, jump: boolean) => void>(
    () => undefined,
  );
  const lastIndex = timeline.ticks.length - 1;
  const [initialIndex] = useState(() => indexAtTick(timeline.ticks, initialTick));
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [playing, setPlaying] = useState(false);
  /** Goes up with every "Watch from the start", which may find the movie already there. */
  const [showing, setShowing] = useState(0);
  const [curtain, setCurtain] = useState<Curtain>("none");
  /** The recap has been shown, so the way back to it can be offered. */
  const [recapSeen, setRecapSeen] = useState(false);
  const [stage, setStage] = useState<MovieStage | null>(null);
  const [speed, setSpeed] = useState<MovieSpeed>(1);
  const [compressIdle, setCompressIdle] = useState(true);
  const [rendererStatus, setRendererStatus] = useState<"loading" | "ready" | "error">("loading");
  const [reducedMotion, setReducedMotion] = useState(false);
  const [viewTransform, setViewTransform] = useState<ViewTransform>({ x: 0, y: 0, scale: 1 });
  const [grabbing, setGrabbing] = useState(false);
  const viewTransformRef = useRef(viewTransform);
  viewTransformRef.current = viewTransform;

  // The arena's intrinsic size. The viewport matches it on a roomy desktop, but
  // narrow screens cap `.movie-viewport` at 100% width, so the two are measured
  // separately or the pan clamp would fence off reachable board.
  const contentSize = useMemo(
    () => ({
      width: initialState.arena.width * MOVIE_TILE_SIZE,
      height: initialState.arena.height * MOVIE_TILE_SIZE,
    }),
    [initialState.arena.width, initialState.arena.height],
  );
  const [viewportSize, setViewportSize] = useState<Size>(contentSize);
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;
  const contentSizeRef = useRef(contentSize);
  contentSizeRef.current = contentSize;
  const fitScale = wholeArena(contentSize, viewportSize).scale;
  /** The viewer has not moved the flat board, so it keeps showing the whole arena. */
  const showsWholeRef = useRef(true);

  /** Single funnel for camera changes, so no gesture can escape the clamp. */
  const commitView = useCallback(
    (next: ViewTransform | ((current: ViewTransform) => ViewTransform)) => {
      showsWholeRef.current = false;
      setViewTransform((current) => {
        const value = typeof next === "function" ? next(current) : next;
        const clamped = clampView(value, contentSizeRef.current, viewportSizeRef.current);
        // Identity-stable when the clamp bites, so dragging against an edge does
        // not re-render on every pointer move.
        return clamped.x === current.x && clamped.y === current.y && clamped.scale === current.scale
          ? current
          : clamped;
      });
    },
    [],
  );
  const viewPointersRef = useRef(new Map<number, Point>());
  const panRef = useRef<{
    readonly pointerId: number;
    readonly start: Point;
    readonly transform: typeof viewTransform;
    moved: boolean;
  } | null>(null);
  const pinchRef = useRef<{
    readonly distance: number;
    readonly midpoint: Point;
    readonly transform: typeof viewTransform;
  } | null>(null);
  const currentIndexRef = useRef(currentIndex);
  const reducedMotionRef = useRef(reducedMotion);
  // The Pixi render closure outlives any single speed setting, so speed is read
  // through a ref rather than rebuilding the renderer when it changes.
  const speedRef = useRef<number>(speed);
  currentIndexRef.current = currentIndex;
  reducedMotionRef.current = reducedMotion;
  speedRef.current = speed;

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePreference = () => setReducedMotion(media.matches);
    updatePreference();
    media.addEventListener("change", updatePreference);
    return () => media.removeEventListener("change", updatePreference);
  }, []);

  const recap = useMemo(() => buildRecap(story), [story]);
  const plan = useMemo(
    () => planCamera(story, { fps, speed, compressIdle }),
    [compressIdle, fps, speed, story],
  );
  const planRef = useRef(plan);
  planRef.current = plan;
  useEffect(() => sceneRef.current?.setCameraPlan(plan), [plan]);

  /** Set while the next index change is a jump rather than the movie moving on. */
  const jumpRef = useRef(false);
  const goTo = useCallback(
    (index: number, jump: boolean) => {
      const next = Math.max(0, Math.min(lastIndex, index));
      if (next === currentIndexRef.current) return;
      jumpRef.current = jump;
      setCurrentIndex(next);
    },
    [lastIndex],
  );
  const step = useCallback(
    (by: number) => {
      setPlaying(false);
      setCurtain("none");
      goTo(currentIndexRef.current + by, by !== 1);
    },
    [goTo],
  );
  const scrub = useCallback(
    (index: number) => {
      setCurtain("none");
      goTo(index, true);
    },
    [goTo],
  );
  const play = useCallback(() => {
    rememberPaused(movieKey, false);
    if (currentIndexRef.current >= lastIndex) goTo(0, true);
    setCurtain("none");
    setPlaying(true);
  }, [goTo, lastIndex, movieKey]);
  const pause = useCallback(() => {
    rememberPaused(movieKey, true);
    setCurtain("none");
    setPlaying(false);
  }, [movieKey]);
  const watchAgain = useCallback(() => {
    jumpRef.current = true;
    setCurrentIndex(0);
    setShowing((count) => count + 1);
    play();
  }, [play]);
  const showRecap = useCallback(() => {
    rememberPaused(movieKey, false);
    setPlaying(false);
    goTo(lastIndex, true);
    setRecapSeen(true);
    setCurtain("recap");
  }, [goTo, lastIndex, movieKey]);
  /** Links in the recap and the log: play from there, with the picture in view. */
  const jumpTo = useCallback(
    (tick: number) => {
      rememberPaused(movieKey, false);
      goTo(indexAtTick(timeline.ticks, tick), true);
      setCurtain("none");
      setPlaying(true);
      shellRef.current?.scrollIntoView({ block: "nearest" });
    },
    [goTo, movieKey, timeline.ticks],
  );
  /** A drag on the time line holds the movie, then lets it carry on. */
  const heldRef = useRef(false);
  const holdForScrub = useCallback(() => {
    heldRef.current = playingRef.current;
    if (playingRef.current) setPlaying(false);
  }, []);
  const releaseScrub = useCallback(() => {
    if (heldRef.current && currentIndexRef.current < lastIndex) setPlaying(true);
    heldRef.current = false;
  }, [lastIndex]);
  const playingRef = useRef(playing);
  playingRef.current = playing;

  // Decide how to open once, when there is a picture to show.
  const openedRef = useRef(false);
  useEffect(() => {
    if (rendererStatus !== "ready" || openedRef.current) return;
    openedRef.current = true;
    if (new URLSearchParams(window.location.search).has("capture")) return;
    const opening = openingFor({
      reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      pausedEarlier: wasPaused(movieKey),
      index: initialIndex,
      lastIndex,
    });
    if (opening === "recap") setRecapSeen(true);
    setCurtain(opening === "play" ? "lead-in" : opening === "wait" ? "play" : "recap");
  }, [initialIndex, lastIndex, movieKey, rendererStatus]);

  // The title gives way to the movie, but not while the page is in a background tab.
  useEffect(() => {
    if (curtain !== "lead-in") return;
    let timer: number | undefined;
    const begin = () => {
      if (document.hidden || timer !== undefined) return;
      timer = window.setTimeout(() => {
        setCurtain("none");
        setPlaying(true);
      }, LEAD_IN_MS);
    };
    begin();
    document.addEventListener("visibilitychange", begin);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", begin);
    };
  }, [curtain]);

  // Reaching the end by playing (not by scrubbing there) brings up the recap.
  const wasPlayingRef = useRef(false);
  useEffect(() => {
    if (playing) {
      wasPlayingRef.current = true;
      return;
    }
    if (!wasPlayingRef.current || heldRef.current) return;
    wasPlayingRef.current = false;
    if (currentIndexRef.current < lastIndex) return;
    const timer = window.setTimeout(() => {
      setRecapSeen(true);
      setCurtain("recap");
    }, END_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [lastIndex, playing]);

  const status: MovieStatus =
    rendererStatus !== "ready"
      ? "loading"
      : curtain === "lead-in"
        ? "lead-in"
        : playing
          ? "playing"
          : curtain === "recap" || (currentIndex >= lastIndex && curtain === "none")
            ? "ended"
            : "paused";
  const publish = useCallback(
    (index: number, jump: boolean) => {
      const at = timeline.ticks[index] ?? 0;
      feed.update(
        {
          status,
          turnNumber,
          tick: at,
          seconds: at / 60,
          durationSeconds: (timeline.ticks.at(-1) ?? 0) / 60,
          speed,
          reducedMotion,
        },
        jump,
      );
    },
    [feed, reducedMotion, speed, status, timeline.ticks, turnNumber],
  );
  // One place tells the feed, or a jump that also changes the status would be
  // announced twice, the first time as ordinary progress.
  useEffect(() => publish(currentIndex, jumpRef.current), [currentIndex, publish, showing]);

  // Space plays and pauses, the arrows step, comma and full stop change speed, unless a control has the keyboard.
  useEffect(() => {
    if (rendererStatus !== "ready") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      const free =
        target === document.body ||
        (target instanceof Element &&
          shellRef.current?.contains(target) === true &&
          target.closest("button, input, select, summary, a") === null);
      if (!free) return;
      if (event.key === " ") (playingRef.current ? pause : play)();
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === "ArrowRight") step(1);
      else if (event.key === ",") setSpeed((now) => SPEEDS[SPEEDS.indexOf(now) - 1] ?? now);
      else if (event.key === ".") setSpeed((now) => SPEEDS[SPEEDS.indexOf(now) + 1] ?? now);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pause, play, rendererStatus, step]);

  // Zoom about a viewport-local focal point, keeping that point stationary
  // on screen. The CSS transform is `translate(x,y) scale(s)` with a 0,0
  // origin, so the content point under the focus is (focus - translate) / s;
  // holding it fixed at the new scale yields the corrected translation.
  const zoomAbout = useCallback(
    (focal: Point, nextScale: number) => {
      commitView((transform) => {
        const fit = wholeArena(contentSizeRef.current, viewportSizeRef.current).scale;
        const scale = clampZoom(nextScale, fit);
        if (scale === transform.scale) return transform;
        const contentX = (focal.x - transform.x) / transform.scale;
        const contentY = (focal.y - transform.y) / transform.scale;
        return { scale, x: focal.x - contentX * scale, y: focal.y - contentY * scale };
      });
    },
    [commitView],
  );

  const viewportCenter = useCallback((): Point => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (rect === undefined) return { x: 0, y: 0 };
    return { x: rect.width / 2, y: rect.height / 2 };
  }, []);

  const zoomByStep = useCallback(
    (factor: number) => zoomAbout(viewportCenter(), viewTransformRef.current.scale * factor),
    [viewportCenter, zoomAbout],
  );

  const resetView = useCallback(() => {
    showsWholeRef.current = true;
    setViewTransform(wholeArena(contentSizeRef.current, viewportSizeRef.current));
  }, []);

  // Track the rendered viewport box: the whole arena stays in view as it changes,
  // or, once moved, a previously legal pan is brought back into bounds.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) return;
    const measure = () => {
      const bounds = viewport.getBoundingClientRect();
      const size = { width: bounds.width, height: bounds.height };
      setViewportSize(size);
      // Clamp against the size just measured; the ref still holds the old one
      // until React re-renders.
      setViewTransform((current) =>
        showsWholeRef.current
          ? wholeArena(contentSizeRef.current, size)
          : clampView(current, contentSizeRef.current, size),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [commitView]);

  // Wheel zoom needs a non-passive native listener so preventDefault can stop
  // the page from scrolling underneath the movie. React's synthetic onWheel is
  // registered passively and cannot cancel the default.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null) return;
    const onWheel = (event: WheelEvent) => {
      // The 3D camera owns its own wheel dolly (OrbitControls).
      if (is3dRef.current) return;
      event.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const focal = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      zoomAbout(focal, viewTransformRef.current.scale * Math.pow(1.0015, -event.deltaY));
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [zoomAbout]);

  useEffect(() => {
    if (!playing || rendererStatus !== "ready") return;
    if (currentIndex >= timeline.ticks.length - 1) {
      setPlaying(false);
      return;
    }
    const fromTick = timeline.ticks[currentIndex] ?? 0;
    const toTick = timeline.ticks[currentIndex + 1] ?? fromTick;
    const delayMs = presentationDelayMs({ fromTick, toTick, fps, speed, compressIdle });
    const showNext = () =>
      setCurrentIndex((index) => Math.min(index + 1, timeline.ticks.length - 1));
    // The 3D scene keeps the time, so its slow motion on a kill holds the movie.
    const scene = is3d ? sceneRef.current : null;
    if (scene !== null) return scene.startBeat(delayMs / 1000 + BEAT_SETTLE_SECONDS, showNext);
    const timeout = window.setTimeout(showNext, delayMs);
    return () => window.clearTimeout(timeout);
  }, [
    compressIdle,
    currentIndex,
    fps,
    is3d,
    playing,
    rendererStatus,
    showing,
    speed,
    timeline.ticks,
  ]);

  useEffect(() => {
    const jump = jumpRef.current;
    jumpRef.current = false;
    renderSnapshotRef.current(currentIndex, !reducedMotion && !jump, jump);
  }, [currentIndex, reducedMotion, showing]);

  // Setting off from the first snapshot plays its beat (the deploy drop). After
  // the effect above, so that "Watch again" is back at the start by then.
  const playheadRef = useRef<Playhead>({ index: currentIndex, playing: false, showing });
  useEffect(() => {
    const now = { index: currentIndex, playing, showing };
    if (setsOff(playheadRef.current, now)) sceneRef.current?.playOpening(speedRef.current);
    playheadRef.current = now;
  }, [currentIndex, playing, showing]);

  useEffect(() => {
    if (!is3d) return;
    let disposed = false;
    let scene: BattleScene3D | undefined;
    setRendererStatus("loading");
    setPlaying(false);
    const host = hostRef.current;
    if (host === null) return;
    const initialize = async () => {
      const { BattleScene3D } = await import("../renderer3d/BattleScene3D");
      if (disposed) return;
      // `?capture` freezes the render loop so automated visual checks can step
      // scene time deterministically (software GL is too slow for real time).
      const query = new URLSearchParams(window.location.search);
      const capture = query.has("capture");
      const { isRobotFamily } = await import("../renderer3d/models");
      const requestedFamily = query.get("bots");
      scene = await BattleScene3D.create(host, initialState, timeline, {
        manualClock: capture,
        theme: arenaTheme,
        namesOverlaid: true,
        ...(isRobotFamily(requestedFamily) ? { robotFamily: requestedFamily } : {}),
      });
      if (disposed) {
        scene.dispose();
        return;
      }
      sceneRef.current = scene;
      scene.setViewInsets(TOOLBAR_INSET);
      scene.setCameraPlan(planRef.current);
      scene.onCue = (cue) => feed.cue(cue);
      scene.onPace = (pace) => feed.setPace(pace);
      scene.onCameraModeChange = setCameraMode;
      scene.onFailure = () => setRendererKind("2d");
      setCameraMode(scene.mode);
      const observer = new ResizeObserver(() => scene?.resize());
      observer.observe(host);
      const created = scene;
      feed.readClock = () => created.now;
      renderSnapshotRef.current = (index, animate, jump) =>
        created.render(index, {
          animate,
          jump,
          speed: speedRef.current,
          reducedMotion: reducedMotionRef.current,
        });
      renderSnapshotRef.current(currentIndexRef.current, false, true);
      if (capture) {
        (window as unknown as { __movie3d?: unknown }).__movie3d = {
          scene: created,
          ticks: timeline.ticks,
          show: (index: number, animate: boolean) =>
            renderSnapshotRef.current(index, animate, !animate),
        };
      }
      setStage(created);
      setRendererStatus("ready");
      return () => observer.disconnect();
    };
    let cleanupObserver: (() => void) | undefined;
    void initialize()
      .then((cleanup) => {
        cleanupObserver = cleanup;
      })
      .catch((error: unknown) => {
        if (disposed) return;
        console.error("Could not initialize the 3D movie renderer; using 2D.", error);
        setRendererKind("2d");
      });
    return () => {
      disposed = true;
      cleanupObserver?.();
      renderSnapshotRef.current = () => undefined;
      sceneRef.current = null;
      feed.readClock = null;
      setStage(null);
      scene?.dispose();
    };
  }, [is3d, feed, initialState, timeline, arenaTheme]);

  useEffect(() => {
    if (rendererKind !== "2d") return;
    let disposed = false;
    let app: Application | undefined;
    let destroyApp: (() => void) | undefined;
    let cueTimers: number[] = [];
    setRendererStatus("loading");
    setPlaying(false);

    const initialize = async () => {
      const { Application, Assets, Container, Graphics, Sprite } = await import("pixi.js");
      if (disposed) return;
      app = new Application();
      await app.init({
        width: initialState.arena.width * MOVIE_TILE_SIZE,
        height: initialState.arena.height * MOVIE_TILE_SIZE,
        antialias: true,
        autoDensity: true,
        background: "#151816",
        preference: "webgl",
        preserveDrawingBuffer: true,
        resolution: Math.min(window.devicePixelRatio, 2),
      });
      if (disposed) {
        app.destroy(true);
        return;
      }
      const initializedApp = app;
      destroyApp = () => initializedApp.destroy(true);
      appRef.current = app;
      const canvas = app.canvas as HTMLCanvasElement;
      canvas.dataset.movieCanvas = "true";
      canvas.setAttribute("aria-label", "RoboArena turn movie");
      canvas.setAttribute("role", "img");
      hostRef.current?.appendChild(canvas);

      const textures = new Map(
        await Promise.all(
          TERRAIN_ASSET_URLS.map(
            async (url) => [url, await Assets.load<Texture>(highResSvg(url))] as const,
          ),
        ),
      );
      // Effect/marker textures are read synchronously via Assets.get during
      // per-tick effect rendering, so they must be cached before playback.
      await Promise.all(
        [...EFFECT_ASSET_URLS, ...MOVIE_MARKER_ASSET_URLS].map((url) =>
          Assets.load<Texture>(highResSvg(url)),
        ),
      );
      if (disposed) return;
      for (let y = 0; y < initialState.arena.height; y += 1) {
        for (let x = 0; x < initialState.arena.width; x += 1) {
          const terrain = initialState.arena.tiles[y]?.[x]?.terrain;
          if (terrain === undefined) continue;
          const texture = textures.get(TERRAIN_ASSETS[terrain as Terrain]);
          if (texture === undefined) continue;
          const sprite = new Sprite(texture);
          sprite.position.set(x * MOVIE_TILE_SIZE, y * MOVIE_TILE_SIZE);
          sprite.width = MOVIE_TILE_SIZE;
          sprite.height = MOVIE_TILE_SIZE;
          app.stage.addChild(sprite);
        }
      }

      const bombLayer = new Container();
      const robotLayer = new Container();
      const effectsLayer = new Container();
      app.stage.addChild(bombLayer, robotLayer, effectsLayer);
      const visuals = new Map<string, RobotVisual>();
      const firstSnapshot = timeline.snapshots[0];
      if (firstSnapshot === undefined) throw new Error("Movie has no initial snapshot.");
      const movieRobots = new Map<string, (typeof firstSnapshot.robots)[string]>();
      for (const snapshot of timeline.snapshots) {
        for (const robot of Object.values(snapshot.robots)) movieRobots.set(robot.id, robot);
      }
      const robotTextures = await loadRobotTextures([...movieRobots.values()]);
      if (disposed) return;
      for (const robot of Object.values(firstSnapshot.robots)) {
        const textureSet = robotTextures.get(robotTextureKey(robot.robotClass, robot.teamColor));
        if (textureSet === undefined) throw new Error(`Missing robot textures for ${robot.id}.`);
        const visual = createRobotSprite(robot, textureSet);
        visuals.set(robot.id, visual);
        robotLayer.addChild(visual.container);
      }

      // Effects may outlive their own beat, so the effects layer is only wiped
      // when the viewer jumps rather than advances — a scrub's leftovers belong
      // to a tick that is no longer on screen.
      let renderedIndex: number | null = null;

      renderSnapshotRef.current = (index, animate, jump) => {
        const snapshot = timeline.snapshots[index];
        if (snapshot === undefined) return;
        const advanced = !jump && renderedIndex !== null && index === renderedIndex + 1;
        if (advanced)
          for (const { cue, delay } of cuesForBeat(timeline, index))
            cueTimers.push(
              window.setTimeout(() => feed.cue(cue), (delay * 1000) / speedRef.current),
            );
        else {
          for (const timer of cueTimers) window.clearTimeout(timer);
          cueTimers = [];
        }
        renderedIndex = index;
        const robotPositions: Record<string, TileCoord | "dock"> = {};
        for (const visual of visuals.values()) visual.container.visible = false;
        for (const robot of Object.values(snapshot.robots)) {
          robotPositions[robot.id] = robot.position;
          let visual = visuals.get(robot.id);
          if (visual === undefined) {
            const textureSet = robotTextures.get(
              robotTextureKey(robot.robotClass, robot.teamColor),
            );
            if (textureSet === undefined) continue;
            visual = createRobotSprite(robot, textureSet);
            visuals.set(robot.id, visual);
            robotLayer.addChild(visual.container);
          }
          visual.container.visible = true;
          updateRobotSprite(visual, robot, {
            animate: animate && !reducedMotionRef.current,
            speed: speedRef.current,
          });
        }
        // Armed bombs sit under the robots until their own explosion event.
        bombLayer.removeChildren().forEach((child) => child.destroy());
        for (const bomb of snapshot.bombs) {
          bombLayer.addChild(
            drawBombMarker(
              new Graphics(),
              bomb.at.x * MOVIE_TILE_SIZE + MOVIE_TILE_SIZE / 2,
              bomb.at.y * MOVIE_TILE_SIZE + MOVIE_TILE_SIZE / 2,
              MOVIE_TILE_SIZE,
            ),
          );
        }
        const tickEvents = timeline.eventsByTick.get(snapshot.tick) ?? [];
        renderMovieEffects(effectsLayer, tickEvents, robotPositions, {
          reducedMotion: reducedMotionRef.current,
          speed: speedRef.current,
          reset: !advanced,
          projectileImpactTicks: timeline.projectileImpactTicks,
        });

        // A jump lands on a tick whose reactions never played, so clear any
        // mid-flinch or mid-collapse pose before the new tick's own reactions.
        if (!advanced) resetRobotReactions(visuals.values());
        applyRobotReactions(
          tickEvents,
          {
            visualOf: (robotId) => visuals.get(robotId),
            tileOf: (robotId) => {
              const position = robotPositions[robotId];
              return position === undefined || position === "dock" ? undefined : position;
            },
          },
          { reducedMotion: reducedMotionRef.current, speed: speedRef.current },
        );
      };
      renderSnapshotRef.current(currentIndexRef.current, false, true);
      /** A point on the unzoomed board, as the pan and zoom show it. */
      const onScreen = (x: number, y: number): ScreenAnchor => {
        const view = viewTransformRef.current;
        const at = { x: x * view.scale + view.x, y: y * view.scale + view.y };
        const { width, height } = viewportSizeRef.current;
        return {
          ...at,
          tile: MOVIE_TILE_SIZE * view.scale,
          inside: at.x >= 0 && at.y >= 0 && at.x <= width && at.y <= height,
        };
      };
      const flat: MovieStage = {
        onFrame: null,
        anchorOf: (id) => {
          const container = visuals.get(id)?.container;
          return container?.visible === true
            ? onScreen(container.x, container.y - MOVIE_TILE_SIZE * 0.5)
            : null;
        },
        pointOf: (tile) =>
          onScreen((tile.x + 0.5) * MOVIE_TILE_SIZE, (tile.y + 0.3) * MOVIE_TILE_SIZE),
      };
      app.ticker.add(() => flat.onFrame?.());
      setStage(flat);
      setRendererStatus("ready");
    };

    void initialize().catch((error: unknown) => {
      if (!disposed) {
        setRendererStatus("error");
        console.error("Could not initialize the movie renderer.", error);
      }
    });
    return () => {
      disposed = true;
      renderSnapshotRef.current = () => undefined;
      for (const timer of cueTimers) window.clearTimeout(timer);
      setStage(null);
      appRef.current = null;
      destroyApp?.();
    };
  }, [feed, initialState, timeline, rendererKind]);

  // The CSS zoom transform stretches the finished canvas bitmap, so the
  // backing store must grow with zoom or the movie goes blocky. Follow the
  // zoom with the renderer resolution (one canvas pixel ≈ one screen pixel),
  // quantized to half steps so wheel/pinch zooming doesn't reallocate the
  // drawing buffer on every event.
  useEffect(() => {
    const app = appRef.current;
    if (is3d || rendererStatus !== "ready" || app === null) return;
    const density = Math.min(window.devicePixelRatio, 2) * viewTransform.scale;
    const resolution = Math.min(4, Math.max(1, Math.ceil(density * 2) / 2));
    if (app.renderer.resolution === resolution) return;
    app.renderer.resize(
      initialState.arena.width * MOVIE_TILE_SIZE,
      initialState.arena.height * MOVIE_TILE_SIZE,
      resolution,
    );
  }, [
    is3d,
    rendererStatus,
    viewTransform.scale,
    initialState.arena.width,
    initialState.arena.height,
  ]);

  const tick = timeline.ticks[currentIndex] ?? 0;
  // Told only when the movie moves: the page passes a new function on every
  // update, and each call saves the position on the server.
  const onTickChangeRef = useRef(onTickChange);
  onTickChangeRef.current = onTickChange;
  const toldTickRef = useRef(tick);
  useEffect(() => {
    if (toldTickRef.current === tick) return;
    toldTickRef.current = tick;
    onTickChangeRef.current?.(tick);
  }, [tick]);
  const animationCues = (timeline.eventsByTick.get(tick) ?? [])
    .map((event) => ANIMATION_CUES[event.kind])
    .filter((cue) => cue !== "none")
    .join(" ");
  // Where a tile is on screen, for sound that pans with the picture.
  useEffect(() => {
    feed.locate =
      stage === null
        ? null
        : (at) => {
            const point = stage.pointOf(at);
            const width = Math.max(1, viewportSizeRef.current.width);
            return {
              pan: Math.max(-1, Math.min(1, (point.x / width) * 2 - 1)),
              nearness: Math.max(0, Math.min(1, (point.tile - 14) / 80)),
            };
          };
  }, [feed, stage]);

  const marks = useMemo(
    () =>
      recap.moments.map(
        (moment) => indexAtTick(timeline.ticks, moment.tick) / Math.max(1, lastIndex),
      ),
    [lastIndex, recap.moments, timeline.ticks],
  );
  const followable = is3d && cameraMode !== "director" && curtain === "none";
  return (
    <div className="movie-theater">
      <section
        ref={shellRef}
        className="movie-shell"
        data-movie-ready={rendererStatus === "ready" ? "true" : "false"}
        data-movie-renderer={rendererKind}
        data-animation-cues={animationCues}
      >
        <div
          ref={viewportRef}
          className="movie-viewport"
          style={
            is3d
              ? undefined
              : {
                  cursor: grabbing
                    ? "grabbing"
                    : viewTransform.scale > fitScale
                      ? "grab"
                      : "default",
                }
          }
          onPointerDown={(event) => {
            if (is3d) return;
            // Capturing a toolbar pointer retargets its click to the viewport,
            // swallowing the renderer button instead of switching back to 3D.
            if (
              event.target instanceof Element &&
              event.target.closest("button, .movie-view-toolbar, .turn-recap")
            )
              return;
            // Mouse: only the primary button drags. Touch/pen: always pan/pinch.
            if (event.pointerType === "mouse" && event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const point = { x: event.clientX, y: event.clientY };
            viewPointersRef.current.set(event.pointerId, point);
            const points = [...viewPointersRef.current.values()];
            if (points.length === 1) {
              panRef.current = {
                pointerId: event.pointerId,
                start: point,
                transform: viewTransformRef.current,
                moved: false,
              };
              if (event.pointerType !== "touch") setGrabbing(true);
            } else if (points.length === 2) {
              const [first, second] = points;
              if (first === undefined || second === undefined) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              pinchRef.current = {
                distance: pointDistance(first, second),
                midpoint: {
                  x: (first.x + second.x) / 2 - bounds.left,
                  y: (first.y + second.y) / 2 - bounds.top,
                },
                transform: viewTransformRef.current,
              };
              if (panRef.current !== null) panRef.current.moved = true;
            }
          }}
          onPointerMove={(event) => {
            if (is3d || !viewPointersRef.current.has(event.pointerId)) return;
            const point = { x: event.clientX, y: event.clientY };
            viewPointersRef.current.set(event.pointerId, point);
            const points = [...viewPointersRef.current.values()];
            if (points.length >= 2) {
              const [first, second] = points;
              const pinch = pinchRef.current;
              if (first === undefined || second === undefined || pinch === null) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              const midpoint = {
                x: (first.x + second.x) / 2 - bounds.left,
                y: (first.y + second.y) / 2 - bounds.top,
              };
              commitView(
                transformForPinch({
                  initialTransform: pinch.transform,
                  initialMidpoint: pinch.midpoint,
                  currentMidpoint: midpoint,
                  initialDistance: pinch.distance,
                  currentDistance: pointDistance(first, second),
                  clampScale: (scale) => clampZoom(scale, fitScale),
                }),
              );
              return;
            }
            const pan = panRef.current;
            if (
              pan === null ||
              pan.pointerId !== event.pointerId ||
              !movedBeyondGestureThreshold(pan.start, point)
            )
              return;
            pan.moved = true;
            commitView({
              ...pan.transform,
              x: pan.transform.x + point.x - pan.start.x,
              y: pan.transform.y + point.y - pan.start.y,
            });
          }}
          onPointerUp={(event) => {
            viewPointersRef.current.delete(event.pointerId);
            if (viewPointersRef.current.size < 2) pinchRef.current = null;
            if (panRef.current?.pointerId === event.pointerId) panRef.current = null;
            if (viewPointersRef.current.size === 0) setGrabbing(false);
          }}
          onPointerCancel={(event) => {
            viewPointersRef.current.delete(event.pointerId);
            panRef.current = null;
            pinchRef.current = null;
            setGrabbing(false);
          }}
        >
          <div
            key={rendererKind}
            className="movie-canvas-content"
            style={
              is3d
                ? undefined
                : {
                    transform: `translate(${viewTransform.x}px, ${viewTransform.y}px) scale(${viewTransform.scale})`,
                  }
            }
          >
            <div ref={hostRef} className="absolute inset-0" />
          </div>
          <MovieOverlay
            stage={stage}
            feed={feed}
            roster={story.roster}
            snapshot={timeline.snapshots[currentIndex]}
            furniture={`${curtain} ${followable} ${recapSeen}`}
          />
          <div
            className="movie-view-toolbar"
            role="toolbar"
            aria-label="Movie view"
            data-movie-furniture
          >
            {is3d ? <GraphicsQualityControl /> : null}
            {MOVIE_2D_CHOICE_ENABLED ? (
              <div className="movie-view-group" role="group" aria-label="Renderer">
                <button
                  type="button"
                  className="movie-view-button"
                  aria-pressed={is3d}
                  onClick={() => chooseRenderer("3d")}
                  title="Cinematic 3D arena"
                >
                  <Box aria-hidden="true" className="size-3.5" />
                  3D
                </button>
                <button
                  type="button"
                  className="movie-view-button"
                  aria-pressed={!is3d}
                  onClick={() => chooseRenderer("2d")}
                  title="Top-down tactical board"
                >
                  <Square aria-hidden="true" className="size-3.5" />
                  2D
                </button>
              </div>
            ) : null}
            {is3d ? (
              <div className="movie-view-group" role="group" aria-label="Camera">
                <button
                  type="button"
                  className="movie-view-button"
                  aria-pressed={cameraMode === "director"}
                  onClick={() => sceneRef.current?.setCameraMode("director")}
                  title="The camera goes where the action is"
                >
                  <Clapperboard aria-hidden="true" className="size-3.5" />
                  Follow
                </button>
                <button
                  type="button"
                  className="movie-view-button"
                  aria-pressed={cameraMode === "overview"}
                  onClick={() => sceneRef.current?.setCameraMode("overview")}
                  title="The whole arena at once"
                >
                  <MapIcon aria-hidden="true" className="size-3.5" />
                  Arena
                </button>
                <button
                  type="button"
                  className="movie-view-button"
                  aria-pressed={cameraMode === "free"}
                  onClick={() => sceneRef.current?.setCameraMode("free")}
                  title="Your own view: drag to move, right-drag to turn, scroll to zoom"
                >
                  <Move3d aria-hidden="true" className="size-3.5" />
                  Free
                </button>
                <button
                  type="button"
                  className="movie-view-button"
                  onClick={() => sceneRef.current?.dolly(ZOOM_STEP)}
                  aria-label="Zoom out"
                >
                  <ZoomOut aria-hidden="true" className="size-4" />
                </button>
                <button
                  type="button"
                  className="movie-view-button"
                  onClick={() => sceneRef.current?.dolly(1 / ZOOM_STEP)}
                  aria-label="Zoom in"
                >
                  <ZoomIn aria-hidden="true" className="size-4" />
                </button>
              </div>
            ) : (
              <div className="movie-view-group" role="group" aria-label="Zoom">
                <button
                  type="button"
                  className="movie-view-button"
                  aria-pressed={viewTransform.scale === fitScale}
                  onClick={resetView}
                  title="The whole arena at once"
                >
                  <MapIcon aria-hidden="true" className="size-3.5" />
                  Arena
                </button>
                <button
                  type="button"
                  className="movie-view-button"
                  onClick={() => zoomByStep(1 / ZOOM_STEP)}
                  aria-label="Zoom out"
                  disabled={viewTransform.scale <= Math.min(MIN_ZOOM, fitScale)}
                >
                  <ZoomOut aria-hidden="true" className="size-4" />
                </button>
                <button
                  type="button"
                  className="movie-view-button"
                  onClick={() => zoomByStep(ZOOM_STEP)}
                  aria-label="Zoom in"
                  disabled={viewTransform.scale >= MAX_ZOOM}
                >
                  <ZoomIn aria-hidden="true" className="size-4" />
                </button>
              </div>
            )}
          </div>
          {rendererStatus === "ready" && curtain === "none" ? (
            <div className="movie-prompts">
              {followable ? (
                <button
                  type="button"
                  className="site-button"
                  data-movie-furniture
                  data-variant="go"
                  onClick={() => sceneRef.current?.setCameraMode("director")}
                >
                  <Clapperboard size={15} aria-hidden="true" /> Follow the action
                </button>
              ) : null}
              {recapSeen ? (
                <button
                  type="button"
                  className="site-button"
                  data-movie-furniture
                  onClick={showRecap}
                >
                  <ListChecks size={15} aria-hidden="true" /> Back to the recap
                </button>
              ) : recap.anyFighting ? null : (
                <button
                  type="button"
                  className="site-button"
                  data-movie-furniture
                  onClick={showRecap}
                >
                  <FastForward size={15} aria-hidden="true" /> No fighting this turn. Skip to the
                  end
                </button>
              )}
            </div>
          ) : null}
          {curtain === "lead-in" ? (
            <LeadInCard
              turnNumber={turnNumber}
              quiet={!recap.anyFighting}
              resuming={initialIndex > 0}
              onSkip={showRecap}
            />
          ) : null}
          {curtain === "play" ? (
            <PlayCard turnNumber={turnNumber} resuming={initialIndex > 0} onPlay={play} />
          ) : null}
          {curtain === "recap" ? (
            <TurnRecap
              recap={recap}
              onJump={jumpTo}
              onWatchAgain={watchAgain}
              onLook={() => setCurtain("none")}
            />
          ) : null}
          {rendererStatus !== "ready" ? (
            <div className="absolute inset-0 grid place-items-center bg-[#151816]/95">
              <p className="movie-status">
                {rendererStatus === "error"
                  ? "This browser cannot show the movie. The full log below has everything that happened."
                  : "Getting your turn movie ready…"}
              </p>
            </div>
          ) : null}
        </div>
        <MovieControls
          disabled={rendererStatus !== "ready"}
          playing={playing}
          currentIndex={currentIndex}
          maxIndex={lastIndex}
          tick={tick}
          lastTick={timeline.ticks.at(-1) ?? 0}
          marks={marks}
          speed={speed}
          compressIdle={compressIdle}
          onTogglePlaying={playing ? pause : play}
          onStepBack={() => step(-1)}
          onStepForward={() => step(1)}
          onRestart={watchAgain}
          onScrub={scrub}
          onScrubStart={holdForScrub}
          onScrubEnd={releaseScrub}
          onSpeedChange={setSpeed}
          onCompressIdleChange={setCompressIdle}
          onRecap={curtain === "recap" ? null : showRecap}
        />
        <p className="sr-only" aria-live="polite">
          {status === "paused" ? `Paused at ${formatClock(tick)}` : ""}
        </p>
      </section>
      <TurnLog story={story} sent={sent} tick={tick} onJump={jumpTo} />
    </div>
  );
}
