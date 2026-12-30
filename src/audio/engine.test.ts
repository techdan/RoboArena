import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bankOrder, type TakeMaker } from "./bank";
import { EFFECT_IDS, EFFECTS } from "./catalog";
import { SoundEngine } from "./engine";
import { arenaEcho, ceilingCurve, OUTPUT_CEILING } from "./mixer";
import { DEFAULT_SOUND_SETTINGS, SOUND_SETTINGS_EVENT, type SoundSettings } from "./settings";
import type { PlayRequest } from "./soundtrack";

/** A stand-in for an audio device that keeps count of everything plugged in. */
class FakeParam {
  value = 0;
  readonly calls: [string, number, number][] = [];
  private note(name: string) {
    return (value: number, time: number) => {
      this.calls.push([name, value, time]);
      this.value = value;
    };
  }
  setValueAtTime = this.note("set");
  linearRampToValueAtTime = this.note("ramp");
  setTargetAtTime = this.note("target");
  cancelScheduledValues = () => undefined;
}

class FakeNode {
  connected = false;
  gain = new FakeParam();
  pan = new FakeParam();
  frequency = new FakeParam();
  playbackRate = new FakeParam();
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
  loop = false;
  buffer: { duration: number } | null = null;
  startedAt: number | null = null;
  stopsAt: number | null = null;
  onended: (() => void) | null = null;
  constructor(readonly kind: string) {}
  connect(next: FakeNode) {
    this.connected = true;
    return next;
  }
  disconnect() {
    this.connected = false;
  }
  start(at: number) {
    this.startedAt = at;
  }
  stop(at: number) {
    this.stopsAt = at;
  }
}

class FakeContext {
  state: "suspended" | "running" | "closed" | "interrupted" = "suspended";
  currentTime = 10;
  onstatechange: (() => void) | null = null;
  destination = new FakeNode("speakers");
  nodes: FakeNode[] = [];
  /** Whether the device currently lets a page start audio. */
  allowed = true;
  private make = (kind: string) => () => {
    const node = new FakeNode(kind);
    this.nodes.push(node);
    return node;
  };
  createGain = this.make("gain");
  /** Most devices run at this rate, not at the 44.1 kHz the effects are made in. */
  readonly sampleRate = 48_000;
  /** Refuses an echo at any other rate, as browsers do. */
  createConvolver = () => {
    const node = this.make("convolver")();
    const { sampleRate } = this;
    Object.defineProperty(node, "buffer", {
      set(buffer: { readonly sampleRate: number }) {
        if (buffer.sampleRate !== sampleRate) throw new Error("NotSupportedError: sample rate");
      },
    });
    return node;
  };
  createDynamicsCompressor = this.make("compressor");
  createWaveShaper = this.make("shaper");
  createBiquadFilter = this.make("filter");
  createStereoPanner? = this.make("panner");
  createBufferSource = this.make("source");
  createBuffer = (_channels: number, length: number, rate: number) => ({
    duration: length / rate,
    sampleRate: rate,
    copyToChannel: () => undefined,
  });
  resume = vi.fn(async () => {
    if (!this.allowed) throw new Error("needs a gesture");
    this.state = "running";
    this.onstatechange?.();
  });
  suspend = vi.fn(async () => {
    this.state = "suspended";
    this.onstatechange?.();
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });
  /** Moves time on and ends whatever has finished, as a real context does. */
  run(seconds: number) {
    this.currentTime += seconds;
    for (const node of this.nodes) {
      if (node.kind !== "source" || node.startedAt === null || node.onended === null) continue;
      const natural = node.loop
        ? Infinity
        : node.startedAt + (node.buffer?.duration ?? 0) / (node.playbackRate.value || 1);
      if (Math.min(natural, node.stopsAt ?? Infinity) <= this.currentTime) node.onended();
    }
  }
  get plugged() {
    return this.nodes.filter((node) => node.connected).length;
  }
}

