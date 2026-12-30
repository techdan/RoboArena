/**
 * Plays the game's sounds through the Web Audio API.
 *
 * Browsers keep audio off until the player touches the page, iPads switch it
 * off again for calls and locked screens, and some have none at all. So nothing
 * here assumes it is available: `play` returns null whenever a sound cannot be
 * heard right now, and callers carry on without it.
 */

import { createTakeMaker, bankOrder, type TakeMaker } from "./bank";
import { effectDefinition, type EffectId } from "./catalog";
import { createMixer, type Mixer } from "./mixer";
import { placeSound } from "./placement";
import { createSoundRandom, vary, type RandomSource } from "./random";
import { gainForLevel, onSoundSettingsChange, soundSettings, type SoundSettings } from "./settings";
import type { PlayingSound, PlayRequest, SoundOutput } from "./soundtrack";
import { SAMPLE_RATE, type Signal } from "./synth/dsp";
import { VoiceLimiter } from "./voices";

export type SoundState =
  /** Waiting for the player's first touch, click or key. */
  | "waiting"
  | "running"
  /** Muted, hidden behind another tab, or interrupted by the device. */
  | "resting"
  /** This browser has no usable audio. */
  | "unavailable";

export interface SoundEngineOptions {
  /** Makes the audio context; returns null where there is none. */
  readonly createContext?: () => AudioContext | null;
  readonly createMaker?: () => TakeMaker;
  readonly settings?: () => SoundSettings;
  readonly random?: RandomSource;
}

/** Long enough that switching sound off never clicks. */
const FADE_SECONDS = 0.04;
/** A sound asked for this long ago is stale and stays unplayed. */
const STALE_SECONDS = 0.12;

const GESTURES = ["pointerup", "touchend", "click", "keydown"] as const;

const createBrowserContext = (): AudioContext | null => {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const Context = scope.AudioContext ?? scope.webkitAudioContext;
  return Context === undefined ? null : new Context({ latencyHint: "interactive" });
};

interface LiveVoice {
  readonly source: AudioBufferSourceNode;
  readonly level: GainNode;
  readonly nodes: readonly AudioNode[];
  readonly peak: number;
  readonly startsAt: number;
  endsAt: number;
  stopping: boolean;
}

export class SoundEngine implements SoundOutput {
  private context: AudioContext | null = null;
  private mixer: Mixer | null = null;
  private maker: TakeMaker | null = null;
  private failed = false;
  private disposed = false;
  private readonly takes = new Map<EffectId, AudioBuffer[]>();
  private readonly lastTake = new Map<EffectId, AudioBuffer>();
  private readonly limiter = new VoiceLimiter();
  private readonly voices = new Map<number, LiveVoice>();
  private readonly listeners = new Set<() => void>();
  private users = 0;
  private gestured = false;
  private disarm: (() => void) | null = null;
  private restTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly createContext: () => AudioContext | null;
  private readonly createMaker: () => TakeMaker;
  private readonly settings: () => SoundSettings;
  private readonly random: RandomSource;

  constructor(options: SoundEngineOptions = {}) {
    this.createContext = options.createContext ?? createBrowserContext;
    this.createMaker = options.createMaker ?? createTakeMaker;
    this.settings = options.settings ?? soundSettings;
    this.random = options.random ?? createSoundRandom(Math.floor(Math.random() * 2 ** 32));
  }

  get state(): SoundState {
    if (this.failed) return "unavailable";
    if (this.context === null) return "waiting";
    return this.context.state === "running" && this.wanted ? "running" : "resting";
  }

  /** Sounds playing or waiting to start. */
  get voiceCount(): number {
    return this.voices.size;
  }

  /** How many takes are ready, out of all there will be. */
  get readiness(): { readonly ready: number; readonly total: number } {
    let ready = 0;
    for (const list of this.takes.values()) ready += list.length;
    return { ready, total: bankOrder().length };
  }

  now(): number {
    return this.context?.currentTime ?? 0;
  }

