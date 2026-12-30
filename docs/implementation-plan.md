# RoboArena Implementation Plan

This is the action-focused execution roadmap from "engine primitives exist" to "v1 ships". It complements but does not replace `docs/spec.md` (the canonical current spec / constants) or `docs/priority-tests.md` (empirical research log). `docs/initial-plan.md` is historical planning context only.

**Audience**: any agent (human or AI) picking up a phase cold. Each phase is self-contained enough to execute independently once dependencies land.

> **State on 2026-12-30 (v1 release).** Phase text below records what each phase
> planned and did at the time. Where it differs from the code, an **As built**
> note says so, and the summary table in §17 gives today's status.

**Main-game scope reminder (Phases 1-12.5)**: 2-4 humans on separate
internet-connected devices play free-for-all Survival, with one Team and one
unique Side per player. There is no AI. Three postures (Upright, Ducking,
Crouching) remain in scope. Hot-seat play, multiple Teams on one Side/alliance
logic, Stealth, and every non-Survival sport begin only after the online
free-for-all v1 gate. Reserved enum/catalog data for deferred modes must not
create v1 implementation dependencies.

**MVP trim decisions**:

- Internet-room Survival is the v1 finish line: 2, 3, or 4 human players,
  separate devices, one Team per player, and unique Sides (1v1, 1v1v1, or
  1v1v1v1). Hot-seat and allied/multi-Team Sides move to v2.
- Import the arenas from the verified row-major `.TWN` MAP payloads. As built,
  all 24 are imported and selectable. Generate home rectangles with the exact dimension thresholds in
  `src/engine/arena.ts`; Dock is off-field state.
- Hit/damage lock at fire time. Exact projectile travel duration is renderer
  presentation tuning and no longer blocks the deterministic gameplay engine.
- Scan & Fire duration, reacquisition loop, maximum-distance filter, and named
  repeat intervals are path-confirmed. Seconds is duration only and no separate
  numeric scan-length/target-speed term reaches live fire. Equal adjusted
  distances prefer higher scan-sight strength, then canonical candidate order.
- v1 includes durable asynchronous turns: private planning, ready/lock status,
  leave-and-return room recovery, independently watched resolved turns,
  deterministic replay, and a concise post-turn causality log. Accounts, push
  notifications and production observability remain post-v1. (As built, a
  guarded release script and a Field Guide are part of v1.)

---

## 1. Architecture overview

**As built (2026-12-30).** The diagrams below leave out `src/renderer3d/`
(three.js, which draws the planner board and the movie; `src/renderer/` is the
2D fallback), `src/audio/` and `src/planner/intel/`. A recorded turn stores its
seed, orders, events and digests, and which rules a match uses depends on
`config.rulesRevision`.

**Current local profile through Phase 12.2**:

```text
Browser (one Team/player)                    Authoritative room service
┌──────────────────────────────┐            ┌────────────────────────────┐
│ Next.js/React UI             │            │ server/ room phase machine │
│ ├─ planner: own draft orders │──WSS──────▶│ validate + lock orders     │
│ ├─ renderer: authorized movie│◀──WSS──────│ visibility projection      │
│ └─ net: room/rejoin protocol │            │ canonical replay/state     │
└──────────────┬───────────────┘            └──────────────┬─────────────┘
               │ shared pure helpers                         │ only resolver
               ▼                                             ▼ authority
        ┌─────────────────────────────────────────────────────────────┐
        │ src/engine/ — pure deterministic TypeScript, no I/O         │
        │ resolveTurn(MatchState, all TurnOrders, seed)               │
        │   → { nextState, ResolutionEvent[] }                        │
        └─────────────────────────────────────────────────────────────┘
```

**Phase 12.5 deployed profile**:

```text
Browser (one Team/player)
  UI <-- pages/assets -- roboarena (Next.js/OpenNext Worker)
  commands and private projections
           | WebSocket
           v
  roboarena-rooms (routing Worker)
           |
           v
  RoomObject named by room code (one Durable Object per room)
    RoomService + protocol handler + deterministic resolver
    built-in SQLite: room/match/orders/results/replay

src/engine/ remains the pure deterministic resolver in both profiles.
```

Phase 12.5 replaces only the production transport, concurrency, and storage
boundaries. The local `ws`/SQLite profile remains useful for zero-setup
development and tests; neither profile changes engine or match semantics.

**Boundary rules** (enforced by directory layout, later by ESLint config):

- `src/engine/` imports nothing from any other `src/` directory. No React, no DOM, no `Math.random`, no `Date.now`, no `window`. Pure deterministic TS.
- `src/renderer/` imports `engine/` types and consumes `ResolutionEvent[]`. Doesn't run the engine itself.
- `src/planner/` imports `engine/` types and produces `TurnOrders`. May call lightweight engine helpers (path validity, scan-cone math) but does not run a full turn.
- `src/app/`, `src/components/` are React UI. They orchestrate planner/renderer.
- `src/lib/net/` owns the versioned room protocol plus transport adapters. The
  server-side command handler is authoritative: clients never resolve shared
  turns or receive opponents' unsubmitted plans or hidden state. Room objects
  send only authorized participant-specific projections.

**Determinism contract**: every probabilistic decision in the engine goes
through a seedable RNG (`createRng(seed)`). Replay =
`{ initialMatchState, turns: { seed, orders }[] }` → identical event stream on
any machine.

---

## 2. Repository layout

**Developer tooling addition (2026-09-06): implemented.** The local
[headless scenario runner](scenario-runner.md) loads small JSON arena/robot
setups, runs canonical orders through the existing resolver, asserts per-turn
state/events, and exports verified canonical replays. Three saved regressions
cover movement timing, wall-blocked fire, and friendly missile blast damage.
This does not close Phase 12.2's manual browser/iPad or room lifecycle gates;
scenario-to-UI loading and room-service automation remain separate follow-ups.

**As built (2026-12-30).** The tree below is the original plan. `src/ai/`,
`src/app/setup/` and `src/app/replay/` were never created, and replay helpers are
in `src/lib/replays/`. Added since: `src/renderer3d/`, `src/audio/`, `src/sim/`,
`src/scenario/`, `server/`, `worker/`, `scripts/` and `rulesets/`. The README has
the current map.

```
RoboArena/
├── src/
│   ├── engine/             pure-TS simulation (Phase 1-5)
│   │   ├── constants.ts
│   │   ├── types.ts
│   │   ├── rng.ts
│   │   ├── geometry.ts
│   │   ├── movement.ts
│   │   ├── firing.ts
│   │   ├── blast.ts
│   │   ├── catalog.ts
│   │   ├── resolver.ts             (Phases 2-4)
│   │   ├── visibility.ts           (Phase 4)
│   │   ├── replay.ts               (Phase 5)
│   │   ├── index.ts
│   │   └── *.test.ts
│   ├── renderer/           PixiJS arena & movie player (Phase 6-7)
│   ├── planner/            turn-programming logic (Phase 9-10)
│   ├── ai/                 (deferred — AI = post-v1)
│   ├── lib/
│   │   ├── arenas/         generated row-major data for all 24 original arenas
│   │   ├── net/            v1 WebSocket room client + shared protocol
│   │   └── replay/         save/load helpers for browser
│   ├── app/                Next.js 16 routes
│   │   ├── setup/
│   │   ├── match/[id]/
│   │   ├── replay/[id]/
│   │   └── layout.tsx
│   └── components/         React UI components
├── server/                 v1 authoritative room + resolver service
├── docs/                   specs and plans
├── references/             source matrix
├── tests/                  empirical-test plan
└── public/                 static assets
```

Some directories don't exist yet — they appear in their phase. The plan says where things go before they're built.

---

## 3. Tooling & CI

**As built (2026-12-30).** `.github/workflows/ci.yml` runs typecheck, lint,
format check, tests, the room Worker tests, the OpenNext build, the production
route check and a room Worker bundle dry run. The sketch below is the early
version.

| Concern      | Choice                                                                                               | Rationale                                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language     | TypeScript 5.6 strict                                                                                | Already configured. `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `isolatedModules`, ESM throughout.                                            |
| Test runner  | Vitest 4.1                                                                                           | Already configured. Fast, ESM-native, plays well with pure-TS engine.                                                                                       |
| Linter       | ESLint (flat config)                                                                                 | Standard for Next.js; large plugin ecosystem; widely understood by AI coding agents.                                                                        |
| Formatter    | Prettier                                                                                             | Standard. `format:check` in CI is enough for v1; pre-commit hooks are optional later.                                                                       |
| E2E test     | Retained Playwright specs (automation paused)                                                        | Specs/baselines remain available, but package scripts and CI execution are disabled; current UI validation is manual browser/iPad testing with screenshots. |
| CI           | GitHub Actions                                                                                       | Repo will eventually live on GitHub. Workflow: typecheck + lint + test on push to main; build joins once Next.js lands.                                     |
| Deploy       | Cloudflare Workers + SQLite-backed Durable Objects                                                | Separate UI and room Workers; per-room SQLite and hibernatable WebSockets reuse shared authority.  |
| Branching    | **Trunk with frequent commits** (current). PR-based later when multi-agent review is needed.         |
| Commit style | Conventional-ish; first line ≤ 72 chars; bodies describe _why_ + tests. Co-authored where AI-paired. |

**CI workflow (to land in Phase 2)**:

```yaml
# .github/workflows/ci.yml — sketch
on: [push, pull_request]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npm run typecheck
      - run: npm run lint
      - run: npm test
