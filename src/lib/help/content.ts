/**
 * The Field Guide's text. Every number is read from the rules of the room or
 * match on screen, so the guide cannot disagree with the game being played.
 */

import { BOMB_MAX_FUSE_SECONDS, ZAP_MAX_SECONDS } from "../../engine/constants";
import type { Ruleset } from "../../engine/ruleset";
import { canTraverse, isFullSpeedTerrain } from "../../engine/traversal";
import type { Posture, RobotClass, Terrain, WeaponDefinition } from "../../engine/types";
import type { FloorKeyEntry } from "../../planner/intel/floorLayers";
import { SCAN_EXAMPLE_DISTANCE, scanOdds } from "../../planner/scanOdds";
import { SPREAD_RULE_TEXT } from "../../planner/scatter";
import { formatGameTime } from "../formatTime";
import { viewHelp } from "./viewTopics";

export type HelpTab = "robots" | "terrain" | "actions" | "views" | "formations";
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
/** The planner's tactical views, from what the player's own side knows. */
export type ViewHelpId =
  | "danger"
  | "coverage"
  | "sight"
  | "tile-details"
  | "destroy-chance"
  | "blast-warnings"
  | "last-seen";
export type FormationHelpId = "beginner" | "standard";
export type HelpTopicId =
  | `robot:${V1RobotClass}`
  | `terrain:${Terrain}`
  | `action:${ActionHelpId}`
  | `view:${ViewHelpId}`
  | `formation:${FormationHelpId}`;

export interface HelpFact {
  readonly label: string;
  readonly value: string;
  /** The same as `value`, for facts that can show the board's own marks. */
  readonly marks?: readonly FloorKeyEntry[];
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

const weaponSummary = (weapon: WeaponDefinition): string => {
  const ammo =
    weapon.startingAmmo === "unlimited"
      ? "unlimited ammo"
      : `${weapon.startingAmmo} match ammo; no turn refill`;
  return `${weapon.displayName}, range ${weapon.maxRange}, ${ammo}`;
};

const robotRole: Readonly<Record<V1RobotClass, string>> = {
  rifle: "Durable, accurate line unit for dependable direct fire.",
  burst: "Balanced close-to-mid-range attacker with a quick trigger and a wide damage roll.",
  auto: "Fast-firing pressure unit with lighter armor and lower accuracy.",
  missile: "Limited-ammo explosive support whose blast can also hurt friendlies.",
};

const robotHelp = (rules: Ruleset): readonly HelpTopic[] =>
  V1_ROBOT_CLASSES.map((robotClass) => {
    const robot = rules.robots[robotClass];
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
        {
          label: "Weapons",
          value: weapons.map((weapon) => weaponSummary(rules.weapons[weapon])).join("; "),
        },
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

const TERRAIN_HELP: readonly HelpTopic[] = TERRAIN_TYPES.map((terrain) => ({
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

const weaponCadences = (rules: Ruleset, mode: "aim" | "scan"): string =>
  Object.values(rules.weapons)
    .filter((weapon) => weapon.id !== "grenade-launcher")
    .map(
      (weapon) =>
        `${weapon.displayName} ${formatGameTime(
          mode === "aim" ? weapon.firingIntervalTicks : weapon.scanFiringIntervalTicks,
        )}`,
    )
    .join(" · ");

/** The same enemy at three scan distances, so the trade-off shows in numbers. */
const scanExamples = (rules: Ruleset): string =>
  [SCAN_EXAMPLE_DISTANCE, 12, rules.weapons.rifle.maxRange]
    .map((maxDistance) => {
      const odds = scanOdds("rifle", maxDistance, rules);
      return `Watching ${maxDistance} tiles: ${odds.standing}% standing, ${odds.crouching}% crouching`;
    })
    .join(" · ");

const actionHelp = (rules: Ruleset): readonly HelpTopic[] => [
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
      { label: "One tile", value: formatGameTime(rules.movement.singleTicks) },
      { label: "Two tiles", value: formatGameTime(rules.movement.doubleTicks) },
      { label: "Deploy", value: formatGameTime(rules.movement.deployTicks) },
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
    facts: [{ label: "Cost per level", value: formatGameTime(rules.movement.postureTicks) }],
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
    facts: [{ label: "Cost per eighth", value: formatGameTime(rules.movement.scanTurnTicks) }],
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
    facts: [{ label: "Cadence", value: weaponCadences(rules, "aim") }],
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
      `Grenades and missiles have no hit roll, so for them the distance only limits who they fire at. They hold fire on anyone closer than ${rules.scanFire.explosiveMinDistance} tiles.`,
    ],
    facts: [
      {
        label: `Rifle hit chance, enemy ${SCAN_EXAMPLE_DISTANCE} tiles away in the open`,
        value: scanExamples(rules),
      },
      { label: "Repeat cadence", value: weaponCadences(rules, "scan") },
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
      { label: "Rate", value: `At most once per ${formatGameTime(rules.zap.cooldownTicks)}` },
      {
        label: "Damage",
        value: `${rules.zap.damageRoll.base}–${rules.zap.damageRoll.base + rules.zap.damageRoll.mask} HP, no cover`,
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
      { label: "Placing", value: formatGameTime(rules.timeBomb.placeTicks) },
      { label: "Fuse", value: `0–${BOMB_MAX_FUSE_SECONDS}s after placing` },
      { label: "Blast radius", value: `${rules.timeBomb.blast.radius} tiles` },
    ],
  },
  {
    id: "action:self-destruct",
    tab: "actions",
    title: "Self Destruct",
    summary: "Your last robot standing blows itself up, taking any robot in range with it.",
    details: [
      "Only offered when your Team has exactly one robot left alive, and only once that robot is deployed. Its own blast usually destroys it.",
      `${formatGameTime(rules.selfDestruct.impactTicks)} after the command starts, the robot explodes on its own tile with the Time Bomb's blast. It hits every robot within ${rules.timeBomb.blast.radius} tiles, the robot itself included.`,
    ],
    facts: [
      { label: "Command", value: formatGameTime(rules.selfDestruct.commandTicks) },
      { label: "Blast", value: `${formatGameTime(rules.selfDestruct.impactTicks)} after start` },
      { label: "Blast radius", value: `${rules.timeBomb.blast.radius} tiles, every Side` },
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

const FORMATION_HELP: readonly HelpTopic[] = [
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

export const helpTopics = (rules: Ruleset): readonly HelpTopic[] => [
  ...robotHelp(rules),
  ...TERRAIN_HELP,
  ...actionHelp(rules),
  ...viewHelp(rules),
  ...FORMATION_HELP,
];

export const helpTopic = (id: HelpTopicId, rules: Ruleset): HelpTopic => {
  const topic = helpTopics(rules).find((candidate) => candidate.id === id);
  if (topic === undefined) throw new Error(`Unknown help topic: ${id}`);
  return topic;
};
