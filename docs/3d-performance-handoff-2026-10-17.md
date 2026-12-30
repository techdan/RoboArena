# 3D performance implementation and benchmark handoff

Prepared 2026-10-17 for the agent continuing renderer performance work.

The target is responsive planning and movie playback closer to 60 FPS on the
user's Intel Iris Xe machine, preserving as much visual fidelity as possible.
Optimize unnecessary work before reducing detail. Cinematic must remain the
full-quality default; any fidelity tradeoff must be explicit. This handoff
contains recommendations only. No implementation changes accompany it.

## Starting point and coordination

- `6f15b49` committed the functional audit and initial performance fixes. See
  [the audit](ui-audit-2026-10-17.md) for the two completed two-player turns,
  controls exercised, regression checks, and original measurements.
- At handoff preparation, HEAD was `20dbb64`, merging `origin/main` with
  deployment animation, coach changes, and draw-on-demand rendering. Read the
  current implementation before applying any proposal below.
- The later profiling session briefly tried a two-frame GPU queue and AO depth
  reuse. Both experiments were fully reverted before the concurrent merge.
  They are not delivered fixes and have no validated FPS improvement.
- The user requested this document only and asked that agents avoid concurrent
  code edits in this worktree. Coordinate implementation ownership before editing.
  Do not reset, stash, or overwrite another agent's changes to reproduce a baseline.
- Visual polish remains in [the separate handoff](visual-handoff-2026-10-17.md).
  Glare, typography, framing, and timeline spacing are not performance fixes.

## Evidence and its limits

Hardware reported by the browser: ANGLE, Intel Iris Xe, Direct3D11. Measurements
were collected in desktop Chromium through the Codex in-app browser, using the
local development application. They are not production or physical-iPad results.

| Observation                                                                                                                                                                                                 | What it establishes                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| After the user closed their Chrome game tab, the committed Turn 3 planner measured 33.4 ms median and 50.2 ms p95 in one settled sample. Performance mode, 1968×1404 CSS viewport, 1123×801 drawing buffer. | Approximately 30 submitted frames per second in that pre-merge sample. It does not establish current post-merge performance or performance during combat.        |
| That planner submitted 351 draw calls and 1,726,976 triangles per rendered frame.                                                                                                                           | Meaningful repeated geometry work remains even after the first audit's optimizations. Counts include auxiliary passes; they are not unique model polygon counts. |
| The reverted AO depth-reuse experiment submitted 232 calls and 1,059,668 triangles in the same planner configuration.                                                                                       | Removal of 119 calls and 667,308 submitted triangles, about 34% and 39% respectively. GPU contention prevented a reliable FPS comparison.                        |
| The sixteen-robot `/movie/showcase` scene at tick 0 submitted 1,296 calls and 2,187,776 triangles at an 898×561 drawing buffer.                                                                             | Robot count can make draw submission expensive even on a small canvas. It is a different workload from the two-player planner.                                   |
| Sampled GPU pass timings put scene rendering first, AO second, and bloom/vignette/output substantially lower.                                                                                               | Prioritize scene work and AO. Individual timer-query readings are diagnostic, not a controlled performance improvement claim.                                    |
| Another Chrome process initially consumed roughly 48–51% of the integrated GPU.                                                                                                                             | Earlier same-session FPS readings under that load cannot be compared directly with isolated runs. The user subsequently closed that tab.                         |

Later readings were discarded as acceptance evidence when concurrent work caused
merge-conflict build errors and a room-service interruption. Do not quote the
late Balanced/Cinematic readings as a reliable quality comparison.

The original audit's 51–80 ms cursor-to-GPU-completion and 40 ms keyboard
input-to-paint samples are historical observations, not post-merge guarantees.
GPU fence completion is not physical display latency. A native continuous mouse
hover sweep was not driven by the browser automation API; include a real mouse
sweep in the next manual benchmark.

## Rebaseline draw on demand before optimizing

The merged `BattleScene3D.wantsDraw()` now suppresses unchanged planner frames,
caps ambient overlay animation at `PLANNING_AMBIENT_FPS = 20`, and reuses planning
shadows after robots settle. Do not reimplement those changes or call a quiet
planner's low redraw count a failure. Measure active input and movie animation
separately from idle power use.

