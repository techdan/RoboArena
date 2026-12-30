/**
 * The after-movie recap: what the turn cost and won, the two to four moments
 * that decided it, and why the player's own shots missed. Short on purpose; the
 * log holds the rest.
 */

import { explainMiss, type MissExplanation } from "./missReasons";
import { listNames, nameOf, sayRobots } from "./roster";
import type { DamageEntry, KillEntry, Shot, TurnStory } from "./turnStory";

export type MomentTone = "good" | "bad" | "neutral";

export interface Moment {
  readonly key: string;
  /** Where the link jumps to: a breath before the thing itself. */
  readonly seekTick: number;
  readonly tick: number;
  readonly title: string;
  readonly detail: string;
  readonly tone: MomentTone;
}

export interface RobotLine {
  readonly robotId: string;
  readonly name: string;
  readonly teamColor: string;
  readonly dealt: number;
  readonly taken: number;
  readonly shots: number;
  readonly shotsOnTarget: number;
  readonly hpLeft: number;
  readonly armor: number;
  readonly lostThisTurn: boolean;
}

export interface MissGroup {
  readonly key: string;
  readonly robotName: string;
  /** Who the shots were meant for, when the player could see them. */
  readonly targetName: string | null;
  readonly weapon: Shot["weapon"];
  readonly missed: number;
  readonly fired: number;
  readonly seekTick: number;
  readonly tick: number;
  readonly explanation: MissExplanation;
}

export interface TurnRecap {
  readonly turnNumber: number;
  /** False when nothing the player could see happened beyond moving about. */
  readonly anyFighting: boolean;
  readonly headline: string;
  readonly dealt: number;
  readonly taken: number;
  readonly destroyed: readonly string[];
  readonly lost: readonly string[];
  readonly robots: readonly RobotLine[];
  /** Robots met for the first time this turn, by whether they were still seen at its end. */
  readonly newContacts: {
    readonly count: number;
    readonly inSight: string;
    readonly outOfSight: string;
    readonly destroyed: string;
  };
  readonly moments: readonly Moment[];
  readonly misses: readonly MissGroup[];
}

/** Links land this long before a moment, so its cause is on screen too. */
export const SEEK_LEAD_TICKS = 45;
/** Hits on one robot this close together are one beating. */
const BURST_TICKS = 150;
/** One robot's fire that reaches several robots within this is one scene. */
const SAME_BLAST_TICKS = 60;
const MAX_MOMENTS = 4;
const MIN_WEIGHT = 12;

const seekTo = (tick: number): number => Math.max(0, tick - SEEK_LEAD_TICKS);

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

interface Candidate extends Moment {
  readonly weight: number;
  readonly robotIds: readonly string[];
  /** The robots that went down in this very moment, not later in the turn. */
  readonly destroyedIds: readonly string[];
}

/** Whether the viewer had no robot left when the turn began, and only follows the others. */
const follows = (story: TurnStory): boolean =>
  story.viewerTeamId !== null &&
  !story.initialState.teams.some(
    (team) => team.id === story.viewerTeamId && team.robots.some((robot) => robot.hp > 0),
  );

/** Everyone who hurt a robot during one beating, biggest share first. */
const attackersOf = (hits: readonly DamageEntry[]): readonly (string | undefined)[] => {
  const bySource = new Map<string | undefined, number>();
  for (const hit of hits)
    bySource.set(hit.sourceId, (bySource.get(hit.sourceId) ?? 0) + hit.amount);
  return [...bySource].sort((left, right) => right[1] - left[1]).map(([id]) => id);
};

const sayAttackers = (story: TurnStory, ids: readonly (string | undefined)[]): string => {
  const unique = [...new Set(ids)];
  return unique.length <= 2
    ? sayRobots(story.roster, unique, { start: true })
    : `${sayRobots(story.roster, unique.slice(0, 1), { start: true })} and ${plural(unique.length - 1, "other")}`;
};

/** One robot taking fire, up to the pause after it. */
interface Beating {
  readonly robotId: string;
  readonly from: number;
  readonly to: number;
  readonly hits: number;
  readonly total: number;
  readonly hpAfter: number;
  readonly armor: number;
  /** The robot itself is among these only when nobody else hit it. */
  readonly attackers: readonly (string | undefined)[];
  /** Damage from its own blast, when others hit it too. */
  readonly ownBlast: number;
  /** Done entirely by its own team. */
  readonly friendly: boolean;
  readonly kill: KillEntry | undefined;
}

