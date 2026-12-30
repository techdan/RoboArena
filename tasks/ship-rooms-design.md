# Rooms stream: design (2026-12-30)

Owner decisions live in `tasks/ship-v1-plan.md`. This file records how the room
service implements them and the defaults chosen where they were silent.

## Play-on vote

- Offered only in matches created with three or four players, to a player who
  has locked, when at least two teams would agree. One player can never decide
  alone, so it is not offered once only two teams are left, or when only one
  team has locked.
- A proposal names every team still in the match that has not locked. Everyone
  else still playing must agree. No clock.
- It ends without effect if a named team locks, anyone resigns, or a voter
  chooses to keep the turn open.
- When the last team agrees, the turn resolves at once. A named team's draft is
  ignored. Its docked robots get ordinary `deploy` orders onto free tiles of
  their own home corner; its other robots get no orders. These are recorded as
  the turn's canonical orders, so replay and verification need nothing new.
- The turn record keeps `absentPlayerIds`. The absent player sees which turns
  were played without them and what their robots did, may watch or skip those
  movies, then plans as normal.

## A seat on another device

- The seat holder creates an eight-character code. It works once, for ten
  minutes, and replaces any earlier unused code. The link is
  `/room/<CODE>#seat=<SEATCODE>`; the page removes the fragment at once.
- Only SHA-256 hashes of seat codes and tokens are stored.
- Both devices keep the seat, up to five. "Sign out other devices" removes all
  the others. A move that dropped the old device could strand a player who
  mistyped, and playing one long match from a desk and an iPad is normal.
- Ten wrong codes within ten minutes pause redeeming for that room. Every
  failure gives the same answer, so a guess learns nothing.
- When a code is used, the server sends it back, unasked, to the seat's other
  open pages: an ordinary `SeatCode` message with request id `broadcast`. The
  window showing that code closes and the page says so. Pages opened before
  this existed accept the message and ignore it; a new field or a new message
  kind would be refused by their strict parser. A page that is offline at that
  moment is not told, and its window stays until the code runs out.

## Rematch

- The finished room stores `{ id, code }` once. The code is derived from the
  random id, so both presses return the same room and no room calls another.
- `JoinRematch` is create-or-join at the derived code. The first to arrive
  creates the room with the old settings and hosts it; later players join.
- One rematch per match.
- The home page lists an open rematch until this device has joined it.

## What a player who is out may watch

Someone knocked out or resigned could tell a friend what they see. So they see
only what **every** team still playing can already see. A robot appears while
all other remaining teams have it in sight, and an event appears only if every
remaining team is shown it. Turns they took part in keep their own view. The
arena is often empty as a result, so the movie page says why.

## Live updates

- Match and lobby pages hold one WebSocket. The server pushes a snapshot when
  something changes; the page sends "ping" about every 45 s to notice a dead
  connection and reconnects with backoff.
- `revision` is per player: another team locking does not change it.
- A snapshot carries at most the next unseen movie, and a connection receives
  each movie once. `GetTurnMovie` fetches any earlier turn on demand.

## Storage

- `match_turns` holds one row per resolved turn. `rooms.data_json` keeps
  everything else, with `storageFormat: 2` and `turnCount`.
- The arena is stored once, not once per turn.
- Rooms in the old format load unchanged and convert on their next save. Turn
  rows are written before the room row, and rows beyond `turnCount` are
  ignored, so an interrupted save leaves the old room intact.
- `request_results` keeps a marker for match replies, not the whole snapshot.
- Each finished turn is verified by replaying that turn from its own start, not
  the whole match, so the cost of a turn does not grow with the match.

Measured on the development machine (busy, so read them as upper bounds):

| What                                    | Size or time            |
| --------------------------------------- | ----------------------- |
| 15 s turn, 24-32 robots                 | about 100 KB            |
| 40 s turn, no firing                    | about 250 KB            |
| 40 s turn, very busy (scaled from 60 s) | about 700 KB            |
| Room row, any length of match           | about 50 KB             |
| Movie sent to a player                  | 90-140 KB, worst 628 KB |
| Finishing a turn: 15 s / 40 s turns     | 1 s / 2.5-3.1 s         |

One Durable Object row holds at most 8 MB. The old single row would have passed
that after roughly 8 to 12 busy turns, and replaying the whole match each turn
would have reached the 30 s CPU limit at about turn 25.

## Rules for later changes

- `src/lib/net/protocol.ts` runs in the browser. Everything it imports must be
  importable without a `.js` ending, or Next.js cannot bundle it and every page
  fails. `browserBundle.test.ts` guards this.
- `server/view.ts` decides what a player may know. When an event says more
  because a robot stands somewhere, compare it with the same event at an empty
  tile, including events that would be missing.
- A room saved in format 2 cannot be read by the older service. Do not roll the
  room service back after deploying it.
- A snapshot's `revision` covers this player's own draft, lock and status only.
  Adding shared facts to it would reset an open planner whenever others act.
- Screens around the match use one set of buttons: `.site-button` with
  `data-variant` and `data-size` (`lg`, `chip`, `icon`). Text is at least 12px
  and every target at least 44px. Do not add a button class for one screen.
- A page without a seat greets the room with `NO_SEAT_TOKEN` only to learn
  whether the room exists. Its UNAUTHORIZED answer means "yes" and must never
  make the page forget a seat.
- Name an absent team only where the player confirms what happens to it, never
  in a headline or a prompt.
- Crashes: `error.tsx` catches a page, `global-error.tsx` the root layout, and
  `MatchSectionBoundary` the planner and the movie. None of them sees what a
  frame loop throws, so `BattleScene3D.onFailure` reports that and the 2D view
  takes over. "Try again" loads the page afresh on purpose, because the 3D,
  sound and connection code may be half-working.
- Locked orders are on the server and unlocked ones in this browser, saved
  after every change. A crash never deletes them; discarding takes a second step.
