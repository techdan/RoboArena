"use client";

/**
 * The tactical views as ready-made pieces for the planner's own slots: the
 * switches under the camera buttons, the cards in the right-hand column, the
 * lines inside an order card, the notes in the squad rail and the floor marks.
 */

import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { rulesFor } from "../../../engine/tunedRules";
import type {
  MatchState,
  RobotCommandSegment,
  RobotState,
  TileCoord,
  TurnOrders,
  WeaponId,
} from "../../../engine/types";
import { sameTile } from "../../../planner/intel/board";
import type { LastSeenMark } from "../../../planner/intel/knowledge";
import { isExplosiveWeapon } from "../../../planner/intel/landing";
import { shotOdds } from "../../../planner/intel/odds";
import { shotValueOnEnemies } from "../../../planner/intel/shotValue";
import { sightLayer, type IntelBoardLayer } from "./boardLayers";
import { BlastWarnings } from "./BlastWarnings";
import { EnemyCards } from "./EnemyCards";
import { InspectedTileCard } from "./InspectedTileCard";
import type { InspectedTile } from "./inspectedTile";
import { IntelLegend } from "./IntelLegend";
import { IntelToggles } from "./IntelToggles";
import { RobotNotes } from "./RobotNotes";
import { ShotValuePanel } from "./ShotValuePanel";
import { useIntelBoard, usePlannerIntel } from "./usePlannerIntel";

/** The order whose card is open, before it is confirmed. */
export type OrderInHand =
  | {
      readonly kind: "aim";
      /** The locked target, or the hovered tile while choosing. */
      readonly target: TileCoord | null;
      readonly weapon: WeaponId;
      readonly shots: number;
    }
  | {
      readonly kind: "scan";
      readonly weapon: WeaponId;
      readonly maxDistance: number;
      readonly seconds: number;
    }
  | {
      readonly kind: "zap" | "place-bomb" | "self-destruct";
      readonly seconds: number;
    };

export interface TacticalPanelsInput {
  readonly match: MatchState;
  readonly matchId: string;
  readonly playerId: string;
  readonly orders: TurnOrders;
  /** The selected robot as its confirmed orders leave it. */
  readonly robot: RobotState;
  readonly previewTick: number;
  readonly order: OrderInHand | null;
}

export interface TacticalPanels {
  readonly viewToggles: ReactNode;
  /** What the shading means; null while no shaded view is on. */
  readonly legend: ReactNode;
  readonly side: ReactNode;
  /** Extra lines for the open order card; null when there is nothing to add. */
  readonly orderFacts: ReactNode;
  readonly notesFor: (robotId: string) => ReactNode;
  readonly layers: readonly IntelBoardLayer[];
  /** The X marks to draw: where enemies now out of sight were last seen. */
  readonly marks: readonly LastSeenMark[];
  /** The sight view, while it is on. */
  readonly pointedLayer: ((tile: TileCoord) => IntelBoardLayer) | null;
  readonly onHoverTile: (tile: TileCoord | null) => void;
}

/** The orders worth trying out early: those that could catch the player's own robots. */
const blastSegments = (order: OrderInHand | null): readonly RobotCommandSegment[] => {
  switch (order?.kind) {
    case "aim": {
      const { target, weapon, shots } = order;
      if (target === null || !isExplosiveWeapon(weapon)) return [];
      return Array.from({ length: shots }, () => ({
        kind: "aim-and-fire" as const,
        target,
        weapon,
        repeat: false,
      }));
    }
    case "scan":
      return isExplosiveWeapon(order.weapon)
        ? [
            {
              kind: "scan-and-fire",
              weapon: order.weapon,
              maxDistance: order.maxDistance,
              seconds: order.seconds,
            },
          ]
        : [];
    case "place-bomb":
      return [{ kind: "place-bomb", fuseSeconds: order.seconds }];
    case "self-destruct":
      return [{ kind: "self-destruct" }];
    default:
      return [];
  }
};

/** The key to the sight view, which follows the pointer without redrawing the planner. */
function SightKey({ inspected }: { readonly inspected: InspectedTile }) {
  const tile = useSyncExternalStore(inspected.subscribe, inspected.get, () => null);
  return <IntelLegend view="sight" tile={tile} />;
}