/** One robot's damage, split wherever the fire on it paused. */
const beatings = (damage: readonly DamageEntry[]): readonly (readonly DamageEntry[])[] => {
  const groups: DamageEntry[][] = [];
  const open = new Map<string, DamageEntry[]>();
  for (const hit of damage) {
    const current = open.get(hit.robotId);
    const last = current?.at(-1);
    if (current !== undefined && last !== undefined && hit.tick - last.tick <= BURST_TICKS) {
      current.push(hit);
      continue;
    }
    const group = [hit];
    groups.push(group);
    open.set(hit.robotId, group);
  }
  return groups;
};

const buildMoments = (story: TurnStory): readonly Moment[] => {
  const { roster, viewerTeamId } = story;
  const own = (id: string | undefined): boolean => id !== undefined && roster.get(id)?.own === true;
  const teamOf = (id: string | undefined) =>
    id === undefined ? undefined : roster.get(id)?.teamId;
  const following = follows(story);
  const mine = (...ids: (string | undefined)[]): boolean => viewerTeamId === null || ids.some(own);
  /** Fights between two other teams matter less to a player who has robots of their own. */
  const interest = (...ids: (string | undefined)[]): number =>
    following || mine(...ids) ? 1 : 0.35;
  const candidates: Candidate[] = [];
  const kills = new Map<string, KillEntry>(story.kills.map((kill) => [kill.robotId, kill]));

  const taken = beatings(story.damage).flatMap((hits): Beating[] => {
    const first = hits[0];
    const last = hits.at(-1);
    if (first === undefined || last === undefined) return [];
    const victim = roster.get(first.robotId);
    const others = hits.filter((hit) => hit.sourceId !== first.robotId);
    return [
      {
        robotId: first.robotId,
        from: first.tick,
        to: last.tick,
        hits: hits.length,
        total: sum(hits.map((hit) => hit.amount)),
        hpAfter: last.hpAfter,
        armor: Math.max(1, victim?.armor ?? 100),
        attackers: attackersOf(others.length > 0 ? others : hits),
        ownBlast:
          others.length > 0
            ? sum(hits.filter((hit) => !others.includes(hit)).map((hit) => hit.amount))
            : 0,
        friendly: hits.every((hit) => teamOf(hit.sourceId) === victim?.teamId),
        kill: last.hpAfter === 0 ? kills.get(first.robotId) : undefined,
      },
    ];
  });

  // One robot's burst or blast that caught several robots is one moment.
  const scenes: Beating[][] = [];
  for (const beating of taken) {
    const scene = scenes.find(
      ([lead]) =>
        lead !== undefined &&
        beating.attackers.length === 1 &&
        beating.attackers[0] !== undefined &&
        lead.attackers.length === 1 &&
        lead.attackers[0] === beating.attackers[0] &&
        beating.from - lead.from <= SAME_BLAST_TICKS &&
        own(lead.robotId) === own(beating.robotId),
    );
    if (scene === undefined) scenes.push([beating]);
    else scene.push(beating);
  }

  for (const scene of scenes) {
    const parts = [...scene].sort(
      (left, right) =>
        Number(right.kill !== undefined) - Number(left.kill !== undefined) ||
        right.total - left.total,
    );
    const lead = parts[0];
    if (lead === undefined) continue;
    const from = Math.min(...parts.map((part) => part.from));
    const killed = parts.filter((part) => part.kill !== undefined);
    const by = sayAttackers(
      story,
      parts.flatMap((part) => part.attackers),
    );
    const hitItself = (part: Beating) => part.attackers[0] === part.robotId;
    const names = (some: readonly Beating[]) => {
      const others = some.filter((part) => !hitItself(part)).map((part) => part.robotId);
      const said = others.length === 0 ? [] : [sayRobots(roster, others)];
      return listNames(some.some(hitItself) ? ["itself", ...said] : said);
    };
    const itself = hitItself(lead);
    const friendly = parts.every((part) => part.friendly);
    const blewUp = lead.kill?.selfDestruct === true && parts.length === 1;
    const involved = parts.flatMap((part) => [part.robotId, ...part.attackers]);
    const seconds = Math.max(1, Math.round((lead.to - lead.from) / 60));
    const ownBlast =
      lead.ownBlast === 0
        ? ""
        : `, ${lead.ownBlast} of it from ${sayRobots(roster, [lead.robotId])}'s own blast`;
    const alone =
      lead.hits === 1
        ? `One hit for ${lead.total}.`
        : `${plural(lead.hits, "hit")} for ${lead.total} in ${seconds} s${ownBlast}.`;
    const nearlyLost = lead.hpAfter / lead.armor <= 0.25;
    const left =
      lead.kill !== undefined
        ? ""
        : nearlyLost
          ? ` Only ${lead.hpAfter} of ${lead.armor} health left.`
          : ` Left with ${lead.hpAfter} of ${lead.armor} health.`;
    candidates.push({
      key: `hits:${lead.robotId}:${from}`,
      tick: from,
      seekTick: seekTo(from),
      title: blewUp
        ? `${sayRobots(roster, [lead.robotId], { start: true })} blew itself up`
        : friendly && parts.length === 1 && itself
          ? `${by} ${killed.length > 0 ? "destroyed" : "hurt"} itself`
          : friendly && killed.length === 0
            ? `${by} caught ${lead.attackers.length > 1 ? "their" : "its"} own side`
            : killed.length > 0
              ? `${by} destroyed ${names(killed)}`
              : `${by} hit ${names(parts)}`,
      detail: blewUp
        ? "It chose to go out with a blast."
        : parts.length === 1
          ? `${alone}${left}`
          : `${listNames(parts.map((part) => `${nameOf(roster, part.robotId)} lost ${part.total}`))}.`,
      tone: own(lead.robotId) ? "bad" : mine(...involved) ? "good" : "neutral",
      weight:
        interest(...involved) *
        sum(
          parts.map(
            (part) =>
              (part.kill === undefined ? 0 : 100) +
              60 * Math.min(1, part.total / part.armor) +
              (part.kill === undefined && part.hpAfter / part.armor <= 0.25 ? 20 : 0) +
              (part.friendly ? 25 : 0),
          ),
        ),
      robotIds: parts.map((part) => part.robotId),
      destroyedIds: killed.map((part) => part.robotId),
    });
  }

  // Robots that went down without damage the player was shown.
  for (const kill of story.kills) {
    if (taken.some((beating) => beating.kill?.robotId === kill.robotId)) continue;
    candidates.push({
      key: `kill:${kill.robotId}`,
      tick: kill.tick,
      seekTick: seekTo(kill.tick),
      title: kill.selfDestruct
        ? `${sayRobots(roster, [kill.robotId], { start: true })} blew itself up`
        : `${sayRobots(roster, [kill.robotId], { start: true })} was destroyed`,
      detail: "",
      tone: own(kill.robotId) ? "bad" : "neutral",
      weight: 100 * interest(kill.robotId, kill.killerId),
      robotIds: [kill.robotId],
      destroyedIds: [kill.robotId],
    });
  }

  // New contacts, one moment for each team found.
  const met = new Set(Object.keys(story.timeline.snapshots[0]?.robots ?? {}));
  const found = new Map<string, { readonly tick: number; readonly ids: string[] }>();
  for (const contact of story.contacts) {
    if (viewerTeamId === null || following) break;
    if (contact.kind !== "spotted" || met.has(contact.robotId)) continue;
    met.add(contact.robotId);
    const team = teamOf(contact.robotId) ?? "";
    const group = found.get(team);
    if (group === undefined) found.set(team, { tick: contact.tick, ids: [contact.robotId] });
    else group.ids.push(contact.robotId);
  }
  for (const { tick, ids } of found.values())
    candidates.push({
      key: `spotted:${ids[0] ?? ""}`,
      tick,
      seekTick: seekTo(tick),
      title: `You found ${sayRobots(roster, ids)}`,
      detail: ids.length === 1 ? "A new contact." : `${ids.length} new contacts.`,
      tone: "neutral",
      weight: MIN_WEIGHT + ids.length,
      robotIds: ids,
      destroyedIds: [],
    });

  const chosen: Candidate[] = [];
  // Losing one of your own always makes the list, whatever others did meanwhile.
  const ownLoss = (candidate: Candidate): number => Number(candidate.destroyedIds.some(own));
  for (const candidate of [...candidates].sort(
    (left, right) =>
      ownLoss(right) - ownLoss(left) || right.weight - left.weight || left.tick - right.tick,
  )) {
    if (chosen.length >= MAX_MOMENTS || candidate.weight < MIN_WEIGHT) break;
    // One robot's bad second is one moment, however many ways it can be told.
    const repeats = chosen.some(
      (other) =>
        Math.abs(other.tick - candidate.tick) < BURST_TICKS &&
        other.robotIds.some((id) => candidate.robotIds.includes(id)),
    );
    if (!repeats) chosen.push(candidate);
  }
  return chosen
    .sort((left, right) => left.tick - right.tick)
    .map(({ key, seekTick, tick, title, detail, tone }) => ({
      key,
      seekTick,
      tick,
      title,
      detail,
      tone,
    }));
};

