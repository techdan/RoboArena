/**
 * Decides which sounds may play when many want to at once. Pure bookkeeping
 * over start and end times, so the limits can be tested without a sound card.
 */

import { effectDefinition, type EffectId } from "./catalog";

/** Most battle sounds at once. Beyond this a mix turns to mush and tablets struggle. */
export const MAX_EFFECT_VOICES = 24;

/** Same effect starting closer together than this is one sound to the ear. */
const TOGETHER_SECONDS = 0.004;

export interface VoiceRequest {
  readonly effect: EffectId;
  /** Final level, 0 to 1; between equals, the quieter gives way. */
  readonly gain: number;
  readonly start: number;
  readonly end: number;
}

export interface Voice extends VoiceRequest {
  readonly id: number;
}

export interface VoiceDecision {
  /** The accepted voice, or null when the request gives way to louder company. */
  readonly voice: Voice | null;
  /** Voices to cut short to make room. */
  readonly stopped: readonly Voice[];
}

const overlaps = (left: VoiceRequest, right: VoiceRequest): boolean =>
  left.start < right.end && right.start < left.end;

/** Lowest first: what to give up before anything else. */
const worth = (voice: VoiceRequest): number =>
  effectDefinition(voice.effect).priority + Math.min(1, voice.gain) * 10;

const least = (voices: readonly Voice[]): Voice | undefined =>
  voices.reduce<Voice | undefined>((lowest, voice) => {
    if (lowest === undefined) return voice;
    const difference = worth(voice) - worth(lowest);
    // Between equals the one that began first has had its say.
    return difference < 0 || (difference === 0 && voice.start < lowest.start) ? voice : lowest;
  }, undefined);

export class VoiceLimiter {
  private readonly voices = new Map<number, Voice>();
  private nextId = 1;

  constructor(private readonly limit = MAX_EFFECT_VOICES) {}

  get count(): number {
    return this.voices.size;
  }

  request(request: VoiceRequest): VoiceDecision {
    const rivals = [...this.voices.values()].filter((voice) => overlaps(voice, request));
    const same = rivals.filter((voice) => voice.effect === request.effect);
    if (same.some((voice) => Math.abs(voice.start - request.start) < TOGETHER_SECONDS))
      return { voice: null, stopped: [] };

    const stopped: Voice[] = [];
    if (same.length >= effectDefinition(request.effect).voices) {
      const oldest = same.reduce((first, voice) => (voice.start < first.start ? voice : first));
      // A repeat may push out an older copy, but not one that has yet to start.
      if (oldest.start >= request.start) return { voice: null, stopped: [] };
      stopped.push(oldest);
    }

    // The interface always answers the player, however busy the battle is.
    if (effectDefinition(request.effect).group === "effects") {
      const battle = rivals.filter(
        (voice) => !stopped.includes(voice) && effectDefinition(voice.effect).group === "effects",
      );
      if (battle.length >= this.limit) {
        const lowest = least(battle);
        if (lowest === undefined || worth(lowest) > worth(request))
          return { voice: null, stopped: [] };
        stopped.push(lowest);
      }
    }

    for (const voice of stopped) this.voices.delete(voice.id);
    const voice: Voice = { ...request, id: this.nextId };
    this.nextId += 1;
    this.voices.set(voice.id, voice);
    return { voice, stopped };
  }

  release(id: number): void {
    this.voices.delete(id);
  }

  clear(): void {
    this.voices.clear();
  }
}
