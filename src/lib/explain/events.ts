/**
 * The turn log: one readable line for each thing that happened, under the
 * names the planner uses and in the order the viewer saw it. The server's raw
 * events stay available as `technicalLine`.
 */

import { WEAPON_LABELS } from "../../planner/firingHelpers";
import type { Heading, Posture } from "../../engine/types";
import type { ParticipantResolutionEvent } from "../net/protocol";
import { explainMiss } from "./missReasons";
import { sayRobots } from "./roster";
import { SEEK_LEAD_TICKS } from "./recap";
import type { ContactEntry, TurnStory } from "./turnStory";

export type EventCategory = "combat" | "movement" | "contacts";

export interface LogLine {
  readonly key: string;
  readonly tick: number;
  /** Where clicking the line takes the movie. */
  readonly seekTick: number;
  readonly category: EventCategory;
  readonly text: string;
  /** Lines worth finding at a glance: a robot destroyed. */
  readonly major: boolean;
}

const HEADING_WORDS: Readonly<Record<Heading, string>> = {
  N: "north",
  NE: "north-east",
  E: "east",
  SE: "south-east",
  S: "south",
  SW: "south-west",
  W: "west",
  NW: "north-west",
};

const POSTURE_VERBS: Readonly<Record<Posture, string>> = {
  upright: "stood up",
  ducking: "ducked",
  crouching: "crouched",
};

/** A pause longer than this starts a new "moved" or "turned" line. */
const RUN_GAP_TICKS = 60;

