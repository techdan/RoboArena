# The tuned rules (rules revision 6)

Two numbers differ from the original. Everything else plays exactly as in
"Classic" (revision 5). The baseline they answer is `baseline-2026-12-30.md`;
`docs/balance-lab.md` explains the bots and the terms.

| Number              | Original | Tuned | Why                                               |
| ------------------- | -------- | ----- | ------------------------------------------------- |
| Rifle damage        | 10–17    | 22–29 | Four Rifles won 20-36% against the standard roster |
| Missile robot armor | 100      | 130   | Four Missile robots won 12-26%                    |

The Rifle is also the Missile robot's second gun, so the first change helps both.

It keeps the original's idea of each gun: the Rifle still fires slowest, but now
each hit counts. The Missile robot is no longer as fragile as the Auto, though
the Rifle robot (140) still has the most armor.

## What changes

Win rate of the first roster, from 38,160 matches on the same seeds under both
rulesets (30 blocks per match-up, seed `release`, commit `4e032fa`):

|                     | rush            | hold            | cover           |
| ------------------- | --------------- | --------------- | --------------- |
| Rifle vs standard   | 20% → 39% ±4.8  | 36% → 41% ±4.7  | 32% → 44% ±4.4  |
| Burst vs standard   | 59% → 42% ±5.3  | 64% → 52% ±4.7  | 51% → 45% ±3.7  |
| Auto vs standard    | 57% → 42% ±3.3  | 61% → 55% ±5.0  | 52% → 46% ±4.3  |
| Missile vs standard | 12% → 41% ±3.9  | 25% → 42% ±5.8  | 26% → 46% ±4.9  |
| Burst vs Rifle      | 89% → 54% ±4.1  | 75% → 56% ±4.5  | 75% → 53% ±4.7  |
| Auto vs Rifle       | 89% → 55% ±4.8  | 74% → 58% ±4.3  | 73% → 54% ±3.8  |
| Missile vs Rifle    | 21% → 41% ±4.2  | 38% → 52% ±4.9  | 34% → 49% ±4.4  |
| Auto vs Burst       | 50% (unchanged) | 54% (unchanged) | 51% (unchanged) |
| Missile vs Burst    | 5% → 43% ±4.6   | 23% → 44% ±4.3  | 27% → 53% ±5.0  |
| Missile vs Auto     | 7% → 50% ±5.2   | 26% → 45% ±3.5  | 27% → 51% ±4.3  |

- The spread shrinks from 5-89% to 39-58%, and all three styles agree on the
  direction. Of the 27 match-ups that contain a changed robot, 24 moved clearly
  after correcting for the 431 numbers compared.
- Four of one class now usually does a little worse than the mixed standard
  roster. That is a good place to be: a mixed team is worth building.
- On two other maps (12 blocks each) the four classes against the standard
  roster go from 18-69% to 37-63% (Suburb One) and from 22-65% to 42-60%
  (Computer Six).

## What does not change

| Equal teams                          | Original         | Tuned            |
| ------------------------------------ | ---------------- | ---------------- |
| Turns to finish (rush / hold / cover) | 2.2 / 7.4 / 2.6 | 2.2 / 7.3 / 2.8 |
| No winner within 30 turns            | 1.1 / 4.4 / 0.8% | 0.6 / 5.6 / 1.4% |
| Blast damage to own side per match   | 7.5 / 19.5 / 25.6 | 7.1 / 20.2 / 25.5 |

Cover, posture and scan distance stay worth using, and the better style wins as
often as before. Two things to watch, neither proven after correction:

- For the patient style, explosives went from no effect (50%) to slightly
  harmful (44% ±5.4).
- Four careful players took longer to finish: 7.4 turns instead of 5.5.

## How the numbers were chosen

1. **One number at a time.** Raising the Rifle's damage lifted it in every style.
   So did armor for the Missile robot. More missiles, faster launching and better
   accuracy did almost nothing for it.
2. **Whole packages.** Weakening the Auto and Burst instead needed five numbers
   and the styles disagreed about the result (32-66%), so it was dropped.
3. **Fine steps, twice.** Rifle 22, 24 and 26 with armor 130 or 140 were compared
   on one set of seeds: 24 with 130 came closest to even (4.6 points away on
   average). Then 22, 23 and 24 with 130 on fresh seeds: there 22 did (4.1
   points). From 23 up, the Rifle beats the Auto in the patient style, so its
   weakness turns into a strength. 22 also changes the original least.

22 and 24 are close enough that people's play should decide between them. If the
Rifle still feels weak, 24 is the next value to try.

## The default scan distance: 10

The planner now suggests 18, the least accurate setting there is. Under the tuned
rules, a style that always scans to a fixed distance does this well against the
same style at 18:

| Distance | rush           | hold       | cover          | novice         |
| -------: | -------------- | ---------- | -------------- | -------------- |
|        4 | 43.3% ±7.8     | 40.6% ±7.2 | 46.5% ±4.7     | 46.9% ±6.2     |
|        6 | 54.8% ±5.9     | 47.1% ±5.7 | 56.5% ±5.6     | **58.8% ±5.5** |
|        8 | 57.9% ±6.4     | 49.2% ±8.5 | **56.3% ±3.9** | **59.4% ±4.0** |
|       10 | **60.2% ±6.2** | 56.0% ±5.6 | **60.8% ±5.5** | **64.2% ±7.2** |
|       12 | **62.7% ±6.5** | 52.5% ±6.1 | **57.7% ±5.0** | **60.6% ±6.5** |
|       14 | 56.3% ±6.6     | 53.5% ±5.6 | 56.0% ±5.8     | 59.0% ±8.4     |

Bold marks a clear effect after correction. 10 is best or second best in every
style and helps new players most, who are the ones who leave a default alone.
For `hold` it leans the same way without being proven.

The setting stays a real choice at both ends: 4 is worse than 18, because the
robot ignores everything further away. Between 8 and 14 it matters little, and a
bot that picks a distance for every scan does only slightly better than one that
always uses 10 (52.5% ±4.8, 54.9% ±4.8, 50.1% ±3.9). So a good default takes most
of the burden off a new player.

This is a suggestion the planner makes, not a rule: it changes no match by
itself. It is for the three guns. The bots pick the distance for missiles and
grenades by other means, so those were not tested and should stay as they are.
Two screenshots of the original's dialog show 17 for a Rifle and 6 for a missile
launcher, but not whether the player had moved the slider, so its own defaults
are unknown.

## Considered and left alone

- **Explosives.** Friendly fire takes 7-11% of blast damage when players check
  who is in the blast. The planner's warnings will do more than a rule change.
- **Corners.** They even out over all 24 maps (46-54% with the tuned rules, 8
  blocks per match-up). The maps that favour a corner need a map fix, or random
  seats, not a rule.
- **Match length.** This is the one limit that `check` fails. Aggressive matches on Rubble Two take 2.2 turns, under the
  lab's own lower limit of 2.5 (`rulesets/targets.json`), with either ruleset.
  Making them longer means weakening every gun, a much larger change that should
  wait until people have played.
- **Waiting is the strongest style**, before (it wins 78-96%) and after (80-95%).
  Bots do not try to break a camper, so people should confirm this before any
  rule changes.

## Limits

The limits of the baseline apply here too: these are bots, mostly on one map,
with the Standard formation and 15-second turns. Zap, Time Bombs, Self Destruct
and Beginner were not measured.
