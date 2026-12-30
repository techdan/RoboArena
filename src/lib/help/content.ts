import { ROBOT_CATALOG_DATA, WEAPON_CATALOG_DATA } from "../../engine/catalogData";
import {
  DEPLOY_COST_TICKS,
  EXPLOSIVE_SCAN_MIN_DISTANCE,
  MOVE_DOUBLE_COST_TICKS,
  MOVE_SINGLE_COST_TICKS,
  BOMB_MAX_FUSE_SECONDS,
  PLACE_BOMB_COST_TICKS,
  SELF_DESTRUCT_COST_TICKS,
  SELF_DESTRUCT_IMPACT_DELAY_TICKS,
  POSTURE_CHANGE_COST_TICKS,
  SCAN_DIRECTION_COST_TICKS,
  WEAPON_MAX_RANGE,
  TIME_BOMB_BLAST,
  WEAPON_TIMING,
  ZAP_COOLDOWN_TICKS,
  ZAP_DAMAGE_ROLL,
  ZAP_MAX_SECONDS,
} from "../../engine/constants";
import { canTraverse, isFullSpeedTerrain } from "../../engine/traversal";
import type { Posture, RobotClass, Terrain, WeaponId } from "../../engine/types";
import { SCAN_EXAMPLE_DISTANCE, scanOdds } from "../../planner/scanOdds";
import { SPREAD_RULE_TEXT } from "../../planner/scatter";
import { formatGameTime } from "../formatTime";

export type HelpTab = "robots" | "terrain" | "actions" | "formations";
export type V1RobotClass = Exclude<RobotClass, "stealth">;
export type ActionHelpId =
  | "movement"
  | "posture"
  | "scan-direction"
  | "aim-fire"
  | "scan-fire"
  | "zap"
  | "place-bomb"
  | "self-destruct"
  | "timeline"
  | "lock-orders";
export type FormationHelpId = "beginner" | "standard";
export type HelpTopicId =
  | `robot:${V1RobotClass}`
  | `terrain:${Terrain}`
  | `action:${ActionHelpId}`
  | `formation:${FormationHelpId}`;

export interface HelpFact {
  readonly label: string;
  readonly value: string;
}

export interface HelpTopic {
  readonly id: HelpTopicId;
  readonly tab: HelpTab;
  readonly title: string;
  readonly summary: string;
  readonly details: readonly string[];
  readonly facts: readonly HelpFact[];
}

const V1_ROBOT_CLASSES: readonly V1RobotClass[] = ["rifle", "burst", "auto", "missile"];
export const TERRAIN_TYPES: readonly Terrain[] = [
  "open",
  "rough",
  "low-wall",
  "wall",
  "bush",
  "crevice",
  "outer-wall",
];
const POSTURES: readonly Posture[] = ["upright", "ducking", "crouching"];

const titleCase = (value: string): string =>
  value
    .split("-")
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(" ");

const weaponSummary = (weaponId: WeaponId): string => {
  const weapon = WEAPON_CATALOG_DATA[weaponId];
  const ammo =
    weapon.startingAmmo === "unlimited"
      ? "unlimited ammo"
      : `${weapon.startingAmmo} match ammo; no turn refill`;
  return `${weapon.displayName}, range ${WEAPON_MAX_RANGE}, ${ammo}`;
};

const robotRole: Readonly<Record<V1RobotClass, string>> = {
  rifle: "Durable, accurate line unit for dependable direct fire.",
  burst: "Balanced close-to-mid-range attacker with a quick trigger and a wide damage roll.",
  auto: "Fast-firing pressure unit with lighter armor and lower accuracy.",
  missile: "Limited-ammo explosive support whose blast can also hurt friendlies.",
};

