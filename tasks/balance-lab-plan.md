# Balance lab: plan

**Status:** waiting for the owner's approval. No code written yet. (2026-12-30)

## What you will be able to do

```sh
npm run sim -- baseline                      # how the game plays under today's rules
npm run sim -- compare rulesets/my-idea.json # today's rules against yours, same matches
```

Each command writes a readable summary and the full numbers as JSON to
`out/sim/`. A change to a number is a small JSON file, with no code to edit:

```json
{ "name": "slower-auto", "weapons": { "auto-rifle": { "firingIntervalTicks": 15 } } }
```

A new mechanic (a new weapon behaviour, a new command) still needs engine code.
The ruleset gives it a switch, so the lab can compare the game with and without it.

The lab only reports. The shipped game keeps today's numbers until you decide
to change one.

## What I measured before planning

- **Speed.** 8 processes play about 29 matches a second (Rubble Two, two
  teams, the existing bots). Telling a 3-point difference in win rate from
  chance takes about 4,400 matches per ruleset, so roughly 5 minutes for both.
  A 5-point difference takes about 1,600 per ruleset, or 2 minutes.
- **Accuracy barely matters in the open: confirmed.** Aim & Fire at an upright
  target in the open and in front of the shooter hits 94% of the time for all
  three gun classes at every range up to 18. Accuracy only shows against cover
  or crouching, or in Scan & Fire, where Rifle leads Auto by up to 13 points.
- **Rate of fire then decides.** At mid range in the open, Auto deals about
  98 damage a second, Burst 73 and Rifle 33. An Auto needs 1.4 s to destroy a
  Rifle; the Rifle needs 3.0 s to destroy the Auto. That fits the probe's 59.8%
  for four Autos.
- **Scan distance is the biggest lever a player controls.** At 6 tiles against
  a crouching target in the open, Scan & Fire hits 25-31% with the distance
  left at 18 and 75-81% with it set to 6. The planner's default is 18.

These come from the hit formula, not from matches. Aim & Fire also needs the
target to be standing on the chosen tile when the shot fires, so real hit rates
will be lower.

## The steps

Each step is its own reviewable commit set, in this order.

### Step 1. Ruleset object

- [x] First, record a digest corpus from the **unchanged** engine: matches with
      2-4 teams, several maps, Beginner and Standard, every rules revision,
      plus scripted Zap, Time Bomb and Self Destruct turns. It is checked in
      and must still match after the change.
- [x] Add `src/engine/ruleset.ts`: a plain-data `Ruleset` type and
      `ORIGINAL_RULES`, built from `constants.ts` and `catalog.ts`. Those two
      files stay the source of truth.
- [x] `resolveTurn` takes an optional `rules`, defaulting to `ORIGINAL_RULES`,
      and passes it to firing, blasts, spotting, movement and timing.
- [x] Turn the numbers buried in functions into tables (hit score by accuracy
      and distance, damage by distance, scan-strength penalty, blast cover cut).
      Without this the accuracy finding could not be experimented on.
- [x] Match setup and the planner helpers the bots call (`src/planner`) get the
      same optional argument. No existing caller changes.

A ruleset is **not** stored in match state yet, so saved matches, replays and
the network protocol are untouched. If you adopt a variant for real games, it
becomes a new rules revision, as revisions 2-5 did. That is separate work.

### Step 2. Bots worth measuring

The existing autoplay bots stay as they are; they are a good fuzz test.

- [x] New policies receive only `projectMatchState(...)`, the same filtered view
      the server sends a player. They cannot cheat because the hidden robots are
      not in their input. A test moves hidden enemies and expects identical orders.
- [x] One planner with switchable traits (use cover, use posture, set scan
      distance, use explosives), and four styles built from it:

| Style    | Behaviour                                                               |
| -------- | ----------------------------------------------------------------------- |
| `rush`   | Close on the nearest known or last-seen enemy, Aim & Fire on contact    |
| `hold`   | Take cover with a good view and Scan & Fire; advance after quiet turns  |
| `cover`  | Move in short hops between cover, ducked, scanning after each hop       |
| `novice` | Upright, ignores cover, leaves scan distance at 18: the weak comparison |

- [x] Explosives are thrown only when no teammate's planned position, nor the
      thrower, can be inside the blast, counting scatter.

The traits are how the lab answers "how much does cover matter?": the same
style plays itself with one trait switched off, and the win rate is the answer.

### Step 3. Batch runner, metrics and the baseline command

- [x] Workers are separate processes, two fewer than the CPU cores by default.
      Results do not depend on the worker count.
- [x] Every pairing plays all 12 ordered corner pairs with both sides swapped,
      so corner and turn-order effects cancel.
- [x] A match with no winner after 30 turns counts as half a win each, and the
      share of such matches is always shown.
