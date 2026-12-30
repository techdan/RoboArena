/**
 * The Field Guide's pages on the planner's tactical views. The marks come from
 * the same key the board uses, and every number from the rules on screen or
 * from the views' own arithmetic.
 */

import { TICKS_PER_SECOND } from "../../engine/constants";
import { calculateLiveFireScoreBreakdown } from "../../engine/firing";
import type { Ruleset } from "../../engine/ruleset";
import type { Arena, CoverClass } from "../../engine/types";
import { createIntelBoard } from "../../planner/intel/board";
import { tilesInTicks } from "../../planner/intel/enemyCards";
import {
  COVERAGE_KEY,
  DANGER_KEY,
  REMEMBERED_KEY,
  type FloorKeyEntry,
} from "../../planner/intel/floorLayers";
import { shotValue } from "../../planner/intel/shotValue";
import { COVER_WORDS } from "../../planner/intel/tileReport";
import type { HelpFact, HelpTopic } from "./content";

const keyFact = (label: string, marks: readonly FloorKeyEntry[]): HelpFact => ({
  label,
  value: marks.map((mark) => mark.label).join(" · "),
  marks,
});

/** Near enough to matter, far enough for cover to show. */
const COVER_EXAMPLE_TILES = 12;
const COVER_CLASSES: readonly CoverClass[] = [4, 3, 2, 1];

const coverExample = (rules: Ruleset): string =>
  COVER_CLASSES.map((coverClass) => {
    const { chancePercent } = calculateLiveFireScoreBreakdown(
      {
        accuracy: rules.robots.rifle.accuracy,
        distance: COVER_EXAMPLE_TILES,
        coverClass,
        targetInFrontArc: true,
      },
      rules,
    );
    return `${COVER_WORDS[coverClass]} ${chancePercent}%`;
  }).join(" · ");

const DUEL_TILES = 6;
const DUEL_MOST_SHOTS = 60;
/** One row of open ground, just long enough for the example. */
const DUEL_GROUND: Arena = {
  type: "rubble",
  sizeName: "Example",
  width: DUEL_TILES + 1,
  height: 1,
  tiles: [Array.from({ length: DUEL_TILES + 1 }, () => ({ terrain: "open" as const }))],
  homeAreas: [],
};

/** How many Rifle shots it takes, worked out the way the aim card does it. */
const duelExample = (rules: Ruleset): string => {
  const { accuracy, armor } = rules.robots.rifle;
  const value = shotValue({
    board: createIntelBoard(DUEL_GROUND, rules),
    shooter: { at: { x: 0, y: 0 }, heading: "E", accuracy },
    weapon: "rifle",
    target: { at: { x: DUEL_TILES, y: 0 }, posture: "upright", hp: armor },
    shots: DUEL_MOST_SHOTS,
  });
  if (value.status !== "eligible") throw new Error("The guide's example has no shot.");
  return [0.5, 0.9]
    .map((chance) => {
      const shots = value.outcomes.findIndex((outcome) => outcome.destroyChance >= chance) + 1;
      return `${chance * 100}% or more with ${shots} shots`;
    })
    .join(" · ");
};

const WALK_EXAMPLE_SECONDS = 10;