/** "0:07" for a time in the turn. */
export const formatClock = (tick: number): string => {
  const seconds = Math.floor(tick / 60);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** "7.4 s" where a finer reading helps. */
export const formatSeconds = (tick: number): string => `${(tick / 60).toFixed(1)} s`;

/** Losing a robot and seeing it again within a second is not worth two lines. */
const briefLosses = (story: TurnStory): ReadonlySet<ContactEntry> => {
  const skipped = new Set<ContactEntry>();
  const lost = new Map<string, ContactEntry>();
  for (const contact of story.contacts) {
    const before = lost.get(contact.robotId);
    if (contact.kind === "lost") {
      lost.set(contact.robotId, contact);
    } else if (before !== undefined && contact.tick - before.tick <= RUN_GAP_TICKS) {
      skipped.add(before);
      skipped.add(contact);
      lost.delete(contact.robotId);
    }
  }
  return skipped;
};

export const buildLog = (story: TurnStory): readonly LogLine[] => {
  const { roster, timeline } = story;
  /** At the start of a sentence, and inside one. */
  const name = (id: string | undefined) => sayRobots(roster, [id], { start: true });
  const them = (id: string | undefined) => sayRobots(roster, [id]);
  const lines: LogLine[] = [];
  const add = (
    key: string,
    tick: number,
    category: EventCategory,
    text: string,
    options: { readonly lead?: number; readonly major?: boolean } = {},
  ) =>
    lines.push({
      key,
      tick,
      seekTick: Math.max(0, tick - (options.lead ?? SEEK_LEAD_TICKS)),
      category,
      text,
      major: options.major ?? false,
    });

  for (const shot of story.shots) {
    const shooter = name(shot.shooterId);
    const weapon = WEAPON_LABELS[shot.weapon].toLowerCase();
    if (shot.explosive) {
      if (shot.hits.length > 0) {
        const caught = shot.hits.map((hit) => `${them(hit.robotId)} for ${hit.amount}`).join(", ");
        add(shot.id, shot.landsAt, "combat", `${shooter}’s ${weapon} blast caught ${caught}.`);
      } else {
        const why = explainMiss(story, shot);
        add(
          shot.id,
          shot.landsAt,
          "combat",
          `${shooter}’s ${weapon} hurt nobody in sight.${why === null ? "" : ` ${why.text}`}`,
        );
      }
      continue;
    }
    const hit = shot.hits[0];
    if (hit !== undefined) {
      add(
        shot.id,
        shot.landsAt,
        "combat",
        `${shooter} hit ${them(hit.robotId)} for ${hit.amount}.`,
      );
      continue;
    }
    const at = shot.targetId === null ? "an empty-looking tile" : them(shot.targetId);
    const mine = roster.get(shot.shooterId)?.own === true;
    const why = mine ? explainMiss(story, shot) : null;
    const odds = why?.chancePercent === undefined ? "" : ` (${why.chancePercent}% shot)`;
    add(
      shot.id,
      shot.landsAt,
      "combat",
      shot.targetId === null
        ? `${shooter} fired at ${at}.${why === null ? "" : ` ${why.text}`}`
        : `${shooter} missed ${at}${odds}.${why === null ? "" : ` ${why.text}`}`,
    );
  }

  const shown = new Set(story.shots.flatMap((shot) => shot.hits));
  for (const [index, hit] of story.damage.entries()) {
    const covered = [...shown].find(
      (entry) =>
        entry.robotId === hit.robotId && entry.tick === hit.tick && entry.amount === hit.amount,
    );
    if (covered !== undefined && hit.sourceId !== undefined) {
      shown.delete(covered);
      continue;
    }
    const source = name(hit.sourceId);
    const how =
      hit.damageKind === "zap" ? "zapped" : hit.damageKind === "blast" ? "blasted" : "hit";
    add(
      `damage:${index}`,
      hit.tick,
      "combat",
      hit.sourceId === hit.robotId
        ? `${source} was caught in its own blast for ${hit.amount}.`
        : `${source} ${how} ${them(hit.robotId)} for ${hit.amount}.`,
    );
  }

  for (const kill of story.kills) {
    const victim = name(kill.robotId);
    add(
      `kill:${kill.robotId}`,
      kill.tick,
      "combat",
      kill.selfDestruct
        ? `${victim} blew itself up.`
        : kill.killerId === undefined || kill.killerId === kill.robotId
          ? `${victim} was destroyed.`
          : `${victim} was destroyed by ${them(kill.killerId)}.`,
      { major: true },
    );
  }

  const flickers = briefLosses(story);
  for (const contact of story.contacts) {
    if (flickers.has(contact)) continue;
    const who = name(contact.robotId);
    add(
      `${contact.kind}:${contact.robotId}:${contact.tick}`,
      contact.tick,
      "contacts",
      contact.kind === "spotted"
        ? `${who} came into view.`
        : `Lost sight of ${them(contact.robotId)}.`,
    );
  }

  // Walking, turning and changing stance take several steps each: one line apiece.
  const runs = new Map<string, { readonly index: number; steps: number; last: number }>();
  const step = (id: string, tick: number, what: string, text: (steps: number) => string) => {
    const key = `${what}:${id}`;
    const run = runs.get(key);
    if (run !== undefined && tick - run.last <= RUN_GAP_TICKS) {
      run.steps += 1;
      run.last = tick;
      const line = lines[run.index];
      if (line !== undefined) lines[run.index] = { ...line, text: text(run.steps) };
      return;
    }
    runs.set(key, { index: lines.length, steps: 1, last: tick });
    add(`${key}:${tick}`, tick, "movement", text(1));
  };
  for (const tick of timeline.ticks) {
    for (const event of timeline.eventsByTick.get(tick) ?? []) {
      const key = `${event.tick}:${event.seq}`;
      switch (event.kind) {
        case "deployed":
          add(key, tick, "movement", `${name(event.robotId)} deployed.`, { lead: 0 });
          break;
        case "move-step":
          step(
            event.robotId,
            tick,
            "move",
            (steps) => `${name(event.robotId)} moved ${steps} ${steps === 1 ? "tile" : "tiles"}.`,
          );
          break;
        case "posture-changed":
          step(
            event.robotId,
            tick,
            "posture",
            () => `${name(event.robotId)} ${POSTURE_VERBS[event.posture]}.`,
          );
          break;
        case "scan-rotated":
          step(
            event.robotId,
            tick,
            "turn",
            () => `${name(event.robotId)} turned to face ${HEADING_WORDS[event.heading]}.`,
          );
          break;
        case "zapped":
          add(key, tick, "combat", `${name(event.shooterId)} used Zap.`);
          break;
        case "bomb-placed":
          add(key, tick, "combat", `${name(event.robotId)} armed a time bomb.`);
          break;
        case "bomb-exploded":
          // The server names every bomb's owner; only the viewer's own is theirs to know.
          add(
            key,
            tick,
            "combat",
            roster.get(event.ownerId)?.own === true
              ? `${name(event.ownerId)}’s time bomb went off.`
              : "A time bomb went off.",
          );
          break;
        default:
          break;
      }
    }
  }

  return lines
    .map((line, order) => ({ line, order }))
    .sort((left, right) => left.line.tick - right.line.tick || left.order - right.order)
    .map(({ line }) => line);
};

/** One server event as it was sent: tick, kind and every field, for bug reports. */
export const technicalLine = (event: ParticipantResolutionEvent): string => {
  const { tick, seq, kind, ...detail } = event;
  const fields = Object.entries(detail)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${typeof value === "object" ? JSON.stringify(value) : value}`)
    .join(" ");
  return `${tick}.${seq} ${kind}${fields === "" ? "" : ` ${fields}`}`;
};
