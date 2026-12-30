/**
 * Who is who in a turn movie, under the names the planner uses: the viewer's
 * own robots by class ("Rifle 2"), everyone else by team and roster number
 * ("Azure Unit R2"). Built only from robots this viewer was shown.
 */

import type { MatchState, RobotClass, TeamState } from "../../engine/types";
import { participantRobotDisplayName, robotDisplayNames } from "../../planner/presentation";
import type { ParticipantResolutionEvent } from "../net/protocol";

export interface RobotIdentity {
  readonly id: string;
  /** Full name, as the planner writes it. */
  readonly name: string;
  /** Short form for the tag above the robot. */
  readonly tag: string;
  readonly teamId: string;
  readonly teamName: string;
  readonly teamColor: string;
  readonly robotClass: RobotClass;
  readonly armor: number;
  /** On the viewer's own team. False for everyone when there is no viewer. */
  readonly own: boolean;
}

export type MovieRoster = ReadonlyMap<string, RobotIdentity>;

/** What to call something the viewer was never shown. */
export const UNSEEN_ROBOT = "An unseen robot";

const MAX_TEAM_TAG = 9;

/** The first word of a team name, unless another team shares it. */
const teamTag = (team: TeamState, teams: readonly TeamState[]): string => {
  const first = (name: string) => name.trim().split(/\s+/)[0] ?? name;
  const word = first(team.name);
  const shared = teams.some(
    (other) => other.id !== team.id && first(other.name).toLowerCase() === word.toLowerCase(),
  );
  const tag = shared ? team.name : word;
  return tag.length > MAX_TEAM_TAG ? `${tag.slice(0, MAX_TEAM_TAG - 1)}…` : tag;
};

export const buildRoster = (
  initialState: MatchState,
  events: readonly ParticipantResolutionEvent[],
  viewerTeamId: string | null,
): MovieRoster => {
  const roster = new Map<string, RobotIdentity>();
  const teams = new Map(initialState.teams.map((team) => [team.id, team]));

  const add = (id: string, team: TeamState, robotClass: RobotClass, armor: number) => {
    if (roster.has(id)) return;
    roster.set(id, {
      id,
      name: participantRobotDisplayName(team.name, id, robotClass),
      tag: participantRobotDisplayName(teamTag(team, initialState.teams), id, robotClass),
      teamId: team.id,
      teamName: team.name,
      teamColor: team.color,
      robotClass,
      armor,
      own: false,
    });
  };

  for (const team of initialState.teams) {
    if (team.id !== viewerTeamId) {
      for (const robot of team.robots)
        add(robot.id, team, robot.definition.class, robot.definition.armor);
      continue;
    }
    // The planner numbers the viewer's robots over the whole squad, wrecks included.
    const names = robotDisplayNames(team.robots);
    for (const robot of team.robots) {
      const name = names.get(robot.id) ?? robot.definition.class;
      roster.set(robot.id, {
        id: robot.id,
        name,
        tag: name,
        teamId: team.id,
        teamName: team.name,
        teamColor: team.color,
        robotClass: robot.definition.class,
        armor: robot.definition.armor,
        own: true,
      });
    }
  }

  for (const event of events) {
    if (event.kind !== "enemy-spotted" || event.contact === undefined) continue;
    const team = teams.get(event.contact.teamId);
    if (team !== undefined)
      add(event.contact.id, team, event.contact.robotClass, event.contact.armor);
  }
  return roster;
};

export const nameOf = (roster: MovieRoster, id: string | undefined): string =>
  (id === undefined ? undefined : roster.get(id)?.name) ?? UNSEEN_ROBOT;

export const listNames = (names: readonly string[]): string =>
  names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

const capital = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

/**
 * A robot or several in a sentence: "your Rifle and Auto", "Azure Unit R1 and
 * R2". The player's own are "your", because class names alone read as weapons.
 */
export const sayRobots = (
  roster: MovieRoster,
  ids: readonly (string | undefined)[],
  options: { readonly start?: boolean } = {},
): string => {
  const groups = new Map<string, string[]>();
  for (const id of new Set(ids)) {
    const robot = id === undefined ? undefined : roster.get(id);
    if (robot === undefined) {
      groups.set("", ["an unseen robot"]);
      continue;
    }
    const prefix = robot.own ? "your" : robot.teamName;
    const name =
      !robot.own && robot.name.startsWith(`${robot.teamName} `)
        ? robot.name.slice(robot.teamName.length + 1)
        : robot.name;
    groups.set(prefix, [...(groups.get(prefix) ?? []), name]);
  }
  const said = [...groups].map(([prefix, names]) =>
    prefix === "" ? listNames(names) : `${prefix} ${listNames(names)}`,
  );
  const text = [...groups.values()].some((names) => names.length > 1)
    ? said.join(", ")
    : listNames(said);
  return options.start === true ? capital(text) : text;
};