export const ROBOT_HELP: readonly HelpTopic[] = V1_ROBOT_CLASSES.map((robotClass) => {
  const robot = ROBOT_CATALOG_DATA[robotClass];
  const weapons = [robot.primaryWeapon, ...(robot.secondaryWeapons ?? [])];
  return {
    id: `robot:${robotClass}`,
    tab: "robots",
    title: `${titleCase(robotClass)} Robot`,
    summary: robotRole[robotClass],
    details: [
      "Upright and ducking can cross passable terrain; crouching can move only on open ground.",
      "Lower posture can improve endpoint cover, but posture changes consume timeline time.",
    ],
    facts: [
      { label: "Armor", value: `${robot.armor} HP` },
      { label: "Accuracy", value: `Tier ${robot.accuracy}` },
      { label: "Rating", value: `${robot.rating}` },
      { label: "Weapons", value: weapons.map(weaponSummary).join("; ") },
    ],
  } satisfies HelpTopic;
});

const terrainSummary: Readonly<Record<Terrain, string>> = {
  open: "Clear ground and the only terrain eligible for compressed two-tile movement.",
  rough: "Passable but slow: robots cross it one tile at a time.",
  "low-wall": "Passable while upright or ducking and valuable as endpoint cover.",
  wall: "Solid terrain that blocks movement and line of sight.",
  bush: "Passable slow terrain that changes endpoint cover.",
  crevice: "Impassable terrain; shots may cross it when sight is otherwise clear.",
  "outer-wall": "Arena boundary that blocks movement and line of sight.",
};

const terrainCover: Readonly<Record<Terrain, string>> = {
  open: "Baseline endpoint cover; crouching changes the target profile.",
  rough: "Baseline endpoint cover; movement is slowed.",
  "low-wall": "Raised endpoint cover whose result depends on posture and shot direction.",
  wall: "Blocks sight completely.",
  bush: "Bush endpoint samples improve cover depending on posture.",
  crevice: "No special endpoint cover; terrain is impassable.",
  "outer-wall": "Blocks sight completely.",
};

export const TERRAIN_HELP: readonly HelpTopic[] = TERRAIN_TYPES.map((terrain) => ({
  id: `terrain:${terrain}`,
  tab: "terrain",
  title: titleCase(terrain),
  summary: terrainSummary[terrain],
  details: [
    "Cover is resolved from terrain samples at the target end of the shot, not from a generic tile bonus.",
    "Robot posture and nearby endpoint samples can change the final cover class.",
  ],
  facts: [
    {
      label: "Traversal",
      value: POSTURES.map(
        (posture) => `${titleCase(posture)}: ${canTraverse(posture, terrain) ? "yes" : "no"}`,
      ).join(" · "),
    },
    { label: "Two-tile move", value: isFullSpeedTerrain(terrain) ? "Eligible" : "No" },
    { label: "Cover / sight", value: terrainCover[terrain] },
  ],
}));

const weaponCadences = (mode: "aim" | "scan"): string =>
  (Object.keys(WEAPON_CATALOG_DATA) as WeaponId[])
    .filter((weaponId) => weaponId !== "grenade-launcher")
    .map(
      (weaponId) =>
        `${WEAPON_CATALOG_DATA[weaponId].displayName} ${formatGameTime(
          mode === "aim"
            ? WEAPON_TIMING[weaponId].firingIntervalTicks
            : WEAPON_TIMING[weaponId].scanFiringIntervalTicks,
        )}`,
    )
    .join(" · ");

/** The same enemy at three scan distances, so the trade-off shows in numbers. */
const scanExamples = [SCAN_EXAMPLE_DISTANCE, 12, WEAPON_MAX_RANGE]
  .map((maxDistance) => {
    const odds = scanOdds("rifle", maxDistance);
    return `Watching ${maxDistance} tiles: ${odds.standing}% standing, ${odds.crouching}% crouching`;
  })
  .join(" · ");

