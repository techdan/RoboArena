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

## Rematch

- The finished room stores `{ id, code }` once. The code is derived from the
  random id, so both presses return the same room and no room calls another.
- `JoinRematch` is create-or-join at the derived code. The first to arrive
  creates the room with the old settings and hosts it; later players join.
- One rematch per match.

## What a player who is out may watch

Someone knocked out or resigned could tell a friend what they see. So they see
only what **every** team still playing can already see. A robot appears while
all other remaining teams have it in sight, and an event appears only if every
remaining team is shown it. Turns they took part in keep their own view.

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
