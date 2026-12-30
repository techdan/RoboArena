# Balance lab

The balance lab plays RoboArena against itself, thousands of matches at a time,
and reports what the numbers in the rules do to the game. Use it to:

- see how balanced the game is now (`baseline`);
- compare changed rules with the current ones (`compare`, `sweep`);
- test one feature in a set-up position, without a whole battle (`test`, `duel`);
- look at a single match, simulated or recorded (`match`, `analyze`);
- check that a change stays inside agreed limits (`check`).

Results so far are in `docs/balance/`: the baseline of the original's rules, and
the evidence for the tuned ones.

It is a developer tool in `src/sim/lab/`. The app and the room service never
load it. It uses the same engine as the game, so what it measures is what
players get.

## Quick start

```bash
npm run sim -- baseline                 # report on the current rules
npm run sim -- compare rulesets/x.json  # a changed ruleset against them
npm run sim -- --help                   # every command and option
```

Each command prints its report and saves it in `out/sim/<command>/` (ignored by
git): `report.md`, `report.html` with charts, and for `baseline` also
`metrics.csv` and `metrics.json`. `--dry-run` shows how much would be played and
roughly how long it takes. `--workers` sets the number of processes; the default
is half the processor's cores.

## Whole matches

### What plays

Bots play the matches. Each one gets only the filtered match state that the
server would send to that player, so it cannot know where hidden robots are.

| Style    | How it plays                                                                                |
| -------- | ------------------------------------------------------------------------------------------- |
| `rush`   | Closes in fast and upright                                                                  |
| `cover`  | Moves in short, ducked hops between protected tiles and scans after each one                |
| `hold`   | Takes a protected position, crouches, waits, and goes looking after two quiet turns         |
| `novice` | Closes in upright, leaves the scan distance at 18, uses no cover, aimed shots or explosives |

`cover-no-posture` is the `cover` style with one habit removed (`cover`,
`posture`, `scan`, `aim` or `explosives`). `cover@8` always scans to 8 tiles.
Robots with a missile launcher plan first, so that teammates keep out of their
line of fire.

Trust a finding when `rush`, `cover` and `hold` agree on it. A finding that shows
up in one style only may say more about that bot than about the rules.

### What is measured

A **cell** is one fixed match-up, such as four Autos against the standard roster,
both played by `cover`. A **suite** is a group of cells:

| Suite           | Question                                                       |
| --------------- | -------------------------------------------------------------- |
| `mirror`        | Length, damage, cover, posture and corners between equal teams |
| `no-explosives` | The same without missiles and grenades                         |
| `styles`        | Does the better style win?                                     |
| `rosters`       | Four of one class against the standard roster and each other   |
| `roster-maps`   | Four of one class against the standard roster on all 24 maps   |
| `traits`        | What each habit is worth                                       |
| `scan-distance` | What a fixed scan distance is worth                            |
| `maps`          | Corners and match length on all 24 maps                        |
| `four-player`   | Four equal teams                                               |
| `team-maps`     | Match length with three and four equal teams on all 24 maps    |

Judge a class by `roster-maps`, never by one map: the first tuned numbers looked
even on Rubble Two while four charging Missile robots won 74% on Suburb Four. It is
as much work as all the others together, so `baseline` plays it only when asked,
with `baseline --suite roster-maps` (`team-maps` likewise). Its reports have a row such as
`all-maps/missile/rush`, in which whole maps are the evidence, and list the maps on
which a class wins less than 35% or more than 65%.

Cells are played in **blocks**. A block seats both sides in all 12 ordered pairs
of corners, so no side gains from its corner. A match without a winner after 30
turns counts as half a win for each side. `--blocks` sets how many each cell plays
(at least 8). `maps`, `roster-maps` and `team-maps` use `--map-blocks` for each of their 24 maps;
3 are enough there, since the results are pooled.

### How sure a result is

Every number has a 95% interval ("±"), taken from the spread between blocks. In
`compare`, both rulesets play the same seeds, so luck they share cancels out.
When a table holds many comparisons, some would look real by chance; the lab
corrects for that (Holm's method) before it calls one clear.

Rules of thumb for telling two win rates apart: 10 points needs about 400
matches a side, 5 points about 1,600, 3 points about 4,400.

## Changing the rules

The game ships two rulesets, and every command accepts them by name: `tuned`
(rules revision 6, the default everywhere in the lab) and `original` (Classic,
revision 5).

A ruleset file lists only what differs from one of them:

```json
{
  "name": "Stronger Burst Gun",
  "base": "tuned",
  "why": "What the change is meant to achieve; copied into the reports.",
  "changes": { "weapons.burst-gun.damageRoll.base": 10 }
}
```

`base` is `tuned` when left out.

`npm run sim -- rules` lists every number that can be changed, `rules rifle`
filters the list, and `rules <file>` checks a file and shows its changes. A file
with a number the engine would misread is refused, with the reason.

- `compare a.json` plays a ruleset against the tuned rules; `compare a.json b.json`
  plays two rulesets against each other, such as `compare original tuned`.
- `sweep` tries several values of one number:
  `sweep --path weapons.rifle.damageRoll.base --values 18,20,22,24 --cell "rosters/rifle-vs-standard/*" --target 0.5`
  With files in place of `--path`, it puts whole rulesets side by side:
  `sweep original tuned a.json b.json --suite rosters --metric win,turns`.
  `--target` names the ruleset that comes closest. Confirm a winner with another
  `--seed`: the best of several tries is partly luck.
- `check` measures the limits in `rulesets/targets.json` and exits with code 1
  when one fails. A limit inside the interval counts as unclear, not as failed.

The lab only reports. To ship a change:

1. Write up the evidence in `docs/balance/`.
2. Until revision 6 is released, edit `src/engine/tunedRules.ts` and its test.
   After release, add a new revision instead: matches under way and stored
   replays keep the numbers they were created with.
3. Record digests for the new rules (`src/sim/rulesCorpus.test.ts` says how). The
   digests of older revisions must not change.

"Classic" keeps the original's numbers and is not tuned.

## One-off tests

`test <file>` sets up a position and plays it many times. A situation file can:

- use a real map, or an empty field with walls and bushes where you put them;
- place any robots, with chosen class, health, posture, heading and ammo;
- give them fixed orders, or let a style play them;
- start from any turn of a saved replay (`"from": { "replay": "...", "turn": 3 }`);
- play by the original rules (`"base": "original"`) or change rules for this test
  only (`"rules": { ... }`); a saved replay keeps the rules it was played with;
- try several values of anything (`"vary"`), one result per combination;
- state what should happen (`"expect"`), which makes it a pass/fail check.

Examples: `situations/rifle-against-cover.json` and `situations/ambush.json`.

`duel` puts one class against another at set distances:
`duel --classes rifle,auto --distances 4,8,12 --postures upright,crouching --covers open,low-wall`

## Single matches

- `match cover hold --seed a --replay out/a.json` plays one match, tells its
  story turn by turn and saves it as a replay.
- `analyze <replay.json> ...` takes the same measurements from saved replays,
  including replays of matches between people.

## What the lab cannot tell you

- Bots are not people. They do not bluff, learn an opponent's habits or agree on
  tactics. They never use Zap, Time Bombs or Self Destruct, so the lab says
  nothing about those.
- It measures fairness, length and how much choices matter. It does not measure
  fun.
- A replay names its rules revision, so `analyze` measures it under the right
  shipped rules. It cannot hold rules from a ruleset file; `match --replay`
  refuses to save such a match.