const instantMaker = (): TakeMaker => ({
  make: (requests, done) => {
    for (const request of requests) done({ ...request, samples: new Float32Array(22_050) });
  },
  dispose: () => undefined,
});

const page = {
  window: new EventTarget(),
  document: new EventTarget() as EventTarget & { hidden: boolean },
};
let settings: SoundSettings;

beforeEach(() => {
  vi.useFakeTimers();
  settings = { ...DEFAULT_SOUND_SETTINGS };
  page.window = new EventTarget();
  page.document = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("window", page.window);
  vi.stubGlobal("document", page.document);
  vi.stubGlobal("navigator", {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const setUp = () => {
  const context = new FakeContext();
  const createContext = vi.fn(() => context as unknown as AudioContext);
  const engine = new SoundEngine({
    createContext,
    createMaker: instantMaker,
    settings: () => settings,
  });
  return { context, createContext, engine };
};
const tap = async () => {
  page.window.dispatchEvent(new Event("pointerup"));
  await vi.advanceTimersByTimeAsync(0);
};
const setHidden = async (hidden: boolean) => {
  page.document.hidden = hidden;
  page.document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(200);
};
const change = async (next: Partial<SoundSettings>) => {
  settings = { ...settings, ...next };
  page.window.dispatchEvent(new Event(SOUND_SETTINGS_EVENT));
  await vi.advanceTimersByTimeAsync(200);
};
const shot = (when: number, extra: Partial<PlayRequest> = {}): PlayRequest => ({
  effect: "rifle-shot",
  gain: 1,
  when,
  ...extra,
});

describe("starting audio", () => {
  it("touches no audio device until the player's first gesture", async () => {
    const { context, createContext, engine } = setUp();
    engine.arm();
    expect(createContext).not.toHaveBeenCalled();
    expect(engine.state).toBe("waiting");
    expect(engine.play(shot(0))).toBeNull();
    await tap();
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(engine.state).toBe("running");
    expect(engine.play(shot(context.currentTime))).not.toBeNull();
  });

  it("starts at once for a player who clicked their way to this screen", async () => {
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: true } });
    const { context, engine } = setUp();
    engine.arm();
    await Promise.resolve();
    expect(engine.state).toBe("running");
    expect(engine.play(shot(context.currentTime))).not.toBeNull();
  });

  it("does not try to start for a visitor who has not touched the page yet", () => {
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: false } });
    const { createContext, engine } = setUp();
    engine.arm();
    expect(createContext).not.toHaveBeenCalled();
  });

  it("tries again on the next touch when an iPad refuses the first", async () => {
    const { context, engine } = setUp();
    context.allowed = false;
    engine.arm();
    await tap();
    expect(engine.state).toBe("resting");
    expect(engine.play(shot(context.currentTime))).toBeNull();
    context.allowed = true;
    await tap();
    expect(engine.state).toBe("running");
  });

  it("comes back at the next touch after a call interrupts it", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    context.state = "interrupted";
    expect(engine.play(shot(context.currentTime))).toBeNull();
    await tap();
    expect(engine.state).toBe("running");
  });

  it.each([
    ["there is no audio at all", () => null],
    [
      "the browser refuses to make a context",
      () => {
        throw new Error("too many contexts");
      },
    ],
  ])("stays quiet without failing when %s", async (_, createContext) => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const engine = new SoundEngine({ createContext, settings: () => settings });
    engine.arm();
    await tap();
    expect(engine.state).toBe("unavailable");
    expect(engine.play(shot(0))).toBeNull();
    expect(() => {
      engine.playInterface("ui-undo");
      engine.stopAll();
      engine.dispose();
    }).not.toThrow();
    expect(warned).toHaveBeenCalledTimes(1);
    warned.mockRestore();
  });

  it("does not start audio for a player who has it muted", async () => {
    const { createContext, engine } = setUp();
    settings = { ...settings, muted: true };
    engine.arm();
    await tap();
    expect(createContext).not.toHaveBeenCalled();
    // The unmuting click is enough; no second touch is needed.
    await change({ muted: false });
    expect(engine.state).toBe("running");
  });

  it("does not start audio when another tab unmutes before any touch here", async () => {
    const { createContext, engine } = setUp();
    settings = { ...settings, muted: true };
    engine.arm();
    await change({ muted: false });
    expect(createContext).not.toHaveBeenCalled();
    expect(engine.state).toBe("waiting");
  });

  it("plays centred on a browser without a stereo panner", async () => {
    const { context, engine } = setUp();
    delete context.createStereoPanner;
    engine.arm();
    await tap();
    expect(
      engine.play(shot(context.currentTime, { place: { pan: 1, nearness: 0.5 } })),
    ).not.toBeNull();
  });
});

