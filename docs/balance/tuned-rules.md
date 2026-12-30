# The tuned rules (rules revision 6)

Two numbers differ from the original. One rule does too: a last-known X no longer
gives away a death the team did not see (`docs/spec.md` §7). Everything else plays
exactly as in "Classic" (revision 5). The baseline they answer is `baseline-2026-12-30.md`;
`docs/balance-lab.md` explains the bots and the terms.

| Number              | Original | Tuned | Does the original show it?                                      |
| ------------------- | -------- | ----- | --------------------------------------------------------------- |
| Rifle damage        | 10–17    | 22–29 | Not on its robot dialog; known from the program itself          |
| Missile robot armor | 100      | 120   | **Yes**: "Armor: 100" on its robot dialog, and beside the robot |

The Rifle is also the Missile robot's second gun, so the first change helps both.

It keeps the original's idea of each gun: the Rifle still fires slowest, but now
each hit counts. The Missile robot is as tough as the Burst (120), no longer as
fragile as the Auto (100), and the Rifle robot (140) still has the most armor.

## Class strength on all 24 maps

Win rate of four of one class against the standard roster, original → tuned, with
whole maps as the evidence. Measured on seeds that played no part in choosing the
numbers: 55,296 matches, 8 blocks per match-up on every map, seed `confirm`, commit
`af93125`. Every change in this table is clear after correction.

|         | rush                   | hold                   | cover                  |
| ------- | ---------------------- | ---------------------- | ---------------------- |
| Rifle   | 31.9 ±5.5 → 46.3% ±3.7 | 34.0 ±2.5 → 45.5% ±2.1 | 31.2 ±2.9 → 44.6% ±2.5 |
| Burst   | 51.9 ±6.3 → 41.9% ±5.5 | 62.5 ±2.3 → 54.6% ±2.7 | 50.2 ±4.9 → 43.2% ±4.1 |
| Auto    | 52.3 ±5.8 → 44.6% ±5.4 | 63.4 ±2.7 → 56.4% ±2.7 | 50.0 ±5.0 → 42.6% ±4.7 |
| Missile | 27.0 ±7.0 → 44.5% ±6.1 | 28.8 ±2.3 → 43.8% ±2.8 | 25.5 ±2.4 → 43.4% ±1.9 |

- Averaged over the styles, the classes now win 45% (Rifle), 47% (Burst), 48%
  (Auto) and 44% (Missile). Before, it was 32, 55, 55 and 27%.
- Four of one class now usually does a little worse than the mixed standard
  roster. That is a good place to be: a mixed team is worth building. It also means
  that not every number can reach 50%.
- **The aim of 45-55% in every style is missed** by up to 3 points: the result is
  42-56%. Burst and Auto are 11-13 points stronger when both sides wait than when both
  charge, before and after, and neither of these two numbers changes that.

**The marker rule does not move the balance.** The table was first measured without it,
at commit `8f5165a`, on the same seeds. With it, no win rate differs by more than 1.2
points, well inside the intervals, and the original's side came out identical.

It does shorten matches between two waiting sides, by 0.3-0.6 turns, and 2.5-3.5% of
them now have no winner after 30 turns, instead of 4.2-4.7%. The bots go by the
markers, so they now keep looking for an enemy that died unseen and stop looking for
one they saw destroyed. Which of the two shortens matches was not measured.

A table below that does not mention the markers was measured without the rule.

What each number does, in points of win rate (rush / hold / cover, seed `release`):

|         | Rifle damage alone                   | Armor 120 on top of it            |
| ------- | ------------------------------------ | --------------------------------- |
| Rifle   | +16.4 ±3.0 / +12.8 ±2.0 / +16.0 ±2.2 | -2.8 ±1.0 / -2.2 ±0.9 / -1.9 ±0.9 |
| Burst   | -6.5 ±1.8 / -5.2 ±1.3 / -4.8 ±1.2    | -2.9 ±0.6 / -2.2 ±1.1 / -2.4 ±0.9 |
| Auto    | -5.5 ±1.8 / -4.4 ±0.8 / -5.5 ±1.3    | -2.9 ±0.7 / -2.4 ±1.1 / -1.8 ±0.8 |
| Missile | +10.1 ±2.4 / +8.4 ±1.4 / +9.6 ±1.9   | +7.6 ±1.3 / +6.0 ±1.9 / +8.1 ±1.7 |

Armor lowers the other classes because the standard roster they face contains a
Missile robot too.

### Maps that still favour or punish a class

Taking each class on each map, all styles together, 40 of 96 results were outside
35-65% with the original's numbers. Six are now, and all of them are too weak:

