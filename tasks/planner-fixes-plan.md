# Planner, tutorial and hidden-rules fixes (proposed 2026-12-30, awaiting approval)

Goal: a new player can see their whole home corner, reach every button, and find
out the rules that decide a turn. Four steps. Each one is reviewed from
screenshots before the next starts, and each can ship or revert alone.

Work happens in its own worktree and branch from `main` (`e3f70c6`). Another
session has uncommitted movie-impact edits in the main folder, including
`BattleScene3D.ts`.

## What is wrong, and why

| Problem                                                       | Cause                                                                                                                                        |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| "Fit" does not fit                                            | `boardFitDistance` always divides by the 1.5x close-up factor, so any board that fits by height shows only two thirds of its rows (17 of 24) |
| The board opens with the home corner cut off                  | `boardFocus` clamps to the full canvas, including the part behind the panels, so the view is pulled back to the middle of the board          |
| Panning and zoom are lost (from the code, not yet reproduced) | Any panel size change calls `planView` again. Rehearse hides the command bar, which changes the size                                         |
| Coach covers Confirm and Add                                  | Coach, order card and camera buttons are placed separately down the right edge                                                               |
| Legend is invisible                                           | It is pinned to the bottom of the canvas, behind the timeline                                                                                |
| Scan accuracy is a hidden rule                                | Distance sets the aim bonus (+7 at 1 tile, -6 at 18). The default is 18 and nothing mentions it                                              |

Home corner visible when the planner opens (calculated from the camera code,
same for all four corners, 1440x900):

| Board | Now | After step 1 |
| ----- | --- | ------------ |
| 16x16 | 73% | 100%         |
| 24x24 | 56% | 100%         |
| 40x20 | 36% | 100%         |
| 48x48 | 6%  | 100%         |

## Step 1 - The camera shows what you need

The 1.5x close-up stays for the opening view (chosen 2026-10-17).

- [ ] Move the fit and focus maths into `cameraFraming.ts` as pure functions
- [ ] Failing tests first: the home corner is fully visible for every corner and
      board shape; Fit shows every row and column
- [ ] Clamp the opening view to the area not covered by panels
- [ ] Fit shows the whole board; the opening view keeps the close-up
- [ ] Panel size changes no longer move the camera. It reframes only on load,
      Fit, a change of angle or rotation, or a window resize

Files: `cameraFraming.ts` and its test, `BattleScene3D.ts`, `PlannerBoard3D.tsx`.

## Step 2 - Panels stop covering each other

- [ ] One right-hand column holds the camera buttons, coach and order card, so
      they stack and cannot overlap
- [ ] While an order card is open, the coach shrinks to its title line
- [ ] The legend sits just above the timeline
- [ ] While aiming or scanning, the timeline shows only the selected robot. That
      frees the height the card needs at 1024x768 without an inner scrollbar
- [ ] Text in the cards, legend and coach is at least 12px (some is 8px now), and
      touch targets are at least 44px on touch screens
- [ ] Measure in the running app at 1440x900, 1180x820 and 1024x768, in every
      state: no two panels overlap, and every button can be clicked

Files: `PlannerExperience.tsx`, `PlannerBoard3D.tsx`, `TargetingLegend.tsx`,
`FirstTurnCoach.tsx`, `ShotCard.tsx`, `FireControlStrip.tsx`, `TurnTrack.tsx`,
`globals.css`.

## Step 3 - Say the rules out loud

- [ ] Scan & Fire: a distance slider, as in the original, with the hit chance
      updating beside it, for a standing and a crouching target. Example, Rifle
      against a target in the open 6 tiles away: standing 94% at distance 6 or 12
      and 69% at 18; crouching 81% at 6, 56% at 12 and 31% at 18
- [ ] Keep the default distance for now. The original's Rifle dialog shows 17 and
      ours is 18; the balance lab should decide any change
- [ ] Grenades and missiles: the card says how far a shot can land off target at
      the chosen range (grenades: exact to 4 tiles, up to 1 off to 8, up to 2 off
      and long or short beyond that)
- [ ] Locking with idle robots asks first and names them. No question when every
      robot has orders. The original asked every time
- [ ] The coach's aim step also introduces Scan & Fire
- [ ] Plain words: "Route added: 5 steps", not "movement selectors"
- [ ] Field Guide states the scan and scatter rules
- [ ] Reshoot the four Boot Camp robot photos in one team colour. They are
      coloured by class today, which contradicts the 2026-07-08 lesson that body
      colour means team

Tests: idle-robot check, scan odds and scatter wording checked against the engine
tables, coach steps, help content.

## Step 4 - Robots start facing the middle (rule change, needs its own yes)

Every robot starts facing east, so teams in the two right-hand corners start
facing off the board and pay time to turn round. The original's screenshots show
two undeployed robots in the top-left corner facing south-east, towards the
middle. There is no screenshot of the other corners, so mirroring it there is our
inference.

- [ ] Starting facing by corner: NW to SE, NE to SW, SE to NW, SW to NE
- [ ] New matches only. Each match stores its own starting state, so matches in
      progress and replays do not change
- [ ] Update `docs/spec.md`, and tell the balance lab session, since this moves
      its baseline

Files: `matchState.ts` and its test, `docs/spec.md`.

## What could break

- Camera changes also reach the 2D/3D switch, rotation and the tilted view, so
  steps 1 and 2 check each of them.
- Step 1 edits the file the movie-impact session is changing. The edits are in
  different functions, but whichever lands second must re-run its checks.
- Steps 2 and 3 are checked by eye and measurement on a desktop. A real iPad
  still needs the owner's hands.

## Not in this plan

Movie autoplay, sound and names; absent players and moving seats between devices;
the reconnect message shown after a match ends; the old 2D planner; the rest of
the site's small text.
