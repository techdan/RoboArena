# FOR DAN · RoboArena, explained

## What this file is

The project told to one person in plain language: what it is, how the parts fit,
why they were built that way, and what bit us along the way. It is not reference
material (the rules live in [`docs/spec.md`](docs/spec.md)). It is what you would
hear if you pulled up a chair and asked, "so how does this thing work, and what
did you learn?"

---

## The project in one breath

Two to four players each command a small squad of robots in a walled town.
Nobody moves in real time. You write your orders in private, seal them, and when
everybody has, the whole turn happens at once and you watch it as a short movie.
Then you plan again.

It is Maxis's 1991 _RoboSport_ rebuilt for friends who are never free at the same
moment (inspired by it, not affiliated with it). Picture everyone writing stage
directions in sealed envelopes, and a director who opens them all together and
films the scene.

## The machine, in six parts

| Part             | Where                                                        | Think of it as                                                                   |
| ---------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| **Engine**       | `src/engine`                                                 | A referee with a rulebook and a set of dice. Knows nothing of screens or clocks. |
| **Room service** | `server/`, hosted by `worker/`                               | The only one who ever sees everybody's envelopes.                                |
| **Planner**      | `src/planner`, `src/components/planner`                      | Your private whiteboard.                                                         |
| **Movie**        | `src/renderer3d`, `src/components/replay`, `src/lib/explain` | The replay booth, with a commentator who only knows what you know.               |
| **Sound**        | `src/audio`, `src/components/sound`                          | A foley artist who invents every noise from scratch.                             |
| **Balance lab**  | `src/sim`                                                    | A robot league that plays itself all night so we can argue with numbers.         |

The dependencies point one way. The screens may ask the engine questions; the
engine has never heard of the screens.

## One turn, start to finish

1. You tap out orders. The planner turns them into a list of orders per robot and
   keeps your draft, so a closed tab loses nothing.
2. You **lock**. The server checks every order again. The browser is a suggestion
   box, not an authority.
3. When the last player locks (or the others vote to play on without them), the
   server picks a random seed and asks the engine: given this board, these orders
   and this seed, what happens?
4. It stores the answer and replays the turn once to make sure it comes out the
   same.
5. For each player it cuts a **personal copy** containing only what that player is
   allowed to know.
6. Your browser plays it: camera, name tags, sound, then a recap of what decided
   the turn and why your shots missed.

The picture, the recap and the log are all told from one account of the turn
(`src/lib/explain/turnStory.ts`), so they cannot disagree with each other.

## The engine: a music box

The engine is **deterministic**. Same board, same orders, same seed: the same turn,
down to the byte, on any machine. Like a music box, the same cylinder always plays
the same tune.

To keep it that way, `Math.random()`, `Date.now()` and timers are banned inside
`src/engine`, and the linter enforces it. All luck comes from one small seeded
generator.

What that buys us:

- A replay is tiny: the starting board, then a seed and orders per turn.
- The server can check its own work.
- A test can say "with this seed, robot 3 dies on tick 214" and mean it.

### A match keeps its rulebook

Rules change. A match that is half played must not. Every match records a **rules
revision**:

| Revision | What arrived                                                      |
| -------- | ----------------------------------------------------------------- |
| 2        | The original's spotting rolls, and time to turn and change stance |
| 3        | The original's formations: Zap, Time Bomb, grenades               |
| 4        | The original's combat timing, read out of the old program         |
| 5        | Deploying places a robot at the start of the order, not the end   |
| 6        | RoboArena's own balance. Revision 5 lives on as "Classic"         |

The golden rule: **after release, never edit a number; add a revision.** Edit one
and every stored turn suddenly replays differently.

When the rules were made swappable (so the balance lab could try alternatives), we
first recorded fingerprints of turns played by the old code, across every revision.
The refactor was finished when all the fingerprints still matched. That is how you
rebuild an engine in flight: photograph what it does, change the insides, compare
photographs.

## Secrets: the genuinely hard part

Think of a poker dealer who holds every hand. Hiding the cards is easy. Not
_hinting_ at them is hard, and this is where we kept getting caught.

- **The helpful error message.** The movie explained missed shots: "a wall stood
  in the way". But the engine only checks for walls when there is a robot on the
  target tile; an empty tile always reports "no target". So the _reason_ announced
  that someone was hiding there. Now a shot that meets nobody you can see reads
  exactly like a shot at an empty tile.
- **The line that was missing.** The same fix has a second half: if empty tiles
  produce a "missed" line, a hidden hit must produce it too. A silence is a clue.
- **Bombs with name tags.** A blast could name the unseen robot that owned it.
- **Sound.** A noise for something you cannot see would be a perfect spy. A test
  now plays whole matches and demands that every sound has something on screen at
  the same moment and place.
- **The X that isn't there.** When an enemy slips out of sight, an X marks where
  you last saw them. The server's mark went missing when that robot then died
  unseen, so a missing X quietly told you it was dead. The cure is to draw the mark
  from what _you_ saw, not from what the world knows. Classic rules keep the
  original's habit, on purpose; the default rules have the cure.

The test that protects all of this is beautifully dumb: **move a hidden enemy
somewhere else, and nothing you are shown may change.**

## The room service: a clerk who naps

Each room is one **Cloudflare Durable Object**: a tiny private server with its own
SQLite database. Imagine a hotel where every room has its own clerk, who dozes
until someone knocks and remembers everything written in the ledger.

That napping is called hibernation, and it is why hosting a game among friends
costs next to nothing. It also has sharp edges. When the clerk wakes, memory is
blank; only the ledger and the open phone lines survive. So:

- A "ping" from your browser is answered by Cloudflare itself, without waking
  anyone.