export const viewHelp = (rules: Ruleset): readonly HelpTopic[] => {
  const { grenade, missile } = rules.explosives;
  const shell = (weapon: "grenade-launcher" | "missile-launcher") =>
    `${rules.weapons[weapon].blast?.radius ?? 0} tiles`;
  return [
    {
      id: "view:danger",
      tab: "views",
      title: "Danger",
      summary:
        "Shades the ground known enemies can fire on. Closer marks mean a better chance to hit.",
      details: [
        "Each enemy in sight is judged from where it stands and the way it faces now. Its orders are secret, so it may move or turn.",
        "The three figures in the key pick the posture to judge: standing, ducking or crouching.",
        "Dots stand for enemies seen earlier: their chance if they are still there and turn to face the tile. The dashed line is as far as they could have walked by now.",
        "Grenades and missiles are not counted, and neither are enemies you have not seen. Bare ground is not proof that nobody can fire on it.",
      ],
      facts: [keyFact("In sight", DANGER_KEY), keyFact("Seen earlier", REMEMBERED_KEY)],
    },
    {
      id: "view:coverage",
      tab: "views",
      title: "Coverage",
      summary: "Shades the ground your squad is watching at the time marker.",
      details: [
        "A robot watches the half it faces, wherever it has a clear view. Move the time marker to follow this through your orders.",
        "Watching is not shooting. Robots fire at enemies they notice only during Scan & Fire, up to the distance you set.",
        "An enemy in cover can still go unnoticed on ground you watch.",
      ],
      facts: [keyFact("Watched by", Object.values(COVERAGE_KEY))],
    },
    {
      id: "view:sight",
      tab: "views",
      title: "Sight",
      summary: "Shades every tile a robot could see from the tile you point at.",
      details: [
        "On a touch screen, hold a finger on the tile.",
        "It shows the view on every side. A robot standing there watches only the half it faces.",
        "Walls block the view. A long row of low walls or bushes can block it too.",
      ],
      facts: [keyFact("Shading", [{ style: "sight", label: "Clear view" }])],
    },
    {
      id: "view:tile-details",
      tab: "views",
      title: "Tile Details",
      summary:
        "What you know about the tile you point at: its ground, its cover, the walk there and who could fire on it.",
      details: [
        "On a touch screen, hold a finger on the tile.",
        "Cover is given for a standing, a ducking and a crouching robot. It can be better against fire from some sides, and the card names them.",
        "The walk starts where the selected robot’s orders end, and the card says when it would arrive.",
        "The list gives each known enemy’s best chance to hit a robot there. “Only after turning” means it faces another way now. “If still there” means it was seen earlier.",
        "“May carry shells” means that enemy started with grenades or missiles. You cannot see how many are left.",
      ],
      facts: [
        {
          label: "Cover",
          value: `Rifle’s chance to hit from ${COVER_EXAMPLE_TILES} tiles: ${coverExample(rules)}`,
        },
      ],
    },
    {
      id: "view:destroy-chance",
      tab: "views",
      title: "Chance to Destroy",
      summary:
        "Aim at an enemy in sight, and the card gives the chance that your shots destroy it.",
      details: [
        "It is worked out from every roll the rules allow, for the enemy’s cover and the health it has now.",
        "The bars show how the chance grows with each shot. “Expect” is the average damage.",
        "It holds only if the enemy stays there and keeps its posture. Shots from your other robots are not counted.",
      ],
      facts: [
        {
          label: "Example",
          value: `Rifle against an undamaged Rifle robot, standing in the open ${DUEL_TILES} tiles away: ${duelExample(rules)}`,
        },
      ],
    },
    {
      id: "view:blast-warnings",
      tab: "views",
      title: "Blast Warnings",
      summary: "Tells you when one of your own explosives could hurt your own robots.",
      details: [
        "It follows your orders, so it looks at where each robot will be when the blast goes off, and gives the chance and the damage.",
        "Grenades and missiles can land off target. The discs show where one can come down, larger where that is likelier, and the line runs around everything the blast could reach.",
        "In Scan & Fire the robot picks its own target, so the warning names the enemy it would have to pick.",
        "Your opponents’ explosives are not in it: their orders are secret.",
      ],
      facts: [
        {
          label: "Blast radius",
          value: `Grenade ${shell("grenade-launcher")} · Missile ${shell("missile-launcher")} · Time Bomb and Self Destruct ${rules.timeBomb.blast.radius} tiles`,
        },
        {
          label: "Lands exactly",
          value: `Facing the target, a grenade up to ${grenade.exactDistance} tiles away and a missile up to ${missile.exactDistance}`,
        },
      ],
    },
    {
      id: "view:last-seen",
      tab: "views",
      title: "Last Seen",
      summary: "An X marks where an enemy was when your squad lost sight of it.",
      details: [
        "The enemy list says when that was, the health it had then and how far it could have walked since.",
        "The X goes when your squad sees that enemy again, sees it destroyed, or watches the tile and finds it empty.",
        "An enemy destroyed out of your sight keeps its X, because nobody on your team saw it happen.",
        "In the Beginner formation every enemy is always in sight, so there is no X.",
      ],
      facts: [
        {
          label: "Farthest walk",
          value: `${tilesInTicks(WALK_EXAMPLE_SECONDS * TICKS_PER_SECOND, rules.movement)} tiles in ${WALK_EXAMPLE_SECONDS} seconds, over open ground`,
        },
      ],
    },
  ];
};
