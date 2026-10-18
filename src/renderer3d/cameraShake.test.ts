import { describe, expect, it } from "vitest";
import { CameraShake } from "./cameraShake";

describe("CameraShake", () => {
  it("stays still for footsteps, landings and small blasts", () => {
    const shake = new CameraShake();
    shake.blast(0.5);
    expect(shake.amount).toBe(0);
  });

  it("gives a big blast a small kick that is gone within about a tenth of a second", () => {
    const shake = new CameraShake();
    shake.blast(1.4);
    expect(shake.amount).toBeGreaterThan(0);
    expect(shake.amount).toBeLessThanOrEqual(0.3);
    shake.update(0.12);
    expect(shake.amount).toBeLessThan(0.02);
  });

  it("does not build up when blasts overlap", () => {
    const shake = new CameraShake();
    for (let i = 0; i < 10; i += 1) shake.blast(1.4);
    expect(shake.amount).toBeLessThanOrEqual(0.3);
  });

  it("produces an offset that returns to zero when the kick ends", () => {
    const shake = new CameraShake();
    shake.blast(1.4);
    shake.update(1);
    const offset = shake.offset(3.2);
    expect(Math.hypot(offset.x, offset.y, offset.z)).toBeLessThan(1e-4);
  });
});