export const ACTION_HELP: readonly HelpTopic[] = [
  {
    id: "action:movement",
    tab: "actions",
    title: "Movement",
    summary:
      "Tap or click a destination to append the cheapest legal route from the projected endpoint.",
    details: [
      "One-tile selectors cost the fixed single-step amount. Two-tile selectors are used only when both tiles permit full-speed compression.",
      "Editing an earlier command removes later commands that no longer form a legal timeline.",
    ],
    facts: [
      { label: "One tile", value: formatGameTime(MOVE_SINGLE_COST_TICKS) },
      { label: "Two tiles", value: formatGameTime(MOVE_DOUBLE_COST_TICKS) },
      { label: "Deploy", value: formatGameTime(DEPLOY_COST_TICKS) },
    ],
  },
  {
    id: "action:posture",
    tab: "actions",
    title: "Posture",
    summary: "Set upright, ducking, or crouching posture at an exact point in the program.",
    details: [
      "Posture affects movement permission, cover, and the projected state used by later commands.",
      "Upright to Crouching (and back) passes through Ducking and costs two changes.",
    ],
    facts: [{ label: "Cost per level", value: formatGameTime(POSTURE_CHANGE_COST_TICKS) }],
  },
  {
    id: "action:scan-direction",
    tab: "actions",
    title: "Scan Direction",
    summary: "Set the center heading of the inclusive forward scan semicircle.",
    details: [
      "The two perpendicular boundary rays are included in the scan gate.",
      "The robot turns one eighth at a time the shortest way round; a half turn goes clockwise.",
    ],
    facts: [{ label: "Cost per eighth", value: formatGameTime(SCAN_DIRECTION_COST_TICKS) }],
  },
  {
    id: "action:aim-fire",
    tab: "actions",
    title: "Aim & Fire",
    summary:
      "Target a tile immediately; a robot on another tile is never substituted as the target.",
    details: [
      "Repeat fire schedules another shot at the selected weapon cadence while time remains.",
      `${SPREAD_RULE_TEXT["grenade-launcher"]} ${SPREAD_RULE_TEXT["missile-launcher"]} Throwing or launching to the side is less exact, so face the target first.`,
      "The authorized preview can explain range, sight, cover, and visible target state without exposing hidden contacts.",
    ],
    facts: [{ label: "Cadence", value: weaponCadences("aim") }],
  },
  {
    id: "action:scan-fire",
    tab: "actions",
    title: "Scan & Fire",
    summary:
      "Watch the forward scan gate for a visible eligible contact, then fire on acquisition.",
    details: [
      "You choose both engagement distance and duration. Command boundaries create deterministic acquisition opportunities.",
      "The distance you set also changes the aim: watching less far aims better, but the robot ignores anyone beyond it.",
      `Grenades and missiles have no hit roll, so for them the distance only limits who they fire at. They hold fire on anyone closer than ${EXPLOSIVE_SCAN_MIN_DISTANCE} tiles.`,
    ],
    facts: [
      {
        label: `Rifle hit chance, enemy ${SCAN_EXAMPLE_DISTANCE} tiles away in the open`,
        value: scanExamples,
      },
      { label: "Repeat cadence", value: weaponCadences("scan") },
    ],
  },
  {
    id: "action:zap",
    tab: "actions",
    title: "Zap",
    summary: "Shock any enemy standing on this robot’s own tile for a chosen number of seconds.",
    details: [
      "Zap reaches only the zapper’s tile, so it pays off when an enemy walks into or shares your square.",
      "Only the Standard formation arms Zap. It cannot be programmed while the robot is docked.",
    ],
    facts: [
      { label: "Duration", value: `1–${ZAP_MAX_SECONDS}s` },
      { label: "Rate", value: `At most once per ${formatGameTime(ZAP_COOLDOWN_TICKS)}` },
      {
        label: "Damage",
        value: `${ZAP_DAMAGE_ROLL.base}–${ZAP_DAMAGE_ROLL.base + ZAP_DAMAGE_ROLL.mask} HP, no cover`,
      },
    ],
  },
  {
    id: "action:place-bomb",
    tab: "actions",
    title: "Place Bomb",
    summary: "Arm a Time Bomb on the robot’s tile with a fuse of your choosing, then walk away.",
    details: [
      "The bomb blasts every robot nearby, your own included. A long fuse can carry it into a later turn.",
      "In Standard each Team’s first robot carries one bomb. Only you can see where your bomb lies.",
    ],
    facts: [
      { label: "Placing", value: formatGameTime(PLACE_BOMB_COST_TICKS) },
      { label: "Fuse", value: `0–${BOMB_MAX_FUSE_SECONDS}s after placing` },
      { label: "Blast radius", value: `${TIME_BOMB_BLAST.radius} tiles` },
    ],
  },
  {
    id: "action:self-destruct",
    tab: "actions",
    title: "Self Destruct",
    summary: "Your last robot standing blows itself up, taking any robot in range with it.",
    details: [
      "Only offered when your Team has exactly one robot left alive, and only once that robot is deployed. Its own blast usually destroys it.",
      `${formatGameTime(SELF_DESTRUCT_IMPACT_DELAY_TICKS)} after the command starts, the robot explodes on its own tile with the Time Bomb's blast. It hits every robot within ${TIME_BOMB_BLAST.radius} tiles, the robot itself included.`,
    ],
    facts: [
      { label: "Command", value: formatGameTime(SELF_DESTRUCT_COST_TICKS) },
      { label: "Blast", value: `${formatGameTime(SELF_DESTRUCT_IMPACT_DELAY_TICKS)} after start` },
      { label: "Blast radius", value: `${TIME_BOMB_BLAST.radius} tiles, every Side` },
    ],
  },
  {
    id: "action:timeline",
    tab: "actions",
    title: "Program Timeline",
    summary: "Commands execute from left to right over the turn clock.",
    details: [
      "Commands beyond the turn horizon stay in the draft but do not execute this turn.",
      "Scrubbing previews each robot’s projected position, posture, and scan heading without resolving combat.",
    ],
    facts: [{ label: "Clock", value: "Time shown in seconds" }],
  },
  {
    id: "action:lock-orders",
    tab: "actions",
    title: "Lock Orders",
    summary: "Submit the private program as final for this turn.",
    details: [
      "Opponents see only readiness, never your draft. Resolution begins when every active player has locked.",
      "Saving to the server preserves a draft; locking prevents further edits for that turn.",
    ],
    facts: [],
  },
];