export const useTacticalPanels = (input: TacticalPanelsInput): TacticalPanels => {
  const { match, matchId, playerId, orders, robot, previewTick } = input;
  // The planner builds this object anew on every redraw; keep one until it changes.
  const orderText = JSON.stringify(input.order);
  const order = useMemo(() => JSON.parse(orderText) as OrderInHand | null, [orderText]);
  const board = useIntelBoard(match, matchId, rulesFor(match.config));
  const aim = useMemo(() => {
    if (order?.kind !== "aim" || order.target === null || robot.position === "dock") return null;
    const { accuracy } = robot.definition;
    const shooter = { at: robot.position, heading: robot.scanHeading, accuracy };
    const { status } = shotOdds(
      {
        board,
        from: shooter.at,
        heading: shooter.heading,
        to: order.target,
        posture: "upright",
        accuracy,
        weapon: board.rules.weapons[order.weapon],
      },
      { fireMode: "aim" },
    );
    // The card itself says why a shot cannot be ordered.
    if (status !== "eligible") return null;
    return { shooter, target: order.target, weapon: order.weapon, shots: order.shots };
  }, [board, order, robot.definition, robot.position, robot.scanHeading]);
  const refused = order?.kind === "aim" && aim === null;
  const draft = useMemo(() => {
    const segments = refused ? [] : blastSegments(order);
    return segments.length === 0 ? null : { robotId: robot.id, segments };
  }, [order, refused, robot.id]);
  const views = usePlannerIntel({
    board,
    match,
    matchId,
    playerId,
    orders,
    selectedRobotId: robot.id,
    previewTick,
    draft,
  });
  const { intel, preferences, draftHazards: hazards } = views;
  const [listOpen, setEnemiesOpen] = useState(false);
  const enemiesOpen = listOpen && intel.cards.length > 0;

  const best = useMemo(
    () =>
      aim === null
        ? null
        : shotValueOnEnemies({
            board,
            shooter: aim.shooter,
            weapon: aim.weapon,
            aimAt: aim.target,
            shots: aim.shots,
            enemies: intel.enemies,
          }),
    [aim, board, intel.enemies],
  );

  // Holding a tile asks for its details, so on touch they replace the open list.
  const { point } = views.inspected;
  const onHoverTile = useCallback(
    (tile: TileCoord | null) => {
      point(tile);
      if (tile !== null && window.matchMedia("(pointer: coarse)").matches) setEnemiesOpen(false);
    },
    [point],
  );

  const enemyName = (enemyId: string) =>
    intel.enemies.find((enemy) => enemy.id === enemyId)?.label ?? "an enemy";
  const nameOf = (robotId: string) => intel.names.get(robotId) ?? "A robot";
  const warns = preferences.warnings && hazards.length > 0;
  const orderFacts =
    order === null || (best === null && !warns) ? null : (
      <>
        {best === null ? null : (
          <ShotValuePanel
            value={best.value}
            targetName={best.enemy.label}
            named={aim !== null && sameTile(best.enemy.at, aim.target)}
          />
        )}
        {warns ? (
          <BlastWarnings hazards={hazards} nameOf={nameOf} enemyName={enemyName} sayWhenClear />
        ) : null}
      </>
    );

  const remembered = intel.enemies.filter((enemy) => enemy.certainty === "remembered").length;
  const anyBounded = useMemo(
    () => preferences.danger && intel.whereabouts().size > 0,
    [intel, preferences.danger],
  );
  const legend = preferences.danger ? (
    <IntelLegend
      view="danger"
      posture={views.dangerPosture}
      onPosture={views.setDangerPosture}
      anySeen={intel.enemies.some((enemy) => enemy.certainty === "seen")}
      anyRemembered={remembered > 0}
      anyBounded={anyBounded}
    />
  ) : preferences.coverage ? (
    <IntelLegend
      view="coverage"
      tick={previewTick}
      scanning={[...intel.tracks.values()].some((track) =>
        track.scans.some((scan) => scan.startTick <= previewTick && previewTick < scan.endTick),
      )}
    />
  ) : preferences.sight ? (
    <SightKey inspected={views.inspected} />
  ) : null;

  return {
    viewToggles: <IntelToggles preferences={preferences} onToggle={views.toggle} />,
    legend,
    // The order being set up needs the column; after that, one card is open at a time.
    side:
      order !== null ? null : (
        <div className="intel-column">
          <EnemyCards
            cards={intel.cards}
            focusedId={views.focusedEnemyId}
            onFocus={views.focusEnemy}
            open={enemiesOpen}
            onOpen={setEnemiesOpen}
          />
          {preferences.inspector && !enemiesOpen ? (
            <InspectedTileCard
              inspected={views.inspected}
              intel={intel}
              selectedRobotId={robot.id}
            />
          ) : null}
        </div>
      ),
    orderFacts,
    notesFor: (robotId) =>
      preferences.notes ? (
        <RobotNotes
          notes={intel.notes.filter((note) => note.robotId === robotId)}
          compact={robotId !== robot.id}
        />
      ) : null,
    layers: views.layers,
    marks: views.marks,
    pointedLayer: preferences.sight ? (tile) => sightLayer(board, tile) : null,
    onHoverTile,
  };
};
