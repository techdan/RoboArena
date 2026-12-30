"use client";

import { AlertTriangle, LockKeyhole, Redo2, Undo2, UploadCloud } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { TICKS_PER_SECOND } from "../../engine/constants";
import { canTraverse } from "../../engine/traversal";
import { rulesFor } from "../../engine/tunedRules";
import type {
  Heading,
  MatchState,
  Posture,
  RobotCommandSegment,
  RobotState,
  TileCoord,
  TurnOrders,
  WeaponId,
} from "../../engine/types";
import { loadPlannerDraft, savePlannerDraft } from "../../planner/draft";
import { plannerReducer, createPlannerState } from "../../planner/state";
import {
  canProgramPlaceBomb,
  canProgramSelfDestruct,
  canProgramZap,
  type PlannerRules,
  planMovement,
  previewParkingTick,
  projectRobotAtTick,
  rebaseTurnOrders,
  replaceTimeline,
  timelineForRobot,
  timelineTiming,
  validatedTimelinePrefix,
} from "../../planner/segments";
import { reachableTiles, tileAt } from "../../planner/pathfind";
import {
  availableWeapons,
  defaultScanSettings,
  previewTargetingTiles,
  projectedWeaponAmmo,
  scanDistanceFor,
  targetingOpportunityTicks,
  type AuthorizedContact,
} from "../../planner/firingHelpers";
import { fireActionCount } from "../../planner/combatPresentation";
import {
  nextSurvivingRobotId,
  participantRobotDisplayName,
  robotDisplayNames,
} from "../../planner/presentation";
import { AimAndFireDialog } from "./AimAndFireDialog";
import { AllProgramsOverlay } from "./AllProgramsOverlay";
import {
  ArenaCanvas,
  type ArenaCanvasProps,
  type PlannerBombView,
  type PlannerContactView,
  type PlannerRobotView,
  type PlannerTargetingOverlay,
} from "./ArenaCanvas";
import { AimFireControls, ScanFireControls, SpecialCommandControls } from "./FireControlStrip";
import { PlannerActionStrip } from "./PlannerActionStrip";
import { PlannerMenu } from "./PlannerMenu";
import { PlannerMenuItems } from "./PlannerMenuItems";
import { FirstTurnCoach } from "./FirstTurnCoach";
import {
  coachFinished,
  currentCoachStep,
  rememberCoach,
  type CoachStepId,
} from "../../planner/firstTurnCoach";
import { RobotSelector } from "./RobotSelector";
import { PlannerBoard3D, type BoardInsets } from "./PlannerBoard3D";
import { useTacticalPanels, type OrderInHand } from "./intel/useTacticalPanels";
import { CommandBar, type CommandMode } from "./CommandBar";
import { ShotCard } from "./ShotCard";
import { ScanCard } from "./ScanCard";
import { SpecialCard } from "./SpecialCard";
import { LockCheckDialog } from "./LockCheckDialog";
import { CHASSIS, SquadRail } from "./SquadRail";
import { describeOrdersChange } from "../../planner/describeChange";
import { idleRobotsMessage } from "../../planner/lockCheck";
import { orderSlots } from "../../planner/orderSlots";
import { lanesBesideCard, loadLanes, saveLanes, type Lanes } from "../../planner/trackLanes";
import { formatGameTime } from "../../lib/formatTime";
import { matchRulesChoice } from "../../lib/setup/rulesChoice";
import { TurnTrack } from "./TurnTrack";
import {
  preferredPlannerBoard,
  rememberPlannerBoard,
  supportsWebGl2,
} from "../../renderer3d/support";
import { DEFAULT_ARENA_THEME, type ArenaThemeId } from "../../renderer3d/themes";
import { openingRegion } from "../../planner/openingRegion";
import { Timeline } from "./Timeline";
import { HelpButton } from "../help/HelpProvider";
import { FirstTimeHint } from "../help/FirstTimeHint";
import { soundForAdding, soundForHistory } from "../sound/plannerSounds";
import { playInterfaceSound } from "../sound/useSound";

const routeTiles = (segments: readonly RobotCommandSegment[]): readonly TileCoord[] => {
  const route: TileCoord[] = [];
  for (const segment of segments) {
    if (segment.kind === "deploy") route.push(segment.to);
    if (segment.kind === "move")
      for (const step of segment.path)
        route.push(...(step.via === undefined ? [] : [step.via]), step.to);
  }
  return route;
};

/** The first surviving robot, or the roster's first entry if the whole team is destroyed. */
const defaultSelectableRobot = (robots: readonly RobotState[]): RobotState | undefined =>
  robots.find((robot) => robot.hp > 0) ?? robots[0];

interface AimDialogState {
  readonly target: TileCoord;
  readonly weapon: WeaponId;
}

interface ScanDialogState {
  readonly weapon: WeaponId;
  readonly maxDistance: number;
  readonly seconds: number;
}

/** Zap duration or Place Bomb fuse being configured before it is added. */
interface SpecialDialogState {
  readonly kind: "zap" | "place-bomb" | "self-destruct";
  /** Unused by Self Destruct, which only asks for confirmation. */
  readonly seconds: number;
}

const SPECIAL_COMMAND_NAMES: Readonly<Record<SpecialDialogState["kind"], string>> = {
  zap: "Zap",
  "place-bomb": "Place Bomb",
  "self-destruct": "Self Destruct",
};

/** Default Zap duration and bomb fuse, in seconds. */
const DEFAULT_ZAP_SECONDS = 5;
const DEFAULT_BOMB_FUSE_SECONDS = 5;

const NO_INSETS: BoardInsets = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  canvas: { width: 0, height: 0 },
  lanes: "selected",
};
/** Room kept under the top bar for the one-line hint, in CSS pixels. */
const MESSAGE_LINE = 20;

/** Where the squad rail starts and how tall its full cards are, in CSS pixels. */
const RAIL_TOP = 90;
const FULL_CARD = 105;
/** The lines of notes under the selected robot's card. */
const NOTES_ROOM = 35;

/** Short names for a posture order, as the command bar shows them. */
const POSTURE_ORDERS: Readonly<Record<Posture, string>> = {
  upright: "Stand",
  ducking: "Duck",
  crouching: "Crouch",
};

type PlannerTargetingBase = Omit<PlannerTargetingOverlay, "target">;

const browserLocalStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export interface PlannerExperienceProps {
  readonly matchId: string;
  readonly roomCode: string;
  readonly selfPlayerId: string;
  readonly match: MatchState;
  /** The room's arena look for the 3D board. */
  readonly arenaTheme?: ArenaThemeId | undefined;
  readonly serverOrders?: TurnOrders;
  readonly serverRevision?: string;
  readonly saveAcknowledgement?: { readonly revision: string; readonly orders: TurnOrders } | null;
  readonly syncing?: boolean;
  readonly onSaveOrders?: (orders: TurnOrders) => void;
  readonly onLockOrders?: (orders: TurnOrders) => void;
  readonly onResign?: () => void;
  /** Extra items for the planner menu, shown just above Resign. */
  readonly menuExtras?: ReactNode;
}