describe("resting", () => {
  it("goes quiet in a hidden tab and does not play the backlog on return", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    engine.play(shot(context.currentTime + 0.5));
    const source = context.nodes.find((node) => node.kind === "source")!;
    await setHidden(true);
    expect(source.stopsAt).not.toBeNull();
    expect(source.stopsAt!).toBeLessThan(source.startedAt!);
    expect(context.suspend).toHaveBeenCalled();
    expect(engine.play(shot(context.currentTime))).toBeNull();
    await setHidden(false);
    expect(engine.state).toBe("running");
    expect(engine.play(shot(context.currentTime))).not.toBeNull();
  });

  it("mutes at once, rests the hardware, and returns when unmuted", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    engine.play(shot(context.currentTime));
    await change({ muted: true });
    expect(engine.state).toBe("resting");
    expect(context.state).toBe("suspended");
    expect(engine.play(shot(context.currentTime))).toBeNull();
    await change({ muted: false });
    expect(engine.state).toBe("running");
  });

  it("stays awake when mute is flicked on and straight off again", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    settings = { ...settings, muted: true };
    page.window.dispatchEvent(new Event(SOUND_SETTINGS_EVENT));
    settings = { ...settings, muted: false };
    page.window.dispatchEvent(new Event(SOUND_SETTINGS_EVENT));
    await vi.advanceTimersByTimeAsync(500);
    expect(context.state).toBe("running");
  });

  it("keeps the two volume groups apart", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    await change({ effects: 0 });
    expect(engine.play(shot(context.currentTime))).toBeNull();
    engine.playInterface("ui-order-added");
    expect(engine.voiceCount).toBe(1);
    await change({ effects: 1, interface: 0 });
    engine.playInterface("ui-undo");
    expect(engine.voiceCount).toBe(1);
  });
});