| Map and class        | Win rate   |
| -------------------- | ---------- |
| Rubble Six, Burst    | 26.7% ±6.6 |
| Suburb Four, Burst   | 31.9% ±7.6 |
| Suburb Five, Auto    | 34.2% ±6.7 |
| Rubble One, Missile  | 34.7% ±6.1 |
| Rubble Five, Missile | 34.7% ±5.9 |
| Computer Five, Burst | 34.9% ±6.0 |

Taking each style on its own, 49 of 288 are outside, down from 153. These figures
have wide intervals (±3 to ±15), so some are chance. The strong ones are:

- **Missile, charging, on large maps with long streets:** Suburb Five 70%, Suburb
  Four 68%, Computer Four 67%.
- **Auto:** Rubble Four charging 71%, Rubble One waiting 70%, Rubble Five charging
  70%, Suburb One waiting 65%.
- **Burst:** Rubble One and Rubble Eight, both waiting, 66%.

The weak ones, all under 35%:

| Class   | rush                                                                                     | hold         | cover                                                      |
| ------- | ---------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------- |
| Rifle   | Rubble Four, Rubble Five                                                                 | Suburb Eight | Suburb Four, Computer Five                                 |
| Burst   | Rubble Three and Six; Suburb Four, Five, Seven and Eight; Computer Four, Seven and Eight | none         | Rubble Four and Six; Suburb Four and Six; Computer Five    |
| Auto    | Rubble Three; Suburb Four, Five, Seven and Eight; Computer Four and Seven                | none         | Rubble Three and Six; Suburb Five; Computer Five and Eight |
| Missile | Rubble Two, Four, Five and Eight; Suburb One and Two; Computer One and Three             | Rubble One   | none                                                       |

On Suburb Four with the seeds of the review (`coordinator-check`), four Missile
robots go from 53 to 70% ±7 in `rush`, from 32 to 56% ±12 in `hold` and from 20 to
33% ±7 in `cover`. Both numbers push the charging team up there: 54% with the
original's, 63% with the Rifle alone, then 69, 70 and 74% with armor 110, 120 and 130.

## Class against class, on Rubble Two

38,160 matches in 30 blocks per match-up with the other suites, seed `release`:

|                  | rush            | hold            | cover           |
| ---------------- | --------------- | --------------- | --------------- |
| Burst vs Rifle   | 89% → 54% ±4.1  | 75% → 56% ±4.5  | 75% → 53% ±4.7  |
| Auto vs Rifle    | 89% → 55% ±4.8  | 74% → 58% ±4.3  | 73% → 54% ±3.8  |
| Missile vs Rifle | 21% → 37% ±4.7  | 38% → 48% ±5.2  | 34% → 44% ±3.3  |
| Auto vs Burst    | 50% (unchanged) | 54% (unchanged) | 51% (unchanged) |
| Missile vs Burst | 5% → 36% ±4.3   | 23% → 41% ±4.8  | 27% → 51% ±5.4  |
| Missile vs Auto  | 7% → 46% ±5.3   | 26% → 41% ±4.7  | 27% → 47% ±3.7  |

Rubble Two is one of the harder maps for charging Missile teams: against the
standard roster they win 38% ±4.0 there, and 45% over all maps.

## Home corners

All 24 maps together, equal teams, original → tuned on the same seeds (`release`, 8
blocks). Even is 50%:

|       | NW                | NE                | SE                | SW                |
| ----- | ----------------- | ----------------- | ----------------- | ----------------- |
| rush  | 53.3 → 55.6% ±6.0 | 46.3 → 45.9% ±6.4 | 49.4 → 48.7% ±5.9 | 51.0 → 49.9% ±4.5 |
| hold  | 51.6 → 51.3% ±2.8 | 51.1 → 51.1% ±2.8 | 47.4 → 48.2% ±2.3 | 49.9 → 49.4% ±2.9 |
| cover | 51.4 → 51.8% ±7.3 | 51.1 → 50.6% ±6.8 | 45.4 → 46.4% ±5.7 | 52.0 → 51.2% ±4.7 |

The tuned rules do not move the corners. Rubble Two alone stays lopsided: in `rush`
NW wins 74% ±7.3 before and 76% ±6.1 after.

## What does not change

| Equal teams on Rubble Two             | Original          | Tuned             |
| ------------------------------------- | ----------------- | ----------------- |
| Turns to finish (rush / hold / cover) | 2.2 / 7.4 / 2.6   | 2.2 / 6.8 / 2.7   |
| No winner within 30 turns             | 1.1 / 4.4 / 0.8%  | 0.8 / 1.7 / 1.4%  |
| Blast damage to own side per match    | 7.5 / 19.5 / 25.6 | 6.8 / 21.1 / 24.8 |

