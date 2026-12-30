"use client";

/**
 * 3D planning board: the same arena, robots and lighting as the turn movie,
 * seen top-down by default, with orders drawn on the floor. It takes the same
 * props as the 2D `ArenaCanvas`, so the planner can swap between them.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { MatchState, TileCoord } from "../../engine/types";
import { buildMovieTimeline } from "../../renderer/animations";
import type { BattleScene3D, PlannedRobotPose } from "../../renderer3d/BattleScene3D";
import type { GroundRect } from "../../renderer3d/cameraFraming";
import type { PlannerOverlays3D } from "../../renderer3d/PlannerOverlays3D";
import { headingYaw } from "../../renderer3d/kinematics";
import {
  PLANNER_2D_CHOICE_ENABLED,
  preferredPlannerView,
  rememberPlannerView,
  type PlannerView,
} from "../../renderer3d/support";
import type { ArenaThemeId } from "../../renderer3d/themes";
import { placeOrdersRing } from "../../planner/ordersRingPlacement";
import type { Lanes } from "../../planner/trackLanes";
import { targetingTileVisual } from "../../planner/targetingVisuals";
import type { ArenaCanvasProps } from "./ArenaCanvas";
import { TargetingLegend } from "./TargetingLegend";

const TEAM_HEX: Readonly<Record<string, string>> = {
  red: "#ff5a4f",
  blue: "#5b9dff",
  green: "#4fd88a",
  yellow: "#ffd23f",
};
const CURSOR_HEX: Readonly<Record<ArenaCanvasProps["cursorState"], string>> = {
  valid: "#e8ffd0",
  blocked: "#ff5a4f",
  "out-of-home": "#ffb547",
  "out-of-bounds": "#ff5a4f",
};
const CLICK_SLOP_PX = 6;
/** A finger held this long looks at a tile instead of choosing it. */
const HOLD_MS = 450;

const VIEWS: readonly { readonly id: PlannerView; readonly label: string }[] = [
  { id: "top", label: "Top" },
  { id: "tilt", label: "Tilted" },
  { id: "orbit", label: "Orbit" },
];

/**
 * One extra set of floor markings. It redraws when its id or revision changes,
 * together with the overlays it shares a group with, so `draw` must only add:
 * never call `clear()` or `setCursor()`.
 */
export interface PlannerBoardLayer {
  readonly id: string;
  readonly revision: string | number;
  /** Follows the hovered tile: drawn in the small group the aim marker uses. */
  readonly live?: boolean;
  readonly draw: (overlays: PlannerOverlays3D) => void;
}

const NO_LAYERS: readonly PlannerBoardLayer[] = [];

/** Canvas pixels covered by panels, with the canvas size they were measured at. */
export interface BoardInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly canvas: { readonly width: number; readonly height: number };
  /** How much of the timeline the player keeps open; the board makes room when it changes. */
  readonly lanes: Lanes;
}

export interface PlannerBoard3DProps extends ArenaCanvasProps {
  readonly match: MatchState;
  readonly theme: ArenaThemeId;
  /** Cached legality lookup lets ordinary hover stay local to the board. */
  readonly cursorStateAt: (tile: TileCoord | null) => ArenaCanvasProps["cursorState"];
  /** An explicit Move command may target an occupied tile without selecting its robot. */
  readonly movingInteractionActive: boolean;
  /** Falls back to the 2D board (renderer failure or the player's choice). */
  readonly onUse2D: () => void;
  /**
   * CSS pixels of the board covered by overlaid UI; the camera frames around
   * them. A panel that opens or closes never moves the camera: only a new
   * canvas size reframes the board.
   */
  readonly insets?: BoardInsets;
  /** Content pinned above a tile that follows the camera (the orders ring). */
  readonly anchorTile?: TileCoord | null;
  readonly anchorContent?: ReactNode;
  /** Extra chrome laid over the board. */
  readonly children?: ReactNode;
  /** Buttons that change what the board shows, under the camera buttons. */
  readonly viewToggles?: ReactNode;
  /** Cards stacked under the camera buttons, in the one right-hand column. */
  readonly side?: ReactNode;
  /** The right-hand column, so its width can be kept clear of the board. */
  readonly sideRef?: RefObject<HTMLDivElement | null>;
  /** Key to the extra floor markings, in the row above the timeline. */
  readonly legend?: ReactNode;
  /** Extra floor markings, drawn after the board's own. */
  readonly layers?: readonly PlannerBoardLayer[];
  /** A live layer for the tile pointed at. Asked here, so hovering redraws only the board. */
  readonly pointedLayer?: ((tile: TileCoord) => PlannerBoardLayer) | null;
  /** Told when the hovered or tapped tile changes. Keep the work behind it small. */
  readonly onHoverTile?: (tile: TileCoord | null) => void;
  /** What the opening view must show: the home corner, or the squad on the field. */
  readonly openingRegion?: GroundRect | null;
}

