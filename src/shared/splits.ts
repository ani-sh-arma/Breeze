/**
 * Clamp split pane fractions to a minimum width while preserving a strict 1.0 sum.
 */
export function normalizeSplitSizes(raw: number[], min = 0.15): number[] {
  const n = raw.length;
  if (n === 0) return [];
  if (n * min >= 1) return raw.map(() => 1 / n);
  const clean = raw.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const initialSum = clean.reduce((a, b) => a + b, 0);
  const res = initialSum > 0 ? clean.map((v) => v / initialSum) : clean.map(() => 1 / n);
  const fixed = new Array<boolean>(n).fill(false);

  for (let iter = 0; iter < n; iter++) {
    let changed = false;
    let remainingBudget = 1;
    let unfixedSum = 0;
    for (let i = 0; i < n; i++) {
      if (!fixed[i] && res[i] < min) {
        res[i] = min;
        fixed[i] = true;
        changed = true;
      }
      if (fixed[i]) remainingBudget -= res[i];
      else unfixedSum += res[i];
    }
    const unfixedCount = fixed.filter((f) => !f).length;
    if (unfixedCount === 0) break;
    if (unfixedSum > 0) {
      for (let i = 0; i < n; i++) {
        if (!fixed[i]) res[i] = (res[i] / unfixedSum) * remainingBudget;
      }
    } else {
      const share = remainingBudget / unfixedCount;
      for (let i = 0; i < n; i++) {
        if (!fixed[i]) res[i] = share;
      }
    }
    if (!changed) break;
  }
  return res;
}
