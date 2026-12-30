"use client";

import { useEffect, useMemo, useRef } from "react";
import type { MovieRoster, RobotIdentity } from "../../lib/explain/roster";
import type { MovieSnapshot } from "../../renderer/animations";
import type { MovieFeed } from "../../renderer/movieFeed";
import type { MovieStage } from "../../renderer/movieStage";
import { CalloutPool, type Callout } from "./callouts";
import {
  placeTags,
  placeWords,
  type Box,
  type Post,
  type TagPlace,
  type TagRequest,
  type TagSize,
} from "./tagLayout";

interface MovieOverlayProps {
  /** Null until the picture is ready. */
  readonly stage: MovieStage | null;
  readonly feed: MovieFeed;
  readonly roster: MovieRoster;
  readonly snapshot: MovieSnapshot | undefined;
  /** Changes whenever buttons over the picture (`data-movie-furniture`) come or go. */
  readonly furniture: string;
}

/** What a tag shows: name, a shorter name, or only its health. */
type TagForm = "full" | "short" | "bar";

/** Below this many pixels a tile, enemy tags shorten to their number. */
const SHORT_TAG_TILE_PX = 34;
/** An own robot hit off screen keeps a tag at the picture's edge this long. */
const AWAY_SECONDS = 2.5;
/** A destroyed robot's tag has faded by then (see `movie-tag-gone`). */
const GONE_MS = 2500;
const RISE_SECONDS = 0.25;
/** Tags follow their robots every frame, but look for better places only this often. */
const LAYOUT_MS = 50;
/** How quickly a tag glides to a new place over its robot. */
const GLIDE_SECONDS = 0.045;
/** The width of a letter in a call-out, as a share of its size. */
const CALLOUT_LETTER = 0.56;
/** Room beside a call-out, so that two in a row do not read as one word. */
const CALLOUT_SPACE = 8;

const healthBand = (share: number): "good" | "worn" | "low" =>
  share > 0.6 ? "good" : share > 0.3 ? "worn" : "low";

/** "R2" for "Azure R2"; the viewer's own names are short already. */
const shortTag = (robot: RobotIdentity): string =>
  robot.own ? robot.tag : (robot.tag.split(" ").at(-1) ?? robot.tag);

/** What a tag may show, wordiest first. From afar an enemy's name starts short. */
const formsOf = (robot: RobotIdentity, afar: boolean): readonly TagForm[] =>
  robot.own ? ["full", "bar"] : afar ? ["short", "bar"] : ["full", "short", "bar"];

/** Letter height for a hit, smaller where the arena is, so that it does not cover it. */
const calloutSize = (callout: Callout, tilePx: number): number => {
  const near =
    callout.kind === "damage"
      ? 16 + 16 * Math.sqrt(callout.weight)
      : callout.kind === "down"
        ? 17
        : callout.kind === "spotted"
          ? 15
          : 13;
  return Math.max(12, Math.round(near * Math.max(0.6, Math.min(1, tilePx / 36))));
};

/**
 * Names, health and hit results over the movie. React draws the tags once and
 * keeps their health current; every frame only moves them, so a full arena
 * costs a handful of style writes.
 */