export const FORMATION_HELP: readonly HelpTopic[] = [
  {
    id: "formation:beginner",
    tab: "formations",
    title: "Beginner Formation",
    summary: "Every enemy robot is always on your map. Missile robots carry the only explosives.",
    details: [
      "Good for learning: you can plan around the whole enemy squad without scouting.",
      "No grenades, no Zap and no Time Bombs.",
    ],
    facts: [
      { label: "Enemies", value: "Always visible" },
      { label: "Explosives", value: "Missiles only" },
    ],
  },
  {
    id: "formation:standard",
    tab: "formations",
    title: "Standard Formation",
    summary: "Enemies stay hidden until your robots spot them, and every robot has more tools.",
    details: [
      "Every robot carries grenades alongside its main weapon, and any robot can Zap.",
      "Each Team’s first robot also carries one Time Bomb.",
    ],
    facts: [
      { label: "Enemies", value: "Hidden until spotted" },
      { label: "Extras", value: "Grenades, Zap, one Time Bomb per Team" },
    ],
  },
];

export const HELP_TOPICS: readonly HelpTopic[] = [
  ...ROBOT_HELP,
  ...TERRAIN_HELP,
  ...ACTION_HELP,
  ...FORMATION_HELP,
];
const HELP_BY_ID = new Map(HELP_TOPICS.map((topic) => [topic.id, topic]));

export const helpTopic = (id: HelpTopicId): HelpTopic => {
  const topic = HELP_BY_ID.get(id);
  if (topic === undefined) throw new Error(`Unknown help topic: ${id}`);
  return topic;
};

export const helpTopicsForTab = (tab: HelpTab): readonly HelpTopic[] =>
  HELP_TOPICS.filter((topic) => topic.tab === tab);