Measured with the marker rule (seed `release`, 2,160 matches, commit `99a77aa`). None
of these changes is proven after correction. Waiting matches come closest: they end
0.6 turns ±0.5 sooner.

Cover, posture and scan distance stay worth using, and the better style wins as
often as before. One thing to watch, not proven after correction: for the patient
style, explosives went from no effect (50%) to slightly harmful (43% ±5.1).

## Three and four players

Matches between four players end sooner under the tuned rules when they charge or wait.
The other rows point the same way but are not proven. All 24 maps, with the marker rule
(seed `teams`, 8 blocks on every map, 9,216 matches, commit `99a77aa`), original →
tuned. † is proven after correction:

| Equal teams  | Turns to finish         | No winner within 30 turns |
| ------------ | ----------------------- | ------------------------- |
| Three, rush  | 3.9 ±0.5 → 3.6 ±0.5     | 1.4 ±1.1 → 0.7% ±0.7      |
| Three, hold  | 9.7 ±0.7 → 9.0 ±0.7     | 6.4 ±1.4 → 4.9% ±2.2      |
| Three, cover | 4.5 ±0.7 → 3.8 ±0.6     | 4.0 ±1.7 → 2.0% ±0.9      |
| Four, rush   | 4.8 ±0.6 → 4.3 ±0.5 †   | 2.0 ±0.9 → 1.4% ±1.0      |
| Four, hold   | 14.5 ±1.1 → 12.5 ±1.0 † | 16.3 ±3.5 → 8.9% ±2.7 †   |
| Four, cover  | 6.3 ±1.0 → 5.4 ±0.8     | 6.4 ±2.6 → 3.6% ±2.0      |

This is the marker rule at work, not the Rifle or the armor. Without it the same seeds
gave 14.2 turns and 16.4% for four waiting players, and none of these changes was
proven. Bots follow the markers closely; how much people do is not known.

## How the numbers were chosen

The first choice was made on Rubble Two alone: 22 for the Rifle and 130 armor. That
map is not typical, so the choice was made again on all 24.

"Outside" adds up how far the 12 averages (four classes, three styles) lie outside
45-55%, in points. "Lopsided" counts results outside 35-65% for one class on one map.

| Rifle | Armor | Outside, seed `release` | Outside, seed `pool-2` | Lopsided (`release` / `pool-2`) |
| ----: | ----: | ----------------------: | ---------------------: | ------------------------------: |
|    22 |   100 |                    34.3 |                        |                          11 / – |
|    22 |   110 |                    23.1 |                        |                           5 / – |
|    22 |   120 |                **16.0** |               **19.3** |                           5 / 8 |
|    22 |   130 |                    17.2 |                   21.7 |                           6 / 6 |
|    26 |   100 |                    36.0 |                        |                           8 / – |
|    20 |   120 |                         |                   25.1 |                          – / 10 |
|    23 |   120 |                         |                   26.7 |                           – / 8 |
|    24 |   120 |                         |                   24.5 |                           – / 7 |
|    24 |   110 |                         |                   27.8 |                           – / 9 |

(8 blocks per match-up on every map for `release`, 4 for `pool-2`.)

- **The Rifle alone is not enough.** With the Rifle at 22, four Missile robots win
  36-37%; at 26 they win 36-44%, and four Rifles already win 65% when both sides
  wait.
- **The Rifle has a cliff between 22 and 23.** Four Rifles go from 43% to 58% in
  `hold`, while Burst falls to 37-40% in the other two styles. 22 is the highest
  value below it.
- **Armor 120 or 130 makes little difference.** 120 was ahead on both sets of seeds,
  by less than the noise. It is the smaller change to a number the original shows,
  which decided it.

Tried on Rubble Two only and dropped: more missiles, faster launching and better
Missile accuracy did almost nothing. Weakening the Auto and Burst instead needed five
numbers, and the styles disagreed about the result (32-66%).

### A third number does not reach the aim either

Under the two tuned numbers, tried on Suburb Four, Rubble Six and Computer Four, where
charging Bursts and Autos are weakest (21-26%):

- Two missiles instead of three, or no damage lost beyond 12 tiles: no change for them.
- A missile range of 12 tiles (tried on Suburb Four): no change for charging Missile
  teams, because the bots only launch from that close anyway.
- Weaker missile blasts: up to 4 points for Burst and 7 for Auto.

So weaker blasts were played on all 24 maps, on the seeds of `pool-2`:

