/**
 * Statistics for balance reports (docs/balance-lab.md).
 *
 * Matches come in blocks that play every pair of corners once, so an average
 * over whole blocks has no corner bias, and intervals are computed from the
 * spread between blocks. Everything here is deterministic.
 */

export interface Interval {
  readonly mean: number;
  /** Half the width of the 95% interval; Infinity when there is too little data. */
  readonly margin: number;
  readonly n: number;
}

export const mean = (values: readonly number[]): number =>
  values.length === 0 ? Number.NaN : values.reduce((sum, value) => sum + value, 0) / values.length;

export const median = (values: readonly number[]): number => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** Standard normal distribution function (Zelen & Severo, error below 1e-7). */
export const normalCdf = (z: number): number => {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail =
    (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) *
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
};

/** Two-sided 95% Student t quantile (Cornish-Fisher; exact table for few degrees). */
export const tQuantile95 = (degrees: number): number => {
  const small = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228];
  if (degrees < 1) return Number.POSITIVE_INFINITY;
  if (degrees <= small.length) return small[Math.floor(degrees) - 1]!;
  const z = 1.959964;
  return (
    z + (z ** 3 + z) / (4 * degrees) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * degrees ** 2)
  );
};

/** Two-sided p-value of an interval's distance from `reference`. */
export const pValue = (interval: Interval, reference: number): number => {
  if (!Number.isFinite(interval.margin)) return 1;
  if (interval.margin === 0) return interval.mean === reference ? 1 : 0;
  // 1.96 margins, so that p < 0.05 agrees with "outside the interval".
  const z = (1.959964 * (interval.mean - reference)) / interval.margin;
  return 2 * (1 - normalCdf(Math.abs(z)));
};

/** Holm's step-down adjustment: keeps the chance of any false alarm below 5%. */
export const holm = (pValues: readonly number[]): readonly number[] => {
  const order = pValues.map((p, index) => ({ p, index })).sort((a, b) => a.p - b.p);
  const adjusted = Array<number>(pValues.length).fill(1);
  let running = 0;
  order.forEach(({ p, index }, rank) => {
    running = Math.max(running, Math.min(1, p * (pValues.length - rank)));
    adjusted[index] = running;
  });
  return adjusted;
};

/** Wilson 95% interval for `hits` out of `n` independent trials, as [low, high]. */
export const wilson = (hits: number, n: number): readonly [number, number] => {
  if (n === 0) return [0, 1];
  const z = 1.959964;
  const p = hits / n;
  const scale = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / scale;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / scale;
  return [Math.max(0, center - half), Math.min(1, center + half)];
};

/** Matches per arm to detect a win-rate difference with 80% power at the 5% level. */
export const matchesPerArm = (difference: number): number =>
  Math.ceil((2 * 0.25 * (1.959964 + 0.841621) ** 2) / difference ** 2);

/** Elo points that correspond to an expected score. */
export const eloFromScore = (score: number): number => {
  const clamped = Math.min(0.999, Math.max(0.001, score));
  return -400 * Math.log10(1 / clamped - 1);
};

/**
 * Bradley-Terry strengths in Elo points (mean 0) from a matrix where
 * `points[i][j]` is what i scored against j. Half a point per pairing is added
 * so that a side that never scores keeps a finite rating.
 */
export const bradleyTerry = (points: readonly (readonly number[])[]): readonly number[] => {
  const n = points.length;
  const score = (i: number, j: number): number =>
    i === j || points[i]![j]! + points[j]![i]! === 0 ? 0 : points[i]![j]! + 0.5;
  let strength = Array<number>(n).fill(1);
  for (let round = 0; round < 500; round += 1) {
    const next = strength.map((own, i) => {
      let won = 0;
      let weight = 0;
      for (let j = 0; j < n; j += 1) {
        const games = score(i, j) + score(j, i);
        if (games === 0) continue;
        won += score(i, j);
        weight += games / (own + strength[j]!);
      }
      return weight === 0 ? own : won / weight;
    });
    const scale = Math.exp(mean(next.map(Math.log)));
    strength = next.map((value) => value / scale);
  }
  return strength.map((value) => 400 * Math.log10(value));
};

/**
 * How often an unbeatable player would pick each option, given the row
 * player's win rates (`payoff[i][j]` + `payoff[j][i]` = 1). An option that is
 * never picked is dominated; one that is always picked dominates.
 * Multiplicative weights; the averaged play converges to the equilibrium.
 */
export const equilibriumMix = (payoff: readonly (readonly number[])[]): readonly number[] => {
  const n = payoff.length;
  const rounds = 20_000;
  const rate = Math.sqrt((8 * Math.log(Math.max(2, n))) / rounds);
  const gains = Array<number>(n).fill(0);
  const total = Array<number>(n).fill(0);
  for (let round = 0; round < rounds; round += 1) {
    const best = Math.max(...gains);
    const weights = gains.map((gain) => Math.exp(rate * (gain - best)));
    const sum = weights.reduce((a, b) => a + b, 0);
    const mix = weights.map((weight) => weight / sum);
    for (let i = 0; i < n; i += 1) {
      total[i]! += mix[i]!;
      gains[i]! += payoff[i]!.reduce((acc, value, j) => acc + value * mix[j]!, 0);
    }
  }
  return total.map((value) => value / rounds);
};
