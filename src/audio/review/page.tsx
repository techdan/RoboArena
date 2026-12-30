/**
 * The listening page: every effect, staged moments, and a whole turn played by
 * ear. Uses the game's own engine and controls. Built into a single HTML file by
 * `export.ts`; not part of the game.
 */

import { Download, Pause, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import "../../app/site.css";
import { SoundControl } from "../../components/sound/SoundControl";
import { useMovieSound, useSoundState } from "../../components/sound/useSound";
import { TICKS_PER_SECOND } from "../../engine/constants";
import { createShowcaseMovie } from "../../lib/replays/showcaseMovie";
import { buildMovieTimeline, presentationDelayMs } from "../../renderer/animations";
import { MovieFeedSource, type MovieStatus } from "../../renderer/movieFeed";
import { EFFECT_IDS, EFFECTS, effectDefinition, type EffectId } from "../catalog";
import { buildSoundCues } from "../cues";
import { soundEngine } from "../engine";
import { renderEffect } from "../synth";
import "./review.css";
import { measureScene, SCENES, type Scene, type SceneMeasure } from "./scenes";
import { encodeWav } from "./wav";

/** One take, measured by `export.ts` so the page opens at once. */
export interface TakeReport {
  readonly id: EffectId;
  readonly take: number;
  readonly loudness: number;
  readonly truePeakDb: number;
  readonly seconds: number;
  /** Loudest sample in each of 64 slices, 0 to 1. */
  readonly shape: readonly number[];
}

declare const __TAKES__: readonly TakeReport[];

const GROUPS: readonly { readonly name: string; readonly ids: readonly EffectId[] }[] = [
  {
    name: "Weapons",
    ids: [
      "rifle-shot",
      "burst-shot",
      "machine-gun-shot",
      "missile-launch",
      "missile-flight",
      "grenade-launch",
      "zap",
      "bomb-arm",
    ],
  },
  {
    name: "Blasts",
    ids: ["missile-impact", "grenade-impact", "bomb-blast", "self-destruct", "robot-destroyed"],
  },
  {
    name: "Hits and misses",
    ids: ["armour-hit-light", "armour-hit-heavy", "zap-hit", "miss-ground", "miss-wall"],
  },
  {
    name: "Movement",
    ids: [
      "step-strider",
      "step-hound",
      "step-crab",
      "step-titan",
      "posture-down",
      "posture-up",
      "servo-turn",
      "deploy-fall",
      "deploy-landing",
    ],
  },
  {
    name: "Buttons and notices",
    ids: EFFECT_IDS.filter((id) => effectDefinition(id).group === "interface"),
  },
];

/** What the measurements cannot settle, in the order worth checking. */
const DOUBTS: readonly { readonly id: EffectId; readonly question: string }[] = [
  { id: "armour-hit-light", question: "Struck plate, or a bell?" },
  { id: "robot-destroyed", question: "Different enough from a missile impact?" },
  { id: "zap", question: "High voltage, or science fiction?" },
  { id: "step-titan", question: "Heavy enough on a tablet's own speakers?" },
  { id: "missile-flight", question: "A rocket passing, or just hiss?" },
  { id: "servo-turn", question: "Quiet on purpose. Too faint, or tiring?" },
  { id: "ui-victory", question: "Struck steel, no tune. Does it feel like winning?" },
];

const LOOP_SECONDS = 1.5;

const playEffect = (id: EffectId, x = 0): void => {
  const engine = soundEngine();
  const seconds = effectDefinition(id).play === "shot" ? undefined : LOOP_SECONDS;
  engine.play({
    effect: id,
    gain: 1,
    when: engine.now(),
    place: { pan: x, nearness: 1 },
    seconds: id === "deploy-fall" ? 0.7 : seconds,
  });
};

const playScene = (scene: Scene): void => {
  const engine = soundEngine();
  engine.stopAll();
  const start = engine.now() + 0.05;
  for (const { effect, at, x, toX, seconds } of scene.sounds)
    engine.play({
      effect,
      gain: 1,
      when: start + at,
      place: { pan: x, nearness: 1 },
      toPlace: toX === undefined ? undefined : { pan: toX, nearness: 1 },
      seconds,
    });
};

const saveWav = (id: EffectId, take: number): void => {
  const url = URL.createObjectURL(
    new Blob([encodeWav([renderEffect(id, take)])], { type: "audio/wav" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = `${id}-${take + 1}.wav`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

const db = (value: number): string => value.toFixed(1).replace("-", "\u2212");

function Shape({ values }: { readonly values: readonly number[] }) {
  return (
    <svg className="review-shape" viewBox="0 0 64 24" preserveAspectRatio="none" aria-hidden="true">
      {values.map((value, index) => (
        <rect
          key={index}
          x={index + 0.15}
          width={0.7}
          y={12 - Math.max(0.3, value * 12)}
          height={Math.max(0.6, value * 24)}
        />
      ))}
    </svg>
  );
}

function EffectRow({ id }: { readonly id: EffectId }) {
  const takes = __TAKES__.filter((report) => report.id === id);
  const longest = Math.max(...takes.map(({ seconds }) => seconds));
  const loudness = takes.reduce((sum, take) => sum + take.loudness, 0) / takes.length;
  const peak = Math.max(...takes.map(({ truePeakDb }) => truePeakDb));
  return (
    <tr>
      <th scope="row">
        <button type="button" className="review-play" onClick={() => playEffect(id)}>
          <Play size={14} aria-hidden="true" />
          {EFFECTS[id].label}
        </button>
      </th>
      <td>
        <Shape values={takes[0]?.shape ?? []} />
      </td>
      <td className="review-number">{takes.length}</td>
      <td className="review-number">{longest.toFixed(2)} s</td>
      <td className="review-number">{db(loudness)}</td>
      <td className="review-number">{db(peak)}</td>
      <td>
        <button
          type="button"
          className="review-icon"
          aria-label={`Save ${EFFECTS[id].label} as a WAV file`}
          title="Save WAV"
          onClick={() => saveWav(id, 0)}
        >
          <Download size={15} aria-hidden="true" />
        </button>
      </td>
    </tr>
  );
}

function SceneRow({ scene }: { readonly scene: Scene }) {
  const [measure, setMeasure] = useState<SceneMeasure | "working" | null>(null);
  return (
    <li className="review-scene">
      <button type="button" className="review-play" onClick={() => playScene(scene)}>
        <Play size={14} aria-hidden="true" />
        {scene.name}
      </button>
      <span className="review-note">{scene.note}</span>
      <button
        type="button"
        className="review-quiet"
        disabled={measure === "working"}
        onClick={() => {
          setMeasure("working");
          void measureScene(scene).then(setMeasure, () => setMeasure(null));
        }}
      >
        {measure === null
          ? "Measure"
          : measure === "working"
            ? "Measuring…"
            : `Peak ${db(measure.truePeakDb)} dB, loudness ${db(measure.loudness)}`}
      </button>
    </li>
  );
}

const GUESSES: readonly EffectId[] = [
  "rifle-shot",
  "burst-shot",
  "machine-gun-shot",
  "missile-launch",
  "grenade-launch",
  "zap",
  "bomb-arm",
];

/** Plays a weapon without naming it, to test it can be told by ear. */
function GuessTheWeapon() {
  const [weapon, setWeapon] = useState<EffectId | null>(null);
  const [shown, setShown] = useState(false);
  return (
    <div className="review-line">
      <button
        type="button"
        className="review-play"
        onClick={() => {
          const others = GUESSES.filter((id) => id !== weapon);
          const next = others[Math.floor(Math.random() * others.length)] ?? "rifle-shot";
          setWeapon(next);
          setShown(false);
          playEffect(next);
        }}
      >
        <Play size={14} aria-hidden="true" />
        Mystery weapon
      </button>
      {weapon === null ? (
        <span className="review-note">Close your eyes and name it</span>
      ) : (
        <>
          <button type="button" className="review-quiet" onClick={() => playEffect(weapon)}>
            Again
          </button>
          <button type="button" className="review-quiet" onClick={() => setShown(true)}>
            {shown ? EFFECTS[weapon].label : "Reveal"}
          </button>
        </>
      )}
    </div>
  );
}

const SPEEDS = [0.25, 0.5, 1, 2] as const;
const FRAMES_PER_SECOND = 12;

/** A real recorded turn, driven the way the movie player drives it, without the picture. */
function WholeTurn() {
  const movie = useMemo(() => createShowcaseMovie(), []);
  const { arena } = movie.initialState;
  const timeline = useMemo(() => buildMovieTimeline(movie.initialState, movie.events), [movie]);
  const cues = useMemo(() => buildSoundCues(timeline, arena), [timeline, arena]);
  const last = timeline.ticks.length - 1;
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const announced = (at: number, status: MovieStatus) => ({
    status,
    turnNumber: movie.initialState.turnNumber,
    tick: timeline.ticks[at] ?? 0,
    seconds: (timeline.ticks[at] ?? 0) / TICKS_PER_SECOND,
    durationSeconds: (timeline.ticks[last] ?? 0) / TICKS_PER_SECOND,
    speed,
    reducedMotion: false,
  });
  const [feed] = useState(() => {
    const source = new MovieFeedSource(announced(0, "paused"));
    const width = arena.tiles[0]?.length ?? 1;
    source.locate = (tile) => ({ pan: (tile.x / (width - 1)) * 2 - 1, nearness: 0.5 });
    return source;
  });
  useMovieSound(feed, timeline, arena);
  /** The next change of place is a jump, not the movie moving on. */
  const jump = useRef(false);

  useEffect(() => {
    feed.update(
      announced(index, playing ? "playing" : index >= last ? "ended" : "paused"),
      jump.current,
    );
    jump.current = false;
  });

  useEffect(() => {
    if (!playing) return;
    if (index >= last) {
      setPlaying(false);
      return;
    }
    const wait = presentationDelayMs({
      fromTick: timeline.ticks[index] ?? 0,
      toTick: timeline.ticks[index + 1] ?? 0,
      fps: FRAMES_PER_SECOND,
      speed,
      compressIdle: true,
    });
    const timer = setTimeout(() => setIndex(index + 1), wait);
    return () => clearTimeout(timer);
  }, [index, last, playing, speed, timeline]);

  const goTo = (next: number) => {
    if (next === index) return;
    jump.current = true;
    setIndex(next);
  };
  const toggle = () => {
    if (!playing && index >= last) goTo(0);
    setPlaying(!playing);
  };
  const tick = timeline.ticks[index] ?? 0;
  const heard = (cues.get(tick) ?? []).map((cue) => EFFECTS[cue.effect].label);

  return (
    <div className="review-turn">
      <div className="review-line">
        <button type="button" className="review-play" onClick={toggle}>
          {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
          {playing ? "Pause" : "Play the turn"}
        </button>
        <input
          type="range"
          aria-label="Place in the turn"
          min={0}
          max={last}
          value={index}
          onChange={(event) => goTo(Number(event.currentTarget.value))}
        />
        {SPEEDS.map((value) => (
          <button
            key={value}
            type="button"
            className="review-quiet"
            aria-pressed={speed === value}
            onClick={() => setSpeed(value)}
          >
            {value}×
          </button>
        ))}
      </div>
      <p className="review-note" aria-live="off">
        Tick {tick}
        {heard.length > 0 ? `: ${[...new Set(heard)].join(", ")}` : ""}
      </p>
    </div>
  );
}

const onEngineChange = (listener: () => void) => soundEngine().onChange(listener);
const readyCount = () => soundEngine().readiness.ready;

function Status() {
  const state = useSoundState();
  const ready = useSyncExternalStore(onEngineChange, readyCount);
  const total = __TAKES__.length;
  const text =
    state === "unavailable"
      ? "This browser has no sound."
      : state === "waiting"
        ? "Click anywhere to start the sound."
        : ready < total
          ? `Making sounds: ${ready} of ${total}`
          : state === "resting"
            ? "Sound is off."
            : `All ${total} takes ready.`;
  return (
    <p className="review-status" data-state={state}>
      {text}
    </p>
  );
}

function ReviewPage() {
  return (
    <main className="review">
      <header className="review-head">
        <div>
          <h1>RoboArena sounds</h1>
          <Status />
        </div>
        <SoundControl />
      </header>

      <section>
        <h2>Listen to these first</h2>
        <p className="review-lede">
          Measurements cannot settle these. They need a person&apos;s ears.
        </p>
        <ul className="review-doubts">
          {DOUBTS.map(({ id, question }) => (
            <li key={id}>
              <button type="button" className="review-play" onClick={() => playEffect(id)}>
                <Play size={14} aria-hidden="true" />
                {EFFECTS[id].label}
              </button>
              <span className="review-note">{question}</span>
            </li>
          ))}
        </ul>
        <GuessTheWeapon />
      </section>

      <section>
        <h2>A whole turn</h2>
        <p className="review-lede">
          Real recorded turn, sound only. Skipping to a moment stays silent until it plays on.
        </p>
        <WholeTurn />
      </section>

      <section>
        <h2>In the arena</h2>
        <ul className="review-scenes">
          {SCENES.map((scene) => (
            <SceneRow key={scene.name} scene={scene} />
          ))}
        </ul>
      </section>

      <section>
        <h2>Every effect</h2>
        <p className="review-lede">
          Each press plays a different take where there is one. Loudness is in LUFS, peak in dB
          below full scale.
        </p>
        <div className="review-table">
          <table>
            <thead>
              <tr>
                <th scope="col">Effect</th>
                <th scope="col">Shape</th>
                <th scope="col">Takes</th>
                <th scope="col">Length</th>
                <th scope="col">Loudness</th>
                <th scope="col">Peak</th>
                <th scope="col">Save</th>
              </tr>
            </thead>
            {GROUPS.map(({ name, ids }) => (
              <tbody key={name}>
                <tr>
                  <th scope="rowgroup" colSpan={7} className="review-group">
                    {name}
                  </th>
                </tr>
                {ids.map((id) => (
                  <EffectRow key={id} id={id} />
                ))}
              </tbody>
            ))}
          </table>
        </div>
      </section>
    </main>
  );
}

const root = document.getElementById("root");
if (root !== null) createRoot(root).render(<ReviewPage />);