| Added to the Rifle at 22                                | Outside | Lowest and highest | Lopsided |
| ------------------------------------------------------- | ------: | ------------------ | -------: |
| Armor 120 (the tuned rules)                             |    19.3 | 40.2-56.9%         |        8 |
| Armor 120, missile 50-81 at the center, 30-45 beside it |    19.5 | 40.5-57.6%         |        6 |
| Armor 130, missile 40-71 at the center, 20-35 beside it |    12.5 | 42.7-57.7%         |        3 |

(Originally 60-91 and 40-55.) The last one comes closer, but still misses, changes four
values instead of two, and makes a missile weaker than a grenade (45-76 and 25-40).

## The default scan distance: 12

The planner used to suggest 18, the least accurate setting there is. It now suggests
12 for the three guns, under both rulesets. A style that always scans to a fixed
distance does this well against the same style at 18, on all 24 maps under the tuned
rules with the marker rule (seed `scan`, 8 blocks per match-up on every map, 27,648
matches, commit `99a77aa`):

|        | 10         | 12             | 14         |
| ------ | ---------- | -------------- | ---------- |
| rush   | 53.7% ±3.1 | **57.5% ±2.1** | 56.1% ±2.5 |
| hold   | 55.7% ±3.3 | 57.4% ±2.5     | 59.4% ±1.9 |
| cover  | 59.3% ±2.6 | 57.9% ±2.3     | 55.7% ±2.1 |
| novice | 61.0% ±3.1 | **64.1% ±4.0** | 62.7% ±3.0 |

All three beat 18. The first write-up said 10, from Rubble Two alone. 12 is the safer
default:

- Averaged over the three real styles it wins at least 51% on every map. 10 falls to
  48-49% on four: Computer Four, Suburb Three, Suburb Four and Suburb Seven.
- 12 was picked out on eight maps. On the other 16 it is ahead again: 58.1% against
  56.9% for 10 and 57.7% for 14.
- The lead is small and not proven on average: +1.4 points ±1.7 over 10, and +0.6
  ±1.8 over 14.

**Classic agrees.** The same runs with the original's numbers (seed `scan`, 27,648
matches, commit `99a77aa`) also put 12 ahead of 18 in every style:

|        | 10         | 12             | 14         |
| ------ | ---------- | -------------- | ---------- |
| rush   | 53.9% ±2.9 | **57.5% ±2.4** | 56.2% ±1.9 |
| hold   | 56.6% ±3.1 | 59.5% ±2.0     | 60.9% ±2.5 |
| cover  | 59.4% ±2.9 | 58.1% ±2.3     | 55.6% ±2.4 |
| novice | 61.3% ±2.8 | **64.4% ±2.9** | 62.6% ±2.6 |

Averaged over the three real styles, 12 wins at least 52% on every map there too; 10
falls to 45% on Suburb Four.

Shorter distances are a real risk. On those first eight maps, without the marker
rule, 4 tiles won 33-38% in every style, because the robot ignores everything further away; on Suburb Four it won
10%. Between 10 and 14 it matters little, so a good default takes most of the burden
off a new player.

This is a suggestion the planner makes, not a rule: it changes no match by
itself. It is for the three guns. The bots pick the distance for missiles and
grenades by other means, so those were not tested and should stay as they are.
Two screenshots of the original's dialog show 17 for a Rifle and 6 for a missile
launcher, but not whether the player had moved the slider, so its own defaults
are unknown.

## Considered and left alone

- **Explosives.** Friendly fire takes 7-11% of blast damage when players check
  who is in the blast. The planner's warnings will do more than a rule change.
- **Corners.** They even out over all 24 maps (table above). The maps that favour a
  corner need a map fix, or random seats, not a rule.
- **Rubble Two.** `check` fails its limit of 40-60% for charging Missile teams on this
  one map (34% ±5.8). The pooled limits of 45-55% are neither passed nor failed: with
  4 blocks per map the intervals are too wide to tell.
- **Match length.** `check` fails this limit too. Aggressive matches on Rubble Two
  take 2.2 turns, under the lab's own lower limit of 2.5 (`rulesets/targets.json`),
  with either ruleset. Making them longer means weakening every gun, a much larger
  change that should wait until people have played.
- **Waiting is the strongest style**, before (it wins 78-96%) and after (79-95%).
  Bots do not try to break a camper, so people should confirm this before any
  rule changes.

## Limits

The limits of the baseline apply here too: these are bots, with the Standard
formation and 15-second turns. Class strength, corners and scan distances of 10 to 14
were measured on every map; habits and match-ups between two single classes only on
Rubble Two. Zap, Time Bombs, Self Destruct and Beginner were not measured.