**The existing frame metric needs care:** `frameSamples` is updated in `tick()`
before the `wantsDraw()` early return. After this merge, `frameMedianMs` and
`frameP95Ms` can describe update callbacks that did not render anything. Likewise,
`cpuFrameMs`, draw counts, and GPU timings remain at their last drawn values while
idle. An apparent 60 FPS from these attributes alone is not acceptance evidence.

For a future benchmark implementation, separate callback intervals, actual
`composer.render()` submission intervals, GPU fence completion, and browser
presentation timing. Count submissions immediately around successful renders;
retain distributions for the whole measurement interval rather than just the
latest 60-sample window. Keep diagnostics opt-in and do not use the clamped
animation clock as the benchmark clock. No instrumentation is added by this handoff.

## Recommended implementation experiments

### 1 Skip lighting calculations with zero contribution

Start in [Effects3D.ts](../src/renderer3d/Effects3D.ts), which creates six pooled
point lights and sets their intensity to zero between effects. Installed Three.js
still includes visible lights in its light lists. Its direct-light shader calls
the material lighting calculation even when a point/spot light contributes zero.

Recommended first experiment: add a narrowly scoped material shader hook that
skips point-light work when its uniform color is zero, and skips direct-light
BRDF evaluation when the computed light contribution is zero. Keep the light
count stable to avoid compiling a different shader on the first shot. Preserve
existing hooks and program cache keys; cloned team materials need the hook too.
Do not globally replace Three.js shader chunks for unrelated renderers.

A simpler planner-only experiment is excluding effect lights while they can
never illuminate the planning scene. Verify rehearsal and mode transitions first.
Do not toggle movie light visibility every flash without measuring shader variant
compilation and warming the necessary variants.

Compare quiet planning, sustained automatic fire, multiple overlapping missile
flashes, and the first shot after loading. Require identical lit effects and no
first-shot hitch. Expected image change: none. Savings are unmeasured; shader
branching can behave differently on different GPUs, so retain only a measured win.

### 2 Reuse geometry information for ambient occlusion

Start with `AntialiasedScenePass` and GTAO setup in
[BattleScene3D.ts](../src/renderer3d/BattleScene3D.ts). The current GTAO pass draws
the scene again to generate normal/depth data after the main geometry pass.

Two implementation options deserve comparison:

- **Closest fidelity:** write an AO-compatible normal attachment during the main
  geometry render and share its resolved depth. This requires a deliberate
  multiple-render-target design, compatible material outputs, and validation of
  four-sample MSAA resolve. Avoid a blanket shader rewrite that breaks transparent
  overlays, particles, instancing, or custom materials.
- **Smaller experiment:** attach a resolved depth texture to the existing MSAA
  geometry target and call `GTAOPass.setGBuffer(depthTexture)` after constructing
  the pass. Three.js then reconstructs normals from depth instead of redrawing
  geometry. This produced the draw/triangle reduction in the evidence table.
  Reconstructed normals can differ at silhouettes, smooth surfaces, thin parts,
  and intersecting geometry; do not call it pixel-identical.

Inspect the installed GTAOPass implementation, not just its type declarations.
Its resize/dispose paths still refer to an internal normal target, even when an
external buffer is supplied. Avoid allocating/resizing an unused large target;
make ownership of externally supplied depth/normal textures explicit. Verify
resize, quality switching, context recreation, and disposal without double frees.

Keep AO radius, sample counts, denoise settings, and blend strength unchanged for
the first comparison. Inspect feet, wall contact edges, foliage, close-up bevels,
scorch decals, scan/aim overlays, and moving silhouettes. If depth reconstruction
has visible artifacts, keep the current Cinematic path and assess it only as an
explicit alternative. Do not reduce AO resolution again to make this experiment
appear faster.

### 3 Reduce robot draw submission while retaining all geometry

Start in [models.ts](../src/renderer3d/models.ts) and
[RobotRig.ts](../src/renderer3d/RobotRig.ts). `instanceRigidParts()` currently
batches repeated leaf meshes within one rig. It does not batch matching parts
across multiple robots; each rig also owns its material remapping.

