"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { MatchState, Posture, RobotCommandSegment, TurnOrders } from "../../../engine/types";
import type { BlastHazard } from "../../../planner/intel/blastSafety";
import { createIntelBoard, type IntelBoard } from "../../../planner/intel/board";
import {
  EMPTY_SIGHTINGS,
  loadSightings,
  rememberSnapshot,
  saveSightings,
  sightingsKey,
} from "../../../planner/intel/memory";
import { planIntel, type PlanIntel } from "../../../planner/intel/planIntel";
import {
  DEFAULT_INTEL_PREFERENCES,
  loadIntelPreferences,
  saveIntelPreferences,
  toggleIntelView,
  type IntelPreferences,
  type IntelView,
} from "../../../planner/intel/preferences";
import { finalState } from "../../../planner/intel/robotTrack";
import type { IntelRules } from "../../../planner/intel/rules";
import { intelBoardLayers, type IntelBoardLayer } from "./boardLayers";
import { createInspectedTile, type InspectedTile } from "./inspectedTile";

export interface PlannerIntelInput {
  /** The participant's own projected state. */
  readonly match: MatchState;
  /** Tells one match's remembered sightings from another's. */
  readonly matchId: string;
  readonly playerId: string;
  readonly orders: TurnOrders;
  readonly selectedRobotId: string | null;
  readonly previewTick: number;
  /** The order being set up, tried out after the robot's confirmed ones. Memoise it. */
  readonly draft?: {
    readonly robotId: string;
    readonly segments: readonly RobotCommandSegment[];
  } | null;
  readonly rules?: IntelRules;
}

export interface PlannerIntelViews {
  readonly board: IntelBoard;
  readonly intel: PlanIntel;
  readonly preferences: IntelPreferences;
  readonly toggle: (view: IntelView) => void;
  readonly layers: readonly IntelBoardLayer[];
  readonly inspected: InspectedTile;
  readonly dangerPosture: Posture;
  readonly setDangerPosture: (posture: Posture) => void;
  readonly focusedEnemyId: string | null;
  readonly focusEnemy: (enemyId: string | null) => void;
  /** Blasts the order being set up would cause; empty while none is. */
  readonly draftHazards: readonly BlastHazard[];
}

const NO_HAZARDS: readonly BlastHazard[] = [];

const deviceStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/** Everything the tactical views need, worked out from what this player may know. */
export const usePlannerIntel = (input: PlannerIntelInput): PlannerIntelViews => {
  const { match, matchId, playerId, orders, draft = null, selectedRobotId, previewTick } = input;
  const { rules } = input;
  const { arena } = match;
  const board = useMemo(() => createIntelBoard(arena, rules), [arena, rules]);

  // Read after mounting: the server has no device storage to read from.
  const [preferences, setPreferences] = useState(DEFAULT_INTEL_PREFERENCES);
  useEffect(() => setPreferences(loadIntelPreferences(deviceStorage())), []);
  const toggle = useCallback((view: IntelView) => {
    setPreferences((current) => {
      const next = toggleIntelView(current, view);
      saveIntelPreferences(deviceStorage(), next);
      return next;
    });
  }, []);

  const [memory, setMemory] = useState(EMPTY_SIGHTINGS);
  useEffect(() => {
    const storage = deviceStorage();
    const key = sightingsKey(matchId, playerId);
    const known = storage === null ? EMPTY_SIGHTINGS : loadSightings(storage, key);
    const next = rememberSnapshot(known, match, playerId);
    if (storage !== null) saveSightings(storage, key, next);
    setMemory(next);
  }, [match, matchId, playerId]);

  const intel = useMemo(
    () => planIntel({ board, match, playerId, orders, memory, draft }),
    [board, draft, match, memory, orders, playerId],
  );
  const revision = useRef({ intel, count: 0 });
  if (revision.current.intel !== intel)
    revision.current = { intel, count: revision.current.count + 1 };

  // The danger view follows the selected robot's planned posture until the player picks one.
  const [chosenPosture, setDangerPosture] = useState<Posture | null>(null);
  const track = selectedRobotId === null ? undefined : intel.tracks.get(selectedRobotId);
  const dangerPosture =
    chosenPosture ?? (track === undefined ? "upright" : finalState(track).posture);

  // Walking times are the slow part of the tile details. Work them out right
  // after an edit, so the first hover is as quick as the rest.
  const inspecting = preferences.inspector;
  useEffect(() => {
    if (!inspecting || track === undefined) return;
    const { position, posture } = finalState(track);
    if (position === "dock") return;
    const timer = window.setTimeout(() => board.travelFrom(position, posture), 0);
    return () => window.clearTimeout(timer);
  }, [board, inspecting, track]);

  const [focused, focusEnemy] = useState<string | null>(null);
  const focusedEnemyId = intel.enemies.some((enemy) => enemy.id === focused) ? focused : null;

  const [inspected] = useState(createInspectedTile);
  const sightOn = preferences.sight;
  // Follows the pointer only while the sight view needs it.
  const sightTile = useSyncExternalStore(
    inspected.subscribe,
    () => (sightOn ? inspected.get() : null),
    () => null,
  );

  const draftStart =
    draft === null
      ? 0
      : (orders.timelines.find((timeline) => timeline.robotId === draft.robotId)?.segments.length ??
        0);
  const draftHazards = useMemo(
    () =>
      draft === null
        ? NO_HAZARDS
        : intel.hazards.filter(
            (hazard) =>
              hazard.sourceRobotId === draft.robotId && (hazard.segmentIndex ?? -1) >= draftStart,
          ),
    [draft, draftStart, intel],
  );

  const layers = intelBoardLayers({
    board,
    intel,
    revision: revision.current.count,
    preferences,
    dangerPosture,
    previewTick,
    sightTile,
    focusedEnemyId,
    hazards: draftHazards,
  });
  return {
    board,
    intel,
    preferences,
    toggle,
    layers,
    inspected,
    dangerPosture,
    setDangerPosture,
    focusedEnemyId,
    focusEnemy,
    draftHazards,
  };
};