const buildMisses = (story: TurnStory): readonly MissGroup[] => {
  const groups = new Map<
    string,
    { first: Shot; missed: number; explanation: MissExplanation; targetId: string | null }
  >();
  const fired = new Map<string, number>();
  for (const shot of story.shots) {
    if (story.roster.get(shot.shooterId)?.own !== true) continue;
    const explanation = explainMiss(story, shot);
    // Shots at one robot belong together, and so do shots that failed the same way.
    const aim = `${shot.shooterId}|${shot.weapon}|${shot.targetId ?? explanation?.text ?? "hit"}`;
    fired.set(aim, (fired.get(aim) ?? 0) + 1);
    if (explanation === null) continue;
    const existing = groups.get(aim);
    if (existing === undefined) {
      groups.set(aim, { first: shot, missed: 1, explanation, targetId: shot.targetId });
      continue;
    }
    existing.missed += 1;
    // Several shots at one robot share a line; the hardest one explains it best.
    if ((explanation.chancePercent ?? Infinity) < (existing.explanation.chancePercent ?? Infinity))
      existing.explanation = explanation;
  }
  return [...groups]
    .map(([aim, group]) => ({
      key: aim,
      robotName: nameOf(story.roster, group.first.shooterId),
      targetName: group.targetId === null ? null : nameOf(story.roster, group.targetId),
      weapon: group.first.weapon,
      missed: group.missed,
      fired: fired.get(aim) ?? group.missed,
      seekTick: seekTo(group.first.firedAt),
      tick: group.first.firedAt,
      explanation: group.explanation,
    }))
    .sort((left, right) => right.missed - left.missed || left.tick - right.tick);
};