export function PlannerExperience({
  matchId,
  roomCode,
  selfPlayerId,
  match,
  serverOrders,
  serverRevision,
  saveAcknowledgement,
  syncing = false,
  onSaveOrders,
  onLockOrders,
  onResign,
  menuExtras,
  arenaTheme,
}: PlannerExperienceProps) {
  // 3D board wherever WebGL2 runs, unless the player chose 2D. Decided after
  // mount because the server render can't probe WebGL.
  const [boardKind, setBoardKind] = useState<"3d" | "2d">("2d");
  const [can3d, setCan3d] = useState(false);
  useEffect(() => {
    setCan3d(supportsWebGl2());
    setBoardKind(preferredPlannerBoard());
  }, []);
  const chooseBoard = (kind: "3d" | "2d") => {
    rememberPlannerBoard(kind);
    setBoardKind(kind);
  };
  const team = match.teams.find((candidate) => candidate.id === selfPlayerId);
  if (team === undefined)
    throw new Error("The participant team is missing from this match snapshot.");
  const authorizedContacts = useMemo<readonly AuthorizedContact[]>(
    () =>
      match.teams.flatMap((candidate) =>
        candidate.side === team.side
          ? []
          : candidate.robots.flatMap((robot) =>
              robot.position === "dock"
                ? []
                : [
                    {
                      id: robot.id,
                      label: participantRobotDisplayName(
                        candidate.name,
                        robot.id,
                        robot.definition.class,
                      ),
                      tile: robot.position,
                      posture: robot.posture,
                    },
                  ],
            ),
      ),
    [match.teams, team.side],
  );
  const revision =
    serverRevision ??
    `${match.turnNumber}:${match.config.arenaSizeName}:${match.teams.map((entry) => entry.id).join(",")}`;
  const authoritativeOrders = useMemo<TurnOrders>(
    () => serverOrders ?? { turnNumber: match.turnNumber, timelines: [] },
    [match.turnNumber, serverOrders],
  );
  const initialDraft = useRef<ReturnType<typeof loadPlannerDraft> | null>(null);
  if (initialDraft.current === null) {
    const storage = typeof window === "undefined" ? null : browserLocalStorage();
    initialDraft.current =
      storage === null
        ? { kind: typeof window === "undefined" ? "none" : "unavailable" }
        : loadPlannerDraft(storage, matchId, team.id, revision);
  }
  const [state, dispatch] = useReducer(plannerReducer, undefined, () => {
    const loaded = initialDraft.current!;
    if (loaded.kind !== "restored") return createPlannerState(authoritativeOrders, revision);
    const current = loaded.envelope.orders.turnNumber === match.turnNumber;
    const conflictOrders = current
      ? (loaded.envelope.conflictOrders ?? null)
      : (loaded.envelope.conflictOrders ?? loaded.envelope.orders);
    const created = createPlannerState(
      current ? loaded.envelope.orders : authoritativeOrders,
      revision,
      conflictOrders,
    );
    return current && loaded.envelope.orders.timelines.length > 0
      ? { ...created, dirty: true }
      : created;
  });
  const [selectedRobotId, setSelectedRobotId] = useState(
    defaultSelectableRobot(team.robots)?.id ?? "",
  );
  const [aimTool, setAimTool] = useState(false);
  const [moveTool, setMoveTool] = useState(false);
  const [aimDialog, setAimDialog] = useState<AimDialogState | null>(null);
  const [aimShots, setAimShots] = useState(1);
  const [aimReviewOpen, setAimReviewOpen] = useState(false);
  const [scanDialog, setScanDialog] = useState<ScanDialogState | null>(null);
  const [specialDialog, setSpecialDialog] = useState<SpecialDialogState | null>(null);
  const [targetingPosture, setTargetingPosture] = useState<Posture>("upright");
  const [headingPreview, setHeadingPreview] = useState<Heading | null>(null);
  const [weaponChoiceByRobot, setWeaponChoiceByRobot] = useState<
    Readonly<Record<string, WeaponId>>
  >({});
  const [cursor, setCursor] = useState<TileCoord | null>(null);
  const [showAllPrograms, setShowAllPrograms] = useState(false);
  const [faceOpen, setFaceOpen] = useState(false);
  const [lockCheckOpen, setLockCheckOpen] = useState(false);
  // The notice text that came from the last edit; only that notice offers Undo.
  const [undoNotice, setUndoNotice] = useState<string | null>(null);
  // Likewise the notice text that says why something could not be done.
  const [warningNotice, setWarningNotice] = useState<string | null>(null);
  const [rehearsing, setRehearsing] = useState(false);
  // First-turn guide: shown until the player finishes or closes it once.
  const [coachActive, setCoachActive] = useState(false);
  const [coachOrdersOpened, setCoachOrdersOpened] = useState(false);
  const [coachRehearsed, setCoachRehearsed] = useState(false);
  const [coachFacingChosen, setCoachFacingChosen] = useState(false);
  const [coachSkipped, setCoachSkipped] = useState<ReadonlySet<CoachStepId>>(new Set());
  useEffect(() => {
    setCoachActive(match.turnNumber === 1 && !coachFinished(window.localStorage));
  }, [match.turnNumber]);
  useEffect(() => {
    if (rehearsing) setCoachRehearsed(true);
  }, [rehearsing]);
  const finishCoach = () => {
    setCoachActive(false);
    rememberCoach(window.localStorage, true);
  };
  const replayCoach = () => {
    rememberCoach(window.localStorage, false);
    setCoachOrdersOpened(false);
    setCoachRehearsed(false);
    setCoachFacingChosen(false);
    setCoachSkipped(new Set());
    setCoachActive(true);
  };
  // Overlaid chrome sizes, so the 3D board frames the arena in the open area.
  const barRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [trackHeight, setTrackHeight] = useState(0);
  const [lanes, setLanes] = useState<Lanes>("selected");
  // With every lane open, whether an order card still fits above them.
  const [lanesBeside, setLanesBeside] = useState<Lanes>("selected");
  useEffect(() => setLanes(loadLanes(browserLocalStorage())), []);
  const chooseLanes = (next: Lanes) => {
    setLanes(next);
    saveLanes(browserLocalStorage(), next);
  };
  const [boardInsets, setBoardInsets] = useState<BoardInsets>(NO_INSETS);
  const squadSize = team.robots.length;
  useEffect(() => {
    if (boardKind !== "3d") return;
    // The timeline shrinks while an order is set up or rehearsed. Frame for its
    // full height, so the board is never hidden when it grows back.
    let tallest = 0;
    const canvas = { width: window.innerWidth, height: window.innerHeight };
    const measure = () => {
      if (canvas.width !== window.innerWidth || canvas.height !== window.innerHeight) {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
        tallest = 0;
      }
      setLanesBeside(
        lanesBesideCard("all", {
          robots: squadSize,
          windowHeight: canvas.height,
          touch: window.matchMedia("(pointer: coarse)").matches,
        }),
      );
      const track = trackRef.current?.getBoundingClientRect();
      const covered = Math.round(track === undefined ? 0 : canvas.height - track.top);
      tallest = Math.max(tallest, covered);
      setTrackHeight(covered);
      const next: BoardInsets = {
        top: Math.round((barRef.current?.getBoundingClientRect().bottom ?? 0) + MESSAGE_LINE),
        right: Math.round(
          canvas.width - (sideRef.current?.getBoundingClientRect().left ?? canvas.width),
        ),
        bottom: tallest,
        left: Math.round(railRef.current?.getBoundingClientRect().right ?? 0),
        canvas: { ...canvas },
        lanes,
      };
      setBoardInsets((current) =>
        JSON.stringify(current) === JSON.stringify(next) ? current : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [barRef.current, railRef.current, sideRef.current, trackRef.current])
      if (element !== null) observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [boardKind, lanes, squadSize]);
  const budgetTicks = match.config.turnLengthSeconds * TICKS_PER_SECOND;
  const [draftStorageStatus, setDraftStorageStatus] = useState<"saved" | "error">(
    initialDraft.current.kind === "unavailable" ? "error" : "saved",
  );
  const [notice, setNotice] = useState(
    initialDraft.current.kind === "corrupt"
      ? "Your stored plan could not be read, so this turn starts fresh."
      : initialDraft.current.kind === "unavailable"
        ? "This browser can't store your plan. Save to server so you don't lose it."
        : initialDraft.current.kind === "restored"
          ? initialDraft.current.envelope.orders.turnNumber === match.turnNumber
            ? "Your plan is back where you left it."
            : `Your unsent Turn ${initialDraft.current.envelope.orders.turnNumber} plan is still here.`
          : "Tap a tile in your home corner to deploy your first robot.",
  );
  const orders = state.history.present;
  // Every number on this screen comes from the match's own rules.
  const rules = rulesFor(match.config);
  const selectedRobot =
    team.robots.find((robot) => robot.id === selectedRobotId) ??
    defaultSelectableRobot(team.robots);
  if (selectedRobot === undefined) throw new Error("This team has no programmable robots.");
  const robotNames = useMemo(() => robotDisplayNames(team.robots), [team.robots]);
  const selectedTimeline = timelineForRobot(orders, selectedRobot.id);
  const [previewTick, setPreviewTick] = useState(() =>
    previewParkingTick(selectedRobot, selectedTimeline.segments, budgetTicks, rules),
  );
  const commandPrefix = selectedTimeline.segments;
  const projected = useMemo(
    () => projectRobotAtTick(selectedRobot, commandPrefix, rules),
    [selectedRobot, commandPrefix, rules],
  );
  const projectedShooter = useMemo(
    () => ({
      ...selectedRobot,
      position: projected.position,
      posture: projected.posture,
      scanHeading: projected.scanHeading,
    }),
    [projected.position, projected.posture, projected.scanHeading, selectedRobot],
  );
  const selectedEndTick = previewParkingTick(
    selectedRobot,
    selectedTimeline.segments,
    budgetTicks,
    rules,
  );
  const selectedRoute = useMemo(
    () => routeTiles(selectedTimeline.segments),
    [selectedTimeline.segments],
  );
  const weapons = availableWeapons(selectedRobot, commandPrefix);
  const selectedWeapon = weapons.includes(
    weaponChoiceByRobot[selectedRobot.id] ?? selectedRobot.definition.primaryWeapon,
  )
    ? (weaponChoiceByRobot[selectedRobot.id] ?? selectedRobot.definition.primaryWeapon)
    : (weapons[0] ?? selectedRobot.definition.primaryWeapon);
  const missileAmmoValue = projectedWeaponAmmo(selectedRobot, commandPrefix, "missile-launcher");
  const missileAmmo =
    selectedRobot.definition.class === "missile" && missileAmmoValue !== "unlimited"
      ? missileAmmoValue
      : null;
  const grenadeAmmoValue = projectedWeaponAmmo(selectedRobot, commandPrefix, "grenade-launcher");
  const grenadeAmmo =
    selectedRobot.definition.secondaryWeapons?.includes("grenade-launcher") === true &&
    grenadeAmmoValue !== "unlimited"
      ? grenadeAmmoValue
      : null;
  const plannerRules: PlannerRules = {
    ...match.config,
    liveTeamRobots: team.robots.filter((robot) => robot.hp > 0).length,
  };
  const zapAllowed = canProgramZap(plannerRules, projected);
  const bombAllowed = canProgramPlaceBomb(projected);
  const slots = orderSlots(plannerRules, team.robots, rules);
  // Nothing can follow a Self Destruct, so a second one is never offered.
  const selfDestructAllowed =
    canProgramSelfDestruct(plannerRules, projected) &&
    commandPrefix.at(-1)?.kind !== "self-destruct";
  const aimWeapon = aimDialog?.weapon ?? selectedWeapon;
  const aimAmmo = projectedWeaponAmmo(selectedRobot, commandPrefix, aimWeapon);
  const aimMaxShots = Math.max(
    1,
    Math.min(
      Math.floor((budgetTicks - projected.tick) / rules.weapons[aimWeapon].firingIntervalTicks),
      aimAmmo === "unlimited" ? Number.POSITIVE_INFINITY : aimAmmo,
    ),
  );
  const homeTiles = useMemo(
    () =>
      new Set(
        match.arena.homeAreas[team.homeSlot]?.tiles.map((tile) => `${tile.x},${tile.y}`) ?? [],
      ),
    [match.arena.homeAreas, team.homeSlot],
  );
  const boardOpensOn = useMemo(
    () => openingRegion(team.robots, match.arena.homeAreas[team.homeSlot]?.tiles ?? []),
    [team.robots, team.homeSlot, match.arena.homeAreas],
  );
  const homeAreaOverlays = useMemo(
    () =>
      match.teams.flatMap((candidate) => {
        const home = match.arena.homeAreas[candidate.homeSlot];
        return home === undefined
          ? []
          : [{ tiles: home.tiles, color: candidate.color, corner: home.corner }];
      }),
    [match.arena.homeAreas, match.teams],
  );
  const reachable = useMemo(
    () =>
      projected.position === "dock"
        ? null
        : reachableTiles(match.arena, projected.position, projected.posture),
    [match.arena, projected.position, projected.posture],
  );
  useEffect(() => {
    const storage = browserLocalStorage();
    const saved =
      storage !== null &&
      savePlannerDraft(storage, matchId, team.id, {
        authoritativeRevision: state.authoritativeRevision,
        orders,
        ...(state.conflictOrders === null ? {} : { conflictOrders: state.conflictOrders }),
      });
    setDraftStorageStatus(saved ? "saved" : "error");
  }, [matchId, orders, state.authoritativeRevision, state.conflictOrders, team.id]);

  const lastRevision = useRef(revision);
  const lastSaveAcknowledgement = useRef(saveAcknowledgement);
  useEffect(() => {
    if (
      lastRevision.current === revision &&
      lastSaveAcknowledgement.current === saveAcknowledgement
    )
      return;
    lastRevision.current = revision;
    lastSaveAcknowledgement.current = saveAcknowledgement;
    dispatch({
      type:
        saveAcknowledgement?.revision === revision ? "save-acknowledged" : "authoritative-refresh",
      revision,
      orders: authoritativeOrders,
    });
  }, [authoritativeOrders, revision, saveAcknowledgement]);

  const warn = (message: string) => {
    setNotice(message);
    setWarningNotice(message);
    playInterfaceSound("not-allowed");
  };
  const edit = (next: TurnOrders, message: string, parkTick?: number) => {
    setMoveTool(false);
    setRehearsing(false);
    dispatch({ type: "edit", orders: next });
    setAimTool(false);
    setAimDialog(null);
    setAimShots(1);
    setAimReviewOpen(false);
    setScanDialog(null);
    setSpecialDialog(null);
    setFaceOpen(false);
    setNotice(message);
    setUndoNotice(message);
    setPreviewTick(
      parkTick ??
        previewParkingTick(
          selectedRobot,
          timelineForRobot(next, selectedRobot.id).segments,
          budgetTicks,
          rules,
        ),
    );
  };
  const commitSegments = (segments: readonly RobotCommandSegment[], message: string) => {
    const current = timelineForRobot(orders, selectedRobot.id).segments;
    const candidateSegments = [...current, ...segments];
    const candidate = replaceTimeline(orders, selectedRobot.id, candidateSegments);
    const validated = validatedTimelinePrefix(
      match.arena,
      selectedRobot,
      team.homeSlot,
      timelineForRobot(candidate, selectedRobot.id).segments,
      plannerRules,
    );
    const next = replaceTimeline(orders, selectedRobot.id, validated.segments);
    edit(
      next,
      validated.droppedCount === 0
        ? message
        : `${message} ${validated.droppedCount} order${validated.droppedCount === 1 ? "" : "s"} that no longer worked ${validated.droppedCount === 1 ? "was" : "were"} removed.`,
      previewParkingTick(selectedRobot, validated.segments, budgetTicks, rules),
    );
    playInterfaceSound(soundForAdding(orders, next));
  };
  const commitSegment = (segment: RobotCommandSegment, message: string) =>
    commitSegments([segment], message);
  const removeFrom = (robotId: string, index: number) => {
    const robot = team.robots.find((candidate) => candidate.id === robotId);
    if (robot === undefined) return;
    const currentSegments = timelineForRobot(orders, robotId).segments;
    // Drop this action and everything after it; validation keeps the prefix
    // legal (it already was) and re-parks the preview at the new program end.
    const kept = currentSegments.slice(0, index);
    const validated = validatedTimelinePrefix(
      match.arena,
      robot,
      team.homeSlot,
      kept,
      plannerRules,
    );
    const removedCount = currentSegments.length - index;
    setSelectedRobotId(robotId);
    edit(
      replaceTimeline(orders, robotId, validated.segments),
      removedCount <= 1
        ? "Order removed."
        : `Removed ${removedCount} orders, from here to the end.`,
      previewParkingTick(robot, validated.segments, budgetTicks, rules),
    );
  };
  const selectRobot = (robotId: string) => {
    setMoveTool(false);
    const robot = team.robots.find((candidate) => candidate.id === robotId);
    if (robot === undefined || robot.hp <= 0) return;
    setRehearsing(false);
    setSelectedRobotId(robotId);
    setAimTool(false);
    setAimDialog(null);
    setAimShots(1);
    setAimReviewOpen(false);
    setScanDialog(null);
    setSpecialDialog(null);
    setHeadingPreview(null);
    setPreviewTick(
      previewParkingTick(robot, timelineForRobot(orders, robotId).segments, budgetTicks, rules),
    );
  };
  /** Tapping a robot on the board selects it; its orders live in the command bar. */
  const pickRobotOnBoard = (robotId: string) => {
    if (robotId === selectedRobot.id) {
      setRehearsing(false);
      setPreviewTick(selectedEndTick);
      return;
    }
    selectRobot(robotId);
  };
  const chooseBoardTile = (
    tile: TileCoord,
    modifiers: { readonly ctrl: boolean; readonly shift: boolean },
  ) => {
    setMoveTool(false);
    setFaceOpen(false);
    setRehearsing(false);
    chooseTile(tile, modifiers);
  };
  const selectCommand = (robotId: string, _index: number, endTick: number) => {
    setRehearsing(false);
    setFaceOpen(false);
    if (robotId !== selectedRobot.id) selectRobot(robotId);
    setPreviewTick(endTick);
  };
  const changeHistory = (type: "undo" | "redo") => {
    setMoveTool(false);
    setRehearsing(false);
    setNotice(type === "undo" ? "Last edit undone." : "Last edit redone.");
    setUndoNotice(null);
    setFaceOpen(false);
    const nextOrders =
      type === "undo" ? (state.history.past.at(-1) ?? orders) : (state.history.future[0] ?? orders);
    dispatch({ type });
    const sound = soundForHistory(type, orders, nextOrders);
    if (sound !== null) playInterfaceSound(sound);
    setAimDialog(null);
    setAimShots(1);
    setAimReviewOpen(false);
    setScanDialog(null);
    setSpecialDialog(null);
    setAimTool(false);
    setPreviewTick(
      previewParkingTick(
        selectedRobot,
        timelineForRobot(nextOrders, selectedRobot.id).segments,
        budgetTicks,
        rules,
      ),
    );
  };
  const selectRobotRef = useRef(selectRobot);
  selectRobotRef.current = selectRobot;
  const changeHistoryRef = useRef(changeHistory);
  changeHistoryRef.current = changeHistory;
  const chooseTile = (
    tile: TileCoord,
    modifiers: { readonly ctrl: boolean; readonly shift: boolean },
  ) => {
    if (projected.position === "dock") {
      if (!homeTiles.has(`${tile.x},${tile.y}`)) {
        warn("Outside your home corner. Robots deploy on the marked tiles.");
        return;
      }
      if (!canTraverse(projected.posture, tileAt(match.arena, tile)?.terrain ?? "wall")) {
        warn("A robot can't stand there. Pick another tile in your home corner.");
        return;
      }
      commitSegment({ kind: "deploy", to: tile }, `Deploys at ${tile.x},${tile.y}.`);
      return;
    }
    if (aimDialog !== null) {
      // The docked confirm keeps the board interactive: clicking re-picks the
      // aimed tile without cancelling, preserving weapon/repeat choices.
      setAimDialog((current) => (current === null ? null : { ...current, target: tile }));
      setAimReviewOpen(false);
      setNotice(`Now aiming at ${tile.x},${tile.y}.`);
      return;
    }
    if (scanDialog !== null || specialDialog !== null) {
      return;
    }
    if ((modifiers.ctrl && modifiers.shift) || aimTool) {
      setAimDialog({
        target: tile,
        weapon: selectedWeapon,
      });
      setAimShots(modifiers.ctrl && modifiers.shift ? 2 : 1);
      setNotice(
        modifiers.ctrl && modifiers.shift
          ? `Aiming two shots at ${tile.x},${tile.y}.`
          : `Aiming at ${tile.x},${tile.y}.`,
      );
      return;
    }
    const plan = planMovement(match.arena, projected.position, tile, projected.posture, rules);
    if (plan.kind === "error") {
      warn(
        plan.reason === "blocked"
          ? canTraverse("upright", tileAt(match.arena, tile)?.terrain ?? "wall")
            ? "The robot has to stand or duck to get onto that tile."
            : "A robot can't walk onto that tile."
          : plan.reason === "out-of-bounds"
            ? "That is outside the arena."
            : "There is no way to reach that tile from here.",
      );
      return;
    }
    if (plan.segment.path.length === 0) {
      setNotice("The robot is already on that tile.");
      return;
    }
    const steps = routeTiles([plan.segment]).length;
    commitSegment(plan.segment, `Route added: ${steps} step${steps === 1 ? "" : "s"}.`);
  };
  /** How much of the turn one more order would take. */
  const orderTime = (order: RobotCommandSegment) =>
    formatGameTime(
      projectRobotAtTick(selectedRobot, [...commandPrefix, order], rules).tick - projected.tick,
    );
  const addPosture = (posture: Posture) => {
    if (posture === projected.posture) {
      setNotice(`Already set to ${POSTURE_ORDERS[posture].toLowerCase()}.`);
      return;
    }
    const order: RobotCommandSegment = { kind: "set-posture", posture };
    commitSegment(order, `${POSTURE_ORDERS[posture]} added · ${orderTime(order)}.`);
  };
  const addHeading = (heading: Heading) => {
    setCoachFacingChosen(true);
    if (heading === projected.scanHeading) {
      setNotice(`Already facing ${heading}.`);
      return;
    }
    const order: RobotCommandSegment = { kind: "set-scan-direction", heading };
    commitSegment(order, `Face ${heading} added · ${orderTime(order)}.`);
  };
  const cancelFire = (message: string) => {
    setMoveTool(false);
    setAimTool(false);
    setAimDialog(null);
    setAimShots(1);
    setAimReviewOpen(false);
    setScanDialog(null);
    setSpecialDialog(null);
    setNotice(message);
  };
  const startAim = () => {
    setMoveTool(false);
    if (aimTool || aimDialog !== null) {
      cancelFire("Aim canceled.");
      return;
    }
    setRehearsing(false);
    setPreviewTick(selectedEndTick);
    setAimTool(true);
    setScanDialog(null);
    setSpecialDialog(null);
    setAimShots(1);
    setAimReviewOpen(false);
    setNotice("Tap a lit tile to aim.");
  };
  const startScan = () => {
    setMoveTool(false);
    if (scanDialog !== null) {
      cancelFire("Scan canceled.");
      return;
    }
    const defaults = defaultScanSettings(selectedWeapon, budgetTicks - selectedEndTick, rules);
    setRehearsing(false);
    setPreviewTick(selectedEndTick);
    setAimTool(false);
    setAimDialog(null);
    setAimShots(1);
    setAimReviewOpen(false);
    setSpecialDialog(null);
    setScanDialog({
      weapon: selectedWeapon,
      maxDistance: defaults.maxDistance,
      seconds: defaults.seconds,
    });
    setNotice("Set how far and how long to watch.");
  };
  const startSpecial = (kind: SpecialDialogState["kind"]) => {
    setMoveTool(false);
    const name = SPECIAL_COMMAND_NAMES[kind];
    if (specialDialog?.kind === kind) {
      cancelFire(`${name} canceled.`);
      return;
    }
    if (
      kind === "zap" ? !zapAllowed : kind === "place-bomb" ? !bombAllowed : !selfDestructAllowed
    ) {
      warn(
        kind === "zap"
          ? "Robots in this formation can't zap."
          : kind === "place-bomb"
            ? "This robot has no Time Bomb left."
            : slots.selfDestruct
              ? "Self destruct is already this robot's last order."
              : "Only your last robot standing can self destruct.",
      );
      return;
    }
    setAimTool(false);
    setAimDialog(null);
    setAimShots(1);
    setAimReviewOpen(false);
    setScanDialog(null);
    const remainingSeconds = Math.floor((budgetTicks - selectedEndTick) / TICKS_PER_SECOND);
    setRehearsing(false);
    setPreviewTick(selectedEndTick);
    setSpecialDialog({
      kind,
      seconds:
        kind === "zap"
          ? Math.max(1, Math.min(DEFAULT_ZAP_SECONDS, remainingSeconds))
          : kind === "place-bomb"
            ? DEFAULT_BOMB_FUSE_SECONDS
            : 0,
    });
    setNotice(
      kind === "zap"
        ? "Set how long to Zap."
        : kind === "place-bomb"
          ? "Set the Time Bomb fuse, then add it."
          : "This blows the robot up. Confirm to add it.",
    );
  };
  const confirmSpecial = () => {
    if (specialDialog === null) return;
    if (specialDialog.kind === "zap") {
      commitSegment(
        { kind: "zap", seconds: specialDialog.seconds },
        `Zap added · ${specialDialog.seconds} seconds.`,
      );
    } else if (specialDialog.kind === "self-destruct") {
      commitSegment(
        { kind: "self-destruct" },
        "Self Destruct added · the robot explodes shortly after it starts.",
      );
    } else {
      commitSegment(
        { kind: "place-bomb", fuseSeconds: specialDialog.seconds },
        `Time Bomb placed · goes off ${specialDialog.seconds} seconds after it is armed.`,
      );
    }
  };

  useEffect(() => {
    if (notice.length === 0) return;
    const timer = window.setTimeout(() => setNotice(""), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const robotViews = useMemo<readonly PlannerRobotView[]>(
    () =>
      team.robots.map((robot) => {
        const view = projectRobotAtTick(
          robot,
          timelineForRobot(orders, robot.id).segments,
          rules,
          previewTick,
        );
        return {
          id: robot.id,
          label: robotNames.get(robot.id) ?? robot.definition.class,
          robotClass: robot.definition.class,
          color: team.color,
          position: view.position,
          posture: view.posture,
          scanHeading:
            robot.id === selectedRobot.id && headingPreview !== null
              ? headingPreview
              : view.scanHeading,
          selected: robot.id === selectedRobot.id,
          hp: robot.hp,
          armor: robot.definition.armor,
        };
      }),
    [
      headingPreview,
      orders,
      previewTick,
      robotNames,
      rules,
      selectedRobot.id,
      team.color,
      team.robots,
    ],
  );
  // Enemy robots the server projection currently authorizes (visible this turn).
  const contactViews = useMemo<readonly PlannerContactView[]>(
    () =>
      match.teams.flatMap((candidate) =>
        candidate.side === team.side
          ? []
          : candidate.robots.flatMap((robot) => {
              const pos = robot.position;
              if (pos === "dock" || robot.hp <= 0) return [];
              return [
                {
                  id: robot.id,
                  label: participantRobotDisplayName(
                    candidate.name,
                    robot.id,
                    robot.definition.class,
                  ),
                  robotClass: robot.definition.class,
                  color: candidate.color,
                  position: pos,
                  posture: robot.posture,
                  scanHeading: robot.scanHeading,
                },
              ];
            }),
      ),
    [match.teams, team.side],
  );
  // The player's own armed Time Bombs (the server sends only this Team's),
  // labelled with the time left from the start of this turn.
  const bombViews = useMemo<readonly PlannerBombView[]>(
    () =>
      (match.armedBombs ?? [])
        .filter((bomb) => bomb.teamId === team.id)
        .map((bomb) => ({
          at: bomb.at,
          label: `Bomb ${Math.ceil(bomb.detonatesAt / TICKS_PER_SECOND)}s`,
        })),
    [match.armedBombs, team.id],
  );
  const targetingBase = useMemo<PlannerTargetingBase | null>(() => {
    const previewOnly =
      headingPreview !== null && !aimTool && aimDialog === null && scanDialog === null;
    if (
      projected.position === "dock" ||
      (!previewOnly && !aimTool && aimDialog === null && scanDialog === null)
    )
      return null;
    const mode = previewOnly || scanDialog !== null ? "scan" : "aim";
    const weapon = scanDialog?.weapon ?? aimDialog?.weapon ?? selectedWeapon;
    const maxDistance = scanDialog?.maxDistance ?? rules.weapons[weapon].maxRange;
    const overlayShooter = {
      ...selectedRobot,
      position: projected.position,
      posture: projected.posture,
      scanHeading: headingPreview ?? projected.scanHeading,
    };
    return {
      previewOnly,
      mode,
      origin: projected.position,
      heading: headingPreview ?? projected.scanHeading,
      maxDistance,
      weapon,
      seconds: scanDialog?.seconds ?? null,
      opportunityTicks: targetingOpportunityTicks(weapon, mode, rules),
      assumedPosture: targetingPosture,
      resolution:
        weapon === "missile-launcher" || weapon === "grenade-launcher"
          ? ("blast" as const)
          : ("direct-hit-roll" as const),
      tiles: previewTargetingTiles(
        {
          arena: match.arena,
          shooter: overlayShooter,
          weapon,
          authorizedContacts,
          fireMode: mode,
          maxDistance,
          assumedPosture: targetingPosture,
        },
        rules,
      ),
    };
  }, [
    aimDialog,
    aimTool,
    authorizedContacts,
    match.arena,
    projected.position,
    projected.posture,
    projected.scanHeading,
    headingPreview,
    rules,
    scanDialog,
    selectedRobot,
    targetingPosture,
    selectedWeapon,
  ]);
  const cursorStateAt = useCallback(
    (tile: TileCoord | null): ArenaCanvasProps["cursorState"] => {
      if (tile === null) return "out-of-bounds";
      const target =
        targetingBase === null || targetingBase.previewOnly
          ? null
          : targetingBase.tiles[tile.y * match.arena.width + tile.x];
      if (target != null) return target.status === "eligible" ? "valid" : "blocked";
      if (projected.position === "dock") {
        if (!homeTiles.has(`${tile.x},${tile.y}`)) return "out-of-home";
        return canTraverse(projected.posture, tileAt(match.arena, tile)?.terrain ?? "wall")
          ? "valid"
          : "blocked";
      }
      return reachable?.has(`${tile.x},${tile.y}`) ? "valid" : "blocked";
    },
    [targetingBase, match.arena, projected.position, projected.posture, homeTiles, reachable],
  );
  const cursorState = cursorStateAt(cursor);
  // The order whose card is open, for the tactical views to weigh up.
  const orderInHand: OrderInHand | null =
    aimTool || aimDialog !== null
      ? { kind: "aim", target: aimDialog?.target ?? cursor, weapon: aimWeapon, shots: aimShots }
      : scanDialog !== null
        ? { kind: "scan", ...scanDialog }
        : specialDialog;
  const tactics = useTacticalPanels({
    match,
    matchId,
    playerId: selfPlayerId,
    orders,
    robot: projectedShooter,
    previewTick,
    order: orderInHand,
  });
  const targetingOverlay = useMemo<PlannerTargetingOverlay | null>(
    () =>
      targetingBase === null
        ? null
        : {
            ...targetingBase,
            target: targetingBase.mode === "aim" ? (aimDialog?.target ?? cursor) : null,
          },
    [aimDialog?.target, cursor, targetingBase],
  );
  const previewAt = (tile: TileCoord | null) =>
    targetingBase === null || tile === null
      ? null
      : (targetingBase.tiles[tile.y * match.arena.width + tile.x] ?? null);
  const aimedPreview = previewAt(aimDialog?.target ?? null);

  const confirmScan = () => {
    if (scanDialog === null) return;
    commitSegment(
      {
        kind: "scan-and-fire",
        weapon: scanDialog.weapon,
        maxDistance: scanDialog.maxDistance,
        seconds: scanDialog.seconds,
      },
      `Scan added · up to ${scanDialog.maxDistance} tiles for ${scanDialog.seconds} second${scanDialog.seconds === 1 ? "" : "s"}.`,
    );
  };

  // Active-fire controls that take over the strip's Aim/Scan entry-button slot
  // in place (constant strip height); null shows the two entry buttons.
  const fireControls =
    scanDialog !== null ? (
      <ScanFireControls
        rules={rules}
        weapon={scanDialog.weapon}
        maxDistance={scanDialog.maxDistance}
        seconds={scanDialog.seconds}
        onDistanceChange={(maxDistance) =>
          setScanDialog((current) => (current === null ? null : { ...current, maxDistance }))
        }
        onSecondsChange={(seconds) =>
          setScanDialog((current) => (current === null ? null : { ...current, seconds }))
        }
        onCancel={() => cancelFire("Scan canceled.")}
        onConfirm={confirmScan}
      />
    ) : specialDialog !== null ? (
      <SpecialCommandControls
        kind={specialDialog.kind}
        seconds={specialDialog.seconds}
        onSecondsChange={(seconds) =>
          setSpecialDialog((current) => (current === null ? null : { ...current, seconds }))
        }
        onCancel={() => cancelFire(`${SPECIAL_COMMAND_NAMES[specialDialog.kind]} canceled.`)}
        onConfirm={confirmSpecial}
      />
    ) : aimTool || aimDialog !== null ? (
      <AimFireControls
        weapon={aimDialog?.weapon ?? selectedWeapon}
        target={aimDialog?.target ?? null}
        shots={aimShots}
        maxShots={aimMaxShots}
        firingIntervalTicks={rules.weapons[aimWeapon].firingIntervalTicks}
        canReview={aimedPreview?.status === "eligible"}
        onShotsChange={setAimShots}
        onCancel={() => cancelFire("Aim canceled.")}
        onReview={() => setAimReviewOpen(true)}
      />
    ) : null;

  const keepOrRecoverConflict = () => {
    const conflictOrders = state.conflictOrders;
    if (conflictOrders === null) return;
    if (conflictOrders.turnNumber === match.turnNumber) {
      dispatch({ type: "keep-local" });
      setNotice("Kept this plan.");
      return;
    }
    const recovered = rebaseTurnOrders(
      match.arena,
      team.robots,
      team.homeSlot,
      conflictOrders,
      match.turnNumber,
      plannerRules,
    );
    dispatch({ type: "recover-conflict", revision, orders: recovered });
    setNotice(
      recovered.timelines.length > 0
        ? `Brought over the Turn ${conflictOrders.turnNumber} orders that still work. Check them before you lock.`
        : `None of the Turn ${conflictOrders.turnNumber} orders work from here, so this turn starts fresh.`,
    );
  };

  const acceptAuthoritative = () => {
    dispatch({
      type: "accept-authoritative",
      revision: state.conflictRevision ?? revision,
      orders: authoritativeOrders,
    });
    setNotice("Using the saved orders.");
  };

  // Rehearse: play the whole squad's orders in real time from the playhead.
  const previewTickRef = useRef(previewTick);
  previewTickRef.current = previewTick;
  useEffect(() => {
    if (!rehearsing) return;
    let frame = 0;
    let last = performance.now();
    const step = (now: number) => {
      const next = Math.min(
        budgetTicks,
        previewTickRef.current + ((now - last) / 1000) * TICKS_PER_SECOND,
      );
      last = now;
      previewTickRef.current = next;
      setPreviewTick(next);
      if (next >= budgetTicks) setRehearsing(false);
      else frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [budgetTicks, rehearsing]);
  const toggleRehearse = () => {
    setMoveTool(false);
    if (rehearsing) {
      setRehearsing(false);
      return;
    }
    setFaceOpen(false);
    // Edits park at the program's end. Rehearse must show the whole plan,
    // rather than silently playing only its final fraction of a second.
    previewTickRef.current = 0;
    setPreviewTick(0);
    setRehearsing(true);
  };
  const cyclePosture = () => {
    const order: readonly Posture[] = ["upright", "ducking", "crouching"];
    addPosture(order[(order.indexOf(projected.posture) + 1) % order.length] ?? "upright");
  };
  const tacticalKeysRef = useRef({
    aim: startAim,
    scan: startScan,
    posture: cyclePosture,
    orders: () => {
      setMoveTool(false);
      setRehearsing(false);
      setPreviewTick(selectedEndTick);
      setCoachOrdersOpened(true);
      setFaceOpen(true);
    },
    move: () => startMove(),
    rehearse: toggleRehearse,
    zap: () => startSpecial("zap"),
    bomb: () => startSpecial("place-bomb"),
    selfDestruct: () => startSpecial("self-destruct"),
  });
  tacticalKeysRef.current = {
    aim: startAim,
    scan: startScan,
    posture: cyclePosture,
    orders: () => {
      setMoveTool(false);
      setRehearsing(false);
      setPreviewTick(selectedEndTick);
      setCoachOrdersOpened(true);
      setFaceOpen(true);
    },
    move: () => startMove(),
    rehearse: toggleRehearse,
    zap: () => startSpecial("zap"),
    bomb: () => startSpecial("place-bomb"),
    selfDestruct: () => startSpecial("self-destruct"),
  };
  const tacticalRef = useRef(false);
  tacticalRef.current = boardKind === "3d";

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        (moveTool || aimTool || aimDialog !== null || scanDialog !== null || specialDialog !== null)
      ) {
        event.preventDefault();
        setMoveTool(false);
        setAimTool(false);
        setAimDialog(null);
        setAimShots(1);
        setAimReviewOpen(false);
        setScanDialog(null);
        setSpecialDialog(null);
        setNotice(moveTool ? "Move canceled." : "Order canceled.");
        return;
      }
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        target.closest("input, select, textarea, [contenteditable='true']") !== null;
      if (aimDialog !== null || scanDialog !== null || specialDialog !== null || typing) {
        return;
      }
      if (!(event.ctrlKey || event.metaKey || event.altKey) && tacticalRef.current) {
        const key = event.key.toLowerCase();
        const action =
          key === "a"
            ? tacticalKeysRef.current.aim
            : key === "s"
              ? tacticalKeysRef.current.scan
              : key === "d"
                ? tacticalKeysRef.current.posture
                : key === "f"
                  ? tacticalKeysRef.current.orders
                  : key === "m"
                    ? tacticalKeysRef.current.move
                    : key === "r"
                      ? tacticalKeysRef.current.rehearse
                      : key === "z"
                        ? tacticalKeysRef.current.zap
                        : key === "b"
                          ? tacticalKeysRef.current.bomb
                          : key === "x"
                            ? tacticalKeysRef.current.selfDestruct
                            : null;
        if (action !== null) {
          event.preventDefault();
          // Holding a key down is one order, not one for every repeat.
          if (!event.repeat) action();
          return;
        }
        if (event.key === "Escape") {
          setFaceOpen(false);
          setHeadingPreview(null);
          return;
        }
      }
      if (!(event.ctrlKey || event.metaKey)) {
        const shortcutRobot = team.robots[Number(event.key) - 1];
        if (shortcutRobot !== undefined && shortcutRobot.hp > 0)
          selectRobotRef.current(shortcutRobot.id);
        return;
      }
      if (event.key.toLowerCase() === "z") {
        event.preventDefault();
        changeHistoryRef.current(event.shiftKey ? "redo" : "undo");
      }
      if (event.key.toLowerCase() === "y") {
        event.preventDefault();
        changeHistoryRef.current("redo");
      }
      if (event.key.toLowerCase() === "a") {
        event.preventDefault();
        const nextRobotId = nextSurvivingRobotId(team.robots, selectedRobot.id);
        if (nextRobotId !== null) selectRobotRef.current(nextRobotId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aimDialog, aimTool, moveTool, scanDialog, specialDialog, selectedRobot.id, team.robots]);

  const confirmAim = () => {
    if (aimDialog === null) return;
    const count = fireActionCount(aimDialog.weapon, aimShots);
    const shots = Array.from(
      { length: aimShots },
      () =>
        ({
          kind: "aim-and-fire",
          target: aimDialog.target,
          weapon: aimDialog.weapon,
          repeat: false,
        }) satisfies RobotCommandSegment,
    );
    commitSegments(
      shots,
      `${count.primary} added at ${aimDialog.target.x},${aimDialog.target.y}${count.projectiles === null ? "" : ` · ${count.projectiles}`}.`,
    );
  };
  const chooseWeapon = (weapon: WeaponId) => {
    const ammo = projectedWeaponAmmo(selectedRobot, commandPrefix, weapon);
    const limit = Math.max(
      1,
      Math.min(
        Math.floor((budgetTicks - projected.tick) / rules.weapons[weapon].firingIntervalTicks),
        ammo === "unlimited" ? Number.POSITIVE_INFINITY : ammo,
      ),
    );
    setAimShots((shots) => Math.min(shots, limit));
    setWeaponChoiceByRobot((current) => ({ ...current, [selectedRobot.id]: weapon }));
    setAimDialog((current) => (current === null ? null : { ...current, weapon }));
    setScanDialog((current) =>
      current === null
        ? null
        : {
            ...current,
            weapon,
            maxDistance: scanDistanceFor(weapon, current, rules),
          },
    );
  };
  const fireActive = aimTool || aimDialog !== null || scanDialog !== null || specialDialog !== null;
  const commandMode: CommandMode =
    aimTool || aimDialog !== null
      ? "aim"
      : scanDialog !== null
        ? "scan"
        : specialDialog !== null
          ? specialDialog.kind
          : "move";
  const undoPrevious = state.history.past.at(-1);
  const redoNext = state.history.future[0];
  const undoLabel =
    undoPrevious === undefined ? null : describeOrdersChange(undoPrevious, orders, robotNames);
  const redoLabel =
    redoNext === undefined ? null : describeOrdersChange(orders, redoNext, robotNames);
  /** Move is the default order; the tool also lets a route end on an occupied tile. */
  function startMove() {
    setFaceOpen(false);
    setRehearsing(false);
    setAimTool(false);
    setAimDialog(null);
    setAimShots(1);
    setAimReviewOpen(false);
    setScanDialog(null);
    setSpecialDialog(null);
    setPreviewTick(selectedEndTick);
    setMoveTool(true);
    setNotice(`Tap the floor to move ${robotNames.get(selectedRobotId) ?? "the robot"}.`);
  }
  const conflictBanner =
    state.conflictRevision !== null && state.conflictOrders !== null ? (
      <div className="planner-conflict" role="alert">
        <AlertTriangle size={18} aria-hidden="true" />
        <span>
          {state.conflictOrders.turnNumber === match.turnNumber
            ? "Your saved orders changed in another tab or device. The plan on this screen is still here."
            : `Turn ${match.turnNumber} has started. Your unsent Turn ${state.conflictOrders.turnNumber} plan is still here.`}
        </span>
        <button type="button" className="site-button" onClick={keepOrRecoverConflict}>
          {state.conflictOrders.turnNumber === match.turnNumber
            ? "Keep this plan"
            : "Bring over what still works"}
        </button>
        <button type="button" className="site-button" onClick={acceptAuthoritative}>
          {state.conflictOrders.turnNumber === match.turnNumber
            ? "Use the saved orders"
            : "Start this turn fresh"}
        </button>
      </div>
    ) : null;
  const plannerMenu = (
    <PlannerMenu alert={draftStorageStatus === "error"}>
      <PlannerMenuItems
        roomCode={roomCode}
        rules={matchRulesChoice(match.config)}
        savedLocally={draftStorageStatus === "saved"}
        syncing={syncing}
        onReplayCoach={boardKind === "3d" ? replayCoach : undefined}
        extras={menuExtras}
        onResign={onResign}
      />
    </PlannerMenu>
  );
  // Locking is final for the turn, so ask first when a robot would do nothing.
  const idleMessage = idleRobotsMessage(team.robots, orders, robotNames);
  const requestLock = () => {
    if (idleMessage === null) onLockOrders?.(orders);
    else setLockCheckOpen(true);
  };
  const lockCheck =
    lockCheckOpen && idleMessage !== null ? (
      <LockCheckDialog
        message={idleMessage}
        onKeepPlanning={() => setLockCheckOpen(false)}
        onLock={() => {
          setLockCheckOpen(false);
          onLockOrders?.(orders);
        }}
      />
    ) : null;
  const syncActions = (
    <>
      {onSaveOrders === undefined ? null : (
        <button
          type="button"
          className="site-button"
          disabled={syncing}
          onClick={() => onSaveOrders(orders)}
        >
          <UploadCloud size={14} aria-hidden="true" /> Save to server
        </button>
      )}
      {onLockOrders === undefined ? null : (
        <span className="header-action-with-help">
          <button
            type="button"
            className="site-button planner-lock-action"
            data-variant="go"
            disabled={syncing}
            onClick={requestLock}
          >
            <LockKeyhole size={14} aria-hidden="true" />
            {syncing ? "Locking…" : "Lock orders"}
          </button>
          <HelpButton topic="action:lock-orders" label="Lock orders" />
        </span>
      )}
    </>
  );

  if (boardKind === "3d") {
    const selectedName = robotNames.get(selectedRobot.id) ?? "Selected robot";
    const plannedRobots = team.robots.filter(
      (robot) =>
        robot.hp > 0 &&
        (timelineTiming(robot, timelineForRobot(orders, robot.id).segments, budgetTicks, rules).at(
          -1,
        )?.endTick ?? 0) > 0,
    ).length;
    const livingRobots = team.robots.filter((robot) => robot.hp > 0).length;
    const coachStep = coachActive
      ? currentCoachStep({
          timelines: team.robots
            .filter((robot) => robot.hp > 0)
            .map((robot) => timelineForRobot(orders, robot.id).segments),
          ordersOpened: coachOrdersOpened,
          facingChosen: coachFacingChosen,
          rehearsed: coachRehearsed,
          skipped: coachSkipped,
        })
      : null;
    const orderCard =
      aimTool || aimDialog !== null ? (
        <ShotCard
          rules={rules}
          arena={match.arena}
          shooter={projectedShooter}
          shooterName={selectedName}
          target={aimDialog?.target ?? cursor}
          locked={aimDialog !== null}
          weapon={aimWeapon}
          weapons={weapons}
          shots={aimShots}
          maxShots={aimMaxShots}
          ammo={aimAmmo}
          firingIntervalTicks={rules.weapons[aimWeapon].firingIntervalTicks}
          assumedPosture={targetingPosture}
          authorizedContacts={authorizedContacts}
          facts={tactics.orderFacts}
          onWeapon={chooseWeapon}
          onShots={setAimShots}
          onConfirm={confirmAim}
          onCancel={() => cancelFire("Aim canceled.")}
        />
      ) : scanDialog !== null ? (
        <ScanCard
          rules={rules}
          shooterName={selectedName}
          robotClass={selectedRobot.definition.class}
          weapon={scanDialog.weapon}
          weapons={weapons}
          ammo={projectedWeaponAmmo(selectedRobot, commandPrefix, scanDialog.weapon)}
          maxDistance={scanDialog.maxDistance}
          seconds={scanDialog.seconds}
          secondsLeft={Math.ceil((budgetTicks - selectedEndTick) / TICKS_PER_SECOND)}
          facts={tactics.orderFacts}
          onWeapon={chooseWeapon}
          onDistance={(maxDistance) =>
            setScanDialog((current) => (current === null ? null : { ...current, maxDistance }))
          }
          onSeconds={(seconds) =>
            setScanDialog((current) => (current === null ? null : { ...current, seconds }))
          }
          onConfirm={confirmScan}
          onCancel={() => cancelFire("Scan canceled.")}
        />
      ) : specialDialog !== null ? (
        <SpecialCard
          rules={rules}
          kind={specialDialog.kind}
          robotName={selectedName}
          seconds={specialDialog.seconds}
          facts={tactics.orderFacts}
          onSeconds={(seconds) =>
            setSpecialDialog((current) => (current === null ? null : { ...current, seconds }))
          }
          onConfirm={confirmSpecial}
          onCancel={() => cancelFire(`${SPECIAL_COMMAND_NAMES[specialDialog.kind]} canceled.`)}
        />
      ) : null;
    const shownLanes = orderCard === null || lanesBeside === "all" ? lanes : "selected";
    // One line at a time under the top bar: what just happened, else what to do next.
    const hint =
      projected.position === "dock" ? (
        coachStep !== null ? null : (
          <span>
            Tap a tile in your home corner to deploy <strong>{selectedName}</strong>.
          </span>
        )
      ) : moveTool ? (
        <>
          <span>
            Tap where <strong>{selectedName}</strong> should go, even onto another robot&apos;s
            tile.
          </span>
          <button type="button" className="cursor-pointer" onClick={() => setMoveTool(false)}>
            Cancel move
          </button>
        </>
      ) : coachStep !== null || fireActive || rehearsing ? null : (
        <span>
          Tap the floor to move <strong>{selectedName}</strong>, or pick an order below.
        </span>
      );
    return (
      <main
        className="tactical-planner desktop-viewport-gate"
        data-coach={coachStep?.id}
        style={{ "--tactical-track-h": `${trackHeight}px` } as CSSProperties}
      >
        <PlannerBoard3D
          match={match}
          openingRegion={boardOpensOn}
          theme={arenaTheme ?? DEFAULT_ARENA_THEME}
          onUse2D={() => chooseBoard("2d")}
          insets={boardInsets}
          arena={match.arena}
          robots={robotViews}
          contacts={contactViews}
          ghosts={tactics.marks}
          bombs={bombViews}
          previewProgress={Math.min(1, previewTick / Math.max(1, budgetTicks))}
          homeAreas={homeAreaOverlays}
          route={selectedRoute}
          cursor={cursor}
          cursorState={cursorState}
          cursorStateAt={cursorStateAt}
          targetingOverlay={targetingOverlay}
          firingInteractionActive={fireActive}
          movingInteractionActive={moveTool}
          onAssumedPosture={setTargetingPosture}
          onCursor={setCursor}
          onChooseTile={chooseBoardTile}
          onChooseRobot={pickRobotOnBoard}
          viewToggles={tactics.viewToggles}
          legend={tactics.legend}
          layers={tactics.layers}
          pointedLayer={tactics.pointedLayer}
          onHoverTile={tactics.onHoverTile}
          sideRef={sideRef}
          side={
            <>
              {coachStep === null ? null : (
                <FirstTurnCoach
                  step={coachStep}
                  turnSeconds={match.config.turnLengthSeconds}
                  compact={orderCard !== null || faceOpen}
                  onSkipStep={() =>
                    setCoachSkipped((skipped) => new Set([...skipped, coachStep.id]))
                  }
                  onFinish={finishCoach}
                />
              )}
              {orderCard}
              {tactics.side}
            </>
          }
        />
        <header className="tactical-bar" ref={barRef}>
          <div className="tactical-bar-lead">
            {plannerMenu}
            <div>
              <p className="eyebrow">Turn {match.turnNumber} · Your orders</p>
              <h1>Plan your {match.config.turnLengthSeconds} seconds</h1>
            </div>
          </div>
          <div className="tactical-history-bar" role="group" aria-label="Draft history">
            <button
              type="button"
              className="site-button history-action"
              onClick={() => changeHistory("undo")}
              disabled={state.history.past.length === 0}
              aria-keyshortcuts="Control+Z"
              title="Undo · Ctrl+Z"
            >
              <Undo2 size={16} aria-hidden="true" />
              <span>Undo</span>
              {undoLabel === null ? null : <small>{undoLabel}</small>}
            </button>
            <button
              type="button"
              className="site-button history-action"
              onClick={() => changeHistory("redo")}
              disabled={state.history.future.length === 0}
              aria-keyshortcuts="Control+Shift+Z"
              title="Redo · Ctrl+Shift+Z"
            >
              <Redo2 size={16} aria-hidden="true" />
              <span>Redo</span>
              {redoLabel === null ? null : <small>{redoLabel}</small>}
            </button>
          </div>
          <div className="tactical-bar-actions">
            <span className="tactical-progress">
              {plannedRobots} of {livingRobots} <span>robots </span>planned
            </span>
            {syncActions}
          </div>
        </header>
        <div className="tactical-rail" ref={railRef}>
          <SquadRail
            rules={rules}
            robots={team.robots}
            names={robotNames}
            orders={orders}
            selectedRobotId={selectedRobot.id}
            budgetTicks={budgetTicks}
            compact={
              boardInsets.canvas.height - boardInsets.bottom <
              RAIL_TOP + squadSize * FULL_CARD + NOTES_ROOM
            }
            notesFor={tactics.notesFor}
            onSelect={selectRobot}
            onClear={() =>
              edit(replaceTimeline(orders, selectedRobot.id, []), `${selectedName}'s plan cleared.`)
            }
          />
        </div>
        <div className="tactical-messages">
          {conflictBanner}
          {notice.length > 0 && !moveTool ? (
            <div
              className="planner-notice tactical-notice"
              data-severity={notice === warningNotice ? "warning" : "info"}
              data-panel="message"
              role="status"
              aria-live="polite"
            >
              <span>{notice}</span>
              {notice === undoNotice && state.history.past.length > 0 ? (
                <button
                  type="button"
                  className="tactical-notice-undo cursor-pointer"
                  onClick={() => changeHistory("undo")}
                >
                  <Undo2 size={14} aria-hidden="true" /> Undo
                </button>
              ) : null}
            </div>
          ) : hint === null ? null : (
            <div className="tactical-hint" data-panel="message" role="status">
              {hint}
            </div>
          )}
        </div>
        <div className="tactical-track" ref={trackRef}>
          {rehearsing ? null : (
            <CommandBar
              name={selectedName}
              detail={CHASSIS[selectedRobot.definition.class] ?? selectedRobot.definition.class}
              teamColor={team.color}
              usedSeconds={(selectedEndTick > 0 ? selectedEndTick : 0) / TICKS_PER_SECOND}
              budgetSeconds={budgetTicks / TICKS_PER_SECOND}
              deployed={projected.position !== "dock"}
              mode={commandMode}
              posture={projected.posture}
              heading={projected.scanHeading}
              faceOpen={faceOpen}
              onFaceOpen={(open) => {
                if (open) setCoachOrdersOpened(true);
                setFaceOpen(open);
              }}
              onMove={() => {
                setCoachOrdersOpened(true);
                startMove();
              }}
              onAim={() => {
                setCoachOrdersOpened(true);
                startAim();
              }}
              onScan={() => {
                setCoachOrdersOpened(true);
                startScan();
              }}
              zap={
                slots.zap ? { ready: zapAllowed, onStart: () => startSpecial("zap") } : undefined
              }
              placeBomb={
                slots.placeBomb
                  ? { ready: bombAllowed, onStart: () => startSpecial("place-bomb") }
                  : undefined
              }
              selfDestruct={
                slots.selfDestruct
                  ? { ready: selfDestructAllowed, onStart: () => startSpecial("self-destruct") }
                  : undefined
              }
              onPosture={(posture) => {
                setCoachOrdersOpened(true);
                addPosture(posture);
              }}
              onHeadingPreview={setHeadingPreview}
              onHeading={addHeading}
            />
          )}
          <TurnTrack
            rules={rules}
            robots={team.robots}
            names={robotNames}
            orders={orders}
            selectedRobotId={selectedRobot.id}
            budgetTicks={budgetTicks}
            previewTick={previewTick}
            rehearsing={rehearsing}
            lanes={shownLanes}
            {...(orderCard === null || lanesBeside === "all" ? { onLanes: chooseLanes } : {})}
            onPreviewTick={(tick) => {
              setRehearsing(false);
              setPreviewTick(tick);
            }}
            onRehearse={toggleRehearse}
            onSelectRobot={selectRobot}
            onSelectCommand={selectCommand}
            onRemoveFrom={removeFrom}
          />
        </div>
        {lockCheck}
      </main>
    );
  }

  return (
    <main className="planner-page desktop-viewport-gate">
      <div className="ambient-grid" aria-hidden="true" />
      <header className="planner-header">
        <div className="planner-header-lead">
          {plannerMenu}
          <div className="planner-header-title">
            <p className="eyebrow">Turn {match.turnNumber} · Private draft</p>
            <h1>{team.name} command board</h1>
          </div>
        </div>
        <div className="planner-header-status">
          {onSaveOrders === undefined ? null : (
            <button
              type="button"
              className="site-button"
              disabled={syncing}
              onClick={() => onSaveOrders(orders)}
            >
              <UploadCloud size={14} aria-hidden="true" /> Save to server
            </button>
          )}
          {onLockOrders === undefined ? null : (
            <span className="header-action-with-help">
              <button
                type="button"
                className="site-button planner-lock-action"
                data-variant="go"
                disabled={syncing}
                onClick={requestLock}
              >
                <LockKeyhole size={14} aria-hidden="true" />
                {syncing ? "Locking…" : "Lock orders"}
              </button>
              <HelpButton topic="action:lock-orders" label="Lock orders" />
            </span>
          )}
        </div>
      </header>
      <FirstTimeHint />
      {conflictBanner}
      <RobotSelector
        robots={team.robots}
        names={robotNames}
        selectedRobotId={selectedRobot.id}
        selectedName={robotNames.get(selectedRobot.id) ?? "Selected robot"}
        usedTicks={selectedEndTick}
        budgetTicks={budgetTicks}
        showAllPrograms={showAllPrograms}
        onSelect={selectRobot}
        onToggleAllPrograms={() => setShowAllPrograms((current) => !current)}
        onClear={() =>
          edit(
            replaceTimeline(orders, selectedRobot.id, []),
            `${robotNames.get(selectedRobot.id) ?? "Selected robot"}'s plan cleared.`,
          )
        }
      />
      <Timeline
        rules={rules}
        robots={team.robots}
        orders={orders}
        selectedRobotId={selectedRobot.id}
        budgetTicks={budgetTicks}
        previewTick={previewTick}
        onPreviewTick={setPreviewTick}
        remainingTicks={budgetTicks - selectedEndTick}
        onSelectCommand={selectCommand}
        onRemoveFrom={removeFrom}
      />
      <div className="planner-lower">
        <PlannerActionStrip
          posture={projected.posture}
          heading={projected.scanHeading}
          weapons={weapons}
          selectedWeapon={selectedWeapon}
          missileAmmo={missileAmmo}
          grenadeAmmo={grenadeAmmo}
          disabled={projected.position === "dock"}
          aimActive={aimTool || aimDialog !== null}
          scanActive={scanDialog !== null}
          fireControls={fireControls}
          historyControls={
            <div className="history-buttons planner-header-history" aria-label="Draft history">
              <button
                type="button"
                onClick={() => changeHistory("undo")}
                disabled={state.history.past.length === 0}
                aria-label={`Undo (${state.history.past.length} step${state.history.past.length === 1 ? "" : "s"} available)`}
                title="Undo — Ctrl+Z"
              >
                <Undo2 size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => changeHistory("redo")}
                disabled={state.history.future.length === 0}
                aria-label={`Redo (${state.history.future.length} step${state.history.future.length === 1 ? "" : "s"} available)`}
                title="Redo — Ctrl+Shift+Z"
              >
                <Redo2 size={16} aria-hidden="true" />
              </button>
            </div>
          }
          onPosture={addPosture}
          onHeadingPreview={setHeadingPreview}
          onHeading={addHeading}
          onWeapon={(weapon) => {
            setWeaponChoiceByRobot((current) => ({ ...current, [selectedRobot.id]: weapon }));
            setAimDialog((current) => (current === null ? null : { ...current, weapon }));
            setScanDialog((current) =>
              current === null
                ? null
                : {
                    ...current,
                    weapon,
                    maxDistance: scanDistanceFor(weapon, current, rules),
                  },
            );
          }}
          onAim={startAim}
          onScan={startScan}
          {...(zapAllowed
            ? { zap: { active: specialDialog?.kind === "zap", onStart: () => startSpecial("zap") } }
            : {})}
          {...(bombAllowed || specialDialog?.kind === "place-bomb"
            ? {
                placeBomb: {
                  active: specialDialog?.kind === "place-bomb",
                  onStart: () => startSpecial("place-bomb"),
                },
              }
            : {})}
          {...(selfDestructAllowed || specialDialog?.kind === "self-destruct"
            ? {
                selfDestruct: {
                  active: specialDialog?.kind === "self-destruct",
                  onStart: () => startSpecial("self-destruct"),
                },
              }
            : {})}
        />
        <div className="planner-arena-region">
          <ArenaCanvas
            arena={match.arena}
            robots={robotViews}
            contacts={contactViews}
            ghosts={tactics.marks}
            bombs={bombViews}
            previewProgress={Math.min(1, previewTick / Math.max(1, budgetTicks))}
            homeAreas={homeAreaOverlays}
            route={selectedRoute}
            cursor={cursor}
            cursorState={cursorState}
            targetingOverlay={targetingOverlay}
            firingInteractionActive={fireActive}
            onAssumedPosture={setTargetingPosture}
            onCursor={setCursor}
            onChooseTile={chooseTile}
            onChooseRobot={selectRobot}
          />
          {can3d ? (
            <button
              type="button"
              className="planner-board-switch cursor-pointer"
              onClick={() => chooseBoard("3d")}
            >
              3D board
            </button>
          ) : null}
          {aimReviewOpen && aimDialog !== null ? (
            <AimAndFireDialog
              rules={rules}
              arena={match.arena}
              shooter={projectedShooter}
              target={aimDialog.target}
              weapon={aimDialog.weapon}
              shots={aimShots}
              fireSeconds={
                (aimShots * rules.weapons[aimDialog.weapon].firingIntervalTicks) / TICKS_PER_SECOND
              }
              assumedPosture={targetingPosture}
              authorizedContacts={authorizedContacts}
              onBack={() => setAimReviewOpen(false)}
              onConfirm={confirmAim}
            />
          ) : null}
          {notice.length === 0 ? null : (
            <div
              className="planner-notice"
              data-severity={notice === warningNotice ? "warning" : "info"}
              role="status"
              aria-live="polite"
            >
              <span>{notice}</span>
            </div>
          )}
        </div>
        {showAllPrograms ? (
          <AllProgramsOverlay
            rules={rules}
            robots={team.robots}
            names={robotNames}
            orders={orders}
            selectedRobotId={selectedRobot.id}
            budgetTicks={budgetTicks}
            previewTick={previewTick}
            onPreviewTick={setPreviewTick}
            onSelectRobot={selectRobot}
            onSelectCommand={selectCommand}
            onRemoveFrom={removeFrom}
            onClose={() => setShowAllPrograms(false)}
          />
        ) : null}
      </div>
      {lockCheck}
    </main>
  );
}
