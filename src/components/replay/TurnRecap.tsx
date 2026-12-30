"use client";

import { Eye, Play, RotateCcw } from "lucide-react";
import { useEffect, useRef } from "react";
import { formatClock } from "../../lib/explain/events";
import { missTitle, type TurnRecap as Recap } from "../../lib/explain/recap";

interface TurnRecapProps {
  readonly recap: Recap;
  /** Plays the movie from this moment. */
  readonly onJump: (tick: number) => void;
  readonly onWatchAgain: () => void;
  /** Puts the recap away to look at the field as the turn left it. */
  readonly onLook: () => void;
}

/** More than this is for the log: the recap has to be read at a glance. */
const MISSES_SHOWN = 3;

/** What the turn cost, what decided it, and why shots missed. */
export function TurnRecap({ recap, onJump, onWatchAgain, onLook }: TurnRecapProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The recap replaces the picture, so keyboard and screen-reader users land on it.
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);
  const misses = recap.misses.slice(0, MISSES_SHOWN);
  const moreMisses = recap.misses.length - misses.length;
  const fought = recap.dealt > 0 || recap.taken > 0;

  return (
    <section className="turn-recap" aria-labelledby="turn-recap-title">
      <div
        className="turn-recap-body"
        data-quiet={recap.moments.length + recap.misses.length === 0 ? "true" : undefined}
      >
        <header className="turn-recap-head">
          <div>
            <p className="site-label">Turn {recap.turnNumber} recap</p>
            <h2 id="turn-recap-title" ref={headingRef} tabIndex={-1}>
              {recap.headline}
            </h2>
          </div>
          <div className="turn-recap-actions">
            <button type="button" className="site-button" onClick={onWatchAgain}>
              <RotateCcw size={15} aria-hidden="true" /> Watch again
            </button>
            <button type="button" className="site-button" onClick={onLook}>
              <Eye size={15} aria-hidden="true" /> See the field
            </button>
          </div>
        </header>

        <div className="turn-recap-main">
          {recap.moments.length > 0 ? (
            <div>
              <h3 className="site-label">What decided it</h3>
              <ol className="turn-recap-moments">
                {recap.moments.map((moment) => (
                  <li key={moment.key}>
                    <button
                      type="button"
                      data-tone={moment.tone}
                      onClick={() => onJump(moment.seekTick)}
                      aria-label={`Watch at ${formatClock(moment.tick)}: ${moment.title}. ${moment.detail}`}
                    >
                      <span className="turn-recap-time">
                        <Play aria-hidden="true" size={11} />
                        {formatClock(moment.tick)}
                      </span>
                      <span className="turn-recap-what">
                        <strong>{moment.title}</strong>
                        {moment.detail === "" ? null : <small>{moment.detail}</small>}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          {misses.length > 0 ? (
            <div>
              <h3 className="site-label">Why your shots missed</h3>
              <ul className="turn-recap-misses">
                {misses.map((miss) => (
                  <li key={miss.key}>
                    <button type="button" onClick={() => onJump(miss.seekTick)}>
                      <strong>{missTitle(miss)}</strong>
                      <span>{miss.explanation.text}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {moreMisses > 0 ? (
                <p className="turn-recap-more">
                  {moreMisses} more in the full log, under the movie.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="turn-recap-side">
          {recap.robots.length > 0 ? (
            <table className="turn-recap-robots">
              <caption className="site-label">Your robots</caption>
              <thead>
                <tr>
                  <th scope="col">Robot</th>
                  <th scope="col">Dealt</th>
                  <th scope="col">Taken</th>
                  <th scope="col">Health</th>
                </tr>
              </thead>
              <tbody>
                {recap.robots.map((robot) => (
                  <tr key={robot.robotId} data-lost={robot.lostThisTurn ? "true" : undefined}>
                    <th scope="row">{robot.name}</th>
                    <td>{robot.dealt}</td>
                    <td>{robot.taken}</td>
                    <td>
                      {robot.lostThisTurn ? (
                        <span className="turn-recap-lost">Lost</span>
                      ) : (
                        <>
                          {robot.hpLeft}
                          <span className="turn-recap-of"> / {robot.armor}</span>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              {fought ? (
                <tfoot>
                  <tr>
                    <th scope="row">Together</th>
                    <td>{recap.dealt}</td>
                    <td>{recap.taken}</td>
                    <td />
                  </tr>
                </tfoot>
              ) : null}
            </table>
          ) : null}
          {recap.newContacts.count > 0 ? (
            <div className="turn-recap-contacts">
              <h3 className="site-label">New contacts</h3>
              {recap.newContacts.inSight === "" ? null : (
                <p>
                  <strong>Still in sight:</strong> {recap.newContacts.inSight}
                </p>
              )}
              {recap.newContacts.outOfSight === "" ? null : (
                <p>
                  <strong>Out of sight again:</strong> {recap.newContacts.outOfSight}
                </p>
              )}
              {recap.newContacts.destroyed === "" ? null : (
                <p>
                  <strong>Destroyed:</strong> {recap.newContacts.destroyed}
                </p>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
