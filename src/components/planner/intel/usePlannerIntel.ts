"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Ruleset } from "../../../engine/ruleset";
import type {
  LastKnownMarker,
  MatchState,
  Posture,
  RobotCommandSegment,
  TurnOrders,
} from "../../../engine/types";
import { loadArchivedTurn } from "../../../lib/replays/turnArchive";
import type { BlastHazard } from "../../../planner/intel/blastSafety";
import { createIntelBoard, type IntelBoard } from "../../../planner/intel/board";
import { lastSeenMarks, type LastSeenMark } from "../../../planner/intel/knowledge";
import {
  EMPTY_SIGHTINGS,
  loadSightings,
  rememberSnapshot,
  rememberTurn,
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
import { intelBoardLayers, type IntelBoardLayer } from "./boardLayers";
import { createInspectedTile, type InspectedTile } from "./inspectedTile";

export interface PlannerIntelInput {
  readonly board: IntelBoard;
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
}

export interface PlannerIntelViews {
  readonly intel: PlanIntel;
  readonly preferences: IntelPreferences;
  readonly toggle: (view: IntelView) => void;
  readonly layers: readonly IntelBoardLayer[];
  /** The X marks: where enemies now out of sight were last seen. */
  readonly marks: readonly LastSeenMark[];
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

/**
 * The match's board, with the sight lines worked out so far.
 *
 * A match keeps its arena, but the page hands over a new copy of it on every
 * redraw. Holding on to the first one keeps that work.
 */
export const useIntelBoard = (
  { arena }: Pick<MatchState, "arena">,
  matchId: string,
  rules?: Ruleset,
): IntelBoard => useMemo(() => createIntelBoard(arena, rules), [matchId, rules]);

/** Everything the tactical views need, worked out from what this player may know. */
export const usePlannerIntel = (input: PlannerIntelInput): PlannerIntelViews => {
  const { board, match, matchId, playerId, orders, selectedRobotId, previewTick } = input;
  const { draft = null } = input;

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
  const { turnNumber } = match;
  useEffect(() => {
    let current = true;
    const storage = deviceStorage();
    const key = sightingsKey(matchId, playerId);
    void (async () => {
      let known = storage === null ? EMPTY_SIGHTINGS : loadSightings(storage, key);
      // The page keeps every finished turn it was sent, already limited to what
      // this player saw. It tells when each enemy was last seen, and in what state.
      const movie =
        known.movieTurn >= turnNumber - 1 ? null : await loadArchivedTurn(matchId, turnNumber - 1);
      if (!current) return;
      if (movie !== null) known = rememberTurn(known, movie, playerId);
      const next = rememberSnapshot(known, match, playerId);
      if (storage !== null) saveSightings(storage, key, next);
      setMemory(next);
    })();
    return () => {
      current = false;
    };
    // The state a turn is planned from stays the same until the next turn.
  }, [matchId, playerId, turnNumber]);

  // The server's marker goes missing when an enemy dies unseen. Going by the
  // markers until this device's own record is read would give the death away.
  const known = useMemo(
    () =>
      memory.snapshotTurn === turnNumber
        ? match
        : { ...match, lastKnownMarkers: new Map<string, readonly LastKnownMarker[]>() },
    [match, memory, turnNumber],
  );
  const intel = useMemo(
    () => planIntel({ board, match: known, playerId, orders, memory, draft }),
    [board, draft, known, memory, orders, playerId],
  );
  // The board redraws its floor for a new list, so hand over the same one until it changes.
  const markText = JSON.stringify(lastSeenMarks(intel.enemies));
  const marks = useMemo(() => JSON.parse(markText) as readonly LastSeenMark[], [markText]);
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
    focusedEnemyId,
    hazards: draftHazards,
  });
  return {
    intel,
    preferences,
    toggle,
    layers,
    marks,
    inspected,
    dangerPosture,
    setDangerPosture,
    focusedEnemyId,
    focusEnemy,
    draftHazards,
  };
};
