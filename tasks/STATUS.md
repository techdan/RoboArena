# Project status — onboarding for the next agent

**Updated:** 2026-12-30. Read this first, then the doc map below.

## TL;DR — you are here

RoboArena is a web remake of Maxis _RoboSport_ (1991): two to four players
program robot teams in private, then watch everyone's orders play out at once.
**The v1 game is built.** What is left needs people and hardware, not code: a
real iPad, two real networks, and friends playing it.

The release work of 2026-12-30 is described in `tasks/ship-v1-plan.md`, with the
owner's decisions. For a plain-language tour of the whole project, read
`FORDAN.md`.

What v1 contains:

- **Engine** (`src/engine/`): deterministic, integer, seeded. Every match keeps
  the rules it was created with. Revisions 2-5 are the original's rules as we
  came to understand them; 5 is what players see as "Classic". Revision 6 is our
  own tuned set, the default ("RoboArena rules"), in `src/engine/tunedRules.ts`.
- **Rooms** (`server/`, `worker/`): one authority with two homes. Locally it is a
  Node WebSocket service over SQLite; deployed it is one Cloudflare Durable
  Object per room. Private drafts, a play-on vote when somebody is away, moving a
  seat to another device, linked rematches, and turns that survive a restart.
- **Planner** (`src/planner/`, `src/components/planner/`): 3D board with tactical
  views (danger, coverage, sight), odds and own-blast warnings, a shared
  timeline, and a first-turn guide. A flat 2D board is the fallback.
- **Movie** (`src/renderer3d/`, `src/components/replay/`), **sound effects** made
  in code (`src/audio/`), and the **balance lab** (`src/sim/lab/`), whose
  evidence is in `docs/balance/tuned-rules.md`.

## Release state

- **GitHub:** the owner chose to push `main` and not to deploy. The live site
  still runs the version from before this work.
- **Before deploying:** `docs/room-service-deployment.md`. Once players have used
  the new room Worker, it cannot be rolled back to the old one, because the
  stored rooms change format.
- **Open gates:** `docs/phase12-release-candidate.md` lists what has evidence and
  what does not. Physical iPad Safari and a match across two networks are the
  important ones.

## What comes after v1

`docs/implementation-plan.md` has the order: online alliances (13.5), Stealth
(14), other sports (15), hot-seat last (16). None of it may leak into v1.

**Do not re-learn this the hard way:** descriptor byte 0 is the encoded
command-record length, not a direct/explosive category.

## What the RE pass established (all in `docs/reverse-engineering.md`)

**Confirmed-exact:** RNG (dual-stream LFSR — we keep mulberry32), distance =
floored Euclidean (not Chebyshev), robot armor/accuracy table (`0x0CA8`), the
live-fire hit table (`0x156E`) + score formula, bullet damage (wide roll +
posture/distance adjust — no full/partial brackets), explosive blast tables,
terrain properties + all 24 arenas, **clock = 60 units/s** (not 20), reachable
named Aim/Scan fire selectors and intervals, fixed 30/40 movement, 120 deploy,
10 posture, 5 scan heading, cover = height-based endpoint sampling, and
moving-target = off-aimed-tile halves the hit.

**Answered design questions:** 3 postures form a mobility⇄cover dial (Ducking is
meaningful — keep all 3) and their final cover table is decoded; all 5 sport
modes + 5 bots are identified. Main game uses the four non-Stealth classes;
Stealth needs Custom Game and is deliberately deferred.

**The master list of everything still assumed/TBD is RE §20** — 29 tracked
items, including resolved rows for audit history. Remaining v1-adjacent research
contains no open **2-4 Team** Survival business-rule blocker. Arena terrain is
row-major; Home rectangles use exact generated spans; Dock is off-field; movie
default is 12 fps. The v1 implementation uses unique-Side FFA only; audited
alliance semantics move to v2 and other deferred rows are later parity content.

## Document map

| Need                                                        | File                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **Binary-derived truth + offset map**                       | `docs/reverse-engineering.md` (RE) — §20 = master TBD list                     |
| Canonical v1 spec (realigned mechanics + confidence labels) | `docs/spec.md`                                                                 |
| Engine realignment record                                   | `tasks/engine-realignment-plan.md` (8 steps, numbers transcribed)              |
| **Canonical execution sequence**                            | `tasks/core-build-plan.md`                                                     |
| RE reproducibility/confidence audit                         | `tasks/reverse-engineering-audit.md`                                           |
| Resolver architecture (Phase 2)                             | `tasks/phase2-resolver-design.md`                                              |
| Corrections we've been given                                | `tasks/lessons.md` (e.g. body color = team, not class)                         |
| 15-phase roadmap                                            | `docs/implementation-plan.md`                                                  |
| Post-parity design alternatives and timing analysis         | `docs/design-improvements.md`                                                  |
| RE extraction scripts (need `pip install iced-x86`)         | `tools/re/*.py`                                                                |
| Machine-readable extracted tables (git-ignored, regenerate) | `docs/extracted/robosport-data.json` via `tools/re/export_data.py`             |
| **Phase 13 graphics uplift + integration handoff**          | `docs/graphics-plan.md` — §8 = how to take it into the game, §9 = decision log |
| Recovered tile art variants (git-ignored, regenerate)       | `docs/extracted/arena-variants.json` via `tools/re/export_data.py`             |
| Live graphics bench (retained, not production)              | `/graphics-demo` route; `scripts/spike/`, `src/components/spike/`              |

## Conventions (from `CLAUDE.md`)

- Engine stays pure TS: no `Math.random`, no wall-clock, integer game-state math,
  pure functions, one-way dependency (UI imports engine, never reverse).
- Trunk-based commits to `main`; frequent focused commits; never amend/force-push.
- Original game + machine-derived extracts (`docs/extracted/`, decoded sprites)
  are git-ignored — copyrighted Maxis material, local research only.
- When a constant is provisional, tag it `// PROVISIONAL RE §20 #N`.
