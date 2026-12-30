/** Packs samples into a WAV file (16-bit), readable by any player. */

import { SAMPLE_RATE } from "../synth/dsp";

export const encodeWav = (
  channels: readonly ArrayLike<number>[],
  sampleRate = SAMPLE_RATE,
): Uint8Array<ArrayBuffer> => {
  const frames = channels[0]?.length ?? 0;
  const count = channels.length;
  const bytes = new Uint8Array(44 + frames * count * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let index = 0; index < value.length; index += 1)
      view.setUint8(at + index, value.charCodeAt(index));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + frames * count * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * 2, true);
  view.setUint16(32, count * 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, frames * count * 2, true);
  let at = 44;
  for (let frame = 0; frame < frames; frame += 1) {
    for (const channel of channels) {
      const value = Math.min(1, Math.max(-1, channel[frame] ?? 0));
      view.setInt16(at, Math.round(value * 32767), true);
      at += 2;
    }
  }
  return bytes;
};
