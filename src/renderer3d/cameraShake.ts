/** Camera shake, kept rare and brief.
 *
 *  The owner found constant shake (every titan step, every landing, every
 *  blast) made busy turns more chaotic. Only big blasts kick, the kick is
 *  small, it never stacks, and it fades within about a tenth of a second.
 *  The scene applies `offset` around a single render and removes it again,
 *  so shake never accumulates into the camera's position.
 */

/** Blasts below this scale (grenades, small rounds) do not shake. */
const BIG_BLAST = 1;
const MAX_KICK = 0.3;
/** Exponential fade rate per second: 0.3 falls below 0.01 in ~0.1 s. */
const FADE = 34;

export class CameraShake {
  amount = 0;

  /** An explosion of the given scale; only big blasts kick the camera. */
  blast(scale: number): void {
    if (scale < BIG_BLAST) return;
    this.amount = Math.max(this.amount, Math.min(MAX_KICK, 0.22 * scale));
  }

  update(dt: number): void {
    this.amount *= Math.exp(-dt * FADE);
    if (this.amount < 1e-4) this.amount = 0;
  }

  reset(): void {
    this.amount = 0;
  }

  /** World-space camera offset at scene time `t` (tiles). */
  offset(t: number): { x: number; y: number; z: number } {
    const a = this.amount;
    if (a === 0) return { x: 0, y: 0, z: 0 };
    const phase = t * 60;
    return {
      x: Math.sin(phase * 1.3) * a * 0.05,
      y: Math.sin(phase * 1.7 + 1) * a * 0.035,
      z: Math.sin(phase * 1.1 + 2) * a * 0.05,
    };
  }
}