/** For a movie nobody in it is watching, such as the demo. */
const neutralHeadline = (downed: number, anyFighting: boolean): string => {
  if (downed > 0) return `${plural(downed, "robot")} ${downed === 1 ? "was" : "were"} destroyed.`;
  return anyFighting
    ? "Shots were fired, but every robot is still up."
    : "A quiet turn: nobody fired a shot.";
};

/**
 * For a player whose team is out: more may have happened than they were shown.
 * A time bomb can outlive its owner's last robot, so they may still destroy some.
 */
const followingHeadline = (destroyed: number, downed: number, anyFighting: boolean): string => {
  if (destroyed > 0) return `You destroyed ${plural(destroyed, "robot")}.`;
  if (downed > 0)
    return `${plural(downed, "robot")} ${downed === 1 ? "was" : "were"} destroyed in view.`;
  return anyFighting
    ? "There was fighting, but no robot was destroyed in view."
    : "No fighting in view this turn.";
};

const headlineFor = (input: {
  readonly destroyed: readonly string[];
  readonly lost: readonly string[];
  readonly dealt: number;
  readonly taken: number;
  readonly newContacts: number;
  readonly anyFighting: boolean;
}): string => {
  const { destroyed, lost, dealt, taken, newContacts } = input;
  const wins = destroyed.length > 0 ? `You destroyed ${plural(destroyed.length, "robot")}` : null;
  if (wins !== null)
    return lost.length > 0 ? `${wins} and lost ${lost.length}.` : `${wins} and lost none.`;
  if (lost.length > 0) return `You lost ${plural(lost.length, "robot")}: ${listNames(lost)}.`;
  if (dealt > 0 && taken > 0) return "Both sides took damage. You lost nobody.";
  if (dealt > 0) return "You landed hits and took none.";
  if (taken > 0) return "You were hit and landed nothing in return.";
  if (input.anyFighting)
    return newContacts > 0
      ? `Shots were fired, but none of your robots was hit. You found ${plural(newContacts, "new contact")}.`
      : "Shots were fired, but none of your robots was hit.";
  if (newContacts > 0) return `No fighting yet. You found ${plural(newContacts, "new contact")}.`;
  return "A quiet turn: no fighting that your robots could see.";
};

