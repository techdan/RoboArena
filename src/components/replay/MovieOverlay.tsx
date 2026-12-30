"use client";

import { useEffect, useMemo, useRef } from "react";
import type { MovieRoster, RobotIdentity } from "../../lib/explain/roster";
import type { MovieSnapshot } from "../../renderer/animations";
import type { MovieFeed } from "../../renderer/movieFeed";
import type { MovieStage } from "../../renderer/movieStage";
import { CalloutPool, type Callout } from "./callouts";
import { overlapArea, placeTags, type Box, type TagRequest } from "./tagLayout";

interface MovieOverlayProps {
  /** Null until the picture is ready. */
  readonly stage: MovieStage | null;
  readonly feed: MovieFeed;
  readonly roster: MovieRoster;
  readonly snapshot: MovieSnapshot | undefined;
}

/** Below this many pixels a tile, enemy tags shorten to their number. */
const SHORT_TAG_TILE_PX = 34;
/** An own robot hit off screen keeps a tag at the picture's edge this long. */
const AWAY_SECONDS = 2.5;
const CALLOUT_GAP_PX = 5;
const RISE_SECONDS = 0.25;

const healthBand = (share: number): "good" | "worn" | "low" =>
  share > 0.6 ? "good" : share > 0.3 ? "worn" : "low";

/** "R2" for "Azure R2"; the viewer's own names are short already. */
const shortTag = (robot: RobotIdentity): string =>
  robot.own ? robot.tag : (robot.tag.split(" ").at(-1) ?? robot.tag);

const calloutSize = (callout: Callout): number =>
  callout.kind === "damage"
    ? Math.round(16 + 16 * Math.sqrt(callout.weight))
    : callout.kind === "down"
      ? 17
      : callout.kind === "spotted"
        ? 15
        : 13;

/**
 * Names, health and hit results over the movie. React draws the tags once and
 * keeps their health current; every frame only moves them, so a full arena
 * costs a handful of style writes.
 */
