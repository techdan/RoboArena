/**
 * Core engine types. All purely structural; no React, no DOM, no I/O.
 *
 * Sourced from `docs/spec.md`.
 */

// ──────────────────────────────────────────────────────────────────────────
// Tiles, coordinates, headings

export interface TileCoord {
  readonly x: number;
  readonly y: number;
}

/** One encoded movement selector; two-tile selectors retain their chosen intermediate waypoint. */
export interface MovementStep {
  readonly to: TileCoord;
  readonly via?: TileCoord;
}

/** 8-direction compass. Used for scan headings and movement direction. */
export type Heading = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

export type Terrain = "open" | "rough" | "low-wall" | "wall" | "bush" | "crevice" | "outer-wall";

export interface ArenaTile {
  readonly terrain: Terrain;
}

// ──────────────────────────────────────────────────────────────────────────
// Robots

/** Stored as 1/2/3 in the original (RE §14/§15). */
export type Posture = "upright" | "ducking" | "crouching";

/** Exact stat-table values: Auto 0, Burst/Missile/Stealth 1, Rifle 2. */
export type AccuracyTier = 0 | 1 | 2;

export type CoverClass = 1 | 2 | 3 | 4;

export type RobotClass = "rifle" | "burst" | "auto" | "missile" | "stealth";

export type WeaponId =
  "rifle" | "burst-gun" | "auto-rifle" | "missile-launcher" | "grenade-launcher";

/**
 * Static class definition (Custom Game point-buy table). Engine reads these
 * to construct concrete `RobotState` instances at deploy time.
 */
export interface RobotDefinition {
  readonly class: RobotClass;
  readonly accuracy: AccuracyTier;
  readonly armor: number; // max HP
  readonly rating: number; // point cost
  readonly primaryWeapon: WeaponId;
  /** Some formations grant secondaries (e.g. Missile robots also carry Rifles). */
  readonly secondaryWeapons?: readonly WeaponId[];
  /** Stealth class: invisible unless moving or scanned from an adjacent tile. */
  readonly stealthVisibility?: "stealth";
}

export interface RobotState {
  readonly id: string;
  readonly teamId: string;
  readonly definition: RobotDefinition;
  readonly position: TileCoord | "dock";
  readonly hp: number;
  readonly posture: Posture;
  readonly scanHeading: Heading;
  /**
   * Original field +0x1E: damage assigns 1–4 future firing actions whose
   * hit score is halved. Each firing action consumes one count.
   */
  readonly damageStaggerActionsRemaining: number;
  /** Per-weapon ammo counter for explosives. Bullets are unlimited. */
  readonly ammo: Readonly<Record<WeaponId, number | "unlimited">>;
  /** Time Bombs carried (robot +0x58); Standard gives one to each Team's first robot. */
  readonly timeBombs?: number;
}

// ──────────────────────────────────────────────────────────────────────────
// Weapons

export interface RandomMaskRoll {
  readonly base: number;
  readonly mask: number;
}