- [x] 95% confidence intervals on every rate. Where many cells are compared
      (24 maps by 4 corners), only differences that survive a correction for
      multiple comparisons are flagged; about 5 in 96 would look real by chance.

| Question                                 | How the baseline answers it                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Which class or roster wins?              | Four-of-a-kind duels and rosters against Standard, under each style, with and without explosives |
| Does the corner or map decide it?        | Identical teams on all 24 maps, plus a four-player check                                         |
| How long are matches?                    | Turns to finish, first contact and first kill                                                    |
| Which weapons and modes do the work?     | Damage, kills and hit rate by weapon and fire mode, and friendly damage                          |
| Do cover, posture and scan distance pay? | One-trait-off duels                                                                              |
| Skill or luck?                           | How often `rush`, `hold` and `cover` beat `novice` and each other                                |

A class or roster finding is called solid only when all three real styles agree.

### Step 4. Compare command

- [x] `compare` plays the same schedule and seeds under both rulesets and reports
      the change in each metric with its interval.
- [x] Ruleset files are checked strictly: a misspelled or unknown field is an
      error, not a silent no-op. So is a value the engine cannot honour: it
      moves in 5-tick steps, so an interval of 12 would quietly act as 15, and
      random damage ranges must be 1, 3, 7, 15, 31 and so on. A few examples
      ship in `rulesets/`.

Sharing seeds helps less than it sounds: once a rule changes, the dice are used
in a different order and matches diverge. The report will show how much the
pairing helped.

### Step 5. First baseline report

- [x] `docs/balance/baseline-<date>.md`: findings, intervals, caveats, and a
      recheck of each lead from the 2026-12-29 probe.
- [x] `docs/balance-lab.md`: how to use the lab and read its results.

## What could break, and the test for it

| Risk                                               | Test                                                                                         |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Default rules drift and old replays stop verifying | Digest corpus, existing golden replay, and an exhaustive old-formula against new-table check |
| A number is missed and ignores the ruleset         | Change each ruleset field in turn and expect some result to change                           |
| Bots see hidden enemies                            | Move hidden enemies; orders must not change                                                  |
| Bots submit illegal orders under a variant         | Every order passes the client's own validation, for the original and example rulesets        |
| Friendly blasts skew results                       | Friendly blast damage must stay a small share of enemy blast damage                          |
| Results depend on machine or worker count          | One worker and many workers give identical JSON                                              |
| The statistics are wrong                           | Intervals against published values; a ruleset compared with itself shows no difference       |

## Limits to keep in mind

- Bots are not people. A result means "under these styles". Changes that only
  reward a tactic the bots do not know will not show up.
- At first the bots do not use Zap, Time Bombs or Self Destruct.
- `src/components` and `src/app` are not touched.

## Step 6. Adoption (added 2026-12-30)

The owner chose tuned rules as the default, with the original's numbers as
"Classic" in the room setup.

- [x] Tuned numbers with evidence: `docs/balance/tuned-rules.md`.
- [x] Rules revision 6 in the engine: `src/engine/tunedRules.ts`,
      `rulesFor(config)`, digests for the new rules, spec section.
- [ ] After `rooms` and `planner` are both in `ship-v1`:
  - [x] `RoomConfig.rules` (`src/lib/setup/validate.ts`, `rulesChoice.ts`): optional,
        absent means Classic, new rooms are tuned. `protocol.ts` accepts
        `rulesRevision` 6.
  - [x] `createSurvivalMatchState`: takes the revision and reads `rulesFor` it. The
        room service passes the host's choice; without one it stays at revision 5.
  - [x] Room setup: "RoboArena" (default) or "Classic", with one line on each.
  - [ ] Shot preview and damage figures (`src/planner/firingHelpers.ts`,
        `combatPresentation.ts`, `PlannerExperience.tsx`, `src/planner/intel/`)
        read the match's own rules, and the planner names them. Waits for the
        tactics branch. `src/planner/scanOdds.ts` and `hitChancePercent` in
        `bootCamp.ts` too: both rulesets give the same chances today.
  - [x] Field Guide and Boot Camp (`src/lib/help/content.ts`, `bootCamp.ts`) show
        the numbers of the match they are opened from, and the tuned ones
        elsewhere.
  - [x] "Why your shots missed" in the movie (`src/lib/explain/missReasons.ts`)
        reads the rules of the match in its story.
  - [x] `defaultScanSettings`: 12 for the three guns, unchanged for explosives.
  - [x] Tests: a stored revision 5 match keeps its rules across a restart; both
        choices create a match; a rematch keeps the choice; the guide matches the
        rules.

Health bars need nothing: armor travels in the match state.

## Review

What differs from the plan above:

- Workers default to half the processor's cores, not two fewer than all.
- `sweep`, `check`, `test`, `duel`, `match` and `analyze` were added when the
  owner asked for a studio-grade tool.
- The probe's friendly-fire lead came from the old autoplay bots, not the rules.