- Who is online is rebuilt from the open connections. One case fooled us: when a
  _closing_ connection is what wakes the clerk, it is already gone from the list,
  so a player with two tabs was shown as offline. A test that runs the real Worker
  found it.

On your own computer the same code runs as an ordinary Node server with a SQLite
file (`npm run dev:all`).

### The day one row got too small

A room used to be saved as one big record holding the whole match, and each new
turn replayed the entire match to verify it. Fine for a demo. Then we measured: a
busy turn can be about 700 KB, a database row holds 8 MB, and the whole-match
replay would have hit Cloudflare's time limit around turn 25. A good long game
would have died in the middle.

Now each turn is its own row, the arena is stored once, and only the new turn is
verified. Old rooms convert themselves the next time they are saved, and the turn
rows are written before the room row, so a save cut off halfway leaves the old
room intact.

The catch to remember: **the room service cannot be rolled back** once it has
saved rooms in the new format. The old code cannot read them.

### Friends are unreliable, the game shouldn't be

A turn has no clock, so someone going on holiday could freeze a match. In three-
and four-player games the others can vote to play on; the absent squad holds still
and its owner can return at any time. You can move your seat to another device with
a one-time code, ask for a rematch from the results screen, and keep watching after
you are knocked out (seeing only what every surviving team can already see, so you
cannot whisper intelligence to a friend).

## Why these tools

- **TypeScript everywhere**, so the browser, the server and the balance lab share
  one engine and one set of types.
- **Next.js and React** for the site, running on Cloudflare Workers.
- **three.js** for the 3D board and movie.
- **Sound made in code** with the browser's Web Audio: no files to download and no
  licences to worry about.
- **zod** at the door, checking every message before it is believed.
- **Vitest** for the engine and server, plus Cloudflare's own test runner for the
  real Worker.

## The balance lab, and the map that fooled us

"The Missile robot feels weak" is an opinion. A lab that plays tens of thousands
of bot matches turns it into a number. With the original's figures, a team of four
Rifles won only about one game in three against a mixed squad, and four Missile
robots about one in four.

The first fix looked wonderful: every class landed in a healthy range. The numbers
had been chosen on one map and checked on two more. When the lab was run across
all 24, charging Missile teams were winning around 70% on the big street maps. The
fix was tuned to one neighbourhood.

So the numbers were chosen again using every map, and confirmed with fresh random
seeds that had played no part in choosing them. Two numbers changed: the Rifle
hits harder (22–29 instead of 10–17) and the Missile robot is tougher (armor 120
instead of 100).

It is still not perfect. The aim was every class winning 45–55% in every playing
style, and the result is 42–56%. We kept the target where it was and let the check
report the miss. Lessons:

- One map is an anecdote.
- Grade yourself on data you did not tune on.
- When you miss a target, say so. Moving the goalposts only hides it.

The full evidence is in [`docs/balance/tuned-rules.md`](docs/balance/tuned-rules.md).

## Bugs worth remembering

| What happened                                                        | Why                                                                   | Lesson                                                 |
| -------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------ |
| All unit tests passed and every page failed to load                  | The browser pulled in engine code the site's build could not bundle   | Tests do not build your app. Build it.                 |
| Explosions were heard half a second early                            | Sound ran on the wall clock while a busy graphics chip dropped frames | Time things by what the player sees.                   |
| Some hit sparks arrived late                                         | Shot numbers repeat, so a hit borrowed the next round's flight time   | "Unique" IDs: unique over what span?                   |
| Looking around got sluggish with the sight view on                   | Every mouse move threw away a material and rebuilt its shader         | Measure before guessing, then keep what you can reuse. |
| Windows called a port free while something was using it              | One bind on "all addresses" succeeds beside a server on `127.0.0.1`   | Ask the exact question you mean.                       |
| A deploy would have uploaded local art review images                 | The build copies all of `public/`, including files git ignores        | What git ignores, a deploy may not.                    |
| The home page announced "Turn 4" when the unwatched movie was Turn 3 | A room's status reported the turn being planned                       | Name the thing the player will actually open.          |
| After a restart mid-turn, the home page said "locked" for good       | Only the match page finished a turn left half done                    | Test a real kill: a thrown error still tidies up.      |
| The planner's odds came from the wrong rulebook                      | The rules argument had a default, so nobody noticed it was missing    | A default can hide a forgotten question. Make it ask.  |

## Pitfalls, so future you does not step in them

- Never type a rule number into the screen. Ask for the rules of _this_ match
  (`rulesFor(match.config)`), or a Classic player sees tuned numbers.
- Anything the network protocol imports must also build for the browser.
  A test guards it.
- Release the room service first, then the site, so a new page never talks to an
  old server. `npm run release` does it in that order, from a clean checkout.
- A new feature that shows information needs the hidden-enemy test before it
  ships.

## How the good work got done

- **A bug starts as a failing test.** If you cannot make it fail, you do not yet
  understand it.
- **Measure.** Pixels, milliseconds, win rates. "Looks fine" missed overlapping
  buttons more than once.
- **One writer per file.** The v1 push ran as several streams at once, like
  stations in a kitchen, each owning its own files and leaving notes for the
  others.
- **Say what you did not check.** A real iPad, the live site and whether it is fun
  with friends can only be judged by people.

## Where to go next

- [`README.md`](README.md) to run it.
- [`docs/spec.md`](docs/spec.md) for every rule and number.
- [`docs/reverse-engineering.md`](docs/reverse-engineering.md) for how the
  original's rules were recovered.
- [`docs/balance-lab.md`](docs/balance-lab.md) to run your own experiments.
- [`docs/room-service-deployment.md`](docs/room-service-deployment.md) before you
  release.