export interface WeaponDefinition {
  readonly id: WeaponId;
  readonly displayName: string;
  /** `bullet` = single hit, `burst` = multi-bullet per click, `explosive` = blast. */
  readonly kind: "bullet" | "burst" | "explosive";
  /** For burst weapons: bullets per click. Each rolls hit and damage independently. */
  readonly bulletsPerClick: number;
  /** Fixed cost for the selected firing command, in 60 Hz ticks. */
  readonly firingIntervalTicks: number;
  /** Repeat interval while Scan & Fire remains active. */
  readonly scanFiringIntervalTicks: number;
  /** v1: all weapons cap at 18. */
  readonly maxRange: number;
  /** Bullet weapons have unlimited ammo; explosives are limited. */
  readonly startingAmmo: number | "unlimited";
  /** Direct-fire base + (random & mask), before cover/distance adjustments. */
  readonly damageRoll?: RandomMaskRoll;
  /** For explosives: blast radius and per-radius damage curve. */
  readonly blast?: {
    readonly radius: number;
    /** `damageAtRadius[i]` = base + (random & mask) at Euclidean radius i. */
    readonly damageAtRadius: readonly RandomMaskRoll[];
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Commands — what a robot is programmed to do during a turn

export type RobotCommandSegment =
  | { readonly kind: "deploy"; readonly to: TileCoord }
  | { readonly kind: "move"; readonly path: readonly MovementStep[]; readonly posture: Posture }
  | { readonly kind: "set-posture"; readonly posture: Posture }
  | { readonly kind: "set-scan-direction"; readonly heading: Heading }
  | {
      readonly kind: "aim-and-fire";
      readonly target: TileCoord;
      readonly weapon: WeaponId;
      /** Ctrl+Shift on DOS / Alt on Amiga: repeat-fire at the same tile until budget runs out. */
      readonly repeat: boolean;
    }
  | {
      readonly kind: "scan-and-fire";
      readonly weapon: WeaponId;
      /** Player-set Scan-and-Fire engagement cap (NOT weapon range). */
      readonly maxDistance: number;
      /** Player-set duration to stay in scan-and-fire mode. */
      readonly seconds: number;
    }
  /** Prod/Zap, selector 3: hit enemies sharing this robot's tile (re-map/commands.md §3). */
  | { readonly kind: "zap"; readonly seconds: number }
  /** Place Bomb, selector 23: arm the carried Time Bomb on this tile (re-map/commands.md §4). */
  | { readonly kind: "place-bomb"; readonly fuseSeconds: number }
  /** Self Destruct, selector 78: only for a Team's last robot (seg21:0x076C). */
  | { readonly kind: "self-destruct" };

export interface CommandTimeline {
  readonly robotId: string;
  readonly segments: readonly RobotCommandSegment[];
}

export interface TurnOrders {
  readonly turnNumber: number;
  readonly timelines: readonly CommandTimeline[];
}

export interface VisibilityState {
  /** Arena coordinates encoded as stable `x,y` keys. */
  readonly visibleTiles: ReadonlySet<string>;
  /** Enemy robot ids visible specifically to the observing Team. */
  readonly visibleEnemies: ReadonlySet<string>;
  /** Markers carried into this visibility snapshot from the previous turn. */
  readonly lastKnownMarkers: readonly TileCoord[];
}

// ──────────────────────────────────────────────────────────────────────────
// Resolution events — what the renderer consumes

interface EventEnvelope {
  readonly tick: number;
  readonly seq: number;
}

export type ResolutionEvent = EventEnvelope &
  (
    | { readonly kind: "turn-start"; readonly turnNumber: number }
    | {
        readonly kind: "command-start";
        readonly robotId: string;
        readonly commandIndex: number;
        readonly commandKind: RobotCommandSegment["kind"];
      }
    | {
        readonly kind: "deployed";
        readonly robotId: string;
        readonly to: TileCoord;
      }
    | {
        readonly kind: "move-step";
        readonly robotId: string;
        readonly to: TileCoord;
      }
    | {
        readonly kind: "posture-changed";
        readonly robotId: string;
        readonly posture: Posture;
      }
    | {
        readonly kind: "scan-rotated";
        readonly robotId: string;
        readonly heading: Heading;
      }
    | {
        readonly kind: "enemy-spotted";
        readonly teamId: string;
        readonly enemyId: string;
        readonly at: TileCoord;
      }
    | {
        readonly kind: "enemy-lost";
        readonly teamId: string;
        readonly enemyId: string;
        readonly lastSeenAt: TileCoord;
      }
    | {
        readonly kind: "scan-target-acquired";
        readonly shooterId: string;
        readonly targetId: string;
        readonly distance: number;
      }
    | {
        readonly kind: "fired";
        readonly shooterId: string;
        readonly commandIndex: number;
        readonly weapon: WeaponId;
        readonly target: TileCoord;
        readonly fireMode: "aim" | "scan";
      }
    | {
        readonly kind: "projectile-launched";
        readonly projectileId: string;
        readonly shooterId: string;
        readonly shotIndex: number;
        readonly weapon: WeaponId;
        readonly from: TileCoord;
        readonly target: TileCoord;
      }
    | {
        readonly kind: "projectile-impacted";
        readonly projectileId: string;
        readonly weapon: WeaponId;
        readonly target: TileCoord;
        /** Presentation-only summary of the already locked fire-boundary result. */
        readonly outcome: "hit" | "miss" | "blast";
      }
    | {
        readonly kind: "shot-missed";
        readonly shooterId: string;
        readonly shotIndex: number;
        readonly target: TileCoord;
        readonly reason:
          "out-of-range" | "angle-blocked" | "sight-blocked" | "hit-roll" | "no-target";
        readonly score?: number;
      }
    | {
        readonly kind: "damaged";
        readonly damageKind: "direct";
        readonly sourceId: string;
        readonly shotIndex: number;
        readonly targetId: string;
        readonly damage: number;
        readonly score: number;
      }
    | {
        readonly kind: "zapped";
        readonly shooterId: string;
        readonly at: TileCoord;
      }
    | {
        readonly kind: "bomb-placed";
        readonly robotId: string;
        readonly bombId: string;
        readonly at: TileCoord;
        /** Tick in this turn, or a later turn's frame when past turn end. */
        readonly detonatesAt: number;
      }
    | {
        readonly kind: "self-destructed";
        readonly robotId: string;
        readonly at: TileCoord;
      }
    | {
        readonly kind: "bomb-exploded";
        readonly bombId: string;
        readonly ownerId: string;
        readonly at: TileCoord;
      }
    | {
        readonly kind: "damaged";
        readonly damageKind: "zap";
        readonly sourceId: string;
        readonly targetId: string;
        readonly damage: number;
      }
    | {
        readonly kind: "damaged";
        readonly damageKind: "blast";
        readonly sourceId: string;
        readonly shotIndex: number;
        readonly targetId: string;
        readonly damage: number;
        readonly radius: number;
      }
    | { readonly kind: "destroyed"; readonly robotId: string }
    | {
        readonly kind: "last-known-marker";
        readonly teamId: string;
        readonly enemyId: string;
        readonly at: TileCoord;
      }
    | {
        readonly kind: "command-aborted";
        readonly robotId: string;
        readonly commandIndex: number;
        readonly reason: "destroyed";
      }
    | { readonly kind: "turn-end"; readonly turnNumber: number }
  );

// ──────────────────────────────────────────────────────────────────────────
// Match state and config

export type SportType = "survival" | "treasure-hunt" | "capture-the-flag" | "hostage" | "baseball";

export type Formation = "beginner" | "standard" | "fire-fight" | "missile-fest" | "beat-the-clock";

export type GameLength = "skirmish" | "melee" | "battle" | "campaign";

export type ArenaType = "rubble" | "suburbs" | "computer";

/** Original Team Name box position: 0=NW, 1=NE, 2=SE, 3=SW. */
export type HomeSlot = 0 | 1 | 2 | 3;

export interface GameConfig {
  readonly sportType: SportType;
  readonly formation: Formation;
  readonly length: GameLength;
  readonly arenaType: ArenaType;
  readonly arenaSizeName: string; // e.g. "Rubble Three"
  readonly turnLengthSeconds: number; // 1–40, default 15
  /**
   * 2 = original spotting roll and per-step turn/posture costs. Absent means
   * the earlier rules, kept so matches created before them still verify.
   * 5 is "Classic", the original's numbers; 6 is RoboArena's own balance.
   */
  readonly rulesRevision?: 2 | 3 | 4 | 5 | 6;
  /** Formation flag `+0x1A` bit 0x01 (Beginner): every Team sees every enemy. */
  readonly showEnemyPositions?: true;
  /** Formation byte `+0x2C`: Zap is available to every robot. */
  readonly zapArmed?: true;
}

export interface TeamState {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly side: 1 | 2 | 3 | 4;
  /** Non-compacting Team Name box/Home Area assignment. */
  readonly homeSlot: HomeSlot;
  readonly brain: "human" | "stupid"; // v1: "human" only
  readonly robots: readonly RobotState[];
  readonly score: number;
}

export interface MatchState {
  readonly config: GameConfig;
  readonly turnNumber: number;
  readonly teams: readonly TeamState[];
  readonly arena: Arena;
  /** Last-known enemy positions per observing team, from the previous turn end. */
  readonly lastKnownMarkers: ReadonlyMap<string, readonly LastKnownMarker[]>;
  /**
   * Rules revision 2 only: enemies each Team has spotted, carried between turns
   * the way the original saves and restores its masks (seg95:0x0AEE/0x0A51).
   */
  readonly spottedEnemies?: readonly SpottedEnemies[];
  /** Placed Time Bombs that have not gone off, timed in the next turn's ticks. */
  readonly armedBombs?: readonly ArmedBomb[];
}

export interface ArmedBomb {
  readonly id: string;
  readonly ownerId: string;
  readonly teamId: string;
  readonly at: TileCoord;
  readonly detonatesAt: number;
}

export interface SpottedEnemies {
  readonly teamId: string;
  readonly enemyIds: readonly string[];
}

export interface LastKnownMarker {
  readonly enemyId: string;
  readonly at: TileCoord;
}

export interface Arena {
  readonly type: ArenaType;
  readonly sizeName: string; // "Rubble Three", etc.
  readonly width: number;
  readonly height: number;
  readonly tiles: ReadonlyArray<ReadonlyArray<ArenaTile>>; // tiles[y][x]
  readonly homeAreas: readonly HomeArea[];
}

export interface HomeArea {
  readonly corner: "NW" | "NE" | "SE" | "SW";
  readonly tiles: readonly TileCoord[];
}

// ──────────────────────────────────────────────────────────────────────────
// Replay

export interface ReplayLog {
  readonly formatVersion: 1;
  readonly initialState: MatchState;
  readonly turns: readonly ReplayTurn[];
}

export interface ReplayTurn {
  /** Authoritative seed chosen and persisted for this resolved turn. */
  readonly seed: string;
  readonly orders: TurnOrders;
  /** Derived movie output retained for playback and byte-level verification. */
  readonly events: readonly ResolutionEvent[];
  /** Deterministic, non-cryptographic digest of `events`. */
  readonly eventDigest: string;
  /** Digest of the complete state after this turn. */
  readonly nextStateDigest: string;
}
