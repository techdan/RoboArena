# RoboArena

A turn-based tactics game for two to four friends. Each player commands a squad of
robots in a walled town. You write your orders in private; when everyone has
locked theirs, the whole turn happens at once and you watch it as a short movie.
Then you plan the next one. Nobody has to be online at the same time.

RoboArena is inspired by Maxis's _RoboSport_ (1991) and is not affiliated with it.

## How a match goes

1. One player creates a room and shares its six-character code. Others join, pick
   a name, a colour and a home corner, and mark themselves ready. No accounts.
2. The host starts. Each player gives their robots orders for the next 15 seconds
   of game time: where to move, how to stand, where to aim, where to watch. On the
   first turn that begins with placing them in the home corner.
3. **Lock orders.** When everyone has, the server resolves the turn.
4. Watch the movie. A recap says what decided the turn and why your shots missed.
5. Repeat until only one squad has robots left.

The last squad with a living robot wins; if none is left, it is a draw. The
results screen also scores each squad (150 per surviving robot, plus 400 for
having any) without changing who won.

## What is in the game

- **Matches:** two to four players, free for all. 24 maps from three towns.
  Melee (four robots each) or Battle (six). Beginner formation shows every enemy;
  Standard hides them until seen and adds grenades, a Zap command and one Time
  Bomb per squad.
- **Rules:** RoboArena's own balance, or "Classic" with the original's numbers.
- **Robots:** Rifle, Burst, Auto and Missile.
- **Orders:** move, aim and fire, scan and fire, stand, duck or crouch, face a
  direction, Zap, Time Bomb, Self Destruct.
- **Planning help:** views of danger, coverage and sight, tile details, blast
  warnings, cards for enemies you have seen, rehearsal, undo, a Boot Camp page and
  a Field Guide. The help informs; it never picks the move for you.
- **The movie:** a camera that follows the action, name tags and hit call-outs,
  sound, a recap and a readable log, step, scrub and 0.5x to 4x speed.
- **Friends who come and go:** turns have no deadline. In three- and four-player
  matches the others can vote to play on without someone. A seat can move to
  another device with a one-time code. Rematch from the results screen. A player
  who is knocked out can keep following.
- **Secrets stay secret:** the server sends each player only what that player's
  robots are allowed to know.

It runs in a desktop browser (at least 900 px wide) or on an iPad held landscape
(at least 1024 px).

## Status

The v1 game is built. Releasing it is a separate, manual step: merging does not
deploy anything. Checks that need a person are still open: a physical iPad, the
deployed site over two real networks, and how it feels to play with friends. See
[the release checklist](docs/phase12-release-candidate.md) and
[the plan](docs/implementation-plan.md).

Not in v1: computer opponents, alliances, Stealth robots, sports other than
Survival, pass-and-play on one device, phones.

## Quick start

You need Node 22.13 or later in the 22 line, or Node 24 or later: the local room
service uses the built-in SQLite, and ESLint asks for the same. (The packages behind
`npm run test:worker` ask for 22.19; those tests also pass on 22.15.)

```sh
npm ci
npm run dev:all
```

That starts the site on <http://localhost:3000> and the room service on port 3001.
For a second player on the same computer, open <http://127.0.0.1:3000>: it has its
own saved seat. `Ctrl+C` stops both. If the ports are taken, set `UI_PORT` and
`ROOM_PORT`. On Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`.

## Checks

```sh
npm test               # engine, server, planner and script tests
npm run test:worker    # the real room Worker and Durable Object
npm run typecheck
npm run lint
npm run format:check
npm run build
```

Browser specs and their baselines are kept in `tests/` but are not run at present;
check screens by hand.

## Tools

- **Balance lab:** bots play thousands of matches to show what a rule number does.
  `npm run sim -- --help`, and [the guide](docs/balance-lab.md).
- **Scenario runner:** replay a set-up situation without a browser.
  [Guide](docs/scenario-runner.md):

  ```sh
  npm run scenario -- run scenarios/wall-blocked-shot.json --out out/scenarios/wall
  ```

- **Release:** `npm run release` deploys the room service, then the site, after
  checking the tree. Read [the deployment guide](docs/room-service-deployment.md)
  first: a released room service cannot safely be rolled back.

## Built with

- TypeScript (strict), Next.js 16, React 19, Tailwind CSS v4, lucide-react
- three.js for the 3D planning board and turn movie; PixiJS and GSAP only for the
  2D view used when a browser has no WebGL2
- Sound generated in code and played with Web Audio: no audio files
- zod for checking messages; Vitest for tests
- Cloudflare Workers: the site through OpenNext, and a room service with one
  SQLite-backed Durable Object per room and hibernatable WebSockets
- Node, `ws` and SQLite for the same room service on your own computer

## Where things live

| Path                                   | What is in it                                       |
| -------------------------------------- | --------------------------------------------------- |
| `src/engine/`                          | The deterministic rules: turns, combat, replays     |
| `src/planner/`, `src/components/`      | Turning clicks into orders, tactical views, screens |
| `src/renderer3d/`, `src/renderer/`     | The 3D scenes, and the 2D view                      |
| `src/lib/`                             | Network protocol, setup, maps, help, turn summaries |
| `src/audio/`                           | Sound effects made in code                          |
| `src/sim/`, `rulesets/`, `situations/` | The balance lab and its inputs                      |
| `src/scenario/`, `scenarios/`          | The scenario runner and its inputs                  |
| `src/app/`                             | Web pages (`page.dev.tsx` files are developer-only) |
| `server/`                              | The room service: rooms, turns, what each may see   |
| `worker/`                              | Its Cloudflare host                                 |
| `scripts/`, `tools/`                   | Release and development scripts; research tools     |
| `docs/`, `tasks/`, `references/`       | Rules, plans and evidence                           |

A local, ignored `RoboSport (1991)/` folder holds the original game for research.
Its art and sound are never shipped.

## Design facts worth knowing

- **Deterministic:** all luck comes from a seeded generator, so a starting state,
  seeds and orders replay byte for byte.
- **A match keeps its rules:** each records a rules revision, so changing the game
  never changes a match already under way.
- **Robots do not collide:** they can pass through and share a tile.

## Documentation

- [`docs/spec.md`](docs/spec.md): every rule and number. Start here.
- [`FORDAN.md`](FORDAN.md): how the project works and why, in plain language.
- [`docs/implementation-plan.md`](docs/implementation-plan.md): phases and status.
- [`docs/reverse-engineering.md`](docs/reverse-engineering.md): how the original's
  rules were recovered.
