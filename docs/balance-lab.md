# Balance lab

The balance lab plays RoboArena against itself, thousands of matches at a time,
and reports what the numbers in the rules do to the game. Use it to:

- see how balanced the game is now (`baseline`);
- compare changed rules with the current ones (`compare`, `sweep`);
- test one feature in a set-up position, without a whole battle (`test`, `duel`);
- look at a single match, simulated or recorded (`match`, `analyze`);
- check that a change stays inside agreed limits (`check`).

It is a developer tool in `src/sim/lab/`. The app and the room service never
load it. It uses the same engine as the game, so what it measures is what
players get.

## Quick start

```bash
npm run sim -- baseline                 # report on the current rules
npm run sim -- compare rulesets/x.json  # a changed ruleset against them
npm run sim -- --help                   # every command and option
```

If the `sim` script is not in `package.json` yet, use
`node --import tsx src/sim/lab/cli.ts` in its place.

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
| `traits`        | What each habit is worth                                       |
| `scan-distance` | What a fixed scan distance is worth                            |
| `maps`          | Corners and match length on all 24 maps                        |
| `four-player`   | Four equal teams                                               |

Cells are played in **blocks**. A block seats both sides in all 12 ordered pairs
of corners, so no side gains from its corner. A match without a winner after 30
turns counts as half a win for each side.

### How sure a result is

Every number has a 95% interval ("±"), taken from the spread between blocks. In
`compare`, both rulesets play the same seeds, so luck they share cancels out.
When a table holds many comparisons, some would look real by chance; the lab
corrects for that (Holm's method) before it calls one clear.

Rules of thumb for telling two win rates apart: 10 points needs about 400
matches a side, 5 points about 1,600, 3 points about 4,400.

## Changing the rules

A ruleset file lists only what differs from the original:

```json
{
  "name": "Stronger Rifle",
  "why": "Four Rifles lose to every other roster.",
  "changes": { "weapons.rifle.damageRoll.base": 14 }
}
```

`npm run sim -- rules` lists every number that can be changed, `rules rifle`
filters the list, and `rules <file>` checks a file and shows its changes. A file
with a number the engine would misread is refused, with the reason.

- `compare a.json` plays a ruleset against the original; `compare a.json b.json`
  plays two rulesets against each other.
- `sweep` tries several values of one number:
  `sweep --path weapons.rifle.damageRoll.base --values 10,12,14,16 --cell "rosters/rifle-vs-standard/*" --target 0.5`
- `check` measures the limits in `rulesets/targets.json` and exits with code 1
  when one fails. A limit inside the interval counts as unclear, not as failed.

The lab only reports. A number that the original game shows changes only with the
owner's agreement.

## One-off tests

`test <file>` sets up a position and plays it many times. A situation file can:

- use a real map, or an empty field with walls and bushes where you put them;
- place any robots, with chosen class, health, posture, heading and ammo;
- give them fixed orders, or let a style play them;
- start from any turn of a saved replay (`"from": { "replay": "...", "turn": 3 }`);
- change rules for this test only (`"rules": { ... }`);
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
- A replay does not record which rules it was played with. `analyze` assumes the
  current ones.