describe("playing", () => {
  it("ignores a sound whose moment has passed", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    expect(engine.play(shot(context.currentTime - 1))).toBeNull();
    expect(engine.play(shot(context.currentTime - 0.05))).not.toBeNull();
  });

  it("never plays the same take twice running", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    let last: unknown = null;
    for (let round = 0; round < 40; round += 1) {
      engine.play(shot(context.currentTime, { effect: "machine-gun-shot" }));
      const source = context.nodes.filter((node) => node.kind === "source").at(-1)!;
      expect(source.buffer).not.toBe(last);
      last = source.buffer;
      context.run(0.167);
    }
  });

  it("stretches a falling robot to fit its fall and cuts a roar to its flight", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    const now = context.currentTime;
    const fall = engine.play(shot(now, { effect: "deploy-fall", seconds: 0.25 }));
    expect(fall!.endsAt - fall!.startsAt).toBeCloseTo(0.25, 3);
    const flight = engine.play(shot(now, { effect: "missile-flight", seconds: 4 }));
    expect(flight!.endsAt - flight!.startsAt).toBeCloseTo(4, 3);
  });

  it("sweeps a missile across the speakers from launcher to target", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    engine.play(
      shot(context.currentTime, {
        effect: "missile-flight",
        seconds: 1,
        place: { pan: -0.8, nearness: 0.5 },
        toPlace: { pan: 0.8, nearness: 0.5 },
      }),
    );
    const { calls } = context.nodes.find((node) => node.kind === "panner")!.pan;
    expect(calls[0]?.[1]).toBeCloseTo(-0.6, 5);
    expect(calls[1]?.[1]).toBeCloseTo(0.6, 5);
  });

  it("unplugs everything it plugged in, whatever way a sound ends", async () => {
    const { context, engine } = setUp();
    engine.arm();
    await tap();
    const resting = context.plugged;
    expect(resting).toBeGreaterThan(0);
    let heard = 0;
    for (let round = 0; round < 300; round += 1) {
      const effect = EFFECT_IDS[round % EFFECT_IDS.length]!;
      const lasting = EFFECTS[effect].play !== "shot";
      const sound = engine.play(
        shot(context.currentTime + (round % 3) * 0.05, {
          effect,
          place: { pan: (round % 7) / 3 - 1, nearness: 0.5 },
          ...(lasting ? { seconds: 0.3 } : {}),
        }),
      );
      if (sound !== null) heard += 1;
      if (round % 5 === 0) sound?.stop(0.02);
      if (round % 11 === 0) sound?.stop(0);
      context.run(0.03);
    }
    context.run(5);
    expect(heard).toBeGreaterThan(150);
    expect(engine.voiceCount).toBe(0);
    expect(context.plugged).toBe(resting);
  });

  it("closes the device and lets go of the page when disposed", async () => {
    const { context, createContext, engine } = setUp();
    engine.arm();
    await tap();
    expect(engine.play(shot(context.currentTime))).not.toBeNull();
    engine.dispose();
    expect(context.close).toHaveBeenCalled();
    expect(context.plugged).toBe(0);
    await tap();
    await setHidden(true);
    expect(createContext).toHaveBeenCalledTimes(1);
  });

  it("listens while any screen needs sound and rests once the last has gone", async () => {
    const { context, engine } = setUp();
    const leaveMovie = engine.arm();
    const leaveButton = engine.arm();
    await tap();
    leaveMovie();
    leaveMovie();
    await vi.advanceTimersByTimeAsync(500);
    expect(context.state).toBe("running");
    leaveButton();
    await vi.advanceTimersByTimeAsync(500);
    expect(context.state).toBe("suspended");
    engine.arm();
    await tap();
    expect(engine.state).toBe("running");
  });
});

describe("preparing effects", () => {
  it("makes every take once, with the controls first", () => {
    const order = bankOrder();
    const total = EFFECT_IDS.reduce((sum, id) => sum + EFFECTS[id].variants, 0);
    expect(new Set(order.map(({ id, take }) => `${id}#${take}`)).size).toBe(total);
    expect(order).toHaveLength(total);
    expect(order[0]?.id.startsWith("ui-")).toBe(true);
    // One take of everything before a second take of anything in the battle.
    const firstSecond = order.findIndex(({ id, take }) => take > 0 && !id.startsWith("ui-"));
    const lastFirst = order.map(({ take }) => take).lastIndexOf(0);
    expect(firstSecond).toBeGreaterThan(lastFirst);
  });
});

describe("the echo", () => {
  it.each([22_050, 44_100, 48_000, 96_000])("is as long and as strong at %i Hz", (rate) => {
    for (const side of arenaEcho(rate)) {
      expect(side.length / rate).toBeCloseTo(1.15, 2);
      expect(side.reduce((sum, value) => sum + value * value, 0)).toBeCloseTo(1, 4);
    }
  });
});

describe("the ceiling", () => {
  it("cannot be passed by any input", () => {
    const curve = ceilingCurve();
    for (const value of curve) expect(Math.abs(value)).toBeLessThanOrEqual(OUTPUT_CEILING);
    expect([...curve]).toEqual([...curve].sort((left, right) => left - right));
  });

  it("leaves ordinary levels untouched", () => {
    const curve = ceilingCurve(2001);
    expect(curve[1500]).toBeCloseTo(0.5, 5);
  });
});
