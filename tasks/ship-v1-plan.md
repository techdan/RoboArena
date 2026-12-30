# Ship plan: RoboArena v1 (approved 2026-12-30)

The owner's words: "Go ahead and implement everything you identified. We have
plentiful tokens so use your best judgment to craft a complete and polished game
that's ready to ship. [...] finalize everything necessary to make the gameplay
fun, intuitive, and informative for strategy planning."

Everything lands on the `ship-v1` branch first. The coordinating session merges
stream branches there, tests the whole, then merges to `main` and pushes.
Nobody deploys the live site or the room Worker.

## What the game has to do well

A turn is a bet about what other people will do at the same time. A player needs
four things, and every feature here serves one of them:

1. **What do I know?** Where enemies are or were, how hurt they are, which way
   they face, and how sure I can be.
2. **What could happen?** Where I can be shot from, what I can see from there,
   how likely a shot is to land and to destroy.
3. **What am I committing to?** Where each robot will be at every second, what it
   covers, what it leaves open, and whether my own blast will hit my own side.
4. **What happened, and why?** Which shots landed, what decided them, and what to
   do differently next turn.

Help informs, it never decides. Show odds, cover and danger; do not recommend a
move. Nothing may reveal what the player is not allowed to know.

## Decisions the owner made (2026-12-30)

| Topic                | Decision                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Absent players       | A vote with no clock. In matches of three or four players, everyone else still playing can agree at any time to play on without the absent player's new orders. Not offered in two-player matches |
| Planner help         | Full tactical read: cover and line of sight from any tile, areas known enemies can fire on, chance to destroy with N shots, own-blast warnings                                                    |
| Sound                | Effects generated in code, no music. Mute button and volume                                                                                                                                       |
| Balance              | Tune numbers where the lab's evidence is clear and make the tuned rules the default. The host can choose the original's numbers ("Classic") when creating a room                                  |
| Rematch              | A button on the results screen opens a new linked room with the same settings and invites the same players. Each one still joins and readies up                                                   |
| Release              | Merge to `main` and push to GitHub. Do not deploy                                                                                                                                                 |
| Starting direction   | Robots start facing the middle of the board. New matches only                                                                                                                                     |
| Step-by-step reviews | Waived for this release: work through to the end, then show evidence                                                                                                                              |

Chosen by the coordinator, to be reported to the owner:

- An absent team holds still for a turn that is played on. If it never deployed,
  its robots are placed in its home corner so the match can still end. The
  absent player can return at any time, and locking orders cancels an open vote.
- The scan distance default is part of balance, so the lab decides it.

## Streams and who owns which files

One writer per file. If you need a change in a file you do not own, message the
owning session or the coordinator instead of editing it.

| Stream          | Owns                                                                                                                                                                                                                                                                                        | Ports (UI / rooms) |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `planner`       | `src/components/planner/**`, existing files in `src/planner/**`, planner parts of `globals.css`, `planner-bar.css`, `cameraFraming.ts`, the planning camera in `BattleScene3D.ts`, `src/lib/setup/matchState.ts`, `src/lib/help/**`, `src/components/help/**`, `src/components/bootcamp/**` | 3110 / 3111        |
| `tactics`       | new `src/planner/intel/**` and `src/components/planner/intel/**`, `PlannerOverlays3D.ts`. Wires into the planner only after `planner` is merged                                                                                                                                             | 3120 / 3121        |
| `rooms`         | `server/**`, `src/lib/net/**`, `src/components/setup/**`, `src/components/match/**`, `src/app/room/**`, `src/app/match/**`                                                                                                                                                                  | 3130 / 3131        |
| `hardening`     | `package.json`, `package-lock.json`, `worker/**`, `scripts/**`, `next.config.*`, `wrangler.jsonc`, `.github/**`, dev-only routes under `src/app`                                                                                                                                            | 3140 / 3141        |
| `movie`         | `src/components/MovieExperience.tsx`, `MovieControls.tsx`, `src/components/replay/**`, `src/lib/explain/**`, movie parts of `src/renderer3d/**`, movie parts of `globals.css`                                                                                                               | 3150 / 3151        |
| `sound`         | new `src/audio/**` and `src/components/sound/**`. Wires into the movie only after `movie` is merged                                                                                                                                                                                         | 3160 / 3161        |
| `balance`       | `src/engine/**`, `src/sim/**`, `rulesets/**`, `docs/balance/**`, and the optional rules argument in `src/planner/firingHelpers.ts`                                                                                                                                                          | 3170 / 3171        |
| `polish` (last) | the whole site, after everything else is merged                                                                                                                                                                                                                                             | 3180 / 3181        |

Two of the owner's own sessions work in the main folder: movie impact ("Game feel
and juice prompts") and arena and robot art ("AAA arena and bot graphics"). Leave
`impactForces.ts`, `RobotRig.ts`, `Effects3D.ts`, `kinematics.ts`,
`ArenaBuilder.ts`, `arenaArt.ts`, `arenaWalls.ts`, `themes.ts` and `models.ts` to
them.

## Order

1. In parallel: `planner`, `tactics` (calculations), `rooms`, `hardening`,
   `movie`, `sound` (engine and effects), `balance`.
2. As each is merged: `tactics` adds its views to the planner, `sound` plugs into
   the movie, `balance` adds the tuned rules and the Classic choice.
3. `polish`: one type scale (nothing under 12px), one set of colours and buttons,
   44px touch targets, plain wording, dead code out, docs up to date.
4. Whole-game check: two-, three- and four-player matches played to the end, on
   the local server and on the Worker running locally, at 1440x900, 1180x820 and
   1024x768.

## Rules for every stream

- Read `CLAUDE.md`, `../CLAUDE.md` rules, `tasks/lessons.md` and this file first.
- Work only in your own worktree and branch. Commit in small steps, staging
  explicit paths. Never push, deploy, or edit the main folder.
  Never merge into `ship-v1` or `main`. Merging `ship-v1` into your own branch is
  fine, and expected when the coordinating session says it holds something you need.
- New styles go in a CSS file of your own, imported the way `planner-bar.css` is.
- Start a bug fix with a failing test. Run tests, typecheck, lint, format and a
  production build before you report. Say what you did not run.
- Look at your work in the running app at 1440x900, 1180x820 and 1024x768, and
  measure overlaps and clickability; do not trust a glance.
- Several sessions share this 12-core machine. Run Vitest with `--maxWorkers=3`,
  use at most 6 simulation processes, use your own ports, start servers only
  while you need them, and stop only the ones you started.
- Player-facing copy never says or implies that a named player is holding others
  up. Say what happens next.
- Hidden information stays hidden: a view may use only what the server sends that
  player, and a test must prove that moving a hidden enemy changes nothing.
- Do not wait for step reviews. Decide sensible defaults and list them in your
  report. Message the coordinator only when a choice changes the game's rules,
  the owner's decisions above, or another stream's files.

## Done means

- Every item in this file is built, or listed as not done with the reason.
- All checks pass on the merged branch, and full matches were played to the end.
- What only the owner can check (a real iPad, the live site, how it feels with
  friends) is listed plainly.