export function MovieOverlay({ stage, feed, roster, snapshot }: MovieOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const tagRefs = useRef(new Map<string, HTMLDivElement>());
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const robots = useMemo(() => [...roster.values()], [roster]);

  useEffect(() => {
    const root = rootRef.current;
    if (stage === null || root === null) return;
    const calls = new CalloutPool((id) => roster.get(id)?.own === true);
    const nodes = new Map<number, HTMLElement>();
    /** Seconds of play since each robot was last hit. */
    const sinceHit = new Map<string, number>();
    const sizes = new Map<string, { full: number; short: number; height: number }>();
    let slots = new Map<string, number>();
    let bounds = { width: root.clientWidth, height: root.clientHeight };
    let taken: readonly Box[] = [];

    const measure = () => {
      bounds = { width: root.clientWidth, height: root.clientHeight };
      for (const [id, tag] of tagRefs.current) {
        const shown = tag.dataset.short;
        delete tag.dataset.short;
        const full = tag.offsetWidth;
        tag.dataset.short = "true";
        const short = tag.offsetWidth;
        sizes.set(id, { full, short, height: tag.offsetHeight });
        if (shown === undefined) delete tag.dataset.short;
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
      const short = new Set<string>();
      const away = new Set<string>();
      for (const robot of robots) {
        const now3 = snapshotRef.current?.robots[robot.id];
        const anchor = now3 === undefined ? null : stage.anchorOf(robot.id);
        const size = sizes.get(robot.id);
        if (anchor === null || size === undefined || now3 === undefined) continue;
        const hitAge = sinceHit.get(robot.id) ?? Infinity;
        const outside = !anchor.inside;
        if (outside && !(robot.own && hitAge < AWAY_SECONDS)) continue;
        if (outside) away.add(robot.id);
        const small = !robot.own && anchor.tile < SHORT_TAG_TILE_PX;
        if (small) short.add(robot.id);
        requests.push({
          id: robot.id,
          x: anchor.x,
          y: anchor.y,
          width: small ? size.short : size.full,
          height: size.height,
          priority: (robot.own ? 2 : 1) + (hitAge < 1 ? 2 : 0) - (now3.destroyed ? 4 : 0),
        });
      }
      const places = placeTags(requests, bounds, slots, taken);
      slots = new Map(places.map((place) => [place.id, place.slot]));
      const placed = new Map(places.map((place) => [place.id, place]));
      for (const [id, tag] of tagRefs.current) {
        const place = placed.get(id);
        if (place === undefined) {
          if (tag.style.visibility !== "hidden") tag.style.visibility = "hidden";
          continue;
        }
        tag.style.visibility = "visible";
        tag.style.transform = `translate3d(${Math.round(place.left)}px, ${Math.round(place.top)}px, 0)`;
        toggle(tag, "short", short.has(id));
        toggle(tag, "crowded", place.crowded);
        toggle(tag, "away", away.has(id));
      }

      // 2. What landed, rising from above the tag it belongs to.
      const used: Box[] = places.map((place) => {
        const size = sizes.get(place.id);
        return {
          left: place.left,
          top: place.top,
          width: (short.has(place.id) ? size?.short : size?.full) ?? 0,
          height: size?.height ?? 0,
        };
      });
      for (const callout of calls.showing) {
        let node = nodes.get(callout.id);
        if (node === undefined) {
          node = document.createElement("span");
          node.className = "movie-callout";
          node.dataset.kind = callout.kind;
          if (callout.own) node.dataset.own = "true";
          root.appendChild(node);
          nodes.set(callout.id, node);
        }
        if (node.textContent !== callout.text) node.textContent = callout.text;
        const size = calloutSize(callout);
        const place = callout.robotId === null ? undefined : placed.get(callout.robotId);
        const tag = callout.robotId === null ? undefined : sizes.get(callout.robotId);
        const robotAnchor = callout.robotId === null ? null : stage.anchorOf(callout.robotId);
        const anchor = robotAnchor ?? stage.pointOf(callout.at);
        const width = place === undefined || tag === undefined ? 0 : tag.full;
        const x = place === undefined ? anchor.x : place.left + width / 2;
        const top = place === undefined ? anchor.y : place.top;
        const progress = callout.age / callout.life;
        // It rises into its free place and stays there: drifting on would carry it
        // into the name above.
        const below = reducedMotion ? 0 : 12 * Math.max(0, 1 - callout.age / RISE_SECONDS) ** 2;
        const pop = reducedMotion ? 1 : 1 + 0.35 * Math.max(0, 1 - callout.age / 0.12);
        node.style.fontSize = `${size}px`;
        node.style.opacity = String(Math.min(1, (1 - progress) * 3));
        const box = clearOf(used, x, Math.max(size, top - CALLOUT_GAP_PX), size, callout.text);
        // Words the toolbar would half cover say nothing.
        const covered = taken.some((other) => overlapArea(box, other) > 0);
        node.style.visibility =
          !covered && (anchor.inside || place !== undefined) ? "visible" : "hidden";
        const y = box.top + size + below;
        node.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) translate(-50%, -100%) scale(${pop.toFixed(3)})`;
      }
      for (const [id, node] of nodes)
        if (!calls.showing.some((callout) => callout.id === id)) {
          node.remove();
          nodes.delete(id);
        }
    };
    stage.onFrame = frame;
    return () => {
      if (stage.onFrame === frame) stage.onFrame = null;
      unsubscribe();
      observer.disconnect();
      for (const node of nodes.values()) node.remove();
    };
  }, [feed, robots, roster, stage]);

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

/** The lowest free place for a call-out at or above `bottom`. */
const clearOf = (used: Box[], x: number, bottom: number, size: number, text: string): Box => {
  const width = text.length * size * 0.56;
  const box = (at: number): Box => ({ left: x - width / 2, top: at - size, width, height: size });
  let place = bottom;
  for (let tries = 0; tries < 6; tries += 1) {
    const hit = used.find((other) => overlapArea(box(place), other) > 0);
    if (hit === undefined || hit.top - 2 < size) break;
    place = hit.top - 2;
  }
  const found = box(place);
  used.push(found);
  return found;
};

const toggle = (element: HTMLElement, name: string, on: boolean): void => {
  if (on) {
    if (element.dataset[name] !== "true") element.dataset[name] = "true";
  } else if (element.dataset[name] !== undefined) delete element.dataset[name];
};