```

---

## 4. Phased PR plan

**Status legend**: ✅ DRAFT COMPLETE · 🟡 IN PROGRESS · ⬜ NOT STARTED · ⏸ DEFERRED

**Effort legend**: S = ≤ 1 session · M = 2-3 sessions · L = a week of evenings · XL = multi-week

### Phase 1 — Engine primitives [✅ DRAFT COMPLETE / OBSOLETE MODEL]

**Goal**: pure-TS deterministic simulation primitives — RNG, geometry, movement costs, single-shot firing resolution, blast resolution, weapon/robot catalogs.

**Status**: shipped in commit `8fb5028`, then superseded by Phase 1R. This
section records the original skeleton only; none of its former numerical model
or API examples are current mechanics authority.

**Files** (all under `src/engine/`):

- `constants.ts` — initial centralized numerical tables
- `types.ts` — core structural engine types and discriminated unions
- `rng.ts` — mulberry32 seedable RNG
- `geometry.ts` — initial distance, bearing, scan, and line helpers
- `movement.ts` — initial movement cost and traversal helpers
- `firing.ts` — `resolveFire`: pure function from `(shooter, target, weapon, terrain, rng)` → discriminated outcome
- `blast.ts` — `resolveBlast`: per-target damage rolls in radius
- `catalog.ts` — `WEAPONS`, `ROBOT_DEFINITIONS`, `DEFAULT_ROSTER_BY_LENGTH`
- `index.ts` — public exports

**Supersession rule**: use Phase 1R below, `docs/spec.md`, and the current
`src/engine/constants.ts` / `catalog.ts` for every mechanic and public API.
The discarded BLACK/GREY probability model, damage brackets, terrain
multipliers, Chebyshev combat range, and stride parity are historical only.

**Effort**: M (delivered).

---

### Phase 1R — Binary-truth engine realignment [✅ DRAFT COMPLETE]

**Goal**: replace the obsolete playtest-derived timing/combat model with the
reproduced binary tables and mechanisms before downstream engine work begins.

**Dependencies**: Phase 1 draft plus the timeboxed RE mapping pass in
`tasks/core-build-plan.md` Milestone 0.

**Execution and acceptance**: `tasks/engine-realignment-plan.md`. Confidence and
reproducibility findings: `tasks/reverse-engineering-audit.md`.

This phase owns 60 units/s, floored Euclidean combat distance, three postures,
height/cover classes, live-fire hit scoring, wide damage rolls, exact blast
tables, and synchronization of `docs/spec.md` with code/tests.

**Effort**: M.

---

### Phase 1.5 — Toolchain & determinism enforcement [✅ COMPLETE]

**Goal**: lock in the dev toolchain so every Phase 2+ commit lands against a polished pipeline.

**Dependencies**: Phase 1R.

**Files**:

- `eslint.config.mjs` — flat config; recommended TS + import-order; **custom rule** banning `Math.random` / `Date.now` / `setTimeout` / `setInterval` inside `src/engine/`
- `.prettierrc.json` — defaults
- `.nvmrc` — `22`
- `package.json` — add `"engines": { "node": ">=22" }`; new scripts: `lint`,
  `lint:fix`, `format`, `format:check`. Dev/build/start wait for Next.js.
- `.github/workflows/ci.yml` — typecheck + lint + test on push (Next.js build joins when UI lands)
- `.husky/pre-commit` + `lint-staged` config — optional post-v1 convenience; do not block Phase 1.5 on hooks

**Acceptance criteria**:

- [x] `npm run lint` green on existing engine code
- [x] `npm run format:check` green
- [ ] CI workflow runs and passes on push (workflow committed locally; remote run pending)
- [x] Adding `Math.random()` to any `src/engine/*.ts` fails lint
- [ ] Pre-commit hook formats and lints staged files (optional; defer if it slows the MVP)

**Effort**: S (~30-60 min).

---

### Phase 2 — Turn resolver core [✅ DRAFT COMPLETE]

**Goal**: orchestrate per-tick simulation. Consume `MatchState + TurnOrders + seed`, emit `ResolutionEvent[]` and a new `MatchState`. Implements movement, posture, scan rotation, command timing, simultaneous damage, and death cleanup. Aim & Fire locks and applies its result at the fire boundary; Phase 3 adds the corresponding deterministic presentation cues and explosive dispatch.

**Dependencies**: Phase 1R and Phase 1.5.

**Files**:

- `src/engine/commandInterpreter.ts` — pure posture, scan-rotation, movement-step, deployment, and firing duration helpers
- `src/engine/resolver.ts` — `resolveTurn({ state, orders, seed }) → Resolved | MalformedOrders`
- `src/engine/__fixtures__/` — small canned `MatchState` builders for tests
- `src/engine/resolver.test.ts`
- `src/engine/commandInterpreter.test.ts`

**Time-boundary phase order** (implemented in `resolver.ts`; full decisions in
`tasks/phase2-resolver-design.md`):

```
for boundary in 0..TURN_DURATION_UNITS:
  1. gather due command completions from a boundary-start snapshot
  2. apply deploy/move completions (robots may stack)
  3. apply posture / scan-direction completions
  4. resolve Aim & Fire and emit presentation cues in canonical actor order
  5. batch damage and deaths
  6. start each surviving robot's next command
```

**Public API contract**:

```ts
export interface TurnResult {
  readonly outcome: "resolved";
  readonly nextState: MatchState;
  readonly events: readonly ResolutionEvent[];
}

export function resolveTurn(input: {
  state: MatchState;
  orders: TurnOrders;
  seed: string;
}): TurnResult | MalformedOrders;
```

**Tests required**:

- single-robot move along open path → emits `move-step` events at exact fixed
  30/40-tick one-/two-tile boundaries
- posture change → `posture-changed` event at the realigned completion boundary
- scan rotation → `scan-rotated` event at the realigned completion boundary
- 2 robots stack on same tile (no collision) — both end positions correct
- crouching robot tries to walk onto bush → command rejected at planner; resolver receives only legal moves (negative test: malformed orders trigger `MalformedOrders` error, not silent corruption)
- Aim & Fire on stationary target → emits `hit` or `miss` correctly at the canonical fire boundary
- two robots fire at each other on the same tick, both die from the exchange → both `destroyed` events emitted (simultaneous-damage rule)
- 30-shot full turn with same seed → exact same `events` array twice
- command completing exactly at the 900-unit boundary executes; later work does not
- frozen input state/orders remain unchanged

**Acceptance criteria**:

- [x] `resolveTurn` is a pure function (no side effects, no mutation of inputs)
- [x] Determinism: same `(state, orders, seed)` → byte-equal `events` and `nextState` across runs
- [x] All commands in `RobotCommandSegment` union are handled or explicitly rejected with typed errors
- [x] Robot HP can never go negative or above `armor`
- [x] 33 focused command/resolver tests cover single-robot, multi-robot, and edge cases
- [x] `npm test`, typecheck, lint, and format-check green locally

**Risks**:

- Multi-step move chunking: planner submits a `move` segment with a path;
  resolver charges 30 ticks for each one-tile command and 40 for each two-tile
  command. **Closed:** `chunkMovementPath` pairs two unit steps only when both
  entered tiles are full-speed Open Ground; Rough/Bush/Low-wall retain
  30-tick one-tile waypoints. Encoded two-tile steps retain their selected
  intermediate `via` waypoint, and the resolver rejects imported steps whose
  exact route crosses slow or blocked terrain.
- Tick assignment: if a command segment spans multiple ticks, where exactly do its events emit? Convention: events emit at tick the action _completes_ (e.g. arrival tile), with `tick: number` the integer index.

**Effort**: L. This is the keystone phase.

---

### Phase 3 — Projectile and blast event semantics [✅ DRAFT COMPLETE]

**Goal**: add missile/grenade blast resolution and emit deterministic projectile
launch/impact cues. Aim & Fire locks hit and damage when fire resolves. The
renderer may animate travel afterward, but movement during that animation never
rerolls, retargets, or dodges a locked result.

**Dependencies**: Phase 2.

**Files**:

- `src/engine/resolver.ts` — resolve the locked direct/blast result and emit
  launch/impact presentation events at a stable command boundary
- `src/engine/blast.ts` — apply named Missile category 1 and, when later
  granted by setup, Grenade category 0
- `src/engine/projectiles.test.ts` — event/result-lock semantics

Do not add a gameplay `projectileTilesPerTick` constant. Visual travel speed is
a Phase 7 renderer setting; the original binary confirms result locking but the
exact screen duration is not required state for replay determinism.

**Strict-impact decision analysis (not yet adopted):**

| Model                 | State mutation                                          | Strength                                                                                               | Cost / fidelity risk                                                                                                                            |
| --------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Current MVP           | fire boundary                                           | simplest resolver and replay                                                                           | movie can show a projectile travelling toward a robot already damaged/destroyed; later same-turn commands differ from impact-authoritative play |
| Strict original-timed | verified original impact tick                           | strongest parity and audiovisual causality                                                             | exact bullet/missile/grenade travel ticks are not yet audited; pending-impact queue and simultaneous-impact rules required                      |
| Optional hybrid       | fire-time roll, clone-defined deterministic impact tick | causal movie, shooter death cannot cancel a locked shot, renderer and engine share one event authority | deliberate timing deviation until original travel constants are traced                                                                          |

Phase 3 adopts the current MVP rule: state mutation and both presentation cues
share the fire boundary. The hybrid remains a possible later rules change, not
unfinished Phase 3 work. Any future adoption must revise the spec first and add
`PendingImpact`, explicit travel constants, impact batching, and tests for
actions between fire and impact. Under either model, never reroll, retarget, or
let renderer completion mutate engine state.

**Tests required**:

- target moves after the fire-time roll → pre-rolled result is unchanged
- destroying the shooter after fire does not cancel the locked result
- missile triggers named category-1 `resolveBlast` at the command boundary
- simultaneous missiles both apply in canonical batched order
- launch/impact presentation events are deterministic and do not alter state

**Risks**:

- Presentation events must never become a second combat authority. Engine state
  changes only from the locked resolver result.

**Effort**: M.

---

### Phase 4 — Scan & Fire mode + ordinary visibility [✅ DRAFT COMPLETE]

**Goal**: implement the "wait-and-shoot" Scan & Fire firing mode and ordinary
per-team visibility for the four main-game Survival classes. Stealth is an
explicit post-main-game phase and must not be implemented here.

The static trace locks the implementation shape: evaluate at the scheduled
command tick, reacquire after each named repeat interval, filter by maximum
distance, choose nearest adjusted-distance candidate, decrement ammo when the
shot is emitted, and lock the aimed tile/result at fire time (no impact-time
tracking). Equal adjusted distances prefer the exact scan-grid sight strength,
then stable original candidate order. The Seconds field is duration only; no
separate numeric scan-length or target-speed term reaches the live hit resolver
beyond the confirmed off-aimed-tile halving.

For a stationary scanner versus a runner, movement completion is processed
before a firing opportunity at the same tick. Acquisition observes the
runner's resulting tile and current distance/scan-sight strength/terrain/cover. There is
no speed statistic. A runner can cross the cone between weapon opportunities
without being acquired; after acquisition, leaving later does not reroll the
locked shot.

**2026-10-15 fidelity update (rules revision 2, ✅ DRAFT COMPLETE)**: new
matches replace certain sight with the original per-tick spotting roll
(`seg96:0x09AF`, DGROUP `0x213A`) and charge turns per octant and posture
changes per level via Ducking (`seg80:0x0422`, `seg80:0x0352`). Matches created
earlier keep the legacy rules so stored replays verify. See `docs/spec.md` §7
and `docs/modernization-ideas.md`.

**2026-10-15 formations update (rules revision 3, ✅ DRAFT COMPLETE)**: the
lobby offers the original Beginner and Standard formations with their rosters,
grenades, Zap, Time Bomb and Show Enemy Positions (`src/engine/formations.ts`),
and spotting runs on the original 5-tick simulation step. See `docs/spec.md`
§2, §4 and §7.

**2026-10-15 Self Destruct (rules revision 3, ✅ DRAFT COMPLETE)**: a Team's
last robot standing can Self Destruct, a 20-tick command whose category 2 blast
lands on its own tile 10 ticks after it starts (`seg21:0x076C`,
`seg6:0x3541`). See `docs/spec.md` §4.

**2026-10-15 original combat timing (rules revision 4, ✅ DRAFT COMPLETE)**: new
matches use revision 4: the original 5-tick step loop, mid-move tile switch,
delayed bullet impact, grenade/missile flight, scatter and path stop, the
150-tick movie tail, the shared cooldown and seven-shot pause, the original
spotting refresh and activity flags, step-only Scan & Fire against spotted
targets, and delayed death. See `docs/spec.md` and `docs/re-map/timing.md`.

These are bundled because both need scan-cone calculations against moving targets per tick. Splitting into two phases would duplicate the per-tick visibility-against-cone logic.

**Dependencies**: Phase 3.

**Files**:

- `src/engine/visibility.ts` — `computeVisibility(state, observingTeamId): VisibilityState` — set of tiles + visible-enemy-robot-ids, plus last-known markers
- `src/engine/scanAndFire.ts` — per-tick check: does any enemy enter scan range
  × cone of a robot in S&F mode? If yes, lock its current tile/result and emit
  the normal projectile presentation event
- `src/engine/resolver.ts` — extend per-tick to call S&F watchdog and update visibility
- `src/engine/types.ts` — add `VisibilityState` and typed visibility/acquisition events; active Scan & Fire runtime state remains resolver-local
- tests

Last-known X markers: at the _end of each turn_, for every team, record tiles where they last saw any enemy that's no longer visible to them. Engine emits `last-known-marker` events; renderer draws Xs in Edit mode of the next turn.

**Public API contract**:

```ts
export interface VisibilityState {
  readonly visibleTiles: ReadonlySet<string>; // "x,y" keys
  readonly visibleEnemies: ReadonlySet<string>; // robotIds
  readonly lastKnownMarkers: readonly TileCoord[];
}

export function computeVisibility(state: MatchState, teamId: string): VisibilityState;
```

**Tests required**:

- upright target at d=10 inside the scan cone with clear LoS → visible
- target behind a wall → NOT visible
- target behind one Low Wall or Bush → still visible with scan-sight strength 13
- six endpoint-inclusive Low Wall/Bush samples → strength exhausted, NOT visible
- Scan & Fire watchdog: enemy enters scan cone at tick 80 → current target tile
  and result lock at tick 80
- S&F runs out of `secondsRemaining` → mode terminates, no shot fired

**Risks**:

- Visibility is computed per-team-per-tick → potentially expensive. v1 ships the naive O(robots × tiles-in-cone) approach; optimization later if profiling shows hot spot.
- Visibility and Scan & Fire acquisition must use the same endpoint-inclusive
  0..16 scan-sight-strength path; do not substitute boolean terrain opacity.

**Effort**: L.

---

### Phase 5 — Replay format [✅ DRAFT COMPLETE]

**Goal**: serialize a `ReplayLog` to JSON; deserialize and re-run; verify byte-equal event stream. Replays are the foundation for movie sharing, multiplayer sync verification, and debugging.

**Dependencies**: Phases 2, 3, 4.

**Files**:

- `src/engine/replay.ts` — `serializeReplay`, `deserializeReplay`, `verifyReplay` (re-runs and compares events)
- `src/engine/replay.test.ts`

**Public API contract**:

```ts
export function serializeReplay(log: ReplayLog): string;
export function deserializeReplay(json: string): ReplayLog;
export function verifyReplay(
  log: ReplayLog,
): { ok: true } | { ok: false; firstDivergenceTick: number };
export function createReplayLog(input: {
  initialState: MatchState;
  turns: readonly { seed: string; orders: TurnOrders }[];
}): ReplayLog;
```

**Tests required**:

- round-trip: serialize → deserialize → byte-equal
- re-run: take a `ReplayLog`, run `resolveTurn` for each turn with that turn's
  recorded seed and orders, compare events to the recorded events → byte-equal
- intentional corruption: flip one byte in either turn seed → verify re-run
  diverges and `verifyReplay` returns the absolute divergent tick
- malformed nested replay data is rejected before a typed `ReplayLog` is
  returned; `verifyReplay` never throws for bad imported data
- schema versioning: replays carry a `formatVersion: 1` field; deserializer rejects unknown versions

**Implemented contract**: replay authority is initial state plus ordered
per-turn `{ seed, orders }` entries.
Derived events are retained for direct movie playback and exact comparison;
deterministic event and complete next-state digests detect corruption. Version 1
embeds arena tiles. The Phase 6 named/checksummed arena library is now present,
but moving existing replay storage to references still requires a later
versioned migration.

**Effort**: S.

---

### Phase 6 — Next.js scaffold + arena renderer [✅ DRAFT COMPLETE]

**Goal**: initialize Next.js 16 app, integrate PixiJS, render an arena (tiles, walls, bushes, etc.) statically. No robots, no animation yet. Just "I can load the page and see Rubble Three".

**Arena data policy**: generate Rubble Two and Rubble Three JSON from the
verified row-major `.TWN` MAP payload (`tiles[y][x]`; no flip/transpose).
Generate homes with `createHomeAreas(width,height)`; Dock remains off-field.
Keep a visual review page as import QA.

**Dependencies**: Phase 1 (types).

**Files**:

- `next.config.ts`, `src/app/layout.tsx`, `src/app/page.tsx` (redirects to usable preview)
- `tools/re/export_data.py` — source-locked `.TWN` MAP exporter
- `src/lib/arenas/` — generated `rubble-two.json`, `rubble-three.json`
- `src/lib/arenas/index.ts` — `loadArena(name): Promise<Arena>` + JSON schema validator
- `src/renderer/PixiArena.tsx` — React component wrapping a Pixi `Application` that renders an `Arena`
- `src/renderer/assets.ts` — SVG asset registry (terrain × 7 + crate; see §5 Asset inventory)
- terrain SVG sprites under `public/assets/terrain/`
- `src/components/ArenaPreview.tsx` — `<ArenaPreview arenaName="rubble-three" />`
- `src/app/preview/page.tsx` — temporary debug page that shows all extracted arenas side-by-side

**Arena verification**: compare generated dimensions/checksums with the claim
ledger and review the rendered map once. Do not hand-transcribe terrain.

**Art**: terrain SVGs are the first deliverable from §5 Asset inventory. 7 simple SVGs (open / rough / low-wall / wall / bush / crevice / outer-wall) plus the crate obstacle. Hand-author or AI-generate to a coherent palette.

**Public API contract**:

```tsx
export function PixiArena({ arena }: { arena: Arena }): JSX.Element;
export function loadArena(name: ArenaName): Promise<Arena>;
```

**Tests required**:

- arena JSON files validate against `Arena` type (write a `validateArena(arena): void` helper + tests)
- `loadArena('rubble-two').width === 24` and `.height === 24`
- Playwright production smoke test: load `/preview`, confirm both canvases mount,
  capture the visual baseline, and fail on browser errors

**Acceptance criteria**:

- [x] Visiting `/preview` shows Rubble Two and Rubble Three rendered as Pixi canvases
- [x] Tiles render with correct visual styles per terrain type
- [x] No console errors / type errors

**Sub-deliverables added in this phase**:

- **Loading splash + asset preload progress bar**. PixiJS `Assets.load` for all SVGs in the Asset inventory (§5); show a branded splash with a progress bar while loading. Once cached by the browser, subsequent loads are instant.
- **Skeleton states** for routes that load match/replay data from server.
- **Visual regression test scaffolding** — Playwright config with screenshot snapshot helper. Ship one test (the `/preview` page screenshot) so the harness is in place; expand coverage in Phase 13.

**Risks**:

- PixiJS + React + Next.js SSR plays poorly out of the box (Pixi requires window/canvas). Mitigation: dynamic import with `ssr: false` for the Pixi component.
- Tile sprites: ship the SVG terrain set from §5; if AI-generation produces inconsistent style, hand-author 7 simple tiles in Inkscape.

**Effort**: M.

---

### Phase 7 — Movie playback [✅ DRAFT COMPLETE]

**Goal**: render robots and animate `ResolutionEvent[]` as a movie — play,
pause, scrub, step forward/backward, compress idle spans, and select
0.5x/1x/2x/4x speed. Preserve the original's readable movie idea while making
presentation time independent from deterministic simulation ticks.

**Dependencies**: Phases 1, 2 (so we have `MatchState` + events to render).

**Files**:

- `src/renderer/MoviePlayer.tsx` — React component that owns the playback state machine (playing / paused / current tick)
- `src/renderer/animations.ts` — pure per-event snapshot reducer plus exhaustive visual-cue mapping
- `src/renderer/RobotSprite.tsx` — compact layered Pixi container per robot with posture scale and team color
- `src/renderer/effects/` — sprite-life-cycle helpers for projectiles, impacts, hit bursts, and explosions
- `src/components/MovieControls.tsx` — play / pause / step / speed controls (mirrors original DOS transport bar)
- `src/app/movie/[id]/page.tsx` — debug route that runs a canned event sequence
- layered Pixi robot/effect primitives implement the smaller equivalent allowed by §5

**Animation pipeline**: `buildMovieTimeline` reduces all events into immutable
event-boundary snapshots up front and provides an exhaustive cue mapping for
every `ResolutionEvent.kind`. React selects the authoritative snapshot; Pixi
applies it and GSAP runs decorative, non-awaited tweens. Playback never waits on
animation completion and speed/idle controls only change wall-clock delays.

**Public API contract**:

```tsx
export function MoviePlayer({
  initialState,
  events,
  fps?: number; // default 12 to match original
  initialTick?: number; // optional deep-link/scrub starting point
}): JSX.Element;
```

**Tests required**:

- step forward through a 10-tick movie → final robot positions match `nextState.teams[*].robots[*].position`
- step backward returns the player to the previous state correctly (idempotency)
- speed multiplier doesn't change which events fire, only their wall-clock pacing
- idle compression and scrubbing reach the same tick snapshots as uninterrupted
  playback; neither can affect server phase or game outcome

**Acceptance criteria**:

- [x] Hand-crafted `ResolutionEvent[]` sequence (a robot walks 5 tiles east) renders correctly
- [x] Speech-bubble replacement (small explosion on hit, larger on destroyed) visible
- [x] Play / pause / scrub / step / speed / skip-idle all work; no off-by-one on
      step direction

**Risks**:

- React state for "current tick" + Pixi's animation loop → easy to desync. Use a single source of truth (React state for tick; Pixi just reads).
- Backward step and scrubbing read the immutable event-boundary snapshot cache;
  they never re-run or mutate the resolver.

**Effort**: L.

---

### Phase 8 — Online room foundation + match setup [✅ LOCALLY COMPLETE — DEPLOYMENT MIGRATED TO 12.5]

**Goal**: establish the internet-first v1 architecture before planner work. A
host creates a private room, 1-3 other humans join from separate devices, and
the room starts a 2-4 player free-for-all Survival match. Each participant owns
exactly one Team and every Team has a unique Side.

**Dependencies**: Phases 1, 5, 6.

**Files**:

- `server/index.ts` — long-lived HTTP/WebSocket room service
- `server/rooms.ts` — authoritative room lifecycle and participant ownership
- `server/storage.ts` — transactional durable room/match/replay persistence
- `src/lib/net/protocol.ts` — versioned, runtime-validated messages
- `src/lib/net/client.ts` — typed WebSocket client and connection state
- `src/app/page.tsx` — Create Room / Join Room / Replay
- `src/app/room/[code]/page.tsx` — room roster, setup, readiness, share link
- `src/components/setup/TeamRow.tsx` — own team name/color and assigned slot
- `src/lib/setup/validate.ts` — shared `GameConfig` validation
- `deploy/room-service.Dockerfile`, `docs/room-service-deployment.md` — retained
  local/portable WS profile and the superseding Phase 12.5 migration runbook

**Room contract**:

- short room code plus shareable deep link; no account required;
- opaque participant/rejoin token proves ownership of exactly one Team and is
  stored only in that player's browser;
- the home page remembers room URLs/tokens locally and shows asynchronous room
  status on return; closing the tab never withdraws locked orders;
- 2-4 players, unique names/colors, and at least two players; the server assigns
  unique Sides and non-compacting Home slots when the match starts;
- host chooses the supported Survival length; Melee/Battle select their verified
  Rubble Two/Three arena defaults and v1 uses Beginner formation; all players
  can see configuration and ready status;
- starting freezes configuration and creates the canonical server MatchState;
- server is the only authority for room membership, match state, seeds, order
  validation, resolution, visibility filtering, and turn advancement.

**Protocol minimum**:
`CreateRoom`, `JoinRoom`, `ResumeRoom`, `UpdatePlayer`, `UpdateConfig`, `SetReady`,
`StartMatch`, `RoomSnapshot`, `ProtocolError`. Every message carries a protocol
version and request ID. After Create/Join issues a seat, every mutation is
authenticated by its opaque rejoin token.

**Tests required**:

- runtime schemas reject unknown versions, oversized text, invalid enum values,
  duplicate Sides/colors, and a fifth player;
- integration test: four clients join one room, receive the same public room
  snapshot, ready, start, and receive unique server-assigned Home slots/Sides;
- a non-host cannot alter host configuration or start early;
- refresh/reconnect with the valid token restores the same player seat; a
  different token cannot claim it;
- restart the room service after setup and after locked orders; durable state,
  ownership, and request idempotency recover without duplicate resolution;
- Melee/Battle defaults select the verified arena and formation data.

**Acceptance criteria**:

- [x] Two, three, or four browsers can create/join a room by URL/code
- [x] Each browser controls one Team; v1 exposes no alliance/Side-sharing UI
- [x] Starting produces one canonical server match and navigates every client
      to its private planning view
- [x] All clickable controls are keyboard reachable and use `cursor-pointer`

**Local closure**: the portable service image, health endpoint, SQLite WAL
local/test adapter, graceful shutdown, local restart/idempotency tests, and
automated four-browser flow are verified. Phase 8 is complete for the local
profile.

**Migrated deployment work**: the former external-WSS/VM hosting gate is
superseded by Phase 12.5. The Cloudflare adapter is implemented with one
SQLite-backed Durable Object per room. Runtime recovery and two-real-network
deployment acceptance remain open.

**Effort**: L.

---

### Phase 9 — Planner UI: movement + posture + scan [✅ DRAFT COMPLETE]

**Goal**: turn programming for the simplest commands. Player drags / clicks to plan a movement path; toggles posture; sets scan direction. The planner shows the timeline at the top and validates each command (path validity, scan-cone bounds) live.

**Dependencies**: Phases 1, 6, 7, 8.

**Files**:

- `src/app/match/[id]/edit/page.tsx` — Edit Mode (planning)
- `src/components/planner/Timeline.tsx` — top bar with cumulative time
- `src/components/planner/CommandPanel.tsx` — Tools panel: Posture, Scan, Weapon, Fire buttons
- `src/components/planner/ArenaCanvas.tsx` — interactive Pixi arena that handles clicks
- `src/planner/state.ts` — immutable reducer for current `TurnOrders` and conflict recovery
- `src/planner/pathfind.ts` — A* on the arena tile grid for movement paths
- `src/planner/segments.ts` — helpers to append/edit/delete `RobotCommandSegment`s
- `src/planner/history.ts` — shared, turn-scoped 50-edit undo/redo history for the local draft

**Tests required**:

- A* pathfinding: valid path between two open tiles, around a wall, respecting
  posture restrictions, and preferring the lowest 30/40-tick selector cost
- click a wall tile → cursor shows "blocked" state (mirrors DOS UX)
- click outside Home Area on first move → "out of home" error
- timeline updates correctly when adding/deleting commands using fixed 30/40
  tick one-/two-tile move costs
- route compression calls the shared `chunkMovementPath`: Open+Open may become
  one 40-tick double, while entering Rough/Bush/Low-wall retains a 30-tick
  single; include straight, mixed, and diagonal route tests
- undo/redo restores byte-equivalent orders and projected positions across the
  newest 50 current-turn edits, including changes on different robots;
  movement previews apply each selector at its own completion boundary
- server snapshots never overwrite a newer unsent local draft without an
  explicit conflict/recovery path

**Acceptance criteria**:

- [x] Player can deploy a robot, walk it across the arena, change posture, set scan direction, all visible on the timeline
- [x] Multi-robot timeline preview works: planning robot B at tick X shows robot A's projected position at tick X (DOS-confirmed UX)
- [x] "Out of home", "blocked", "out of bounds" cursor states all surface
- [x] Every segment shows exact start/end ticks, route cost, remaining horizon,
      and whether it creates a scan opportunity
- [x] Commands remain editable; undo/redo works until orders are locked

**Implementation note**: the authenticated `GetMatchState` request supplies the
canonical setup snapshot without exposing another player's draft. Browser-local
drafts use a versioned, failure-safe envelope. Reloading a prior-turn draft
preserves it behind an explicit recover-compatible/use-server choice; same-turn
server revision conflicts retain the keep-local/use-server choice. Phase 9
originally exposed direct middle edits/deletions and retained only the
resolver-legal command prefix afterward; Phase 11.8.1 supersedes that planner
interaction with append/remove-last editing while keeping prefix validation for
imported, recovered, and authoritative drafts.

**Risks**:

- Pixi click handling vs. React state — same risk as Phase 7
- A* searches legal one-/two-tile selectors using their fixed 30/40-tick costs,
  returns the selected unit waypoints, and shared exact chunking retains each
  chosen `via` without jumping over slow terrain or inventing stride state.

**Effort**: L.

---

### Phase 10 — Planner UI: firing dialogs [✅ DRAFT COMPLETE]

**Goal**: Aim & Fire (with repeat-fire variant via Ctrl+Shift) and Scan & Fire (with Maximum Distance + Seconds dialog).

**Dependencies**: Phase 9.

**Files**:

- `src/components/planner/AimAndFireDialog.tsx`
- `src/components/planner/ScanAndFireDialog.tsx`
- `src/components/planner/FireBox.tsx` — buttons that open dialogs
- `src/planner/firingHelpers.ts` — inclusive scan-gate visualization and authorized hit-score preview

**Tests required**:

- Aim & Fire dialog: target outside cone shows "angle blocked"; target out of weapon range shows "out of range"
- Scan & Fire dialog: Max Distance defaults to the weapon's confirmed maximum
  range (18 tiles in v1); Seconds defaults to the remaining budget
- Ctrl+Shift+click on target tile creates a `repeat: true` Aim & Fire segment
- hit preview uses only information currently authorized for that player; it
  never reveals an unseen robot, hidden enemy order, or unrevealed RNG result

**Acceptance criteria**:

- [x] Both fire modes can be programmed; commands appear on timeline with correct durations
- [x] Visual scan-gate overlay distinguishes eligible and angle-blocked tiles;
      authorized previews use the score table rather than BLACK/GREY combat zones
- [x] Targeting explains deterministic geometry/cover factors and labels
      probabilistic outcomes as estimates, without previewing the actual roll

**Implemented contract**: planner-side firing helpers mirror the locked
range/cone/line-of-sight, endpoint-cover, and 20-entry live-fire score rules
without importing authoritative state or consuming RNG. Aim previews use only
explicitly authorized contacts; when none are supplied, the dialog presents
labeled hypothetical posture estimates for direct-fire weapons; explosive
weapons instead explain their deterministic impact and blast model without a
fictitious direct-hit score. Repeat fire is terminal for the remaining turn
budget, finite-ammo validation reserves the possible runtime consumption of
repeat/scan commands, and Scan & Fire defaults to the selected weapon's v1
range plus the robot's remaining whole-second budget. Planner dialogs contain
focus, own Escape, restore their opener, and suspend global shortcuts.

**Effort**: M.

---

### Phase 11 — Authoritative online turn loop + results [✅ DRAFT COMPLETE]

**Goal**: complete the asynchronous private plan → lock → leave if desired →
server resolve → return/watch → next-plan loop. The server receives immutable
orders, resolves exactly once after every player locks, stores the canonical
result durably, and sends each client only the state/events that player is
allowed to know.

**Dependencies**: Phases 7-10.

**Files**:

- `server/matches.ts` — authoritative phase machine, validation, resolution
- `server/view.ts` — participant-specific state/event projection
- `src/app/match/[id]/edit/page.tsx`
- `src/app/match/[id]/movie/page.tsx`
- `src/app/match/[id]/results/page.tsx`
- `src/components/match/TeamDataPanel.tsx` — authorized HP/score/contact data
- `src/components/match/ReadyPanel.tsx` — submitted/waiting status only
- `src/components/match/RoomStatus.tsx` — your-turn/waiting/result-ready state
- `src/components/match/ConnectionOverlay.tsx` — reconnect/resume UX
- `src/components/match/TurnExplanation.tsx` — concise post-turn causality log
- `src/engine/survival.ts` — last-Side-standing and exact ceremony scoring

**Turn protocol**:

- a client may submit/replace its own draft until `LockOrders`; after lock the
  orders are immutable and only ready/not-ready is public;
- the server validates ownership, command legality, budget, and current phase;
- after all locks, the server draws/records the turn seed, resolves once, stores
  the full canonical replay entry, and projects authorized results per player;
- movie playback is local and does not control simulation. Each client may
  pause, step, scrub, or select 0.5x/1x/2x/4x. Resolution opens turn N+1 on the
  server immediately; `TurnResultAcknowledged(N)` unlocks only that player's
  N+1 planner, so playback never needs a synchronized global gate;
- the player may close the app after locking. Resume sends the canonical room
  turn, authorized snapshot, own locked/draft state, every unseen resolved turn,
  and playback position. No AI takes over an absent player in v1;
- the home/room status view derives `your turn`, `waiting for N`, `turn ready`,
  or `finished` from durable server state. Optional push/email notification is
  not required for v1.

**Security/hidden-information gates**:

- never broadcast opponents' orders before or after resolution unless an event
  made the action observable under the visibility rules;
- never send full enemy state as a convenient client payload;
- do not disclose the current turn seed before resolution; validate all message
  sizes and rates; reject duplicate/stale requests idempotently;
- clients may simulate planner hints locally but never author shared outcomes.

**Tests required**:

- two-client integration: private drafts remain private, both lock, disconnect,
  server emits one canonical resolution, and each returns/watches/plans on an
  independent schedule;
- simultaneous duplicate submissions/resolution triggers are idempotent;
- close/reopen during planning, waiting, and movie restores the correct seat,
  unseen-result queue, and per-player acknowledgement without advancing twice;
- service restart after one lock and after resolution restores the room and
  never duplicates RNG consumption, events, score, or replay entries;
- visibility projection snapshots prove no unseen robot/order/seed leaks;
- playback speeds and skip-idle produce the same final rendered state;
- exported replay re-runs to byte-identical canonical events.

**Acceptance criteria**:

- [x] A complete two-player internet match is playable end to end
- [x] Final Ceremony uses exact Survival points and returns to the room/menu
- [x] Ready state reveals no plan details; leave/return recovers current progress
- [x] A player can submit, close the browser, later see “turn ready,” watch it,
      and submit the next turn without requiring simultaneous presence
- [x] Persistent Team Data and explanation panels show only authorized facts
- [x] The server stores and verifies the canonical replay through the Phase 5
      format; participant UI never exports private opposing orders

**Implemented contract**: `server/matches.ts` persists private drafts, current
locks, a seed/nonce/combined-order resolution record, canonical replay turns,
per-player acknowledgement, and per-player playback position. Resolution is a
single-process compare-by-state transition: a crash after the resolving record
is stored simply re-runs the pure engine with the same seed. Exact request
retries are no-ops even if the response cache was not committed. `server/view.ts`
removes unseen enemy robots and filters events at visibility boundaries. A newly
visible contact carries only the state needed to materialize its movie sprite;
the outbound step that loses visibility is suppressed, and damage to an owned
robot retains its observable amount while an unseen source is redacted. Neither
orders, seeds, nonces, nor hidden projectile details cross the participant
boundary. The WebSocket edge caps raw payloads and rate-limits each connection.
The planner saves or atomically locks its current draft, readiness shares status
only, recent-room cards show participant-specific match status, each player
watches and acknowledges independently, and the Final Ceremony uses the locked
Survival scoring helpers. Resolution verifies the complete stored canonical
replay before appending a turn. The four-browser room test covers lock, one
canonical resolution, independent acknowledgement, and Turn 2 planning;
restart tests cover partial lock, result recovery, duplicate lock, playback
resume, replay verification, and final scoring.

**Effort**: XL.

**Milestone**: this is the two-player online vertical-slice alpha. It is not the
v1 finish line until Phase 11.6 proves three- and four-player free-for-all play.

---

### Phase 11.5 — v1 explainability, onboarding, replay UX, and iPad input [✅ DRAFT COMPLETE]

**Goal**: make the simultaneous-programming game understandable without
changing its combat balance. Ship the high-value slice in v1; defer the large
encyclopedic help corpus. Phase 11.5 includes a compact in-game Field Guide
with **Robots**, **Terrain**, and **Actions** tabs plus contextual mini-modals.

**Dependencies**: Phases 8, 9, 10, 11 (so the things being explained exist).

**Files** (full list in §10):

- `src/components/help/Tooltip.tsx`, `InfoPopover.tsx`, `FirstTimeHint.tsx`, `HelpProvider.tsx`
- `src/components/help/FieldGuideDialog.tsx` — Robots / Terrain / Actions tabs
- `src/lib/help/content.ts` — typed presentation copy derived from canonical engine tables
- `src/lib/input/pointerGestures.ts` — shared tap/drag/pinch/long-press gesture adapter
- existing posture/heading/fire controls — visible touch alternatives to modifier-key actions
- `src/components/help/FirstTimeHint.tsx` — localStorage-backed first-use dismissal
- `src/components/match/TurnExplanation.tsx`
- `src/components/MovieControls.tsx`, `src/components/replay/EventInspector.tsx`, `ObservedTurnExport.tsx`
- `src/lib/explain/events.ts` — engine-event-to-human-cause projection

**Acceptance criteria**:

- [x] Every unfamiliar/icon-only planner/setup control has an accessible name,
      concise tooltip or adjacent help affordance, and keyboard focus state
- [x] The Field Guide has Robots, Terrain, and Actions tabs; it exposes v1
      class stats/roles, traversal/cover/sight rules, and action timing/targeting
      without duplicating authoritative numerical constants
- [x] An explicit adjacent `?` control opens details for every action; visible
      robots and terrain tiles also open the same anchored info popover by
      right-click, keyboard context-menu activation, or touch long-press
- [x] Contextual help is an accessible mini-modal: focus enters it, Escape and
      outside click close it, focus returns to its trigger, and it remains
      usable near viewport edges without obscuring the selected board object
- [x] The complete setup, planner, movie, results, and reconnect loop has a
      touch-only iPad interaction path
      with touch in iPadOS Safari in landscape without a mouse or keyboard
- [x] Pointer gestures are unambiguous: tap selects/targets, empty-arena drag
      pans, pinch zooms, and long-press opens contextual help; movement, scroll,
      pinch, second-pointer, and pointer-cancel transitions cannot fire a stale tap
- [x] Actions previously exposed through Shift/Ctrl modifiers have visible
      44×44 CSS px touch controls with the same planner semantics
- [x] Robot popovers reveal only generic class facts plus state already
      authorized for that player; unseen contacts and hidden orders never enter
      help props, analytics, DOM, or accessibility text
- [x] First planning visit teaches move, scan, timeline, lock, and hidden-order
      concepts; hints are dismissible and do not recur
- [x] The timeline exposes exact tick costs, slow-terrain route boundaries,
      remaining horizon, and scan/fire opportunity windows
- [x] After a turn, a player can answer “why did this hit/miss/damage happen?”
      from authorized event causes without seeing hidden information
- [x] Replay viewer supports scrub, step, speed, idle compression, event filter,
      and export of the deterministic participant-observed turn file; private
      canonical orders remain server-side
- [x] Full topic pages, global help cursor, and illustrated manual remain explicitly v2+

**Touch tests required**:

- unit tests cover tap-versus-drag thresholds, long-press cancellation,
  second-pointer/pinch transitions, pointer cancellation, and prevention of
  synthetic click double-activation;
- Playwright’s touch-enabled iPad viewport covers room join, one complete
  planned turn (move, scan, aim/repeat fire, edit, lock), movie controls,
  contextual help, results, and reconnect;
- before v1 release, repeat the complete loop on a physical iPad in current
  iPadOS Safari, including rotation recovery and safe-area layout. Emulation is
  useful regression coverage but does not satisfy the real-device ship gate.

**Effort**: XL.

**Implemented contract**: stable typed topic ids drive a lazy Field Guide and
native top-layer info dialogs. Catalog facts come from dependency-free canonical
engine data plus timing/traversal constants; Stealth remains excluded. The
planner supports click/tap selection, one-finger pan, pinch zoom, right-click,
keyboard context menu, and cancellable 550 ms long-press without double-firing.
Movie pan/zoom and all transport controls are touch-capable. First-use guidance
persists locally. The authorized event inspector filters movement, contacts,
combat, and system events, explains redacted unseen sources without guessing,
and exports only the participant-observed initial state/events.

**Verification**: 253 Vitest tests (the gesture suite now covers drag
continuation, long-press cancellation, second-pointer/pinch transitions, pointer
cancellation, midpoint-preserving zoom, and synthetic-click suppression), strict
typecheck, ESLint, Prettier, and a production build. The visual suite's four
Playwright browser tests pass, including the iPad-emulated (1024×768, `hasTouch`)
Field Guide/pinch-zoom coverage; the intentional movie-header Field Guide control
was reviewed and its snapshot baseline updated. The rewritten 1024×768 touch-only
four-browser authoritative room/planner/movie/reconnect regression pass now runs
green after the corrective pass fixed three real defects it surfaced: the board
cleared its selection notice on touch `pointerleave`, the Aim/Scan dialogs closed
themselves on the tap's touch-compatibility ghost mousedown, and the emulated
iPad context wrongly forced Chromium's phone `isMobile` layout. A physical iPad
Safari room-to-results smoke match remains the Phase 12.2 local-release gate and is not
claimed by emulation.

---

### Phase 11.6 — Three-/four-player online FFA hardening [🟡 IMPLEMENTED / MANUAL GATE OPEN]

**As built (2026-12-30).** Three- and four-player flows are covered by
`server/matches.test.ts` and `server/rooms.test.ts`. A played four-session match
is still a Phase 12.2 gate.

**Goal**: extend the proven two-player online loop to three and four independent
human players. v1 supports only unique Sides: 1v1v1 and 1v1v1v1. The audited
alliance rules below are preserved for v2 but do not create v1 UI/protocol paths.

**Original-code parity gates — ✅ CLOSED 2026-07-15**:

- `+0x28` is Side: direct fire and Scan & Fire exclude same-Side Teams;
- explosives still damage same-Side allies;
- allied robots are always visible, but enemy contacts and last-known markers
  remain per Team and are not pooled across the Side;
- each Team contributes its base/robot/survival points, then the Final Ceremony
  aggregates the total by Side and repeats it on every allied Team row;
- canonical actor/candidate order is non-compacting Team-box/Home-slot order,
  then roster order;
- Team Name boxes map NW/NE/SE/SW even when some boxes are empty.

**v1 implementation work**:

- carry the engine's explicit `homeSlot`/home-corner assignment through setup,
  persistence, planner, and replay state; never derive it from compacted
  `teams[]` index;
- require one unique Side per connected player and reject 2v2/3v1/allied
  configurations in the v1 room validator;
- keep every player's orders and hidden information private while exposing only
  connection and ready/locked status;
- implement four per-Team enemy-contact/last-known visibility sets; exercise
  four Home Areas, four-team deployment,
  crossfire, simultaneous elimination, draw, last-Side-standing, replay, and
  ceremony flows end to end.
- test staggered asynchronous submission, leave/return, per-player unseen-turn
  acknowledgement, and resignation with three and four clients, including
  nonadjacent Home slots.

**Acceptance tests**: two-player regression, three-player free-for-all,
four-player free-for-all, alliance configuration rejection, private orders and
sensor contacts, nonadjacent occupied Home slots, same-tick four-way crossfire,
simultaneous last-robot draw, disconnect/rejoin in every phase, independent
unseen-turn playback without a global gate, durable restart recovery, and byte-identical
replay for every supported configuration.

**Functional gate**: run at least one full match on four separate local browser
sessions. No result or visibility divergence is acceptable. Phase 12.2 owns this
local manual gate; production hosting and two-real-network validation move to
Phase 12.5.

**Effort**: L.

**Implemented contract (2026-07-17, swap semantics 2026-07-18)**: v1 now lets
each player pick a distinct NW/NE/SE/SW Home corner in setup. The room service
auto-assigns the lowest free corner on create/join, a new `SetHomeSlot`
protocol message claims a free corner or swaps seats with the corner's current
occupant (both affected players re-confirm readiness), so selection never
deadlocks in a full four-player room, and
`startMatch` carries each player's chosen corner into `homeSlot` — it no longer
derives the slot from the compacted `teams[]` index. Sides stay unique per
player; `assertUniqueV1Seating` rejects any duplicate-Side or duplicate-corner
(2v2/3v1/allied) seating before a match starts. The engine already indexed Home
Areas by explicit `homeSlot` and sorted actors non-compacting, so nonadjacent
corners resolve, deploy, and replay without engine changes.

**Verification**: 262 Vitest tests (strict typecheck, ESLint, Prettier, and a
production Next.js build all green). New server coverage: corner auto-assign /
free-corner reassignment / taken-corner rejection; chosen nonadjacent corners
(`[0,3]`) carried through start into match team state; unique-Side/corner
invariant; parametrized three- and four-player private, staggered turns with
single resolution, independent acknowledgement, and byte-identical
`verifyReplay(canonicalReplay)`; four-player last-Side-standing ceremony
aggregation and simultaneous-wipeout draw; and a four-client staggered turn
recovered across a restart with a mid-turn disconnect and durable rejoin.

**Resignation (added 2026-07-17, service-complete)**: resignation is a
replay-safe match-lifecycle concern, never a simulation-state mutation — a
resigned player is tracked in `resignedPlayerIds`, projected as wiped-out
through an `effectiveTeams` view for outcome/ceremony, and dropped from
`activePlayerIds` so it never gates another turn; recorded turns still replay
byte-identically. A `ResignMatch` protocol message and `RoomService.resignMatch`
finish the match if the resignation decides it, else resolve immediately if the
remaining active players were only waiting on the resigner. A two-step
`ResignControl` (irreversible, so it confirms) is wired into the planner header
and the waiting/turn-ready flow views, making resignation user-facing; its
browser validation is part of the manual Phase 12 pass.

**Still deferred to Phase 12.2**: the literal four-separate-local-browser-session
functional gate and physical-device checks. The two-real-network repeat moves to
Phase 12.5 with the production architecture migration. The retained Playwright
suite previously exercised four emulated-iPad browsers through one authoritative
planned turn and reconnect, but automated execution is paused and is not a
substitute for the manual gates.

---

### Phase 11.7 — planner sprite, timeline, and heading polish [✅ DRAFT COMPLETE]

**As built (2026-12-30).** The planner board is now drawn by three.js. The
sprites described here appear only in the 2D fallback.

**Goal**: make the planning board readable and its turn-budget honest before the
v1 ship gate. Four targeted fixes on the existing Phase 11.5 planner:

- **Real robot sprites** — render programmed robots with the Foundry Plate
  sprites (class body, posture swap, aim turret, team paint) instead of the
  placeholder circle + direction line, reusing the movie renderer's
  `createRobotSprite`/`loadRobotTextures` (`src/renderer/RobotSprite.tsx`,
  `src/renderer/robotTextures.ts`). Parameterize the renderer's hardcoded 28px
  `MOVIE_TILE_SIZE` so the planner's 24px board reuses it without forking.
- **Honest timeline** — the Program Horizon readout and preview scrubber share
  one value that auto-parks at the end of the current plan (`0.00s` when empty)
  and advances as actions are added: appends park at plan end, middle edits park
  at that action's end, and the user can scrub back. Fixes the readout being
  pinned at `15.00s / 15.00s`.
- **Live heading + hovered coordinates** — the board heading becomes a live
  "At tile X,Y" position readout that tracks the scrubber (agreeing with the
  on-board sprite), and the status chip shows the hovered tile's coordinates.
  The end-of-plan projection that seeds next-action planning stays separate.
- **Playback-parity camera controls** — bring the movie viewer's camera model to
  the planning board: mouse-wheel zoom about the pointer, primary-button drag
  on empty board space, one-finger touch pan, midpoint-preserving pinch zoom,
  visible zoom-out/percentage/zoom-in/reset controls, the same 0.5×–3× bounds,
  and density-matched Pixi backing resolution at high zoom. Panning must not
  accidentally program a tile or suppress robot/terrain contextual help.
- **Mode-aware targeting visual** — keep a subtle always-on heading glyph for
  the selected robot, then change the overlay when a firing tool is selected.
  Both firing modes use the same confirmed closed forward ±90° half-plane, so
  do not draw different cone widths or imply that Aim & Fire can shoot behind
  the robot. Instead, make their different intent explicit:
  - **Aim & Fire** shows the legal half-plane/range quietly, emphasizes the
    pointer-to-tile aim ray and fixed target tile, and colors eligible tiles
    with the Aim hit estimate (scan strength is always 16). Repeat fire keeps
    the same tile marked so movement away from it is visibly risky.
  - **Scan & Fire** shows the active acquisition half-disk clipped to the
    player-selected maximum distance, its inclusive boundary, and its firing-
    opportunity cadence/duration. Color eligible tiles with the Scan estimate,
    including the weapon's Scan accuracy column and the exact sight-strength
    penalty bands; wall-hidden tiles are blocked, and partial-obstacle tiles
    cool as strength falls. The exact perpendicular boundary may carry a
    distinct edge treatment because candidates there receive the confirmed
    +2 adjusted-distance acquisition penalty.
  - The Scan configuration sheet leaves the board visible, redraws the exact
    stepped half-disk as maximum distance changes, and keeps the overlay pinned
    after confirmation or when the timeline action is selected for editing.
  - Switching modes updates one overlay rather than stacking two cones. Pair
    color with a compact legend/labels such as `fixed tile` versus `auto-acquire`,
    hit percentage or score band, and blocked/out-of-range states. Derive every
    tile only from the scrubbed friendly state, terrain, and currently
    authorized contacts; never infer or expose hidden enemy positions/orders.
  - Direct-fire heat colors represent hit chance, not damage. For the same
    weapon, distance, and resolved cover, Aim versus Scan does not change the
    on-hit damage roll; it changes acquisition/tile locking, cadence, and
    potentially hit score. Target posture matters only through resolved cover;
    shooter posture has no independent accuracy/damage modifier. Explosive
    weapons do not use the direct-fire hit table, so show legal acquisition or
    target coverage, impact tile, and blast radius rather than a hit heatmap.
    Drive the estimates from a shared engine-faithful helper (extending the
    existing authorized `previewAim`/`estimate` path for Scan mode) rather than
    duplicating combat math in the renderer.

**Dependencies**: shipped Phase 11.5 planner. Required for the Phase 12.2 local
release candidate, but already draft-complete apart from the consolidated manual
review.

**Acceptance**: robots read as their class/posture/aim at a glance; the timeline
tracks planned time and auto-parks correctly on add/edit/delete/scrub; the
heading and hovered coordinates update live; the neutral heading glyph, fixed-
tile Aim overlay, and auto-acquire Scan overlay remain visually distinct while
sharing the same legal half-plane; planner wheel/drag/button/pinch camera input
matches Playback without click-through; mode-specific estimates match engine
score tests and render deterministically from authorized facts only. Unit tests
stay green and planner screenshots receive manual review.

**Draft-complete verification (2026-07-18)**: 276 Vitest tests, TypeScript,
formatting, and the production build pass. The four-client touch/browser room
flow was exercised during implementation with planner button/wheel zoom, drag
pan, touch help, live Aim and Scan overlays, range updates, post-confirm Scan
persistence, and reconnect. The high-resolution movie, terrain-preview, and new
planner Aim/Scan images were reviewed. Automated Playwright commands and CI
were subsequently disabled by user direction; browser/iPad validation and
future UI feedback are manual and screenshot-driven.
Physical iPad Safari remains a Phase 12.2 local-release gate; production-network
validation moves to Phase 12.5.

**Effort**: S–M.

---

### Phase 11.8 — targeting analysis and strategic fire explainability [✅ IMPLEMENTED / UI SUPERSEDED]

**As built (2026-12-30).** Targeting analysis is built. The Shot Analysis rail,
drawer and pin described below are not in the app; the 3D planner shows shot
facts on its order cards.

**Goal**: turn the provisional Phase 11.7 targeting overlay into a desktop-first
strategic analysis tool. The board should communicate the final estimated hit
chance across terrain at a glance, while hover/focus explains why a tile is
strong or weak in player language. Raw engine values remain available for
verification but never stand alone as unexplained UI. The canonical presentation
contract is `docs/spec.md` §6 "Planner targeting analysis."

**Dependencies**: Phase 11.7. This is planner UX closure before the Phase 12.2
local release candidate can be declared complete.

**Core model and correctness work**:

- Introduce a typed engine-faithful targeting breakdown shared by live score
  calculation and planner preview. It reports named signed factors, pre-clamp
  subtotal, clamped tier, each integer-halving step, threshold, and percentage;
  `calculateLiveFireScore` remains the outcome authority and must not diverge
  from the explanation path.
- Use the correct Aim/Scan weapon accuracy mapping and the correct Scan repeat
  interval. Aim copy says "fires in" for one shot and shows a repeat interval
  only when repeat fire is active. Scan copy says "checks immediately, then
  every X for N seconds" and uses `scanFiringIntervalTicks`, not the Aim firing
  interval.
- Replace the current average of hypothetical Upright/Ducking/Crouching results
  with an explicit posture basis. Default empty tiles to Upright, offer all 3
  posture assumptions, and override only with an authorized visible contact's
  current posture.
- Keep every preview participant-authorized and conditional. Hypothetical tile
  analysis may use public terrain and the player's projected robot state, but
  must not infer hidden contacts, future movement/posture, opposing orders, or
  the server RNG result.

**Board-wide targeting layer**:

- Dim the underlying arena enough for tactical overlays to read and suppress
  unrelated Home-area boundaries while a firing tool is active.
- Color each legal direct-fire tile by the final percentage after cover,
  distance, robot accuracy, weapon/terrain mapping, current stagger, and Scan
  sight penalty. Use the spec's Excellent/Good/Risky/Poor bands with stronger
  contrast than the Phase 11.7 wash.
- Give zero chance, out of range, outside angle, and sight blocked distinct
  treatments. Pair color with boundary, hatch, or iconography so the states
  remain distinguishable without color.
- Keep Aim and Scan visually recognizable without inventing different cone
  geometry: Aim emphasizes its ray and fixed tile; Scan emphasizes the
  maximum-distance acquisition footprint and opportunity timing.
- Remove the default per-tile blue cone-edge boxes and the footprint perimeter
  outline. Draw the confirmed half-plane as two boundary rays plus an arc (the
  arc doubles as the max-range limit) and mark the `<5`/`>12` damage
  breakpoints with labeled inner arcs at exact `(r + 1)`-tile radii. Surface
  the inclusive edge and Scan `+2` adjusted acquisition distance in the cursor
  tooltip and tile analysis.
- Show the final percentage as text on every eligible direct-fire tile by
  default, fading below a ~17-23px effective tile size, with a
  pointer-events-none cursor tooltip (chance, distance, adjusted damage) as
  the precision fallback.
- Direct-fire colors mean hit chance only. Explosives instead show legal
  impact/acquisition tiles, selected impact, blast radius, and damage falloff.

**Hover/focus analysis**:

- Add a stable Shot Analysis area rather than covering the dense board with a
  large cursor tooltip: a contextual rail docked beside the board (stacking the
  active firing tool's settings above the analysis) on ≥1024px viewports, and a
  collapsible bottom drawer below that. Hover and keyboard focus update it; the
  analyzed tile stays sticky when the pointer leaves the board, and pinning
  (panel button or the `P` shortcut) preserves it while the player inspects
  controls. While the Aim & Fire confirm is open, board clicks retarget in
  place.
- Maximize the board itself: a fixed-height app shell (slim hamburger header,
  collapsed-by-default timeline strip) lets the letterboxed canvas absorb all
  remaining viewport space with camera pan/zoom for detail.
- Lead with coordinate, legal status, range, target assumption/contact, and the
  estimated hit percentage. Follow with plain-language strategic factors:
  **cover**, **robot accuracy at this distance**, **weapon/target terrain**,
  **Scan clarity**, and active penalties.
- Put the reconciled signed arithmetic behind **Show calculation**. Explain that
  the final `0..19` value is a hit-table tier, show the threshold `/256`, and
  never label an unexplained value merely `score 13/19`.
- Show conditional consequences where useful: Aim chance if the observed target
  leaves the programmed tile, Scan edge-adjusted acquisition distance, and
  post-adjustment bullet damage range. Keep probability and damage visually
  separate.
- Preserve the existing right-click robot/terrain help contract. Shot Analysis
  may link to that terrain/robot topic rather than silently changing what
  right-click means in targeting mode.

**Tests required**:

- Table-driven unit tests compare every breakdown's final tier with
  `calculateLiveFireScore` across robot accuracy tiers, Aim/Scan weapon columns,
  distance boundaries, target terrains, cover classes, Scan-strength bands,
  stagger, and off-aimed-tile halving.
- Arithmetic tests require displayed factors to sum to the displayed subtotal
  and verify clamp, halving, threshold, and rounded percentage order, including
  the documented `17 -> 208/256 -> 81%` example.
- Planner tests prove posture assumptions are explicit and never averaged;
  authorized contacts override only their own tile without adding hidden state
  to props, DOM, canvas labels, or accessibility text.
- Overlay tests distinguish eligible percentage bands, zero chance,
  angle-blocked, out-of-range, sight-blocked, and explosive coverage. Scan
  cadence tests cover Burst and Missile, whose Scan intervals differ from Aim.
- Manual desktop review at 100% and 125% zoom covers representative Open,
  Rough, Bush, Low Wall, and Wall layouts; grayscale/color-vision review proves
  status is not color-only. Retained screenshots are updated after review, but
  automated Playwright execution remains paused until deliberately re-enabled.

**Acceptance criteria**:

- A player can identify strong and weak direct-fire areas from the board without
  hovering, and can explain a hovered tile's percentage in terms of cover,
  distance/accuracy, terrain/weapon, and Scan clarity without prior knowledge of
  the engine table.
- Every displayed percentage and advanced calculation matches the engine; no
  signed-factor example fails to reconcile.
- Aim, repeat Aim, Scan, and explosive targeting communicate their distinct
  timing/targeting semantics while retaining the single confirmed half-plane.
- The overlay is readable over all shipped terrain, no longer conflates
  low-chance with blocked, and exposes no hidden or future information.

**Effort**: M.

**Implemented 2026-07-19 (revised same day)**: live resolution and planner
previews share a dependency-free, typed score-arithmetic primitive. The board
shows a final-chance heatmap without per-tile percentage text, plus a
single-source luminance-ordered palette with dim/hatch/reverse-hatch blocked
treatments, the half-plane wedge plus `(r + 1)`-tile damage/range arcs
replacing the cone-edge outlines, and a cursor tooltip with chance/distance/
damage and the Scan cone-edge `+2` note. Shot Analysis and the active firing
tool's settings dock in a contextual right rail (bottom drawer under 1024px);
the analyzed tile is sticky across pointer-leave, pinnable via button or `P`,
and Aim & Fire retargets on board click. Scan & Fire board clicks pin the
hovered analysis without programming movement; all firing tools own left-click
until canceled or completed. The planner shell is board-first: a
slim hamburger header, a collapsed-by-default timeline, and a full-height
letterboxed canvas replace the fixed width cap. Explosive weapons retain
coverage/blast analysis rather than showing a false hit percentage.

**Verification**: Vitest coverage includes fit transform, palette ordering,
tooltip rules, and wedge/ring geometry vs preview-truth property tests; strict
typecheck, ESLint, Prettier, and a Next.js production build pass. Phase
remains in progress until the specified 100%/125% desktop terrain,
grayscale/color-vision, and retained-screenshot review is completed; automated
Playwright execution remains paused by policy.

---

### Phase 11.8.1 — board-first planner commands, timeline, and full-width targeting board [✅ IMPLEMENTED / 2D FALLBACK ONLY]

**As built (2026-12-30).** The 3D planner replaced this layout (`SquadRail`,
`CommandBar`, `TurnTrack`, `ShotCard`, `ScanCard`). The components described here
render only in the 2D fallback, used when a browser has no WebGL2.

**Goal**: augment Phase 11.8 without changing its combat math or targeting
overlay. The planner should be one stable, board-first workspace: selecting a
robot, changing posture/heading, configuring fire, or editing its timeline must
not open a full-board command modal or resize/fade the arena. The timeline must
remain readable as a command sequence while communicating useful time
proportionality and preserving a simple original-style append/remove-last
programming model. The persistent vertical order is **global header → robot
selector → selected-robot timeline → robot actions → arena**, leaving the
entire lower workspace to the board.

**Dependencies**: Phase 11.8 targeting calculations, heatmap, structural guides,
tooltip, and fire-mode click ownership. This is a presentation and interaction
cleanup; it must not change authoritative command shape, timing, legality,
visibility, or resolution.

**Layout and shared interaction**:

- Remove the contextual targeting rail and its narrow-viewport drawer from the
  active planner layout. Entering, switching, confirming, or canceling a firing
  tool must never change the arena's rendered width or camera transform.
- Remove the full-screen **Robot Commands** modal and its faded backdrop.
  Routine planner actions must leave the board visible and interactive; the Aim
  review card may overlap a small board area temporarily but must not apply a
  board-wide fade or blur.
- Put the compact selected-robot timeline between the robot selector and the
  robot-action strip. Keep posture, scan direction, conditional weapon/ammo,
  **Aim & Fire**, **Scan & Fire**, and the active firing tool's contextual
  controls in one stable strip immediately above the arena. Switching modes may
  replace controls within that strip but must not move the timeline, resize the
  arena, or cause unrelated controls to jump.
- Keep the default timeline to one compact selected-robot lane plus its ruler
  and playhead. **All Programs** is a temporary expanded coordination view; it
  must collapse back to the single lane and must not reserve permanent height
  that would otherwise belong to the arena.
- Keep one slim global header. Place menu, Undo, and Redo together in its upper
  left; keep save/sync and **Lock Orders** in the upper right. Coordinates and
  routine cursor status belong on the map or in its tooltip, not in the center
  of the global header.
- Show a weapon selector only when the selected robot has more than one weapon
  currently available at the append point. In the v1 roster this applies only
  to the Missile robot while both its finite Missile Launcher and unlimited
  Rifle are available. A single available weapon is read-only identity, not a
  one-option selector.
- Keep hypothetical-target posture as the one shared analysis control, defaulted
  to Upright. Authorized visible contacts continue to use their observed posture
  regardless of this assumption.
- Preserve the exact cursor tooltip for tile-level chance, distance, adjusted
  damage, blocked status, and Scan cone-edge acquisition information. A desktop
  board click in Scan mode has no effect. A touch tap positions and retains the
  same tooltip as the iPad replacement for hover; it does not create separate
  locked-analysis state.
- Move the chance/status legend into a readable translucent overlay at the
  bottom center of the arena and group the hypothetical-target posture control
  with it. The whole panel blocks board hover, click, drag, and touch input and
  clears the board tooltip on entry, so it feels like separate interaction
  chrome. The panel wraps without covering an excessive portion of the board at
  the 1024×768 landscape target.
- Place damage-zone and range labels along the cone boundary with the longest
  visible run to the arena edge, retaining each label's ring radius and clamping
  by its rendered bounds so labels neither overlap on the centerline nor crop.
- Overlay the compact zoom controls at the arena's bottom right. Keep zoom out,
  percentage, and zoom in prominent; demote reset/fit to the percentage control,
  a shortcut, or overflow rather than spending a permanent fourth button.
  Remove the persistent pan/zoom instruction after first-use guidance.
- Replace the permanent bottom planner notice with transient, severity-correct
  feedback. Do not use a disconnected/cloud-off icon for routine command
  messages or repeat the global private-draft/lock state beneath the map.
- Let the canvas consume the remaining workspace while preserving square tiles
  and whole-arena fit below the action strip. The top controls use content-sized
  fixed bands rather than a competing dashboard or vertically growing sidebar.
  Add a thin presentation-only arena bezel outside the playable grid so the
  battlefield reads as a contained arena; it must not add targetable terrain,
  coordinates, or engine state.

**Robot selection and direct commands**:

- Clicking/tapping a robot on the board or in the timeline/roster selects it
  only. It must not open a dialog. Switching selection cancels or safely exits
  an incomplete targeting mode and updates the board projection and timeline.
- Show robot identity by class, with a duplicate ordinal only when required:
  **Rifle**, **Burst**, **Auto**, **Missile** for the four-robot roster and
  **Rifle 1**, **Rifle 2**, **Burst 1**, and so on when classes repeat. Keep the
  numeric keyboard shortcut as a separate badge rather than naming robots
  `R1`, `R2`, etc.
- Movement remains the default map interaction for the selected robot. Put the
  selected robot's posture plus **Aim & Fire** and **Scan & Fire** actions in the
  stable board toolbar.
- Put one original-inspired circular **Scan direction** control beside posture
  in the stable action strip; do not surround the selected robot with eight
  map-overlay arrows. The circle shows the current centerline, one uniformly
  styled legal forward semicircle, and a muted rear semicircle. Do not reproduce
  dark-center/light-edge accuracy bands: live fire has no general center-90°
  bonus or outer-45° penalty, and the board overlay already communicates the
  actual terrain/cover/chance model.
- The scan circle quantizes click/tap/drag and keyboard input to the eight
  absolute headings. Pointer movement previews the corresponding board wedge;
  commit queues one absolute scan-heading command. It must retain a visible
  direction name, semantic label, focus state, and coarse-pointer target without
  making the control world-scaled or camera-dependent.
- Posture choices use the same recognizable **Upright**, **Ducking**, and
  **Crouching** silhouettes in the action strip and timeline. An icon-first
  treatment is acceptable when the group/current posture is visibly named and
  each option retains an accessible name and hover/focus help. A standalone
  minus-in-a-box is not an understandable Ducking control.
- Do not display command-cost badges or timing copy beside these direct action
  controls. Command timing belongs in the resulting timeline entry and its
  details, keeping the board toolbar compact.

**Weapon and ammunition presentation**:

- Compute weapon availability from the selected robot's projected state at the
  end of its current plan, because all new commands append there. For the
  Missile robot, combine the only meaningful choice and count in a compact
  control such as **Missile Launcher · 2** / **Rifle**.
- Show ammunition only for finite resources. The v1 Rifle, Burst Gun, and Auto
  Rifle are unlimited and receive no infinity/ammo badge; Burst's three bullets
  per shot describe one attack's damage behavior, not an ammunition pool, and
  belong in targeting details/Field Guide rather than persistent planner chrome.
- When planned commands spend or conservatively reserve every missile, collapse
  the selector to read-only **Rifle** while retaining a compact **Missiles 0**
  status so the fallback is understandable. Undo/remove-last restores both the
  projected count and selector when missiles become available again.
- Keep firing cadence contextual rather than permanent: Aim/Scan configuration,
  confirmation, timeline details, and the Field Guide may state the relevant
  interval or opportunity count. Do not turn cadence back into cost badges on
  the direct-action buttons.

**Timeline and edit history**:

- Use a consistent original-inspired glyph language so every command remains
  immediately identifiable without forcing a full text label into every short
  block: movement is a sequence of directional arrows; posture uses the same
  silhouette as the action strip; scan-heading change uses a miniature oriented
  scan circle rather than a movement arrow; Aim uses the selected weapon icon
  plus target coordinates; Scan uses scan/weapon identity plus maximum distance
  and duration; deploy uses robot/position identity plus coordinates.
- Keep essential parameters visible beside the glyph where they define the
  command. Full command name, exact timing, route, weapon, and other details
  remain available on hover/focus/long-press and through semantic labels. Do not
  reduce an unfamiliar command to an unexplained symbol.
- Use hybrid sizing: every command receives a readable visual minimum width,
  while longer commands grow relative to duration. The 0–15 second ruler,
  scrubber/playhead, and exact start/end positions communicate authoritative
  timing even where the minimum exaggerates a short command.
- Place the scrubber directly below the command-glyph lane on the same horizontal
  time axis, forming one compact two-row timeline band. Show current/end time at
  the edges or playhead; do not spend a separate header row on a disconnected
  **Program Horizon** panel or duplicate scrubber.
- Treat the scrubber as a read-only preview playhead, not an insertion point or
  timeline editor. Dragging or tapping it updates the predicted board snapshot
  for every friendly robot at that time and shows the current time beside the
  playhead. It never reorders, splits, inserts, or removes commands.
- The playhead auto-parks at the selected robot's program end after appending,
  remove-last, clear, undo/redo, or switching robots. Adding an action while
  previewing an earlier time first returns the preview to the end; commands are
  still appended there. Selecting a command previews its completion boundary.
- Give the scrubber a coarse-pointer hit region of at least 44 CSS px without
  making its visible rule disproportionately thick. Scrubbing and command
  long-press must have distinct Pointer Events ownership so either gesture can
  be canceled without page scrolling or accidentally mutating the program.
- Hover or keyboard focus shows exact start, end, duration, and command details.
  On iPad, a cancellable long-press opens the same detail popover without
  removing the command, triggering timeline scrub, or scrolling the page.
- Treat each robot's timeline as an append-only draft stack. Only its final
  command exposes a clearly labeled **Remove Last Action** control. To change an
  earlier action, remove later commands from the end, remove that action, then
  program the replacement and suffix again. Do not preserve or silently shift a
  downstream suffix whose position, posture, heading, ammo, or legality may have
  depended on the removed command.
- Do not place edit/trash controls on every command block. Clicking/tapping a
  block previews its completion boundary and exposes its details; it does not
  mutate the plan. Replace any unexplained bracketed minus or other unlabeled
  indicator with a named/icon-labeled state or remove it.
- Show one selected-robot lane by default and an expandable all-programs view
  for cross-robot coordination. Robot selectors switch selection without
  opening command controls, and the lane/selector must not duplicate ambiguous
  `R1`–`R4` identities. The expanded view aligns all lanes to the same 0–15
  second ruler and playhead, then collapses without changing the preview time.
- **Clear plan** names the selected robot explicitly and remains undoable.
- Undo and Redo operate on one shared, turn-scoped history across all robot
  timelines, not only the immediately preceding state. Every append,
  remove-last, clear, route, posture, heading, Aim, and Scan mutation
  participates; a new action after undo clears the redo branch. The newest 50
  mutations remain available until lock, authoritative rebase, or explicit
  draft replacement; the oldest entry drops first when the bound is exceeded.

**Scan & Fire flow**:

- The fire-control strip contains only the mode/weapon identity or conditional
  multi-weapon choice, maximum distance, duration in seconds, **Cancel**, and
  **Add Scan & Fire**. The shared hypothetical-target posture remains with the
  bottom legend rather than being duplicated here.
- Omit a weapon selector when only one weapon is available; retain the compact
  conditional Missile Launcher/Rifle choice when both are available. Remove the
  long acquisition explanation, persistent detailed Shot Analysis, and
  calculation breakdown. Timing and legality remain available through concise
  inline copy, the map overlay, tooltip, and existing Field Guide/context help.
- Changing distance, duration, or posture updates the overlay immediately.
  Confirming or canceling restores normal movement and robot-selection clicks.

**Aim & Fire flow**:

- The fire-control strip contains the mode/weapon identity or conditional
  multi-weapon choice, selected target, finite **Fire time** in seconds, its
  derived shot count, **Cancel**, and a **Review Shot** action. Board clicks
  select or retarget while the mode is active. Fire time advances in exact
  weapon intervals and caps its shot count by remaining budget and finite ammo.
  The posture assumption remains grouped with the bottom legend.
- Keep the useful posture-estimate breakdown out of the persistent planner
  chrome. **Review Shot** opens a small confirmation card after a legal target
  is selected: show target coordinate and distance, fire time, derived shot count, and the 3
  compact posture estimates for a hypothetical target. For an authorized
  visible contact, show only its observed-posture estimate.
- The confirmation card provides **Back** and **Add Aim & Fire**. It may cover a
  small portion of the arena temporarily, but primary controls must not be
  world-anchored behind the robot because edge placement, pan/zoom, and touch
  would make that location unstable.

**Responsive, accessibility, and verification**:

- Preserve visible keyboard focus, semantic labels, Escape cancellation, arrow
  key board navigation, and Pointer Events-based mouse/touch parity. Interactive
  controls remain at least 44×44 CSS px on coarse pointers.
- At desktop 100%/125% zoom and iPad landscape 1024×768, verify that the control
  stack remains legible, the default timeline stays to one lane, the legend
  does not block required board interaction, and the arena dimensions do not
  change between movement, Aim, and Scan modes.
- Add focused component/state coverage for Scan parameter changes and locked
  hover readout, Aim retarget/repeat/review/confirm, cancellation, tail-only
  timeline behavior, robot-only selection, heading/posture controls, full
  multi-action undo/redo across robot switches, timeline hybrid sizing/details,
  scrub-to-preview and auto-park-at-end behavior, shared-time all-program lanes,
  scan-circle direction input/preview and uniform forward-half rendering,
  conditional Missile weapon selection and projected finite-ammo restoration,
  and restoration of movement after the action completes.
- Update retained screenshots for idle, Aim targeting, Aim confirmation, Scan
  targeting, the posture/scan-circle action strip, Missile weapon/ammo states,
  icon-based selected/all-program timelines with their directly attached
  scrubber, and the narrowest supported landscape layout. Automated Playwright
  execution remains paused until deliberately re-enabled.

**Acceptance criteria**:

- Aim and Scan can be fully configured and confirmed without a side rail or any
  horizontal arena shrink.
- Scan exposes only distance, duration, and action controls; Aim exposes target,
  finite fire time with derived shot count, and an on-demand confirmation. Their shared posture
  assumption remains with the bottom legend.
- The bottom map legend and mouse/touch tooltip preserve the useful Phase 11.8
  information without restoring persistent detailed Shot Analysis.
- Firing-mode left click never programs movement, and normal board behavior
  returns immediately after confirm or cancel.
- Selecting a robot never opens a board-blocking modal; posture, heading, Aim,
  and Scan are fully programmable with the arena continuously visible.
- The stable action strip uses shared posture silhouettes and a circular scan
  direction control; no robot selection produces eight on-board heading arrows.
  The scan circle depicts one uniform legal forward semicircle and does not
  invent center/edge accuracy bands.
- Only a robot with more than one currently available weapon receives a weapon
  selector. Finite Missile ammunition remains visible and plan-aware; unlimited
  weapons and Burst's per-shot bullet count do not create ammo clutter.
- Timeline blocks use consistent command glyphs and essential parameters, add
  useful duration proportionality without reducing short actions to mysteries,
  and expose exact details on hover/focus/long-press. Only the final action is
  removable; changing an earlier action requires removing and rebuilding the
  suffix.
- The compact selected-robot timeline sits between robot selection and robot
  actions. Its 0–15 second scrubber sits directly beneath the command lane,
  previews the board without editing orders, auto-parks at the program end after
  mutations, and shares one time across the temporary all-programs view.
- Undo/redo can traverse the retained 50-edit current-turn history across
  multiple robots, and the controls remain in the global header's upper left.
- The fitted arena and its presentation-only bezel consume the complete lower
  workspace beneath the compact header/selector/timeline/action stack. The
  1280×720 desktop and 1024×768 iPad landscape layouts introduce neither page
  scroll nor unstable mode-dependent dimensions.

**Effort**: M.

**Fire-control slice implemented 2026-07-19**: the targeting rail,
narrow-viewport drawer, weapon selectors, persistent Shot Analysis, and explicit
Pin Tile control are removed. Aim and Scan now use controlled contextual strips
in the board heading, so the workspace contains only the full-width arena. Scan
exposes distance, seconds, and confirm/cancel; Aim exposes target, repeat, and a
legal-target-gated **Review Shot** confirmation containing the existing
authorized posture estimates. The shared posture control and enlarged
chance/status legend form a bottom-center map overlay that blocks board input
across its complete bounds. Aim has a finite fire-time input that advances in
exact weapon intervals and displays the resulting shot count, capped by budget
and finite ammo. Confirmation materializes that count as consecutive ordinary
Aim selectors, leaving room for later commands. Ctrl+Shift defaults to 2 firing
intervals. Legacy continuous-repeat commands remain accepted for
draft/replay compatibility. Scan desktop clicks are inert, touch taps retain
the ordinary cursor tooltip, and damage/range labels follow the longest visible
cone boundary. Confirm/cancel restores ordinary board interaction.

**Planner-workspace slice implemented 2026-07-19**: robot selection is now a
class-named, duplicate-aware selector and never opens a command dialog. The
modal is removed from the active planner path. A stable action strip provides
shared posture silhouettes, a keyboard/pointer eight-way circular scan control
with live uniform-wedge preview, plan-aware Missile Launcher/Rifle selection,
finite missile status, and Aim/Scan entry. Exhausted missiles collapse to the
read-only Rifle fallback and undo restores the prior choice and count.

The selected robot receives one compact icon timeline by default. Commands use
glyphs plus essential parameters, hybrid duration sizing, exact accessible
details, and a directly attached shared scrubber/playhead. All Programs expands
temporarily on the same time axis. Command selection previews its completion;
only the final action exposes Remove Last Action, while Clear names the robot.
All mutations continue through the existing shared, bounded turn-scoped reducer
history, with Undo/Redo moved beside the global menu. The arena now has a
presentation-only bezel, overlaid compact camera controls, and transient
severity-correct notices. The active-mode slot stays height-stable, so Aim/Scan
changes do not reflow the board.

**Verification**: 317 Vitest tests pass, including focused presentation tests
for duplicate-aware robot identity, conditional finite-ammo weapon controls,
command glyph parameters, heading rotation, tail-only removal, the selected
timeline lane, compact Scan, Aim review/fire time, and posture/legend behavior.
Strict typecheck, ESLint, Prettier, and the production build pass. The retained
browser spec has been updated to the modal-free append/remove-last vocabulary
but was not run because automated Playwright execution remains paused. Manual
desktop/iPad screenshot review remains the final phase closure item.

---

### Phase 11.8.2 — planner space efficiency, glyph timeline, and overlay placement [✅ IMPLEMENTED / 2D FALLBACK ONLY]

**As built (2026-12-30).** As for 11.8.1: this layout is now the 2D fallback.

**Goal**: close the space and clarity gaps found in the 2026-07-19 desktop
review of the Phase 11.8.1 build. The arena should genuinely reach the
viewport edges with a minimal, aligned control stack above it; the timeline
should read like the original's glyph strip — identifiable commands with
honest relative duration and no words inside blocks; the firing controls
should reuse the space of the buttons they replace; and board overlays (zone
labels, legend) should place themselves intelligently instead of colliding or
covering play area. Presentation and interaction only: no change to command
shape, timing, legality, targeting math, or resolution.

**Dependencies**: Phase 11.8.1. Reuses its glyph vocabulary, scan circle,
fire-control strips, bounded undo history, and overlay geometry modules.

**Review findings this phase resolves** (screenshot 2026-07-19, 1165px-wide
window, Rubble Three, Rifle robot top-center facing S):

1. Side gutters remain: page padding plus board-card border/padding plus the
   min-axis letterbox keep the arena off the viewport edges even in a narrow
   window.
2. The pre-arena stack (header, selector row, timeline, heading row, action
   strip) consumes ~460px; the selector row is mostly empty to the right, the
   timeline blocks are word-heavy with generous padding, and the board-heading
   row ("RIFLE · At tile 11,0") duplicates information of low value.
3. The Scan config card floats at the heading row's right, misaligned with the
   action strip below; the strip mixes top-edge captions, floating help marks,
   a read-only Weapon group on single-weapon robots, and text-labeled posture
   buttons.
4. Damage/range labels anchored to the longest _boundary_ ray cluster and
   collide near the top edge ("−4 dmg" over "≤18 tiles") even when the
   heading centerline has the longest clear run; the "+4 dmg inside" tag
   detaches visually from its arc.
5. The bottom-center legend + posture overlay is large, blocks central board
   input, and competes with the zoom overlay.

**Full-bleed arena and camera default**:

- Remove the board card chrome around the arena band. The arena area runs
  full-bleed to the left/right viewport edges; the Phase 11.8.1
  presentation-only bezel is the sole frame, and page padding applies only to
  the control bands above.
- Default and reset camera is **fit-width**: the arena fills 100% of the
  workspace width, cropping vertically when the remaining height is shorter
  than the arena. Panning and zoom-out (down to whole-arena fit) reach the
  cropped portion; keyboard tile navigation auto-pans to keep the cursor
  visible. With the condensed top stack, the cropped fraction at 1280×720 and
  1024×768 must stay small enough that the Home rows remain reachable with one
  short pan.
- Move the cursor coordinate + validity readout onto the map as a small
  upper-right overlay chip (hover/keyboard updates it; it never captures
  pointer input). Delete the board-heading row entirely — the robot's class
  lives in the selector chip and its tile is visible on the board.

**Combined selector and program-summary band**:

- Merge the robot selector row and the timeline topline into one band: robot
  chips on the left; the selected robot's compact time summary (used /
  budget · remaining) on the right; **All Programs** and an overflow menu at
  the far edge. **Clear {robot}** moves into that overflow (it stays undoable
  and named); it no longer spends a permanent labeled button.
- Compact the chips: keyboard-ordinal badge, class name, and a thin HP bar
  rather than `140 HP` text. Chips must fit one row for 8 robots at 1024px
  landscape (future Battle/Campaign rosters); wrapping is the fallback, never
  horizontal scroll.

**Glyph timeline (original-inspired)**:

- Timeline blocks show the Phase 11.8.1 glyph only — no command name or
  parameter text inside the block. Duration stays hybrid-proportional on the
  0–15s axis with a small readable minimum; identical repeated Aim selectors
  read as a run of identical glyph cells. All names, parameters, exact
  start/end/duration, and **Remove Last Action** remain on hover/focus and
  touch long-press, and in each block's accessible label.
- Collapse ruler, lane, and scrubber into one two-row band: tick marks render
  inside the lane background, the playhead rides directly on the lane, and the
  current time appears at the playhead only (the band's right edge shows
  remaining time). No separate ruler row, no detached scrubber row, no
  duplicated time text.
- The lane never scrolls horizontally within budget; only an over-budget tail
  (greyed, as today) may extend past the 15s mark.
- **All Programs** expands as a temporary overlay panel _over_ the action
  strip and upper arena (absolutely positioned; the layout below does not
  reflow), aligning every robot lane to the shared axis and playhead for turn
  review, with the same scrubber. Escape or the toggle collapses it; the
  preview time is preserved.

**Action-strip alignment and in-place fire takeover**:

- One baseline-aligned strip: posture trio · scan circle · conditional weapon
  · Aim & Fire · Scan & Fire. Group captions use one consistent small-caps
  treatment with a single aligned help affordance per group (or help folded
  into control tooltips); no floating question marks or text touching the band
  edge.
- Activating a fire mode **replaces the Aim & Fire / Scan & Fire buttons in
  place** with that mode's compact controls, keeping the strip's height and
  the other groups' positions fixed: Scan swaps in `⌖ distance · seconds ·
Add · ✕`; Aim swaps in `target readout · fire time · shots · Review · ✕`.
  Cancel/confirm restores the two entry buttons. The floating config card and
  the idle "Select Aim or Scan to configure fire." placeholder are removed.
- Hide the Weapon group entirely for single-weapon robots — no read-only
  label. The Missile robot keeps the compact plan-aware
  `Missile Launcher · N / Rifle` choice and exhausted-fallback behavior.
- Replace the current posture icons with modern redraws of the original's
  standing/ducking/crouching silhouettes (crisp currentColor SVGs), used
  identically in the strip, timeline glyphs, and bottom legend. Buttons are
  icon-only with accessible names and hover/focus tooltips; the visible
  `upright/ducking/crouching` text labels are removed and the group caption
  names the current posture.
- Specify the scan circle's touch contract explicitly: press-drag previews the
  wedge on the board through pointer capture, release commits the quantized
  heading, and releasing with the pointer moved outside the control cancels
  instead of committing. Keyboard behavior is unchanged.

**Board overlay placement and collision handling**:

- Zone/range label anchoring considers three candidate rays from the wedge
  center — the heading centerline and both perpendicular boundary rays — and
  chooses the ray with the longest in-arena visible run. Each ring's label
  sits at its own radius along that ray, so the top-center robot facing S
  places labels down the board's middle while an east-edge robot facing E
  places them down the boundary line.
- Clamp and de-overlap by rendered bounds: labels never crop at the arena
  edge and never intersect each other; when two would collide (short runs,
  small arenas), nudge along the chosen ray while keeping each label visually
  attached to its arc, or drop the least informative label rather than
  overlapping.
- Compact the bottom overlay: a one-row swatch legend plus the icon-only
  posture trio, collapsible to a small pill, anchored bottom-left opposite the
  zoom overlay so the two never collide. It continues to block input only
  under its own (now smaller) bounds and must not cover Home rows at
  1024×768.

**Tests required**:

- Pure-geometry tests for candidate-ray selection (top-center/S → centerline;
  east-edge/E → boundary; corner cases pick the longest run) and for
  measured-bounds de-overlap/clamping.
- Component tests: fire-mode takeover preserves strip height and sibling
  positions; weapon group absent for single-weapon robots; glyph-only blocks
  keep full accessible labels and hover/long-press details; merged
  selector/summary band renders 4- and 8-robot rosters without scroll; All
  Programs overlays without reflowing the strip; Clear reachable and undoable
  from the overflow.
- Camera tests: fit-width default/reset math, zoom-out floor at whole-arena
  fit, keyboard-cursor auto-pan.
- Manual desktop 1280×720 + 1440×900 and iPad landscape 1024×768 review:
  arena touches side edges, top stack height budget, label placement for the
  four review poses (top/S, east/E, center/any, corner/diagonal), legend and
  zoom overlays non-colliding, touch scan-drag and long-press details.

**Acceptance criteria**:

- The arena spans the full viewport width at default zoom with no side
  gutters; everything above it fits in three compact aligned bands (header;
  selector+summary; timeline) plus the single action strip.
- Timeline blocks are glyph-only and duration-proportional; a player can
  identify command type and relative length at a glance, and full detail is
  one hover/long-press away. The original-style single-band ruler/lane/
  playhead replaces today's three stacked rows.
- Configuring Aim or Scan changes nothing outside the strip slot the entry
  buttons occupied; alignment, height, and the arena are stable.
- Zone/range labels sit on the longest clear run, never overlap, never crop,
  and stay attached to their arcs across headings and arena positions.
- Posture is icon-only with recognizable original-inspired silhouettes;
  single-weapon robots show no weapon control; the bottom overlay is compact,
  collapsible, and never collides with the zoom controls.

**Effort**: S–M.

**Implemented** (presentation/interaction only; no engine, command-shape,
timing, legality, targeting-math, or visibility change):

- Ring-label geometry reworked in `src/planner/overlayGeometry.ts`:
  `labelRayAngle` chooses among the heading centerline + both boundary rays by
  longest in-arena run (centerline-preferring on ties), and `placeRingLabels`
  positions each label at its own radius along that ray, clamps inside the
  arena, de-overlaps by measured bounds, and drops the least informative label
  (far-penalty < near-bonus < max-range) rather than overlapping. `ArenaCanvas`
  measures the PixiJS `Text` bounds and consumes the placements.
- Fit-width camera in `src/lib/fitTransform.ts`: `fitTransform(…, "width")` fills
  the viewport width and crops vertically; `fitWidthZoomFloor` gives the dynamic
  zoom-out floor (contain ÷ width, ≤ 1). `ArenaCanvas` threads the fit-width base
  through all five call sites, uses a dynamic `clampZoom`, resets to fit-width,
  and auto-pans keyboard tile navigation to keep the cursor visible.
- Full-bleed arena: the board card/heading chrome is gone; the arena region
  breaks out of the page inline padding (`--planner-pad-x`) so it reaches the
  viewport edges while the control bands keep padding. The cursor coordinate +
  validity readout is now a non-interactive upper-right chip on the map.
- Merged selector + program-summary band (`RobotSelector`): ordinal badge,
  class name, thin HP bar; used/budget summary; All Programs toggle and a
  band-local `⋯` overflow holding Clear {robot} (shares `useDisclosure` with the
  header `PlannerMenu`).
- Glyph-only single-band timeline (`Timeline` + reusable `TimelineLane`): ruler
  ticks behind the lane, playhead riding on the lane, remaining at the right
  edge; names/params/times and Remove Last Action live in the hover/focus/
  long-press detail popover and accessible labels. `AllProgramsOverlay` reuses
  the lane on a shared axis/playhead as an absolutely-positioned panel that does
  not reflow the layout below; Escape or the toggle collapses it.
- Action strip: aligned small-caps captions, icon-only posture (caption names
  the current posture), weapon group hidden for single-weapon robots, and
  in-place Aim/Scan takeover of the entry-button slot at constant height; the
  floating config card and idle placeholder are removed. The scan dial cancels
  when released outside its bounds.
- Compact bottom overlay (`TargetingLegend`): one-row swatch legend + icon-only
  posture trio, collapsible to a pill, anchored bottom-left opposite the zoom
  overlay.

**Verification**: `npm test` (336 passing, +19), `npm run typecheck`,
`npm run lint`, `npm run format:check`, and `npm run build` all pass. New pure
tests cover candidate-ray selection (top-center/S → centerline, east-edge/E →
boundary, corner/diagonal → longest run) and measured-bounds de-overlap/drop,
plus fit-width math and the zoom-out floor. Component tests cover the fire-mode
takeover replacing the entry buttons, weapon group absent for single-weapon
robots, icon-only posture with the caption naming it, glyph-only cells retaining
full accessible labels, the merged band rendering 4- and 8-robot rosters, and
the All Programs overlay. Automated Playwright stays paused; the manual review
checklist below is open: desktop 1280×720 + 1440×900 and iPad landscape
1024×768 — arena touches side edges, the top stack fits three bands + strip,
label placement for the four review poses, legend/zoom overlays never collide,
and touch scan-drag + long-press details.

---

### Phase 12 — local resilience and trust-boundary implementation [✅ IMPLEMENTED]

**Goal**: make the complete local WS/SQLite game fail safely before presentation
polish or deployment migration. This phase owns defensive code and automated
coverage, not manual browser/device sign-off.

**Implemented scope**:

- strict incoming protocol/order schemas, payload/rate limits, validated arena
  imports and replay deserialization;
- planner/movie Error Boundaries with canonical-state recovery actions;
- runtime validation of outgoing and incoming participant projections;
- explicit connecting, retrying, resumed, room-missing, seat-forfeited, and
  incompatible-protocol outcomes;
- an app-scoped reset for corrupt room/planner local data;
- opaque support ids for unexpected failures without hidden-data leakage;
- durable pending seed/nonce recovery and canonical-state preservation around
  failed resolution;
- request-id caching, locked-order uniqueness, restart recovery, and focused
  idempotency coverage for start, lock, resolve, acknowledge, and resume.

**2026-12-30 (v1 release push, `rooms` stream)**: added the play-on vote, seat
moves between devices, rematches, following a match after elimination, lobby
leave/remove, one live connection per page, and one stored row per turn. See
`docs/spec.md` and `tasks/ship-rooms-design.md`.

**Acceptance**: the resilience/trust-boundary implementation and focused tests
are complete. Manual presentation, multiplayer, restart, desktop, and physical
device evidence belongs to Phases 12.1–12.2.

**Effort**: L.

---

### Phase 12.1 — bounded v1 match-flow presentation polish [✅ IMPLEMENTED]

**As built (2026-12-30).** A rematch, listed below as absent, was added in the v1
release work.

**Goal**: give the local v1 a coherent beginning, middle, and end before the
release-candidate evidence pass. Polish only the non-planner match flow where
the remaining Phase 13 backlog has clear v1 value: home/setup, waiting/movie,
and Final Ceremony/results.

**Dependencies**: implemented Phase 12 resilience and the implemented Phase
11.8–11.8.2 planner. This phase must not change engine rules, authoritative room
semantics, protocol messages, storage, replay bytes, visibility projections, or
the Phase 12.5 deployment architecture.

**Canonical agent handoff**: `tasks/phase12.1-presentation-polish.md` contains
the exact work packages, file boundaries, tests, non-goals, and acceptance
checklist. If that handoff and this summary disagree, this section controls
scope and the handoff supplies implementation detail.

**Scoped work packages**:

1. **Final Ceremony/results clarity** — name and visually identify the winning
   Team in unique-Side v1 instead of leading with an abstract Side number; make
   draw, scores, team identity, and exit actions immediately understandable.
2. **Match-flow shell consistency** — waiting, movie, and results use one compact
   hierarchy for room/team/turn identity, connection state, Field Guide, and the
   next primary action; remove dead ends and ambiguous return paths.
3. **Authorized movie completion UX** — keep the arena primary at desktop/iPad
   sizes, make turn/completion state and the acknowledge-and-continue action
   easy to find, and keep explanations/Team Data readable without changing
   playback or acknowledgement semantics.
4. **Home/setup priority pass** — keep Create/Join, recent rooms, invite, ready,
   corner, and Start Match controls obvious and above the fold at supported
   viewports; reduce decorative/demo content only when it competes with play.
5. **Cross-surface consistency** — reuse existing tokens/components and align
   typography, spacing, status language, team identity, focus, and button
   hierarchy across these surfaces. Do not create a new design system.
6. **Focused automated coverage** — add component/pure tests for winner/draw
   presentation, safe navigation/actions, and any extracted view-model helpers.
   Retained Playwright specs may be updated but automated execution remains
   paused.

**Acceptance gate**:

- a new player can create/join, understand readiness, watch a resolved turn,
  identify what to do next, and understand the final result without relying on
  engine terminology or an abstract Side number;
- the primary action remains visible and unambiguous at 1280×720 desktop and
  1024×768 iPad landscape without adding phone support;
- winner/draw presentation uses only already-authorized projection and ceremony
  data; no hidden state enters props, DOM, accessibility text, or exports;
- results provide explicit Home and safe room navigation, but no rematch/reset
  protocol is added;
- `npm test`, typecheck, lint, format check, and production build pass.

**Implementation note (2026-07-22)**: the authenticated waiting/movie/results
flow now shares compact Room, Team, Turn, saved-state, status, and Field Guide
context. The movie acknowledgement follows the arena directly; supporting Team
Data, explanation, and observed export remain available below it. Final Ceremony
maps the winning Side to authorized Team identity with draw and legacy fallbacks,
keeps canonical score order, and exits explicitly to Home without rematch/reset
semantics. Home and room setup prioritize play controls at the supported
1280×720 and 1024×768 landscape sizes. Focused static/pure presentation tests
cover winner/draw/fallback/order/navigation and phase-action copy. Manual visual
evidence remains Phase 12.2.

**Effort**: S–M.

---

### Phase 12.1.1 — planner space, plain rules and starting facing [✅ IMPLEMENTED / IPAD CHECK OPEN]

Plan and results: [`tasks/planner-fixes-plan.md`](../tasks/planner-fixes-plan.md).

- The planner opens on the whole home corner, Fit shows the whole board, and
  opening a panel no longer moves the camera (`src/renderer3d/cameraFraming.ts`).
- Camera buttons, first-turn guide and order card share one right-hand column.
- The rules that decide shots are stated where they matter: Scan & Fire distance
  with its hit chance, and how far grenades and missiles can land off target.
- Locking with idle robots asks first and names them.
- New matches start every robot facing the middle of the arena (`docs/spec.md`
  §6). Matches already in progress and replays are unchanged.

---

### Phase 12.2 — local v1 release-candidate evidence gate [⬜ MANUAL GATE]

**2026-10-17 3D functional audit**: planner/movie usability and full-fidelity
performance fixes plus a complete local two-player turn are recorded in
[`ui-audit-2026-10-17.md`](ui-audit-2026-10-17.md). Visual-only observations are
in [`visual-handoff-2026-10-17.md`](visual-handoff-2026-10-17.md). This does not
close the physical-iPad, four-player, restart, or deployed acceptance gates.

**2026-10-01 audit follow-up**: A03–A08 in `docs/audit-2026-10-01.md` have
implementation fixes for projection privacy, conditional-ammo validation and
legacy recovery, eliminated-seat gating, draft-save acknowledgement, polling
storage growth, and vulnerable dependencies. A01–A02's combat correction
landed with the 2026-10-15 engine binary audit (PR #9). This work does not close the four-session, physical-iPad or
other manual gates below.

**Goal**: freeze the complete local WS/SQLite v1 after Phase 12 resilience and
Phase 12.1 presentation polish. This phase is evidence-driven: it runs the
manual and restart matrices, records defects, and fixes only release blockers.

**Dependencies**: implemented Phase 12 and completed Phase 12.1.

**Required evidence**:

- automated preflight on the exact candidate commit;
- Phase 11.8–11.8.2 visual review/screenshots at 100%/125%, 1280×720,
  1440×900, grayscale/color-vision, and the supported iPad viewport;
- one full four-local-session Survival match covering staggered lock, resign,
  disconnect/rejoin, independent unseen-turn playback, results, replay, and
  private-information checks;
- SQLite restart/rejoin at setup, locked orders, pending resolution, and
  resolved-before-acknowledgement;
- complete desktop mouse/keyboard and keyboard-only regression;
- one physical-iPad Safari room-to-results match over the local network using
  touch alone, including rotation, safe areas, gestures, help, planning, movie,
  reconnect, and results.

**Defect policy**: a failed gate produces a narrowly scoped Phase 12/12.1 fix
and the affected evidence is rerun. Do not start open-ended Phase 13 art,
responsive, browser-matrix, or performance work. Performance changes require a
reproduced problem on a supported v1 device.

**Acceptance gate**: every row in `docs/phase12-release-candidate.md` contains
real evidence and passes without state, replay, visibility, interaction, or
private-information divergence. Passing this phase means **local v1 release
candidate complete**; deployed v1 is Phase 12.5.

**Effort**: S plus manual/device time.

---

### Phase 12.5 — Cloudflare deployment [🟡 IMPLEMENTED / ACCEPTANCE OPEN]

**As built (2026-12-30).** `worker/test/roomWorker.spec.ts` runs in CI and covers
hibernation, presence, the play-on vote and rematch in a local workerd. The v1
release work deployed nothing, so the deployed acceptance checks are open.

**Goal**: deploy online FFA Survival using two independently deployed Workers:
`roboarena` serves Next.js through OpenNext; `roboarena-rooms` routes WebSockets
to one SQLite-backed `RoomObject` per room. The adapter exists; this does not
close the Phase 12.2 local or Phase 12.5 deployed acceptance gates.

**Dependencies**: complete Phase 12.2 local release-candidate evidence before
claiming v1 deployment acceptance. Phase 13 polish is not a dependency unless a
specific playtest defect is promoted into the v1 gate.

**Deployed architecture contract**:

- Keep UI and room Workers independently deployable so UI releases do not
  redeploy room authority. Browsers connect directly using
  `NEXT_PUBLIC_ROOM_WS_URL`, baked into the UI build.
- Route rooms by code and creation retries by deterministic request-id routing.
  Reject protocol commands for another room.
- Each object runs shared `RoomService`, `server/handler.ts`, and the pure
  engine. Built-in SQLite owns room configuration, token hashes, idempotent
  results, private orders, pending resolution, acknowledgements, and replays.
- Authenticate seat ownership and validate commands inside the authority.
  Send participant-specific projections; never broadcast hidden orders/state.
  Presence is advisory, never authority for locks, readiness, or ownership.
- Use hibernatable WebSockets. Rebuild presence from serialized socket
  attachments after wakeup and reload durable state from SQLite.
- Preserve per-room serialization and transactional persistence. Async handlers
  can interleave at awaits; object identity alone does not replace ordering.
- Persist pending seed/nonce/orders before resolution; recover deterministically
  after interruption without duplicate canonical turns.
- Keep Node WebSocket/SQLite WAL for local development and tests. No VM or
  external production database is required.

**Implemented files**:

- `worker/index.ts`, `worker/routing.ts` — routing and RoomObject lifecycle.
- `server/handler.ts`, `server/rooms.ts` — shared protocol and authority.
- `server/store.ts`, `server/sqlStorage.ts` — schema and DO SQLite adapter.
- `worker/wrangler.jsonc` — room binding and SQLite class migration.
- `wrangler.jsonc`, `scripts/release.mjs` — independent OpenNext deployment, released after the room service.

**Remaining runtime and security acceptance**:

- Exercise room/match/projection/replay contracts in the Cloudflare runtime,
  including concurrent duplicate start/lock/acknowledge/resume requests.
- Verify exactly-once transitions, cross-room and invalid-token rejection,
  private orders, and hidden-state filtering.
- Hibernate and wake rooms; verify attachments, presence, ownership, and state.
- Redeploy room code and verify reconnect, request retries, unseen-turn playback,
  and pending-resolution recovery. Room deployments can disconnect WebSockets;
  hibernation alone must not disconnect them.
- Deploy UI-only changes independently and verify room authority stays usable.
- Validate failed resolution/recovery without leaking private state or corrupting
  the previous canonical turn.

**Deployment and real-network gate**:

- Deploy the room Worker with its SQLite class migration, then the UI with the
  correct room URL. Keep deployment credentials out of browser code.
  See `docs/room-service-deployment.md` for commands.
- Complete a four-player match across two real networks/devices, including
  leave/rejoin, unseen-turn playback, replay verification, and results.
- Repeat the critical room-to-results path on physical iPad Safari.
- Record runtime recovery and quota observations; local Node tests and deployment
  configuration alone do not establish deployed acceptance.

**Acceptance gate**: both Workers operate correctly, room SQLite survives
runtime restarts, privacy/idempotency/reconnect checks pass, and two-network
four-player/physical-iPad evidence is recorded. Passing this gate means
**online FFA Survival v1 deployed**.

**Effort**: XL.

---

### Phase 13 — post-v1 core-battle polish and enhancements [⏸ POST-v1]

**Goal**: polish and deepen the shipped core Survival battle game before adding
new game modes. Replace or refine vector placeholders where playtesting
justifies it, broaden visual regression coverage, tune animation and rendering
performance beyond the Phase 12.2 floor, and add nonessential responsive,
connection-state, usability, and balance-preserving quality-of-life
enhancements.

**Dependencies**: deployed Phase 12.5 and playtest feedback. A narrowly scoped
release-blocking defect discovered during Phase 12.2 may be fixed before 12.5,
but do not pull the open-ended Phase 13 polish backlog into the deployment gate.

**Nonblocking scope**: bespoke art, aesthetic refinement, expanded browser and
device coverage, and deeper performance optimization. Audio, phone layouts,
native app packaging, and full screen-reader game-board support remain later
work.

**Pulled forward into Phase 11.7**: planner robot-sprite rendering and its
visual-regression coverage, plus the mode-aware targeting/hit-chance overlay.
Once 11.7 lands, Phase 13's remaining art and regression work is therefore the
non-planner surfaces (movie, lobby, results) rather than the planning board.

**Effort**: L.

**Pulled forward (2026-12-29)**: the movie impact pass, so hits, wrecks and thrown
turrets follow the force that caused them, and visible kills get a short slow
motion. Built; a full-speed owner watch is still open. See `tasks/todo.md`.

**Pulled forward (2026-12-30, v1 release, `movie` stream)** [✅ DRAFT COMPLETE]:
the turn movie as the place where a player learns the game.

- It opens with the turn number, plays by itself and ends on a recap. A pause is
  remembered; reduced motion waits for the player.
- `src/renderer3d/movieDirector.ts` plans the camera for the whole turn before it
  plays: who is about to do something, held framings, two fights in one picture
  when they fit, a closer view of part of a fight when they do not. Its tests
  prove that moving a hidden enemy changes nothing.
- `src/lib/explain/turnStory.ts` is the one account of a turn that the picture,
  names, recap and log share. It starts from `viewerEvents.ts`, which drops what
  a shot's result would give away about a robot the player cannot see, so
  `MovieExperience` must be told whose screen it is (`viewerTeamId`).
- `src/lib/explain/recap.ts` and `missReasons.ts` say what decided the turn and
  why the player's own shots missed, in terms of the rules.
- `src/renderer/movieFeed.ts` announces what is on screen and when. Names, hit
  words and sound subscribe to it.

Still open: a check on a physical iPad, and an owner watch.

**Pulled forward (2026-12-30, v1 release, other streams)** [✅ DRAFT COMPLETE]:

- A 3D planner with tactical views for danger, coverage and sight
  (`src/renderer3d/`, `src/planner/intel/`).
- Sound effects made in code, with mute and two volume levels (`src/audio/`).
  The planner has no sound control yet.
- A balance lab (`src/sim/`) and rules revision 6, the default for new rooms,
  with the original's numbers kept as "Classic" (`docs/balance/tuned-rules.md`).

Still open: Scan & Fire still starts at full weapon range, although the lab chose
12 (`src/planner/firingHelpers.ts`).

**As built (2026-12-30).** Audio was pulled into v1 (below), and the board and
movie are three.js rather than SVG art, so the 11.7 art note above is out of
date.

**Graphics uplift — see `docs/graphics-plan.md`.** The visual half of this phase
is planned in detail in its own document: tiered scope, standing constraints
(determinism, iPad budget, asset format, zoom bands), a §8 integration handoff
naming the three renderer call sites and the blocking data dependency, and a §9
decision log recording approaches already tried and reverted. A working bench
lives at the `/graphics-demo` route with its generator in `scripts/spike/`.
**Read §8 and §9 before starting any of it** — several of the obvious approaches
have been built and rejected, and the log says why.

---

### Phase 13.5 — online alliance and shared-Side modes [⏸ POST-v1 CORE BATTLE]

**Goal**: extend the core online Survival game from unique-Side free-for-all to
multiple Teams sharing a Side. Alliance play remains separate-device and
server-authoritative; shared-device privacy handoff belongs only to Phase 16.

**Dependencies**: deployed Phase 12.5 and the Phase 13 core-battle polish pass.

**Implementation work**:

- allow the host to configure 2v2, 3v1, and other legal online Side assignments
  while preserving one independently owned Team per connected player;
- enforce same-Side direct-fire and Scan & Fire exclusion while retaining
  explosive friendly damage;
- keep allies always visible, but keep enemy contacts and last-known markers
  private to each Team rather than pooling them across the Side;
- aggregate Final Ceremony Team contributions by Side and repeat the shared Side
  total on each allied Team row;
- preserve explicit non-compacting Home slots and canonical Team order for every
  Side layout;
- version setup, room, match, and replay schemas so Team ownership and Side
  membership remain distinct without breaking v1 free-for-all replays.

**Acceptance tests**: v1 online FFA regression, separate-device 2v2 and 3v1,
allied direct-fire immunity, allied blast damage, private allied contacts,
Side-shared ceremony totals, nonadjacent Home slots, disconnect/rejoin, and
byte-identical deterministic replay for every supported configuration.

**Effort**: L.

---

### Phase 14 — Stealth parity [⏸ POST-v1]

**Hard gate**: the Phase 12.5 online FFA v1 deployment and Phase 13.5 alliance gate
must pass before any Phase 14 implementation begins. Stealth acceptance must
cover both enemy and allied visibility without pooling private contacts.

**Goal**: add the original Stealth class end to end: Custom Game availability,
visibility behavior, ordinary/Aim/Scan interactions, last-known markers,
planner disclosure rules, gameplay-facing asset use, replay coverage, and
focused binary/dynamic verification. Generic Stealth art may already exist;
do not retrofit speculative Stealth gameplay branches during Phases 1–11.

**Acceptance criteria**:

- [ ] Stealth has an updated claim-ledger-backed behavior spec
- [ ] Ordinary four-class Survival replays remain byte-identical
- [ ] Setup, planner, resolver, renderer, and tests cover Stealth explicitly

---

### Phase 15 — Non-Survival sports [⏸ POST-v1]

**Hard gate**: the online FFA Survival v1 and Phase 13.5 alliance modes must ship
before any Phase 15 implementation begins. This phase is independent of Stealth
and hot-seat.

**Goal**: audit and implement Treasure Hunt, Capture the Flag, Hostage, and
Baseball, including their setup objects, planner verbs, resolver rules,
scoring, ceremony output, replay schemas, UI, and tests. Add one sport at a
time; Survival behavior must not be generalized speculatively beforehand.

**Acceptance criteria per sport**:

- [ ] Binary/manual claims and confidence labels are complete
- [ ] Setup → planning → resolution → scoring → ceremony works end to end
- [ ] Survival regression suite remains unchanged and green

---

### Phase 16 — v2 local/hot-seat modes [⏸ POST-v1 LAST]

**Goal**: add multiple local players sharing a device after the online core
battle and additional game modes are established. Reuse Phase 13.5 Side and
alliance semantics; this phase owns only local-device orchestration, privacy
handoff, and input/session UX.

**Dependencies**: Phase 13.5 alliance modes, Phase 14 Stealth, Phase 15
non-Survival sports, and stable production telemetry. This phase is
intentionally last.

**Implementation work**:

- local/hot-seat room adapter that uses the same authoritative phase machine,
  with a privacy handoff screen and per-player lock-in;
- local participant/session ownership that cannot reveal the next player's
  planner, contacts, or unseen movie before the privacy handoff completes;
- local setup for every shipped online game mode, reusing the Phase 13.5 Side
  configuration and the same deterministic resolver/replay contracts as online
  rooms;
- keyboard, mouse, and supported touch handoff flows without weakening online
  authentication or private-projection boundaries.

**Acceptance tests**: online mode regression, two- through four-player local FFA,
local 2v2 and 3v1 using the Phase 13.5 rules, every shipped sport, Stealth,
privacy handoff, unseen-turn playback ownership, nonadjacent Home slots, and
deterministic replay for every configuration.

**Effort**: L.

---

## 5. Art & animation plan

**As built (2026-12-30).** The board and movie are three.js with GLB models
(`public/assets/models/`). PixiJS draws only the 2D fallback. `/preview` is an
atlas of all 24 maps.

### Style direction (locked: SVG vector)

**v1 ships SVG vector art** — clean modern shapes, top-down perspective, scalable, low file size, plays well with PixiJS. Looks intentional even at low effort. Pixel art is deferred to v2; bespoke commissioned art is post-v1.

Why SVG for v1:

- Scalable rotation without sprite-sheet variants (Pixi rotates via `sprite.rotation` so we draw 1 robot, not 8 facings)
- Small file size (a robot is ~1 KB SVG vs ~10-40 KB rasterized)
- Easy to author or AI-generate; clean palette by construction
- Crisp at any zoom level for the planner UI

### Asset inventory (v1)

**Terrain** (7 tile types — see §"Engine constants" §"Terrain"):

- `open-ground.svg` · `rough-ground.svg` · `low-wall.svg` · `wall.svg` · `bush.svg` · `crevice.svg` · `outer-wall.svg`

**Obstacle**:

- `crate.svg` (the blue obstacles in Rubble arenas)

**Robots** (4 main-game classes × 3 postures; prefer shared/layered SVG parts
where this avoids duplicate files; rotation done programmatically by Pixi):

- `rifle-standing.svg` · `rifle-crouching.svg`
- `burst-standing.svg` · `burst-crouching.svg`
- `auto-standing.svg` · `auto-crouching.svg`
- `missile-standing.svg` · `missile-crouching.svg`

Stealth gameplay belongs to post-main-game Phase 14. Forward-compatible Stealth
art may be generated and wired through the generic renderer, but it is not part
of the four-class main-game roster or any Phase 7/11 acceptance gate.

Each robot SVG includes a directional indicator (small arrow or "muzzle") so rotation is meaningful. Color is applied via Pixi `tint` per team — SVG drawn in neutral grey, tinted at runtime to team color.

**Projectiles**:

- `bullet.svg` (small, fast)
- `missile.svg` (longer, with smoke-trail anchor point)
- `grenade.svg` (round)

**Effects** (sprite sheet or animated SVG sequence):

- `explosion-small.svg` (hit feedback — replaces "Ha!"/"Ow!" speech bubbles per user direction)
- `explosion-large.svg` (destruction)
- `blast-radial.svg` (missile/grenade blast wave)
- `smoke-trail.svg` (missile particle)

**UI / icons**:

- Posture icons (standing / crouching) for the Tools panel
- Weapon icons (5 weapons)
- Scan-cone overlay (drawn with Pixi shapes, no SVG needed)
- Last-known-marker X (drawn with Pixi shapes)

### Production approach

For v1: AI-assisted authoring. Generate concept SVGs or hand-draw in a vector
tool, then iterate to a coherent palette. Stealth art may be present in the
shared asset set, but is not included in the main-game class count.

Asset directory: `public/assets/`. Loaded via a single `assets.ts` registry that maps semantic names to URLs. Pixi's `Assets.load` handles the rest.

### Animation handlers (per-event)

Implementation: `animations.ts` exhaustively maps every event kind and reduces
state-changing events into immutable snapshots. Pixi/GSAP visual handlers cover
the cue-producing rows below; all other event kinds intentionally have no visual cue.

| Event kind                              | Animation                                                   | Tools                           |
| --------------------------------------- | ----------------------------------------------------------- | ------------------------------- |
| `deployed`                              | drop in from above with a landing squash                    | `reactions.ts`                  |
| `move-step`                             | transform-only hop across the tile, filling the tick budget | `motion.ts` + `RobotSprite.tsx` |
| `posture-changed`                       | cross-fade the body texture and drop the turret mount       | GSAP alpha tween                |
| `scan-rotated`                          | smooth heading-needle rotation                              | GSAP tween on the scan needle   |
| `fired`                                 | short muzzle flash oriented toward the target               | sprite life cycle               |
| `scan-target-acquired`                  | transient scan-lock reticle                                 | sprite life cycle               |
| `projectile-launched` (bullet/burst)    | short-lived straight tracer                                 | temporary Pixi `Graphics`       |
| `projectile-launched` (missile)         | warm straight-line tracer from source to target             | temporary Pixi `Graphics`       |
| `projectile-impacted` (bullet)          | small explosion sprite at impact tile, fades over ~3 ticks  | sprite life cycle               |
| `projectile-impacted` (missile/grenade) | larger explosion + radial blast wave sprite                 | sprite life cycle               |
| `shot-missed`                           | compact dust miss at the target tile                        | sprite life cycle               |
| `fired`                                 | muzzle flash plus turret recoil on the shooter              | `reactions.ts`                  |
| `damaged`                               | hit burst, plus the target flinches away and flashes red    | `reactions.ts`                  |
| `destroyed`                             | large explosion + the hull folds onto its ground anchor     | composed tween chain            |
| `enemy-lost` / `last-known-marker`      | transient last-known glyph at the event tile                | sprite life cycle               |

The transient last-known movie cue communicates the emitted event only. The
persistent last-known X glyph carried into the following turn remains an
Edit-phase responsibility. Other planning/metadata events have no movie cue.

**Determinism note**: animations are _visual representations of events_; they do not affect engine state or timing. Movie player advances ticks based on `events[i].tick`, not on animation completion. If an animation runs longer than its tick budget (e.g., explosion fade), the next tick can start before it finishes; sprites just keep rendering.

---

## 6. Arena import notes

### Main-game approach (locked: binary MAP import)

The audited `.TWN` MAP payload is already a row-major terrain grid. Export it
directly with `tools/re/export_data.py`; do not hand-transcribe it. The original
display adds an 8-tile border but performs no coordinate flip or transpose.

**Import process**:

1. Verify the source package hash through `tools/re/verify_claims.py`.
2. Export MAP cells as `tiles[y][x]` and validate dimensions/checksums.
3. Generate home rectangles from the exact 6/8/12/16 per-axis thresholds;
   represent Dock as off-field robot state.
4. Render one review view and inspect unknown/suspicious terrain codes.

### Post-v1 optional extraction script

The previous screenshot-classifier plan is deferred tooling. Revive it only if manual coordinate probes become more painful than maintaining the tool.

**Input**: 4 screenshots per arena, taken with the playing-field viewport scrolled to each corner (NW / NE / SE / SW). Each captures ~22×16 tiles of a 32×32 arena, with substantial overlap (~14 tiles each direction).

**Process** (if the optional `tools/extract-arena.ts` is revived):

1. **Auto-detect playing field bounds** in each screenshot via the red outer-wall color signature. Falls back to a hard-coded calibration for the DOS Windows UI if auto-detect fails.
2. **Identify tile pixel size** (typically 16 or 24 px depending on zoom level).
3. **Sample each tile**: take a 4×4 block at the tile center, compute average HSL.
4. **Classify** against a palette table:
   - Open ground: light grey-green dotted (low saturation, high lightness)
   - Rough ground: darker brown speckled
   - Bushes: high-saturation green
   - Walls: saturated red, solid
   - Low walls: red but narrower band
   - Crevices: dark gold zigzag (high saturation, low lightness)
   - Crates: bright blue
5. **Stitch quadrants**: each tile gets up to 4 votes (one per screenshot it appears in).
   - **Unanimous** → `confidence: high`
   - **Single source** → `confidence: medium`
   - **Disagreement** → `confidence: low`, flagged for manual review
6. **Output** `arena.json` to `src/lib/arenas/`.

### Calibration table (DOS Windows UI)

Hard-coded fallback values — verified against the user's existing screenshots:

```ts
// Battle / Rubble Three (32×32) at standard window size
const RUBBLE_THREE_CALIBRATION = {
  playingFieldOriginPx: { x: 4, y: 84 }, // pixel offset of playing-field top-left in screenshot
  tileSizePx: 24, // pixels per tile
};
```

These are verified once and reused; auto-detect re-confirms per screenshot in case the user resizes the window or zooms.

### Reviewing flagged tiles

A companion mode `--review-flagged` opens a small browser tool:

- Renders the current arena.json overlay on the source screenshots
- Highlights `low`-confidence tiles
- User clicks a tile → terrain palette → updates JSON
- Saves on disk

This tool could also become a scenario editor later. Original RoboSport had Scenarios as a first-class concept, but scenario authoring is not on the v1 path.

### Output schema

```ts
// src/lib/arenas/rubble-three.json (excerpt)
{
  "name": "Rubble Three",
  "type": "rubble",
  "size": "battle",
  "width": 32,
  "height": 32,
  "tiles": [
    [{"terrain":"outer-wall"}, {"terrain":"open"}, ...],  // y=0 row
    [{"terrain":"outer-wall"}, {"terrain":"open"}, ...],  // y=1 row
    ...
  ],
  "metadata": {
    "source": "version-locked TWN MAP export",
    "unknownTiles": [],
    "sourceSha256": "..."
  }
}
```

`loadArena` attaches `createHomeAreas(width,height)` after validating the JSON.
Dock remains `RobotState.position === "dock"`, not an arena tile list.

### Per-arena requirements

For each arena (Rubble Two/Three at minimum for v1; Suburbs/Computer Town deferred):

- Export MAP rows with `tools/re/export_data.py`.
- Validate exact dimensions and generate homes with `createHomeAreas`.
- Mark unknown tiles explicitly with notes; do not silently guess.
- Commit the generated arena JSON with source hash/provenance, but no original
  tile art.

---

## 7. State management architecture

**As built (2026-12-30).** Zustand is not used. State is React `useReducer` and
component state, with drafts and seat tokens in `localStorage`.

**Locked for v1: the durable server owns all shared room/match state. Zustand owns only
client UI, local planner drafts, playback controls, settings, and connection
snapshots.**

### State boundaries

| State kind                                                          | Where it lives                                                                                               | Mutability                                     | Notes                                                         |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------- |
| **Engine state** (`MatchState`, accepted `TurnOrders`, `ReplayLog`) | Server room process                                                                                          | Immutable; engine returns new instances        | Canonical source of truth                                     |
| **Server-authoritative room/match state**                           | Server memory cache backed by transactional storage (SQLite WAL locally; Durable Object SQLite deployed) | Mutated only by validated protocol transitions | v1 authority, async recovery, and hidden-information boundary |
| **Client UI state** (planner draft, selected robot, dialog open)    | Zustand stores                                                                                               | Mutable; React subscribes via hooks            | Per-tab, per-session                                          |
| **Client persistent state** (settings, rejoin token)                | Zustand + localStorage (`zustand/middleware/persist`)                                                        | Mutable; auto-synced to localStorage           | Token restores only the owned room seat                       |
| **Renderer state** (Pixi sprite positions, tweens, current frame)   | Pixi-internal                                                                                                | Mutable; React reads only via refs             | Animation; not in Zustand                                     |

### Stores

```ts
// src/state/

useMatchStore        // latest authorized server snapshot + phase
usePlannerStore      // draft TurnOrders for current turn, selected robotId,
                     //   command-being-edited, scan-direction preview
useMoviePlayerStore  // currentTick, isPlaying, speed (.5x|1x|2x|4x), frame buffer
useSettingsStore     // user preferences (animation speed, hide/show paths, panel layout);
                     //   persisted via zustand/middleware/persist
useRoomStore         // roomCode, public players/readiness, connection, own role
FirstTimeHint local key // (Phase 11.5) whether planner basics were dismissed
```

### Sync patterns

- **Online v1**: server snapshots replace client shared state. A client submits
  only its own orders; the server validates and resolves once all players lock,
  then sends participant-specific events/state. Refresh or a later visit resumes
  with the rejoin token and unseen-turn cursor. The client never treats a local
  simulation as a shared result.
- **Optimistic UI during planning**: `usePlannerStore` holds the draft `TurnOrders`. Lightweight engine helpers (path validity, scan-cone classification) run on the client to give live feedback without round-trips.

### Time-travel / debugging

- Zustand has Redux DevTools middleware — straightforward integration in dev builds, stripped in prod.
- Replay format (Phase 5) is the production-quality time-travel mechanism — any past match can be re-run tick-by-tick.

### Files (introduced in Phase 8)

- `src/state/useMatchStore.ts`
- `src/state/usePlannerStore.ts`
- `src/state/useMoviePlayerStore.ts`
- `src/state/useSettingsStore.ts` (with `persist` middleware)
- `src/state/useRoomStore.ts` (Phase 8)
- `src/components/help/FirstTimeHint.tsx` localStorage key (Phase 11.5)

---

## 8. Routing & URL design

**As built (2026-12-30).** The production routes are `/`, `/boot-camp`,
`/preview`, `/movie/demo`, `/room/[code]` and `/match/[id]/{edit,movie,results}`.
`/graphics-demo`, `/planner-concept` and `/movie/[id]` exist only under
`next dev`. Other paths in the table below were not built.

### URL space

| Path                      | Purpose                                          | Auth                         | Notes                                                |
| ------------------------- | ------------------------------------------------ | ---------------------------- | ---------------------------------------------------- |
| `/`                       | Create room / join room / open replay            | none                         | v1 entry                                             |
| `/room/:code`             | Join or resume room; setup and readiness         | participant token after join | v1 deep link                                         |
| `/setup/custom`           | Custom Game team builder                         | none                         | Post-v1                                              |
| `/match/:matchId`         | Active match (entry; redirects to current phase) | participant only             |                                                      |
| `/match/:matchId/edit`    | Edit phase (turn programming)                    | participant only             |                                                      |
| `/match/:matchId/movie`   | Movie playback for the just-resolved turn        | participant only             | `?t=N` deep-links to a tick                          |
| `/match/:matchId/results` | Final Ceremony / scoring screen                  | participant only             |                                                      |
| `/replay/:replayId`       | Replay viewer                                    | none                         | v1 imports local replay data; public IDs are post-v1 |
| `/replay/:replayId/share` | Embeddable share card / OG metadata              | none                         | Post-v1                                              |
| `/teams`                  | Saved team library                               | library token                | Post-v1                                              |
| `/settings`               | User preferences                                 | none                         | Persisted to localStorage                            |
| `/help/:topic`            | Static help articles (terrain, weapons, etc.)    | none                         | Post-v1 full help                                    |

### ID conventions

- **Match IDs**: 10-character `nanoid` slug (e.g., `ZbV2Ch9rQp`). Private — only participants get the URL.
- **Replay IDs**: 10-character `nanoid` slug. Public; URLs are shareable.
- **Room codes**: 6-character uppercase alphanumeric (e.g., `ABC123`). Memorable and verbal-shareable; maps internally to a match after 2-4 players start.
- **Tick deep-links**: query string `?t=N` on movie or replay routes; player loads paused at that tick.

### Sharing patterns

- **Room invite**: full URL like `/room/ABC123` is shareable; alternatively the 6-character code is verbal.
- **Replay share**: full URL like `/replay/ZbV2Ch9rQp` with optional `?t=` for paused-at-tick.
- Active matches are URL-private (only participants get the link).

---

## 9. Persistence model

**As built (2026-12-30).** A room is stored as `storageFormat: 2`: one row for the
room and one `match_turns` row per resolved turn (`server/roomCodec.ts`). The
older service cannot read a room saved this way. Players can export an observed
turn; there is no export of a whole replay.

**v1 locked**: no accounts, but asynchronous rooms require durable storage.
Use each room Durable Object's built-in SQLite for the deployed profile.
SQLite WAL remains the zero-setup Node local/test adapter. Persist room
configuration/state, token hashes, accepted orders, per-player
`seenThroughTurn`, canonical results, and replay digests.
The browser stores settings, room references, opaque rejoin tokens, and local
planning drafts; completed replays can be exported as JSON.

Only room authority accesses its database. Browsers send validated commands and
receive participant-specific projections over WebSockets. Deployment credentials
stay outside browser code. Room semantics are shared across both adapters.

### What lives where

| Kind                                        | Where                                                              | Lifetime                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Active rooms/matches                        | Durable Object SQLite deployed; SQLite WAL locally           | Indefinite; no automatic deletion. A player may resign a match explicitly |
| Own room rejoin token                       | Client localStorage                                                | Until room expires or storage is cleared                                  |
| Canonical turn/replay data                  | Durable Object SQLite; completed export JSON                           | Room lifetime; export is player-owned                                     |
| Saved teams                                 | v1 built-in presets; post-v1 local/shared library                  | Presets only in v1                                                        |
| User settings                               | Client localStorage (`useSettingsStore` with `persist` middleware) | Until cleared                                                             |
| Participant token (anonymous room identity) | Client localStorage                                                | Per room; opaque and server-issued                                        |
| Last-played-config                          | Client localStorage                                                | Until overwritten                                                         |

### Post-v1 shared libraries

Shared replay/team libraries remain deferred. Choose their cross-room indexing
and storage design when scheduled; they do not require an external database for
v1. The current room schema lives in `server/store.ts`.

### v1 exactly-once resolution storage rule

The final lock transaction stores every order, a chosen turn seed, and a unique
resolution nonce before marking the turn `resolving`. Resolution may run outside
the database transaction. Committing `{ nextState, events, digest }` uses a
compare-and-set on that nonce and creates turn N+1 atomically. If the service
crashes while `resolving`, restart re-runs the pure engine from the already
stored state/orders/seed; deterministic output and the unique turn key prevent
double RNG consumption, score, or replay entries.

### v1 local database setup

Run `npm run dev:all` for the UI and Node room service.
The service creates `data/roboarena.sqlite` automatically; set
`ROOM_DATABASE_PATH` to choose another database. No database service is needed.
Run `npm run dev:rooms -- --port 8788` for a Cloudflare runtime preview with
separate Wrangler-managed storage; it does not import Node or production rooms.

### Post-v1 shared-library API endpoints

| Method   | Path                      | Purpose                                         |
| -------- | ------------------------- | ----------------------------------------------- |
| `POST`   | `/api/replays`            | Save a finished match's replay → `{ replayId }` |
| `GET`    | `/api/replays/:id`        | Fetch replay JSON                               |
| `GET`    | `/api/replays?owner=mine` | List replays I own                              |
| `POST`   | `/api/teams`              | Save a team                                     |
| `GET`    | `/api/teams`              | List my teams                                   |
| `DELETE` | `/api/teams/:id`          | Delete a team (owner check)                     |

Server reads `X-Browser-Token` header; passes through on reads, requires on mutations. No real auth in the first shared-persistence pass — token is honor-system anonymous identity.

### Replay format versioning

Serialized replays carry `formatVersion`; the SQL storage column remains
`format_version`. Version 1 rejects unknown versions. When a version 2 format
actually exists, add a migration entry to a small table:

```ts
const replayMigrations: Record<number, (data: any) => ReplayLog> = {
  // 1: identity
};
```

CI must then gate a corpus of version 1 replays through migration and
`verifyReplay`. Do not build the migration framework before a second format
exists.

### Post-v1 shared-library API endpoints (detailed auth)

| Method   | Path                      | Purpose                                         | Auth                        |
| -------- | ------------------------- | ----------------------------------------------- | --------------------------- |
| `POST`   | `/api/replays`            | Save a finished match's replay → `{ replayId }` | browser-token               |
| `GET`    | `/api/replays/:id`        | Fetch replay JSON                               | none (public)               |
| `GET`    | `/api/replays?owner=mine` | List my replays                                 | browser-token               |
| `POST`   | `/api/teams`              | Save a team                                     | browser-token               |
| `GET`    | `/api/teams`              | List my teams                                   | browser-token               |
| `DELETE` | `/api/teams/:id`          | Delete a team                                   | browser-token (owner check) |

### Browser-token identity

- Generated on first visit (`crypto.randomUUID()`); stored in localStorage.
- Sent as `X-Browser-Token` header on all API calls.
- Server treats it as anonymous identity — not linked to email, no signup. Clearing localStorage = "forget me".
- This is good enough for friend-scale shared persistence (no accounts, no recovery); promotable to real accounts later.

---

## 10. Onboarding, explanation, and help

**v1 locked**: concise tooltips, a compact Robots/Terrain/Actions Field Guide,
contextual info popovers, first-use planning guidance, exact timeline feedback,
post-turn cause explanations, and replay inspection are part of the main-game
finish line. The global help cursor, full illustrated article library, and
interactive tutorial are post-v1.

### Component split

1. **v1 tooltips** — brief, non-interactive hover/focus labels for every
   non-obvious control.
2. **v1 contextual info** — an anchored accessible mini-modal for detailed bot,
   terrain, or action facts. Explicit `?` buttons are the universal trigger;
   right-click, keyboard context-menu activation, and touch long-press are
   additional triggers where an object exists on the board.
3. **v1 Field Guide** — one dialog with Robots, Terrain, and Actions tabs. It is
   the complete compact v1 reference, not an illustrated encyclopedia.
4. **v1 first-time hints** — small dismissible guidance for planning, locking,
   ready status, hidden orders, and movie controls.
5. **v1 explanations** — authorized event causes translate hit, miss, damage,
   cover, timing, and elimination events into concise text.
6. **post-v1 help cursor/articles** — indexed illustrated reference material.

### Files

- `src/components/help/Tooltip.tsx` — brief hover/focus primitive
- `src/components/help/InfoPopover.tsx` — anchored accessible mini-modal with
  click/context-menu/long-press trigger adapters
- `src/components/help/FieldGuideDialog.tsx` — v1 Robots / Terrain / Actions reference
- `src/components/help/HelpDialog.tsx` — post-v1 full-article dialog
- `src/components/help/HelpCursorToggle.tsx` — post-v1 button + `?` key handler
- `src/components/help/FirstTimeHint.tsx` — dismissible planner-basics card with a localStorage key
- `src/components/help/HelpProvider.tsx` — context that exposes `useHelp()`
- `src/lib/help/content.ts` — typed v1 reference content derived from
  `ROBOT_CATALOG_DATA`, `WEAPON_CATALOG_DATA`, timing constants, and
  terrain/traversal helpers
- `src/components/match/TurnExplanation.tsx` — v1 authorized cause log
- `src/lib/explain/events.ts` — v1 structured explanation projection
- `src/lib/help/topics/`, `src/app/help/[topic]/page.tsx`, and
  `public/assets/help/` — post-v1 illustrated reference

### Contextual-help interaction contract

- `?` is always rendered as a real keyboard-reachable button next to an action
  label; contextual gestures are never the only way to discover help.
- Right-click suppresses the browser menu only on a recognized bot or terrain
  target. Keyboard users receive the same behavior from the Context Menu key or
  Shift+F10 on that target.
- Touch long-press opens help after 550 ms and cancels if the pointer moves more
  than 8 px, scrolling begins, a second pointer appears, or the pointer ends.
  It shares the v1 Pointer Events gesture adapter with supported iPad gameplay,
  so long-press never also selects, targets, pans, or zooms.
- The popover uses dialog semantics, names the selected object, moves focus to
  its close control, closes on Escape/outside press, and restores focus.
- Board help receives only the participant-projected robot/tile data already in
  the renderer. Generic Field Guide class entries may describe every shipped
  non-Stealth v1 class, but never reveal an unseen live robot or private order.
- Rich content is loaded only when the Field Guide or a contextual popover is
  opened; stable typed ids (`robot:rifle`, `terrain:bush`, `action:scan-fire`)
  select content without passing the whole match state through React context.

### Field Guide content

- **Robots**: class art, armor, accuracy, rating, weapons/ammo, posture behavior,
  and a short tactical role. Stealth is omitted until Phase 14.
- **Terrain**: sprite, posture traversal, one-/two-tile movement behavior,
  endpoint cover, scan-sight effects, and blocking behavior.
- **Actions**: exact tick cost or cadence, prerequisites, targeting/acquisition,
  deterministic versus probabilistic factors, timeline behavior, and shortcut.

Numerical facts come from `src/engine/constants.ts`, `src/engine/catalog.ts`, or
pure terrain/action helpers. `content.ts` adds labels and prose but must not
redeclare armor, range, timing, ammo, cover, or damage tables.

### Content — terrain info example

```md
# Bushes

[bush sprite]

Bushes can contribute endpoint cover from the target tile or a sampled neighbor
toward the shooter. Upright / Ducking / Crouching resolve to cover class 4 / 3 / 2.

**Movement**: Upright and Ducking robots may cross bushes, but bush waypoints
cannot participate in a 40-tick two-tile command. Crouching is blocked.

**Cover**: cover class feeds the exact live-fire score table and damage
adjustments. It is not a separate flat evasion percentage.

Tip: only the confirmed target-end samples matter; a remote bush elsewhere on
the shot line is not generic path cover.
```

(All copy short, scannable, paired with sprite + a screenshot when useful.)

### Tutorial deferred

A proper interactive tutorial is a v2 deliverable. v1 should teach the actual
online FFA loop in place and avoid copying original scenario content or assets.

---

## 11. Error handling & resilience

**As built (2026-12-30).** The error boundary is
`src/components/match/MatchSectionBoundary.tsx` and reconnection lives in
`src/lib/net/roomConnection.ts`.

Scoped for friend-group internet play. Pragmatic failure handling, with room
integrity and hidden-information boundaries treated as correctness requirements.

**Required v1 patterns**:

- **React Error Boundaries** wrap major UI sections (planner, movie). Fallback = error message + reload button.
- **Schema validation at every trust boundary** including WebSocket messages,
  orders, arena JSON, and replay JSON.
- **Discriminated unions for outcome types** (`FireResolution` etc.) — no silent failures, no `null`-means-"failed".
- **localStorage corruption fallback**: parse errors on hydrate → prompt user to reset; wipe key.
- **Engine errors** (`resolveTurn` throws): the server stops the room transition,
  preserves the previous canonical state, returns a safe error ID, and logs the
  structured cause without leaking hidden data.
- **Reconnect state machine** distinguishes connecting, retrying, resumed,
  room-expired, seat-forfeited, and incompatible-protocol outcomes.
- **Idempotency** protects start, lock, resolve, acknowledge, and resume from
  retries/duplicate messages.

**Out of v1 scope** (deferred to post-v1):

- Sentry / third-party error reporting
- multi-region active-active optimization and distributed-state repair
- Tab-collision detection ("match open in another tab")
- push/email notifications and background service workers

Transient connection failure and ordinary infrastructure restart must recover
in v1. Missing/corrupt durable state is a fatal room error and must be reported
plainly rather than guessed or reconstructed from a client.

**Files**:

- `src/components/errors/ErrorBoundary.tsx`
- `src/lib/net/protocol.ts` (Phase 8)
- `src/lib/net/reconnect.ts` (Phase 11)

---

## 12. Browser, input, and device matrix

### v1 target (locked)

- **Desktop**: minimum viewport **1280×720**, mouse + keyboard. Smaller desktop
  viewports show "Please use a larger screen for the best experience."
- **iPad**: browser-based iPadOS Safari in landscape at **1024×768 CSS px** or
  larger, using touch alone. Portrait shows a rotate-device prompt. Phones and
  native-app packaging remain post-v1.
- **Browsers**: desktop Chrome 110+, Edge 110+, Firefox 115+, Safari 16.5+;
  current and previous major iPadOS Safari. Test desktop Chrome/Firefox and real
  iPad Safari at minimum; other iPad browsers are best-effort.
- **OS**: Windows / macOS / Linux desktops plus iPadOS. Browser handles
  abstraction; no native platform code.
- **Input architecture**: Pointer Events provide shared tap/click, drag, and
  long-press arbitration. Touch gameplay must not depend on hover, right-click,
  keyboard modifiers, or Apple Pencil.

### Mouse interactions

| Interaction                            | Action                                                                |
| -------------------------------------- | --------------------------------------------------------------------- |
| Left click on tile                     | primary action (place / move / target)                                |
| Right click on a bot/terrain tile      | open its Phase 11.5 contextual info popover                           |
| Touch long-press on a bot/terrain tile | open its Phase 11.5 contextual info popover without also selecting it |
| Shift + left click                     | set scan direction (mirrors original)                                 |
| Ctrl + Shift + left click              | repeat-fire (mirrors DOS shortcut)                                    |
| Mouse drag on empty area               | pan camera                                                            |
| Mouse wheel                            | zoom camera (Phase 9+)                                                |
| Hover                                  | tooltip / cursor state (target sight / blocked / out of range)        |

### iPad touch interactions

| Interaction                   | Action                                                        |
| ----------------------------- | ------------------------------------------------------------- |
| Tap bot/tile/control          | select or perform the current primary action                  |
| Drag from a movement endpoint | extend/edit the planned route                                 |
| Drag on empty arena           | pan camera                                                    |
| Two-finger pinch              | zoom camera around the gesture midpoint                       |
| Long-press bot/terrain        | open contextual info; cancel the pending tap                  |
| Touch action-bar button       | set scan direction, repeat-fire, and other modifier-key modes |
| Timeline tap/drag             | select or scrub a command/tick without page scrolling         |

All touch controls use at least 44×44 CSS px hit targets, respect safe-area
insets, and expose selected/disabled state without relying on hover. Canvas
gesture ownership uses deliberate `touch-action` regions: browser page scrolling
remains available outside the arena and timeline.

### Keyboard shortcuts

Ported from the original's keyboard reference where modern equivalents exist:

| Key            | Action                                                           |
| -------------- | ---------------------------------------------------------------- |
| `?` or `H`     | Open the v1 Field Guide; global help-cursor mode remains post-v1 |
| `Cmd/Ctrl + S` | Save match (manual save anchor)                                  |
| `Cmd/Ctrl + E` | End turn                                                         |
| `Cmd/Ctrl + D` | Toggle Team Data panel                                           |
| `Cmd/Ctrl + A` | Next robot                                                       |
| `1` … `8`      | Select robot by index                                            |
| `Space`        | Center on active robot / toggle to scanning range                |
| `Shift` (held) | Scanning-direction cursor mode                                   |
| `Esc`          | Cancel current action / close dialog                             |
| `←` `→`        | Movie playback: step backward / forward                          |
| `,` `.`        | Movie playback: slower / faster                                  |
| `Tab`          | Cycle UI focus (a11y)                                            |

Defer phone layouts, Android tablet certification, and native app packaging to
post-v1. iPad touch support is part of the v1 ship gate.

---

## 13. Cross-cutting concerns

### Determinism contract (engine)

- `Math.random()` and `Date.now()` are **forbidden** in `src/engine/`. Enforced by ESLint custom rule (lands in Phase 1.5).
- Only integer arithmetic on game-state values where possible. Distances and damage are integers. Projectile travel is renderer-only interpolation; the engine stores no authoritative mid-flight position.
- `verifyReplay` against canned replays runs in CI from Phase 5 onward.

### Testing strategy

| Layer             | Tool                      | Scope                                                                                      |
| ----------------- | ------------------------- | ------------------------------------------------------------------------------------------ |
| Unit              | Vitest                    | Pure functions (engine, planner helpers) — colocated `*.test.ts`                           |
| Integration       | Vitest                    | Full `resolveTurn` runs against canned `MatchState`s — `src/engine/__integration__/`       |
| Replay regression | Vitest                    | Curated `ReplayLog`s verify byte-equal across engine refactors — `src/engine/__golden__/`  |
| Component         | Vitest + @testing-library | React components — colocated `*.test.tsx`                                                  |
| Protocol          | Vitest                    | Runtime schemas, authorization, idempotency, visibility projections                        |
| E2E (paused)      | Retained Playwright specs | Package scripts/CI disabled; manual browser/iPad checks and screenshots are current policy |

### Documentation conventions

- High-level: markdown in `docs/`. Locked numerical constants live in `docs/spec.md`; `src/engine/constants.ts` and `src/engine/catalog.ts` are the literal data tables.
- Module-level: top-of-file JSDoc block in each `src/engine/*.ts` citing the spec section it implements.
- Public APIs: JSDoc on exported functions/types.

---

## 14. Open questions & risks

| Question                                           | Impact                          | Resolution path                                                                                                                                                    |
| -------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Projectile screen speed                            | Phase 7 presentation            | Tune animation without changing engine outcomes or replay state                                                                                                    |
| Stealth × Scan-and-Fire interaction                | Post-main-game Phase 14         | Do not introduce it into Phase 4 or any Phase 1-11 acceptance gate                                                                                                 |
| Arena import accuracy                              | Phase 6                         | Verify generated row-major MAP output and exact generated home rectangles                                                                                          |
| iPad touch playability                             | local/deployed gates (§12/12.5) | Validate the complete loop locally and then against the deployed app on real iPadOS Safari in landscape; phones and native apps remain post-v1                     |
| Serverless transport/reliability                   | Phase 12.5                      | Hibernatable WebSockets and per-room Durable Object SQLite; reconnect, wakeup, and redeploy recovery                |
| Absent player stalls orders                        | Inherent asynchronous tradeoff  | Show exactly who is pending; support voluntary resign/host abandonment; do not invent AI orders or silent auto-forfeits in v1                                      |
| Replay format breaking changes                     | Phase 5+                        | Version 1 rejects unknown versions; add migrations and old-fixture CI when version 2 exists (§9)                                                                   |
| Named weapon mapping for binary damage/fire tables | Closed in Phase 1R              | Selector dispatch and live callers are source-locked in the claim ledger                                                                                           |
| Sport modes beyond Survival                        | Out of v1                       | All non-Survival modes deferred; engine reserves `sportType` field                                                                                                 |
| AI tiers                                           | Out of main game                | Deferred until after the explicitly scheduled parity phases                                                                                                        |
| Audio / SFX / music                                | Out of v1                       | Deferred to post-v1 entirely                                                                                                                                       |
| Localization                                       | Out of v1                       | English only; not building i18n hooks                                                                                                                              |
| Accessibility                                      | Partial v1                      | Keyboard-reachable controls, focus states, readable/non-color-only status, 44×44 touch targets, and iPad touch parity; full game-board screen-reader support later |
| Security / abuse prevention                        | Bounded v1                      | Server validation, ownership checks, payload limits, basic rate limits, hidden-state filtering; DDoS/abuse operations remain post-v1                               |
| Privacy / analytics / cookie policy                | Out of v1                       | No third-party analytics; participant tokens identify only a room seat                                                                                             |
| License / legal disclaimers                        | Out of v1                       | Defer until shared publicly                                                                                                                                        |
| Production observability                           | Out of v1                       | Console logs are fine for personal use; no Sentry / metrics / alerts                                                                                               |
| Full help/tutorial system                          | Post-v1                         | v1 includes tooltips, first-use loop guidance, event explanations, and replay inspection                                                                           |
| Account system                                     | Out of v1                       | No accounts; opaque server-issued rejoin token owns one room seat                                                                                                  |
| Achievements / progression                         | Out of v1                       | Original had none; matches are standalone                                                                                                                          |
| Visual regression testing                          | Out of v1                       | Add when art breakage actually causes pain                                                                                                                         |
| Server scaling                                     | Out of v1                       | Per-room Durable Objects isolate match coordination; production-scale load work remains later                        |
| Spectator / live spectating                        | Out of v1                       | Public replay URLs cover the main case                                                                                                                             |
| Hosting platform choice                            | Closed for Phase 12.5           | Two Cloudflare Workers: Next.js/OpenNext UI and SQLite-backed room Durable Objects; no VM                                                     |
| Original-game source files                         | Cleanup                         | Keep manual dumps, screenshots, and original packages local and gitignored; publish summarized research notes only                                                 |

---

## 15. Glossary & cross-references

- **`docs/spec.md`** — canonical current spec; locked rules, confidence labels, and numerical constants.
- **`docs/initial-plan.md`** — historical planning log; do not treat as canonical.
- **`docs/priority-tests.md`** — empirical research log; Match 1-7 results
- **`docs/empirical-tests.md`** — broader empirical-test catalog (T1-T24)
- **Local ignored source captures** — original-game manuals, screenshots, and packages used only for private empirical research
- **`references/source-matrix.csv`** — evidence map; useful for provenance, but may lag `docs/spec.md`
- **`tests/original-game-test-plan.md`** — original DOSBox empirical-test plan
- **`src/engine/`** — Phase 1 implementation; `constants.ts` and `catalog.ts` are the literal source of truth for values explained by `docs/spec.md`.

**Key terminology**:

- **Aim & Fire**: tile-targeted single-shot fire mode. Bullet flies to a fixed tile; doesn't track target.
- **Scan & Fire**: enemy-acquired wait-and-shoot mode. Robot watches a cone,
  selects an eligible enemy, then locks that enemy's current tile/result at the
  fire boundary.
- **Movement cost**: fixed 30-tick one-tile and 40-tick two-tile selector costs;
  the original movement resolver has no stride-parity state.
- **Scan sight strength**: the scan cone is the inclusive forward semicircle
  (`dot >= 0`). Terrain sight starts at 16, loses 3 per Low Wall/Bush sample,
  and becomes 0 at a Wall. Scan & Fire subtracts 4/2/0 from score at strengths
  `<=4` / `<=8` / `>8`; Aim & Fire passes 16.
- **Cover**: endpoint terrain samples plus posture produce cover class 1-4;
  that class contributes to live-fire hit score and damage adjustment.
- **Replay**: `{ initialState, turns: { seed, orders }[] }` — re-runs
  deterministically with the authoritative seed recorded per turn.
- **Tile locking**: Aim & Fire uses the programmed tile; Scan & Fire acquires a
  robot but snapshots its current tile when firing. Neither supports in-flight
  dodge or impact-time retargeting.

---

## 16. Visual style guide

A small palette + token table so UI chrome, SVG assets, and terrain rendering share the same source of truth. Lives in `src/lib/design-tokens.ts` and is referenced from §5 (asset authoring) and §6 (arena rendering).

### Palette

```ts
// src/lib/design-tokens.ts

export const PALETTE = {
  // App chrome
  appBg: "#1a1a1f",
  panelBg: "#272731",
  panelBorder: "#3a3a48",
  textPrimary: "#e8e8ee",
  textMuted: "#8a8a99",
  accent: "#5c8aff", // links, active state
  warning: "#ffb84d",
  danger: "#ff5c6a",

  // Team colors (4 distinct, colorblind-distinguishable)
  team1: "#e84a4a", // red
  team2: "#5c8aff", // blue
  team3: "#54c878", // green
  team4: "#ffd24a", // yellow

  // Terrain rendering
  terrain: {
    open: { fill: "#3d6a3d" },
    rough: { fill: "#6e5a3a" },
    bush: { fill: "#2e8c3e" },
    lowWall: { fill: "#a04040" },
    wall: { fill: "#e02828" },
    crevice: { fill: "#4a3a1a" },
    crate: { fill: "#3a6acc" },
    outerWall: { fill: "#7a2020" },
  },

  // Effects
  bulletColor: "#ffe680",
  missileColor: "#ffa64d",
  smokeColor: "#aaaab0",
  explosionColor: "#ff8a3a",
  lastKnownX: "#ff5c6a",
};
```

Numbers are starting points — tune in visual playtest. If the deferred extraction script returns later, add classifier metadata then.

### Typography

- **Body / UI**: `Inter` (Google Fonts) — neutral, readable at small sizes
- **Display / numbers**: `JetBrains Mono` for the timeline / coords / Team Data table — fixed-width keeps numerical UIs aligned

### Spacing

Tailwind v4 defaults (4 px base; `space-y-2` = 8px, etc.) — no custom scale.

### Animation timings

All movie durations below scale with playback speed (`speed` divides them), so
2x and 4x stay in step with the beat instead of truncating mid-animation.

| Animation                          | Duration                                                   | Notes                                       |
| ---------------------------------- | ---------------------------------------------------------- | ------------------------------------------- |
| Move-step hop                      | matches the selector budget: 0.50 s single / 0.67 s double | Engine-driven; see `src/renderer/motion.ts` |
| Posture sprite swap                | 100 ms cross-fade                                          | Decorative                                  |
| Weapon recoil                      | 220 ms kick and recover                                    | Decorative                                  |
| Damage flinch + red flash          | 340 ms shove, tint fades over the same window              | Decorative                                  |
| Destruction collapse               | 500 ms fold onto the ground anchor                         | Decorative                                  |
| Deploy drop-in                     | 420 ms fall + landing squash                               | Decorative                                  |
| Scan rotation                      | 5 ticks / 83 ms for any changed absolute heading           | Engine-driven                               |
| Bullet projectile                  | 1 ms per pixel × distance, capped 200 ms                   | Decorative; impact tick is engine-driven    |
| Missile projectile + smoke trail   | 80 ms per tile traveled                                    | Smoke particles fade over 600 ms            |
| Hit flash (red tint on target)     | 150 ms                                                     | Decorative                                  |
| Small explosion sprite (hit)       | 250 ms                                                     | 4 frames                                    |
| Large explosion sprite (destroyed) | 500 ms                                                     | 8 frames + fade                             |
| Robot return-to-dock fade          | 400 ms                                                     |                                             |

### SVG conventions

- All robot SVGs drawn pointing **East** (rotation = 0°). Pixi rotates at runtime per `scanHeading`.
- All robot SVGs use neutral grey for body; team color applied via Pixi `tint`.
- 24×24 viewport per tile sprite (matches default Pixi tile size).
- No drop shadows in source SVG; Pixi handles drop shadow via filter if desired.

---

## 17. Phase summary table

| Phase   | Status                             | Effort | Goal                                                                                                                                                                 |
| ------- | ---------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1       | ✅ DRAFT COMPLETE / OBSOLETE MODEL | M      | Engine skeleton and old-model primitives/tests                                                                                                                       |
| **1R**  | ✅ DRAFT COMPLETE                  | M      | Realign timing, geometry, posture, cover, fire, and blast to audited binary truth                                                                                    |
| **1.5** | ✅ COMPLETE                        | S      | ESLint nondeterminism bans, Prettier, GitHub Actions workflow; local and remote gates pass                                                                           |
| 2       | ✅ DRAFT COMPLETE                  | L      | Turn resolver core — per-tick orchestration, immediate Aim & Fire, command interpretation                                                                            |
| 3       | ✅ DRAFT COMPLETE                  | M      | Locked projectile/blast outcomes + deterministic presentation events                                                                                                 |
| 4       | ✅ DRAFT COMPLETE                  | L      | Scan & Fire mode + ordinary visibility resolver (no Stealth)                                                                                                         |
| 5       | ✅ DRAFT COMPLETE                  | S      | Replay format (serialize/deserialize/verify)                                                                                                                         |
| 6       | ✅ DRAFT COMPLETE                  | M      | Next.js scaffold and static renderer (PixiJS, now the 2D fallback); verified row-major arena import |
| 7       | ✅ DRAFT COMPLETE                  | L      | Movie playback: deterministic snapshots and transport controls (Pixi/GSAP effects are now the 2D fallback) |
| 8       | ✅ LOCALLY COMPLETE / DEPLOY MOVED | L      | Online room foundation and 2-4 player setup; former hosting work is redesigned in Phase 12.5                                                                         |
| 9       | ✅ DRAFT COMPLETE                  | L      | Planner UI: movement / posture / scan, exact timeline, local draft recovery                                                                                          |
| 10      | ✅ DRAFT COMPLETE                  | M      | Planner UI: firing dialogs (Aim & Fire, Scan & Fire), authorized score estimates, inclusive scan gate                                                                |
| 11      | ✅ DRAFT COMPLETE                  | XL     | Authoritative online turn loop, private projections, reconnect/playback resume, results, canonical replay                                                            |
| 11.5    | ✅ DRAFT COMPLETE                  | XL     | v1 Field Guide, contextual help, iPad touch input, onboarding, explanations, and replay inspection (§10, §12)                                                        |
| 11.6    | 🟡 IMPLEMENTED / GATE OPEN         | L      | Three-/four-player online free-for-all hardening (automated coverage done; played four-session gate → 12.2, deployed repeat → 12.5) |
| 11.7    | ✅ DRAFT COMPLETE                  | S–M    | Planner polish: sprites, honest timeline, live coordinates, targeting heatmap, and Playback-parity pan/zoom                                                          |
| 11.8    | ✅ IMPLEMENTED / UI SUPERSEDED     | M      | Targeting analysis; the 3D planner replaced the board shell and rail |
| 11.8.1  | ✅ 2D FALLBACK ONLY                | M      | Board-first icon timeline, circular scan control, shared 50-edit undo/redo |
| 11.8.2  | ✅ 2D FALLBACK ONLY                | S–M    | Full-bleed arena, glyph-only proportional timeline, overlay label placement |
| 12      | ✅ IMPLEMENTED                     | L      | Local resilience, projection validation, recovery UI, support ids, and idempotency/trust-boundary coverage                                                           |
| 12.1    | ✅ IMPLEMENTED                     | S–M    | Bounded v1 presentation polish for home/setup, match-flow context, authorized movie handoff, and Final Ceremony/results |
| 12.1.1  | ✅ IMPLEMENTED / IPAD CHECK OPEN   | S      | Planner space, plain rules and starting facing |
| 12.2    | ⬜ MANUAL GATE                     | S      | Automated preflight plus local visual, four-session, restart, desktop, and physical-iPad release-candidate evidence                                                  |
| 12.5    | 🟡 IMPLEMENTED / ACCEPTANCE OPEN   | XL     | Cloudflare adapter implemented; runtime recovery, security, and real-network acceptance open |
| v1 push | ✅ BUILT / ACCEPTANCE OPEN         | XL     | Long matches, play-on vote, seat moves, rematch, 3D tactical planner, movie, sound, balance and release safety |
| 13      | ⏸ POST-v1                          | L      | Core-battle polish, art refinement, usability enhancements, and expanded performance work                                                                            |
| 13.5    | ⏸ POST-v1 CORE BATTLE              | L      | Online alliance and shared-Side modes on separate devices                                                                                                            |
| 14      | ⏸ POST-MAIN-GAME                   | L      | Stealth class gameplay, visibility, Scan & Fire interactions, setup, and tests                                                                                       |
| 15      | ⏸ POST-MAIN-GAME                   | XL     | Treasure Hunt, Capture the Flag, Hostage, Baseball and sport commands/scoring                                                                                        |
| 16      | ⏸ POST-v1 LAST                     | L      | Hot-seat/local-device adapter and privacy handoff                                                                                                                    |

**Critical path to v1 online FFA**: RE mapping pass → 1R → 1.5 → 2 → 3 → 4 →
5 → 6 → 7 → 8 → 9 → 10 → 11 → 11.5 → 11.6 → 11.7 → 11.8 → 11.8.1 → 11.8.2 →
12 resilience → 12.1 bounded presentation polish → 12.2 local release
candidate → 12.5 Cloudflare deployment acceptance. Phase 12.2 freezes gameplay/UX
locally before Phase 12.5 closes Cloudflare runtime and deployment acceptance. The concise
gate-by-gate sequence is in `tasks/core-build-plan.md`. Phase 13 presentation
polish and Phases 13.5–16 are post-v1 and are not on this path unless a specific
Phase 12.2 defect is explicitly promoted. The post-v1 core-battle sequence is
Phase 13 polish → Phase 13.5 online alliances → Phase 14 Stealth; Phase 15
additional sports also requires Phase 13.5, and Phase 16 hot-seat is last.
Neither Stealth nor a non-Survival sport may enter the v1 critical path.