/** "Burst missed Moss Unit R3 with 4 of 5 shots (44% chance)". */
export const missTitle = (group: MissGroup): string => {
  const chance =
    group.explanation.chancePercent === undefined
      ? ""
      : ` (${group.explanation.chancePercent}% chance)`;
  if (group.targetName === null)
    return `${group.robotName}: ${plural(group.missed, "shot")} hit nobody`;
  const times =
    group.fired === 1
      ? ""
      : group.missed === group.fired
        ? ` with all ${group.fired} shots`
        : ` with ${group.missed} of ${group.fired} shots`;
  return `${group.robotName} missed ${group.targetName}${times}${chance}`;
};

export const buildRecap = (story: TurnStory): TurnRecap => {
  const { roster, timeline, viewerTeamId } = story;
  const following = follows(story);
  const team = story.initialState.teams.find((candidate) => candidate.id === viewerTeamId);
  const own = (id: string | undefined): boolean => id !== undefined && roster.get(id)?.own === true;
  const final = timeline.snapshots.at(-1)?.robots ?? {};
  const hurtingEnemies = (hit: DamageEntry): boolean => own(hit.sourceId) && !own(hit.robotId);

  const robots = (team?.robots ?? [])
    .filter((robot) => robot.hp > 0)
    .map((robot): RobotLine => {
      const shots = story.shots.filter((shot) => shot.shooterId === robot.id);
      const end = final[robot.id];
      return {
        robotId: robot.id,
        name: nameOf(roster, robot.id),
        teamColor: team?.color ?? "red",
        dealt: sum(
          story.damage
            .filter((hit) => hit.sourceId === robot.id && !own(hit.robotId))
            .map((hit) => hit.amount),
        ),
        taken: sum(story.damage.filter((hit) => hit.robotId === robot.id).map((hit) => hit.amount)),
        shots: shots.length,
        shotsOnTarget: shots.filter((shot) => shot.hits.some((hit) => !own(hit.robotId))).length,
        hpLeft: end?.hp ?? robot.hp,
        armor: robot.definition.armor,
        lostThisTurn: end?.destroyed === true,
      };
    });

  const seenAtStart = new Set(Object.keys(timeline.snapshots[0]?.robots ?? {}));
  const contactIds = [
    ...new Set(
      story.contacts
        .filter(
          (contact) =>
            viewerTeamId !== null &&
            !following &&
            contact.kind === "spotted" &&
            !seenAtStart.has(contact.robotId),
        )
        .map((contact) => contact.robotId),
    ),
  ];
  const dealt = sum(story.damage.filter(hurtingEnemies).map((hit) => hit.amount));
  const taken = sum(story.damage.filter((hit) => own(hit.robotId)).map((hit) => hit.amount));
  const destroyed = story.kills
    .filter((kill) => !own(kill.robotId) && own(kill.killerId))
    .map((kill) => nameOf(roster, kill.robotId));
  const lost = story.kills
    .filter((kill) => own(kill.robotId))
    .map((kill) => nameOf(roster, kill.robotId));

  const anyFighting = story.shots.length > 0 || story.damage.length > 0 || story.kills.length > 0;

  return {
    turnNumber: story.turnNumber,
    anyFighting,
    headline:
      viewerTeamId === null
        ? neutralHeadline(story.kills.length, anyFighting)
        : following
          ? followingHeadline(destroyed.length, story.kills.length, anyFighting)
          : headlineFor({
              destroyed,
              lost,
              dealt,
              taken,
              newContacts: contactIds.length,
              anyFighting,
            }),
    dealt,
    taken,
    destroyed,
    lost,
    robots,
    newContacts: {
      count: contactIds.length,
      inSight: sayRobots(
        roster,
        contactIds.filter((id) => final[id]?.destroyed === false),
      ),
      outOfSight: sayRobots(
        roster,
        contactIds.filter((id) => final[id] === undefined),
      ),
      destroyed: sayRobots(
        roster,
        contactIds.filter((id) => final[id]?.destroyed === true),
      ),
    },
    moments: buildMoments(story),
    misses: buildMisses(story),
  };
};