  /** Calls back when `state` or `readiness` may have changed. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Begins listening for the player's first gesture. Every screen that wants
   * sound calls this and later calls what it returns; the listeners go when the
   * last one leaves.
   */
  arm(): () => void {
    this.users += 1;
    if (this.users === 1) this.listen();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.users -= 1;
      if (this.users > 0) return;
      this.disarm?.();
      this.disarm = null;
      this.stopAll();
      this.rest();
    };
  }

  /**
   * Starts or restarts audio. Must run inside a click, tap or key press the
   * first time; browsers ignore it otherwise.
   */
  unlock(): void {
    if (this.failed || this.disposed) return;
    if (this.context === null) {
      // Nothing to start for someone who has the sound off.
      if (!this.wanted) return;
      if (!this.open()) return;
    }
    this.wake();
  }

  play(request: PlayRequest): PlayingSound | null {
    const { context, mixer } = this;
    if (context === null || mixer === null || context.state !== "running" || !this.wanted)
      return null;
    const definition = effectDefinition(request.effect);
    if (gainForLevel(this.settings()[definition.group]) === 0) return null;
    const now = context.currentTime;
    if (request.when < now - STALE_SECONDS) return null;
    const buffer = this.pick(request.effect);
    if (buffer === undefined) return null;

    const place = placeSound(
      definition.group === "interface" ? { pan: 0, nearness: 1 } : request.place,
    );
    const start = Math.max(now, request.when);
    const lasting = request.seconds ?? buffer.duration;
    const rate =
      definition.play === "fit"
        ? Math.min(4, Math.max(0.25, buffer.duration / Math.max(0.02, lasting)))
        : (request.rate ?? 1) * vary(this.random, 1, definition.pitchSpread);
    const length = definition.play === "loop" ? lasting : buffer.duration / rate;
    const end = start + length;
    const peak =
      Math.min(1, Math.max(0, request.gain)) * place.gain * vary(this.random, 0.95, 0.05);

    const { voice, stopped } = this.limiter.request({
      effect: request.effect,
      gain: peak,
      start,
      end,
    });
    for (const cut of stopped) this.stopVoice(cut.id, FADE_SECONDS);
    if (voice === null) return null;

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const level = context.createGain();
    const nodes: AudioNode[] = [source, level];
    let tail: AudioNode = source.connect(level);
    const send = definition.echo * place.echo;
    if (send > 0) {
      const echo = context.createGain();
      echo.gain.value = send;
      tail.connect(echo).connect(mixer.echo);
      nodes.push(echo);
    }
    // Safari before 14.1 has no stereo panner; the sound then plays centred.
    if (typeof context.createStereoPanner === "function") {
      const panner = context.createStereoPanner();
      panner.pan.setValueAtTime(place.pan, start);
      if (request.toPlace !== undefined)
        panner.pan.linearRampToValueAtTime(placeSound(request.toPlace).pan, end);
      tail = tail.connect(panner);
      nodes.push(panner);
    }
    tail.connect(definition.group === "interface" ? mixer.interface : mixer.effects);

    if (definition.play === "loop") {
      source.loop = true;
      const edge = Math.min(0.05, length / 3);
      level.gain.setValueAtTime(0, start);
      level.gain.linearRampToValueAtTime(peak, start + edge);
      level.gain.setValueAtTime(peak, end - edge);
      level.gain.linearRampToValueAtTime(0, end);
      // Begin somewhere else each time so two missiles never move in lockstep.
      source.start(start, this.random() * buffer.duration);
      source.stop(end + 0.01);
    } else {
      level.gain.setValueAtTime(peak, start);
      source.start(start);
    }

    const live: LiveVoice = {
      source,
      level,
      nodes,
      peak,
      startsAt: start,
      endsAt: end,
      stopping: false,
    };
    this.voices.set(voice.id, live);
    source.onended = () => this.freeVoice(voice.id);
    return {
      startsAt: start,
      get endsAt() {
        return live.endsAt;
      },
      stop: (fadeSeconds) => this.stopVoice(voice.id, fadeSeconds),
    };
  }

  /** Plays a button or notice sound now; tells whether it can be heard. */
  playInterface(effect: EffectId): boolean {
    return this.play({ effect, gain: 1, when: this.now() }) !== null;
  }

  stopAll(fadeSeconds = FADE_SECONDS): void {
    for (const id of [...this.voices.keys()]) this.stopVoice(id, fadeSeconds);
  }

  /** Closes audio and drops everything the engine holds. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.restTimer);
    this.disarm?.();
    this.disarm = null;
    this.maker?.dispose();
    for (const id of [...this.voices.keys()]) this.freeVoice(id);
    this.mixer?.dispose();
    this.takes.clear();
    this.lastTake.clear();
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.mixer = null;
    this.listeners.clear();
  }

  /** Whether sound should be on at all right now. */
  private get wanted(): boolean {
    return !this.settings().muted && !(typeof document !== "undefined" && document.hidden);
  }

  private listen(): void {
    if (typeof window === "undefined") return;
    const gesture = () => {
      this.gestured = true;
      this.unlock();
    };
    // Capture, so a screen that stops an event's propagation cannot block audio.
    for (const name of GESTURES)
      window.addEventListener(name, gesture, { capture: true, passive: true });
    const visibility = () => this.follow();
    document.addEventListener("visibilitychange", visibility);
    const stopSettings = onSoundSettingsChange(() => this.follow());
    this.disarm = () => {
      for (const name of GESTURES) window.removeEventListener(name, gesture, { capture: true });
      document.removeEventListener("visibilitychange", visibility);
      stopSettings();
    };
    // A click on an earlier screen counts too, or a movie that opens by itself
    // would stay silent. Safari still wants a touch, and the listeners wait for it.
    const { userActivation } = navigator as { userActivation?: { hasBeenActive: boolean } };
    if (userActivation?.hasBeenActive === true) this.gestured = true;
    this.follow();
  }

  /** Brings audio in line with the settings and whether the page can be seen. */
  private follow(): void {
    if (this.context === null) {
      // Never started for a player who arrived muted or in a hidden tab. If they
      // have clicked before, start now, so the next sound is heard.
      if (this.gestured) this.unlock();
      this.announce();
      return;
    }
    if (this.wanted) this.wake();
    else {
      // Anything still queued would otherwise play late, on return.
      this.stopAll();
      this.rest();
    }
    this.announce();
  }

  private open(): boolean {
    try {
      const context = this.createContext();
      if (context === null) throw new Error("this browser has no Web Audio");
      this.context = context;
      this.mixer = createMixer(context, context.destination);
      this.mixer.master.gain.value = 0;
    } catch (error) {
      // The game goes on in silence, so leave a trace of why.
      console.warn("RoboArena: no sound.", error);
      this.failed = true;
      void this.context?.close().catch(() => undefined);
      this.context = null;
      this.announce();
      return false;
    }
    this.context.onstatechange = () => this.announce();
    // Game sound mixes with the player's own music and obeys the silent switch.
    const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (session !== undefined) {
      try {
        session.type = "ambient";
      } catch {
        // Only a preference; the default is close to it.
      }
    }
    this.maker = this.createMaker();
    this.maker.make(bankOrder(), ({ id, samples }) => this.store(id, samples));
    return true;
  }

  private store(id: EffectId, samples: Signal): void {
    if (this.context === null) return;
    const buffer = this.context.createBuffer(1, samples.length, SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const list = this.takes.get(id);
    if (list === undefined) this.takes.set(id, [buffer]);
    else list.push(buffer);
    this.announce();
  }

  private wake(): void {
    const { context, mixer } = this;
    if (context === null || mixer === null || !this.wanted) return;
    clearTimeout(this.restTimer);
    this.restTimer = undefined;
    if (context.state !== "running") {
      // Refused outside a gesture on some devices; the next touch tries again.
      void context.resume().catch(() => undefined);
    }
    const settings = this.settings();
    const now = context.currentTime;
    mixer.effects.gain.setTargetAtTime(gainForLevel(settings.effects), now, 0.015);
    mixer.interface.gain.setTargetAtTime(gainForLevel(settings.interface), now, 0.015);
    mixer.master.gain.cancelScheduledValues(now);
    mixer.master.gain.setTargetAtTime(1, now, 0.012);
  }

  /** Fades out, then stops the audio hardware so an idle page costs no battery. */
  private rest(): void {
    const { context, mixer } = this;
    if (context === null || mixer === null) return;
    const now = context.currentTime;
    mixer.master.gain.cancelScheduledValues(now);
    mixer.master.gain.setTargetAtTime(0, now, FADE_SECONDS / 4);
    clearTimeout(this.restTimer);
    this.restTimer = setTimeout(
      () => {
        this.restTimer = undefined;
        if (this.context !== context || (this.wanted && this.users > 0)) return;
        void context.suspend().catch(() => undefined);
      },
      FADE_SECONDS * 1000 + 60,
    );
  }

  /** A take at random, never the one just heard. */
  private pick(id: EffectId): AudioBuffer | undefined {
    const list = this.takes.get(id);
    if (list === undefined || list.length === 0) return undefined;
    const last = this.lastTake.get(id);
    const fresh = list.length > 1 ? list.filter((buffer) => buffer !== last) : list;
    const buffer = fresh[Math.min(fresh.length - 1, Math.floor(this.random() * fresh.length))];
    if (buffer !== undefined) this.lastTake.set(id, buffer);
    return buffer;
  }

  private stopVoice(id: number, fadeSeconds: number): void {
    const voice = this.voices.get(id);
    if (voice === undefined || voice.stopping || this.context === null) return;
    voice.stopping = true;
    this.limiter.release(id);
    const now = this.context.currentTime;
    const end = now + Math.max(0, fadeSeconds);
    voice.endsAt = Math.min(voice.endsAt, end);
    const { gain } = voice.level;
    // Firefox cannot hold a half-finished ramp; it fades from full level instead.
    const holds = typeof gain.cancelAndHoldAtTime === "function";
    if (holds) gain.cancelAndHoldAtTime(now);
    else gain.cancelScheduledValues(now);
    if (voice.startsAt <= now && fadeSeconds > 0) {
      if (!holds) gain.setValueAtTime(voice.peak, now);
      gain.linearRampToValueAtTime(0, end);
    } else gain.setValueAtTime(0, now);
    try {
      voice.source.stop(end);
    } catch {
      // Already finished between the check and the call.
      this.freeVoice(id);
    }
  }

  private freeVoice(id: number): void {
    const voice = this.voices.get(id);
    if (voice === undefined) return;
    this.voices.delete(id);
    this.limiter.release(id);
    voice.source.onended = null;
    for (const node of voice.nodes) node.disconnect();
  }

  private announce(): void {
    for (const listener of this.listeners) listener();
  }
}

let shared: SoundEngine | null = null;

/** The one engine a page uses; browsers allow only a few audio contexts. */
export const soundEngine = (): SoundEngine => {
  shared ??= new SoundEngine();
  return shared;
};