Measure per-rig and per-material draw counts in the sixteen-robot showcase.
Then consider a scene-owned batch for matching geometry, material, shadow flags,
render order, and layer mask, with per-instance transforms and visibility. Share
compatible team materials only when their mutable state really is shared.
Keep transparent pieces on their correct sorting path. Preserve robot picking
identity and authorized visibility; hidden enemies must never be added merely
to fill an instance buffer.

Before a larger batching refactor, profile repeated `updateMatrixWorld(true)`
and `computeBoundingSphere()` calls. Derive transforms once after animation and
use valid conservative bounds where possible. This must not cause disappearing
limbs during movement, dropping deployment, or wide death poses.

Test four, eight, and sixteen visible robots. Include team paint, damage/charred
materials, detached turrets, ghosts, selection rings, hidden/reappearing contacts,
and backward seeking. Extend the existing ownership/instancing tests with these
risks. Expected image change: none; CPU and draw-call savings remain unmeasured.

### 4 Test bounded CPU and GPU overlap

`BattleScene3D.tick()` currently returns while its one previous GPU fence is
unsignaled. This prevents a stale-frame backlog, but can also serialize CPU/GPU
work or miss a refresh when completion falls just after a requestAnimationFrame
callback. This is a scheduling hypothesis, not a confirmed 30 FPS cap.

Compare one frame in flight with a queue limited to two fences. Poll completion
without blocking; discard completed fences, submit only below the limit, and
always use the newest input state. Preserve fixed-step capture behavior and
delete all fences on disposal. Track each submitted cursor timestamp with its
own fence. Never remove backpressure entirely or spin-wait on the main thread.

The earlier two-frame experiment ran under competing GPU load and did not
establish a useful improvement. Repeat only after obtaining a clean baseline.
Compare actual presentation/frame cadence and input p50/p95 together; reject an
FPS gain that reintroduces trailing cursor highlights. Expected image change:
none. Coordinate this experiment with draw-on-demand invalidation.

### 5 Combine vignette with final output processing

The separate vignette `ShaderPass` immediately precedes `OutputPass`. Apply the
same vignette multiplication before tone mapping and output color conversion in
the final pass, removing a full-screen intermediate read/write. Preserve exposure,
color space, HDR bloom values, and alpha; multiplying after tone mapping would
change the image. This is a lower-priority bandwidth saving, not a likely route
to 60 FPS by itself.

Do not disable bloom or reduce shadow resolution first: the sampled pass costs
did not identify bloom as the leading bottleneck. A static-shadow experiment
from the original audit did not demonstrate a clear timing benefit; the new
planner shadow reuse must be measured on its own merits.

## Benchmark procedure

1. **Establish a stable revision and environment.** Record commit, dirty-file
   status, browser/version, GPU/driver, power mode, display refresh rate, viewport,
   DPR, drawing-buffer size, graphics quality, theme, map, camera, and robot count.
   Use one rendering test tab, with other 3D tabs closed. Do not run builds/tests
   during recording. Discard runs with HMR, compilation, merge errors, reconnects,
   or thermal/load changes. No additional changes to the shared tree are needed
   merely to record this metadata.
2. **Create comparable scenes.** Use a stable two-player room with all eight
   robots for the main flow, plus the existing `/movie/showcase` sixteen-robot
   workload. Keep the same authorized replay, camera, tick range, and playback
   speed for before/after comparisons. The historical room `TELDNY`, match
   `MdUh8hWvFD`, was at Turn 3 with casualties; do not compare it with a fresh
   eight-robot deployment as if workload were unchanged.
3. **Use distinct workloads.** Record idle planning, continuous mouse traversal
   across tiles, aiming/scan previews, pan/zoom, movement rehearsal/deployment,
   movie playback through firing/explosions/destruction, and seeking/restarting.
   The standalone showcase needs no room service. A quiet planner should save
   GPU work; active input and movies should be evaluated against the 60 FPS goal.