export function PlannerBoard3D(props: PlannerBoard3DProps) {
  const {
    match,
    theme,
    arena,
    robots,
    contacts,
    ghosts,
    bombs,
    homeAreas,
    route,
    openingRegion = null,
    cursorStateAt,
    targetingOverlay,
    firingInteractionActive,
    movingInteractionActive,
    onAssumedPosture,
    onCursor,
    onChooseTile,
    onChooseRobot,
    onUse2D,
    insets,
    anchorTile = null,
    anchorContent = null,
    children = null,
    viewToggles = null,
    side = null,
    sideRef,
    legend = null,
    layers: givenLayers = NO_LAYERS,
    pointedLayer = null,
    onHoverTile,
  } = props;
  const anchorRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const cameraControlsRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<BattleScene3D | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [view, setView] = useState<PlannerView>("top");
  const [quarter, setQuarter] = useState(0);
  const pressRef = useRef<{ x: number; y: number; id: number } | null>(null);
  const activePointers = useRef(new Set<number>());
  const holdTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(holdTimer.current), []);
  const hoverRef = useRef<string | null>(null);
  const [cursor, setCursor] = useState(props.cursor);
  const cursorState = cursorStateAt(cursor);
  const moveCursor = (tile: TileCoord | null, at = performance.now()) => {
    // Put the marker in the next GPU frame immediately. Normal hover does not
    // need to rerender the whole planner, squad rail, or every timeline lane.
    sceneRef.current?.overlays.setCursor(tile, CURSOR_HEX[cursorStateAt(tile)]);
    sceneRef.current?.recordCursorInput(at);
    setCursor(tile);
  };
  useEffect(() => {
    if (firingInteractionActive) onCursor(cursor);
  }, [cursor, firingInteractionActive, onCursor]);
  useEffect(() => {
    onHoverTile?.(cursor);
  }, [cursor, onHoverTile]);

  // The scene is built once per arena and theme; everything else is synced.
  const sceneKey = `${arena.sizeName}:${arena.width}x${arena.height}:${theme}`;
  const matchRef = useRef(match);
  matchRef.current = match;
  useEffect(() => {
    let disposed = false;
    const host = hostRef.current;
    if (host === null) return;
    setStatus("loading");
    const initialView = preferredPlannerView();
    setView(initialView);
    let observer: ResizeObserver | undefined;
    void (async () => {
      try {
        const { BattleScene3D } = await import("../../renderer3d/BattleScene3D");
        if (disposed) return;
        const state = matchRef.current;
        const scene = await BattleScene3D.create(host, state, buildMovieTimeline(state, []), {
          theme,
        });
        if (disposed) {
          scene.dispose();
          return;
        }
        scene.setPlanningLook(true);
        scene.resize();
        scene.onFailure = () => setStatus("error");
        sceneRef.current = scene;
        // Automated visual checks find tiles on screen through this handle.
        if (new URLSearchParams(window.location.search).has("capture"))
          (window as unknown as { __plannerBoard?: BattleScene3D }).__plannerBoard = scene;
        observer = new ResizeObserver(() => scene.resize());
        observer.observe(host);
        setStatus("ready");
      } catch (error) {
        if (disposed) return;
        console.error("Could not start the 3D board.", error);
        setStatus("error");
      }
    })();
    return () => {
      disposed = true;
      observer?.disconnect();
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, [sceneKey, theme]);

  // Robots: own squad plus enemies currently in sight.
  const poses = useMemo<PlannedRobotPose[]>(
    () => [
      ...robots.map((robot) => ({
        id: robot.id,
        robotClass: robot.robotClass,
        color: robot.color,
        position: robot.position,
        posture: robot.posture,
        scanHeading: robot.scanHeading,
        ...(robot.hp === undefined ? {} : { hp: robot.hp }),
        ...(robot.armor === undefined ? {} : { armor: robot.armor }),
      })),
      ...contacts.map((contact) => ({
        id: contact.id,
        robotClass: contact.robotClass,
        color: contact.color,
        position: contact.position,
        posture: contact.posture,
        scanHeading: contact.scanHeading,
      })),
    ],
    [robots, contacts],
  );
  const poseKey = poses
    .map(
      (pose) =>
        `${pose.id}:${pose.robotClass}:${pose.color}:${pose.posture}:${pose.scanHeading}:${pose.hp}:${pose.armor}:${pose.position === "dock" ? "dock" : `${pose.position.x},${pose.position.y}`}`,
    )
    .join(";");
  useEffect(() => {
    if (status !== "ready") return;
    sceneRef.current?.syncRobots(poses, true);
    // Rehearsal ticks often have identical poses; do not restart rig tweens
    // just because React produced another array.
  }, [poseKey, status]);

  const layers =
    pointedLayer === null || cursor === null ? givenLayers : [...givenLayers, pointedLayer(cursor)];
  // Extra layers redraw by id and revision; the array itself may be new each render.
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const layerKey = (live: boolean) =>
    layers
      .filter((layer) => (layer.live ?? false) === live)
      .map((layer) => `${layer.id}@${layer.revision}`)
      .join("|");
  const drawLayers = (overlays: PlannerOverlays3D, live: boolean) => {
    for (const layer of layersRef.current) if ((layer.live ?? false) === live) layer.draw(overlays);
  };
  const steadyLayerKey = layerKey(false);
  const liveLayerKey = layerKey(true);

  // Floor overlays.
  const selected = robots.find((robot) => robot.selected);
  const targeting = targetingOverlay;
  useEffect(() => {
    const scene = sceneRef.current;
    if (status !== "ready" || scene === null) return;
    const overlays = scene.overlays;
    overlays.clear();
    if (targeting === null) {
      for (const area of homeAreas)
        overlays.homeArea(area.tiles, TEAM_HEX[area.color] ?? area.color);
    }
    const teamHex = selected === undefined ? "#ffffff" : (TEAM_HEX[selected.color] ?? "#ffffff");
    if (route.length > 1)
      overlays.route({
        tiles: route,
        color: teamHex,
        secondMarks: [],
        emphasis: "selected",
      });
    if (selected !== undefined && selected.position !== "dock")
      overlays.selection(selected.position, teamHex);
    for (const contact of contacts) overlays.contact(contact.position);
    for (const ghost of ghosts) overlays.lastKnown(ghost.at);
    for (const bomb of bombs ?? []) overlays.armedBomb(bomb.at);
    drawLayers(overlays, false);
  }, [
    status,
    steadyLayerKey,
    targeting === null,
    homeAreas,
    route,
    selected?.color,
    selected?.position === "dock" ? "dock" : selected?.position.x,
    selected?.position === "dock" ? "dock" : selected?.position.y,
    contacts,
    ghosts,
    bombs,
  ]);

  // Hover changes only the aim marker, never the heatmap or squad overlays.
  useEffect(() => {
    const overlays = sceneRef.current?.targetingOverlays;
    if (status !== "ready" || overlays === undefined) return;
    overlays.clear();
    if (targeting === null) return;
    overlays.heatmap(
      targeting.tiles.map((tile) => {
        const visual = targetingTileVisual(tile);
        return {
          tile: tile.tile,
          color: visual.color,
          alpha: visual.alpha,
          pattern: visual.pattern,
        };
      }),
    );
    overlays.wedge(
      targeting.origin,
      headingYaw(targeting.heading),
      Math.PI / 2,
      targeting.maxDistance,
      targeting.mode === "aim" ? "#fde68a" : "#67e8f9",
    );
  }, [
    status,
    targeting?.tiles,
    targeting?.origin,
    targeting?.heading,
    targeting?.maxDistance,
    targeting?.mode,
  ]);

  useEffect(() => {
    const overlays = sceneRef.current?.aimOverlays;
    if (status !== "ready" || overlays === undefined) return;
    overlays.clear();
    if (targeting?.target != null)
      overlays.aim(targeting.origin, targeting.target, "#fde047", targeting.resolution === "blast");
    drawLayers(overlays, true);
  }, [status, liveLayerKey, targeting?.origin, targeting?.target, targeting?.resolution]);

  useEffect(() => {
    if (status !== "ready") return;
    sceneRef.current?.overlays.setCursor(cursor, CURSOR_HEX[cursorState]);
  }, [cursor, cursorState, status]);

  // Framing: the latest view, chrome and region, read only when the board
  // reframes, so a panel opening or a robot moving never moves the camera.
  const framing = useRef({ view, quarter, whole: false, insets, openingRegion });
  framing.current = { ...framing.current, view, quarter, insets, openingRegion };
  const reframe = (animate: boolean) => {
    const scene = sceneRef.current;
    if (scene === null) return;
    const now = framing.current;
    if (now.insets !== undefined) scene.setViewInsets(now.insets);
    scene.planView(now.view, now.quarter, animate, now.whole ? null : now.openingRegion);
  };
  const canvasKey = insets === undefined ? "" : `${insets.canvas.width}x${insets.canvas.height}`;
  useEffect(() => {
    if (status === "ready") reframe(false);
  }, [canvasKey, status]);
  // Opening or folding the timeline covers or frees a third of the board. Make
  // room for it, unless the player has chosen their own view.
  const lanesKey = insets?.lanes;
  const framedLanes = useRef(lanesKey);
  useEffect(() => {
    if (status !== "ready" || framedLanes.current === lanesKey) return;
    framedLanes.current = lanesKey;
    if (sceneRef.current?.planViewUntouched === true) reframe(true);
  }, [lanesKey, status]);

  // Keep anchored content glued to its tile as the camera pans and zooms.
  useEffect(() => {
    if (status !== "ready" || anchorTile === null) return;
    let frame = 0;
    const follow = () => {
      const scene = sceneRef.current;
      const element = anchorRef.current;
      if (scene !== null && element !== null) {
        const point = scene.screenOf(anchorTile, 0.6);
        const host = hostRef.current;
        if (host !== null) {
          // Home-corner robots and panned tiles can otherwise put orders under
          // the header, squad rail, timeline, or the floating camera buttons.
          // Keep every button reachable.
          const origin = host.getBoundingClientRect();
          const controls = cameraControlsRef.current?.getBoundingClientRect();
          const { x, y } = placeOrdersRing(
            point,
            {
              left: insets?.left ?? 0,
              top: insets?.top ?? 0,
              right: host.clientWidth - (insets?.right ?? 0),
              bottom: host.clientHeight - (insets?.bottom ?? 0),
            },
            controls === undefined
              ? []
              : [
                  {
                    left: controls.left - origin.left,
                    top: controls.top - origin.top,
                    right: controls.right - origin.left,
                    bottom: controls.bottom - origin.top,
                  },
                ],
          );
          element.style.transform = `translate(${x}px, ${y}px)`;
        }
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [anchorTile, status, insets]);

  /** A new angle or rotation keeps the framing in use; Fit switches to the whole board. */
  const changeView = (next: PlannerView, nextQuarter = quarter, whole = framing.current.whole) => {
    setView(next);
    setQuarter(nextQuarter);
    rememberPlannerView(next);
    framing.current = { ...framing.current, view: next, quarter: nextQuarter, whole };
    reframe(true);
  };

  const tileAt = (event: PointerEvent<HTMLDivElement>): TileCoord | null =>
    sceneRef.current?.tileAtClient(event.clientX, event.clientY) ?? null;

  const choose = (tile: TileCoord, modifiers: { ctrl: boolean; shift: boolean }) => {
    const robot = robots.find(
      (candidate) =>
        candidate.hp !== 0 &&
        candidate.position !== "dock" &&
        candidate.position.x === tile.x &&
        candidate.position.y === tile.y,
    );
    if (
      robot !== undefined &&
      selected?.position !== "dock" &&
      !firingInteractionActive &&
      !movingInteractionActive &&
      !(modifiers.ctrl && modifiers.shift)
    )
      onChooseRobot(robot.id);
    else onChooseTile(tile, modifiers);
  };

  return (
    <div className="planner-canvas-shell">
      <div
        className="planner-canvas planner-board-3d"
        role="application"
        tabIndex={0}
        aria-label={`${arena.sizeName} planning board, 3D view. Click or tap a tile, or use arrow keys and Enter to choose it.`}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          const delta =
            event.key === "ArrowUp"
              ? [0, -1]
              : event.key === "ArrowDown"
                ? [0, 1]
                : event.key === "ArrowLeft"
                  ? [-1, 0]
                  : event.key === "ArrowRight"
                    ? [1, 0]
                    : null;
          if (delta !== null) {
            event.preventDefault();
            const origin = cursor ??
              (selected?.position !== "dock" ? selected?.position : null) ?? { x: 0, y: 0 };
            moveCursor(
              {
                x: Math.max(0, Math.min(arena.width - 1, origin.x + delta[0]!)),
                y: Math.max(0, Math.min(arena.height - 1, origin.y + delta[1]!)),
              },
              event.timeStamp,
            );
          } else if ((event.key === "Enter" || event.key === " ") && cursor !== null) {
            event.preventDefault();
            choose(cursor, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey });
          }
        }}
        data-cursor-state={cursorState}
        data-targeting-active={firingInteractionActive ? "true" : "false"}
        onPointerDown={(event) => {
          if (event.target !== sceneRef.current?.canvas) return;
          activePointers.current.add(event.pointerId);
          window.clearTimeout(holdTimer.current);
          if (activePointers.current.size > 1) {
            pressRef.current = null;
            return;
          }
          if (event.button !== 0) return;
          const press = { x: event.clientX, y: event.clientY, id: event.pointerId };
          pressRef.current = press;
          const held = event.pointerType === "mouse" ? null : tileAt(event);
          if (held !== null)
            holdTimer.current = window.setTimeout(() => {
              // Moving, lifting or a second finger has already ended the press.
              if (pressRef.current !== press) return;
              pressRef.current = null;
              moveCursor(held);
            }, HOLD_MS);
        }}
        onPointerMove={(event) => {
          const press = pressRef.current;
          if (
            press !== null &&
            Math.hypot(event.clientX - press.x, event.clientY - press.y) > CLICK_SLOP_PX
          )
            pressRef.current = null;
          // Ignore DOM controls over the canvas; they must not move the board
          // cursor or trigger an expensive path preview behind an orders menu.
          if (event.target !== sceneRef.current?.canvas) return;
          if (event.pointerType !== "mouse") return;
          const tile = tileAt(event);
          const key = tile === null ? null : `${tile.x},${tile.y}`;
          if (key === hoverRef.current) return;
          hoverRef.current = key;
          moveCursor(tile, event.timeStamp);
        }}
        onPointerLeave={(event) => {
          activePointers.current.delete(event.pointerId);
          pressRef.current = null;
          if (event.pointerType !== "mouse") return;
          hoverRef.current = null;
          moveCursor(null, event.timeStamp);
        }}
        onPointerUp={(event) => {
          activePointers.current.delete(event.pointerId);
          const press = pressRef.current;
          pressRef.current = null;
          if (press === null || press.id !== event.pointerId || event.button !== 0) return;
          if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > CLICK_SLOP_PX) return;
          const tile = tileAt(event);
          if (tile === null) return;
          if (event.pointerType !== "mouse") moveCursor(tile, event.timeStamp);
          choose(tile, { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey });
        }}
        onPointerCancel={(event) => {
          activePointers.current.delete(event.pointerId);
          pressRef.current = null;
        }}
      >
        <div ref={hostRef} className="absolute inset-0" />
        {anchorTile === null || anchorContent === null || status !== "ready" ? null : (
          <div ref={anchorRef} className="planner-board-anchor">
            {anchorContent}
          </div>
        )}
        {children}
        <div className="planner-board-footer">
          {legend}
          {targetingOverlay === null || targetingOverlay.previewOnly ? null : (
            <TargetingLegend
              overlay={targetingOverlay}
              onAssumedPosture={onAssumedPosture}
              onBlockBoardHover={() => moveCursor(null)}
            />
          )}
          {cursor === null ? null : (
            <div className="planner-coord-chip" data-state={cursorState} aria-hidden="true">
              <strong>
                {cursor.x},{cursor.y}
              </strong>
              <span>
                {cursorState === "valid"
                  ? "OK"
                  : cursorState === "blocked"
                    ? "Blocked"
                    : cursorState === "out-of-home"
                      ? "Outside home"
                      : "Off board"}
              </span>
            </div>
          )}
        </div>
        {status !== "ready" ? (
          <div
            className="planner-canvas-loading"
            role="status"
            // Centred in the part of the board that no panel covers.
            style={{
              paddingTop: insets?.top,
              paddingRight: insets?.right,
              paddingBottom: insets?.bottom,
              paddingLeft: insets?.left,
            }}
          >
            {status === "error" ? (
              <div className="grid justify-items-center gap-3 text-sm tracking-normal text-white/80 normal-case">
                The 3D board could not be drawn.
                <button type="button" className="site-button" data-variant="go" onClick={onUse2D}>
                  Use the 2D board
                </button>
              </div>
            ) : (
              "Loading arena…"
            )}
          </div>
        ) : null}
      </div>
      <div className="tactical-side" ref={sideRef}>
        <div
          ref={cameraControlsRef}
          className="planner-camera-controls planner-view-controls"
          aria-label="Board camera"
        >
          <div className="planner-view-segment" role="group" aria-label="Camera angle">
            {VIEWS.map((option) => (
              <button
                key={option.id}
                type="button"
                className="cursor-pointer"
                aria-pressed={view === option.id}
                disabled={status !== "ready"}
                onClick={() => changeView(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className="planner-view-segment" role="group" aria-label="Rotate and zoom">
            <button
              type="button"
              className="cursor-pointer"
              aria-label="Rotate board left"
              disabled={status !== "ready"}
              onClick={() => changeView(view, (quarter + 3) % 4)}
            >
              ⟲
            </button>
            <button
              type="button"
              className="cursor-pointer"
              aria-label="Rotate board right"
              disabled={status !== "ready"}
              onClick={() => changeView(view, (quarter + 1) % 4)}
            >
              ⟳
            </button>
            <button
              type="button"
              className="cursor-pointer"
              aria-label="Zoom out"
              disabled={status !== "ready"}
              onClick={() => sceneRef.current?.dolly(1.2)}
            >
              −
            </button>
            <button
              type="button"
              className="cursor-pointer"
              aria-label="Zoom in"
              disabled={status !== "ready"}
              onClick={() => sceneRef.current?.dolly(1 / 1.2)}
            >
              +
            </button>
            <button
              type="button"
              className="cursor-pointer"
              aria-label="Fit the whole arena"
              disabled={status !== "ready"}
              onClick={() => changeView(view, quarter, true)}
            >
              Fit
            </button>
            {PLANNER_2D_CHOICE_ENABLED ? (
              <button type="button" className="cursor-pointer" onClick={onUse2D}>
                2D
              </button>
            ) : null}
          </div>
          {viewToggles}
        </div>
        {side}
      </div>
    </div>
  );
}