export function MovieOverlay({ stage, feed, roster, snapshot, furniture }: MovieOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const tagRefs = useRef(new Map<string, HTMLDivElement>());
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const robots = useMemo(() => [...roster.values()], [roster]);
  const measureRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const root = rootRef.current;
    if (stage === null || root === null) return;
    const calls = new CalloutPool((id) => roster.get(id)?.own === true);
    const nodes = new Map<number, HTMLElement>();
    /** Where at its robot's tag each call-out stands. */
    const stands = new Map<number, number>();
    /** Seconds of play since each robot was last hit. */
    const sinceHit = new Map<string, number>();
    /** When each destroyed robot went down, so that its faded tag makes room. */
    const downSince = new Map<string, number>();
    const sizes = new Map<string, Readonly<Record<TagForm | "away", TagSize>>>();
    let places: readonly TagPlace[] = [];
    let laidOutAt = -Infinity;
    let laidOutFor = "";
    /** Where each tag is drawn: its lower edge's middle, from its robot's head. */
    const drawn = new Map<string, { x: number; y: number }>();
    const targets = new Map<string, { readonly x: number; readonly y: number }>();
    let bounds = { width: root.clientWidth, height: root.clientHeight };
    let taken: readonly Box[] = [];

    const measure = () => {
      laidOutAt = -Infinity;
      bounds = { width: root.clientWidth, height: root.clientHeight };
      for (const [id, tag] of tagRefs.current) {
        const { form, away } = tag.dataset;
        const sizeAs = (as: TagForm, outside = false): TagSize => {
          tag.dataset.form = as;
          toggle(tag, "away", outside);
          return { width: tag.offsetWidth, height: tag.offsetHeight };
        };
        sizes.set(id, {
          full: sizeAs("full"),
          short: sizeAs("short"),
          bar: sizeAs("bar"),
          away: sizeAs("full", true),
        });
        tag.dataset.form = form ?? "full";
        toggle(tag, "away", away !== undefined);
      }
      const origin = root.getBoundingClientRect();
      taken = [
        ...(root.parentElement?.querySelectorAll<HTMLElement>("[data-movie-furniture]") ?? []),
      ].map((element) => {
        const box = element.getBoundingClientRect();
        return {
          left: box.left - origin.left,
          top: box.top - origin.top,
          width: box.width,
          height: box.height,
        };
      });
    };
    measure();
    measureRef.current = measure;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    void document.fonts.ready.then(measure);

    const unsubscribe = feed.subscribe((message) => {
      if (message.type === "cue") {
        calls.add(message.cue);
        if (message.cue.kind === "damage") sinceHit.set(message.cue.robotId, 0);
      } else if (message.change === "seek") {
        calls.clear();
        sinceHit.clear();
      }
    });

    let last = performance.now();
    const frame = () => {
      const now = performance.now();
      const seconds = Math.min(0.1, (now - last) / 1000);
      last = now;
      const { status, reducedMotion } = feed.state;
      if (status === "playing" || status === "ended") {
        calls.advance(seconds);
        for (const [id, age] of sinceHit) sinceHit.set(id, age + seconds);
      }

      // 1. Names and health.
      const requests: TagRequest[] = [];
      const forms = new Map<string, readonly TagForm[]>();
      for (const robot of robots) {
        const now3 = snapshotRef.current?.robots[robot.id];
        const anchor = now3 === undefined ? null : stage.anchorOf(robot.id);
        const size = sizes.get(robot.id);
        if (now3?.destroyed !== true) downSince.delete(robot.id);
        else if (!downSince.has(robot.id)) downSince.set(robot.id, now);
        if (anchor === null || size === undefined || now3 === undefined) continue;
        // A wreck keeps its place, so that no other tag seems to name it.
        if (now - (downSince.get(robot.id) ?? now) > GONE_MS) {
          requests.push({ id: robot.id, x: anchor.x, y: anchor.y, sizes: [], priority: 0 });
          continue;
        }
        const away = !anchor.inside;
        if (away && !(robot.own && (sinceHit.get(robot.id) ?? Infinity) < AWAY_SECONDS)) continue;
        const shows = away ? (["full"] as const) : formsOf(robot, anchor.tile < SHORT_TAG_TILE_PX);
        forms.set(robot.id, shows);
        requests.push({
          id: robot.id,
          x: anchor.x,
          y: anchor.y,
          sizes: away ? [size.away] : shows.map((form) => size[form]),
          // The player's own robots keep their names first.
          priority: (robot.own ? 2 : 1) - (now3.destroyed ? 4 : 0),
          away,
        });
      }
      const waiting = requests
        .map(({ id, away, sizes: { length } }) => `${id} ${length} ${away === true}`)
        .join();
      if (now - laidOutAt >= LAYOUT_MS || waiting !== laidOutFor) {
        places = placeTags(
          requests,
          bounds,
          new Map(places.map((place) => [place.id, place])),
          taken,
        );
        laidOutAt = now;
        laidOutFor = waiting;
        for (const { id, x, y } of requests) {
          const place = places.find((candidate) => candidate.id === id);
          if (place === undefined) targets.delete(id);
          else
            targets.set(id, {
              x: place.left + place.width / 2 - x,
              y: place.top + place.height - y,
            });
        }
      }
      const glide = reducedMotion ? 1 : 1 - Math.exp(-seconds / GLIDE_SECONDS);
      const placed = new Map<string, TagPlace & { readonly form: TagForm }>();
      for (const place of places) {
        const robot = requests.find(({ id }) => id === place.id);
        const target = targets.get(place.id);
        if (robot === undefined || target === undefined) continue;
        const at = drawn.get(place.id) ?? { ...target };
        at.x += (target.x - at.x) * glide;
        at.y += (target.y - at.y) * glide;
        drawn.set(place.id, at);
        placed.set(place.id, {
          ...place,
          left: robot.x + at.x - place.width / 2,
          top: robot.y + at.y - place.height,
          form: forms.get(place.id)?.[place.level] ?? "full",
        });
      }
      for (const id of drawn.keys()) if (!placed.has(id)) drawn.delete(id);
      const awayIds = new Set(requests.flatMap(({ id, away }) => (away === true ? [id] : [])));
      for (const [id, tag] of tagRefs.current) {
        const place = placed.get(id);
        if (place === undefined) {
          if (tag.style.visibility !== "hidden") tag.style.visibility = "hidden";
          continue;
        }
        tag.style.visibility = "visible";
        tag.style.transform = `translate3d(${Math.round(place.left)}px, ${Math.round(place.top)}px, 0)`;
        if (tag.dataset.form !== place.form) tag.dataset.form = place.form;
        toggle(tag, "away", awayIds.has(id));
      }

      // 2. What landed, rising from above the tag it belongs to.
      const used: Box[] = [...taken, ...placed.values()];
      const posts = new Map<string, Post>(
        [...placed.values()].map(({ id, left, top, width, height }) => [
          id,
          { x: left + width / 2, top, bottom: top + height },
        ]),
      );
      for (const callout of calls.showing) {
        let node = nodes.get(callout.id);
        if (node === undefined) {
          node = document.createElement("span");
          node.className = "movie-callout";
          node.dataset.kind = callout.kind;
          if (callout.own) node.dataset.own = "true";
          if (callout.robotId !== null) node.dataset.robot = callout.robotId;
          root.appendChild(node);
          nodes.set(callout.id, node);
        }
        if (node.textContent !== callout.text) node.textContent = callout.text;
        const place = callout.robotId === null ? undefined : placed.get(callout.robotId);
        const robotAnchor = callout.robotId === null ? null : stage.anchorOf(callout.robotId);
        const anchor = robotAnchor ?? stage.pointOf(callout.at);
        const size = calloutSize(callout, anchor.tile);
        const own = (callout.robotId === null ? undefined : posts.get(callout.robotId)) ?? {
          x: anchor.x,
          top: anchor.y,
          bottom: anchor.y,
        };
        const progress = callout.age / callout.life;
        // It rises into its free place and stays there: drifting on would carry it
        // into the name above.
        const below = reducedMotion ? 0 : 12 * Math.max(0, 1 - callout.age / RISE_SECONDS) ** 2;
        const pop = reducedMotion ? 1 : 1 + 0.35 * Math.max(0, 1 - callout.age / 0.12);
        node.style.fontSize = `${size}px`;
        node.style.opacity = String(Math.min(1, (1 - progress) * 3));
        const found = placeWords(
          { width: callout.text.length * size * CALLOUT_LETTER + CALLOUT_SPACE, height: size },
          own,
          [...posts].flatMap(([id, post]) => (id === callout.robotId ? [] : [post])),
          used,
          bounds,
          stands.get(callout.id),
        );
        node.style.visibility =
          found !== null && (anchor.inside || place !== undefined) ? "visible" : "hidden";
        if (found === null) continue;
        const { box } = found;
        stands.set(callout.id, found.place);
        used.push(box);
        const x = box.left + box.width / 2;
        const y = box.top + size + below;
        node.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) translate(-50%, -100%) scale(${pop.toFixed(3)})`;
      }
      for (const [id, node] of nodes)
        if (!calls.showing.some((callout) => callout.id === id)) {
          node.remove();
          nodes.delete(id);
          stands.delete(id);
        }
    };
    stage.onFrame = frame;
    return () => {
      if (stage.onFrame === frame) stage.onFrame = null;
      measureRef.current = () => undefined;
      unsubscribe();
      observer.disconnect();
      for (const node of nodes.values()) node.remove();
    };
  }, [feed, robots, roster, stage]);

  useEffect(() => measureRef.current(), [furniture]);

  return (
    <div ref={rootRef} className="movie-overlay" aria-hidden="true">
      {robots.map((robot) => {
        const now = snapshot?.robots[robot.id];
        const share = now === undefined ? 1 : Math.max(0, Math.min(1, now.hp / robot.armor));
        return (
          <div
            key={robot.id}
            ref={(node) => {
              if (node === null) tagRefs.current.delete(robot.id);
              else tagRefs.current.set(robot.id, node);
            }}
            className="movie-tag"
            data-team={robot.teamColor}
            data-own={robot.own ? "true" : undefined}
            data-down={now?.destroyed === true ? "true" : undefined}
            style={{ visibility: "hidden" }}
          >
            <span className="movie-tag-name">
              <span className="movie-tag-full">{robot.tag}</span>
              <span className="movie-tag-short">{shortTag(robot)}</span>
            </span>
            <span className="movie-tag-health" data-band={healthBand(share)}>
              <span style={{ transform: `scaleX(${share.toFixed(3)})` }} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

const toggle = (element: HTMLElement, name: string, on: boolean): void => {
  if (on) {
    if (element.dataset[name] !== "true") element.dataset[name] = "true";
  } else if (element.dataset[name] !== undefined) delete element.dataset[name];
};