4. **Warm up and repeat.** Allow assets, shader compilation, and camera settling
   to finish, then warm for approximately 10 seconds. Record at least 30 seconds
   per workload, three runs per variant. Use baseline/change/baseline ordering
   where an isolated comparison is available. Report medians and p95 over actual
   samples, not an average of instantaneous FPS. Capture cold-start and first-fire
   stalls separately so warm-up does not hide them.
5. **Separate timing modes.** Use `?profile=1` for existing canvas diagnostics and
   input counters, subject to the draw-on-demand metric limitation above. Use
   `?profile=1&gpuProfile=1` in separate runs to inspect scene/AO/bloom/vignette/output
   GPU costs. Timer queries themselves can disturb pacing; do not compare a run
   with queries enabled against one without them. Existing dataset fields include
   `drawCalls`, `triangles`, `cpuFrameMs`, `frameMedianMs`, `frameP95Ms`,
   `inputPaintMs`, `inputDelayMs`, `inputHandlerMs`, `cursorGpuReadyMs`, and
   `gpugeometry`/`gpuao`/`gpubloom`/`gpuvignette`/`gpuoutput` when available.
6. **Measure presentation and input independently.** Use a browser Performance
   trace when available to separate scripting, GPU work, compositor work, long
   tasks, and missed presentation frames. Event Timing is quantized and the
   current observer records clicks/keydown, not pointermove. Perform a real mouse
   hover sweep and record cursor latency with input timestamps plus the applicable
   submitted-frame fence; do not label fence timing as screen/photon latency.
   Keep keyboard traversal as a repeatable second input test.
7. **Hold fidelity constant.** Compare each implementation at Cinematic first,
   then Balanced and Performance with the existing pixel budgets. Record canvas
   dimensions, not just the window: the showcase previously used only 898×561
   pixels inside a much larger viewport. Use 1968×1404 and 1024×768 CSS viewports,
   with the same camera within each comparison. Do not claim a shader improvement
   from a simultaneous resolution change.
8. **Check the image and game flow.** Save matching screenshots at fixed ticks and
   viewpoints; compare close-ups as well as the full board. Inspect moving effects
   in playback, since a still image cannot prove temporal quality. Verify both
   players can still submit, receive the movie, and acknowledge independently.
   Keep the retained automated Playwright suite disabled unless separately authorized
   to re-enable it; use manual browser validation under the repository workflow.
9. **Validate retained changes.** Run focused tests for changed batching, ownership,
   and scheduler behavior, then typecheck, lint, formatting, and production build
   at an agreed time. Do a production-server benchmark at the same scene/settings
   before making a release performance claim. Avoid concurrent server/build changes
   with the other agent.

For idle tests, report actual rendered frames and GPU utilization separately
from update callbacks. For active tests, 60 FPS means about 16.7 ms per presented
frame; report median, p95, and missed frames rather than promising a universal
60 FPS from a single median. A useful input acceptance target is p95 below 100 ms
on this machine, with no regression against the new baseline; this is a proposed
engineering target, not an already-achieved result.

## Results to return

For each retained or rejected experiment, provide the stable revision, workload,
quality/buffer size, three-run timing summary, draw/triangle counts, CPU/GPU pass
costs, input p50/p95, first-fire behavior, and matching visual evidence. State
whether the image is unchanged or what tradeoff was accepted. Keep rejected
experiments out of the final implementation.

Suggested result table:

| Variant and revision | Workload and canvas     | Presented frame median / p95 | Input p50 / p95 | Calls / submitted triangles | GPU scene / AO     | Visual result | Decision       |
| -------------------- | ----------------------- | ---------------------------- | --------------- | --------------------------- | ------------------ | ------------- | -------------- |
| Current baseline     | Record exact scene      | Measure                      | Measure         | Measure                     | Separate query run | Reference     | Baseline       |
| One optimization     | Same scene and settings | Measure                      | Measure         | Measure                     | Separate query run | Compare       | Keep or reject |

Do not claim 60 FPS until active planning and movie measurements support it.
If native-resolution Cinematic remains GPU-bound, report the best fidelity and
frame-rate combination actually measured rather than silently lowering defaults.
