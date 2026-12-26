/**
 * Pure Node 24 pairwise (2-wise) combinatorial test generator, coverage verifier,
 * and deterministic seeded PRNG. Zero external dependencies.
 */

/**
 * Mulberry32 deterministic PRNG.
 * @param {number} seed
 * @returns {() => number} Function returning floats in [0, 1).
 */
export function createSeededRng(seed = 42) {
  let state = (Number.isFinite(seed) ? Math.trunc(seed) : 42) >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function validateDimensions(dimensions) {
  if (!Array.isArray(dimensions)) {
    throw new TypeError('dimensions must be an array of { name, values } objects');
  }
  const seenNames = new Set();
  for (let i = 0; i < dimensions.length; i++) {
    const dim = dimensions[i];
    if (!dim || typeof dim.name !== 'string' || dim.name.length === 0) {
      throw new TypeError(`dimensions[${i}] must have a non-empty string name`);
    }
    if (seenNames.has(dim.name)) {
      throw new TypeError(`Duplicate dimension name: ${dim.name}`);
    }
    seenNames.add(dim.name);
    if (!Array.isArray(dim.values) || dim.values.length === 0) {
      throw new TypeError(`dimensions[${i}] (${dim.name}) must have a non-empty values array`);
    }
  }
}

function pairId(i, vi, j, vj) {
  return `${i}:${vi}|${j}:${vj}`;
}

function findValueIndex(values, candidate) {
  for (let idx = 0; idx < values.length; idx++) {
    if (Object.is(values[idx], candidate)) return idx;
  }
  return -1;
}

/**
 * Generates a deterministic array of configuration objects covering 100% of
 * all 2-wise value pairs across `dimensions`.
 *
 * Uses a greedy AETG-style builder with deterministic tie-breaking (highest
 * uncovered pair count, then lowest dimension/value index).
 *
 * @param {Array<{ name: string, values: Array<any> }>} dimensions
 * @returns {Array<Record<string, any>>}
 */
export function generatePairwise(dimensions) {
  validateDimensions(dimensions);
  const k = dimensions.length;
  if (k === 0) return [];
  if (k === 1) {
    const dim = dimensions[0];
    return dim.values.map((v) => ({ [dim.name]: v }));
  }

  // Track uncovered pairs per dimension-pair and per (dim, valueIdx)
  const uncovered = new Set();
  const dimPairRemaining = new Map();
  const valueRemaining = dimensions.map((d) => new Array(d.values.length).fill(0));

  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const count = dimensions[i].values.length * dimensions[j].values.length;
      dimPairRemaining.set(`${i}:${j}`, count);
      for (let vi = 0; vi < dimensions[i].values.length; vi++) {
        valueRemaining[i][vi] += dimensions[j].values.length;
        for (let vj = 0; vj < dimensions[j].values.length; vj++) {
          uncovered.add(pairId(i, vi, j, vj));
        }
      }
      for (let vj = 0; vj < dimensions[j].values.length; vj++) {
        valueRemaining[j][vj] += dimensions[i].values.length;
      }
    }
  }

  const markCovered = (row) => {
    for (let i = 0; i < k; i++) {
      const vi = row[i];
      for (let j = i + 1; j < k; j++) {
        const vj = row[j];
        const key = pairId(i, vi, j, vj);
        if (uncovered.delete(key)) {
          const dpKey = `${i}:${j}`;
          dimPairRemaining.set(dpKey, dimPairRemaining.get(dpKey) - 1);
          valueRemaining[i][vi] -= 1;
          valueRemaining[j][vj] -= 1;
        }
      }
    }
  };

  const configs = [];

  while (uncovered.size > 0) {
    const row = new Array(k).fill(-1);

    // 1. Seed the row with the uncovered pair belonging to the dimension pair
    //    that has the most remaining uncovered pairs (tie-break: lowest indices).
    let bestDimPair = null;
    let bestDimPairCount = -1;
    for (let i = 0; i < k; i++) {
      for (let j = i + 1; j < k; j++) {
        const rem = dimPairRemaining.get(`${i}:${j}`);
        if (rem > bestDimPairCount) {
          bestDimPairCount = rem;
          bestDimPair = [i, j];
        }
      }
    }

    const [seedI, seedJ] = bestDimPair;
    let bestSeedVi = 0;
    let bestSeedVj = 0;
    let bestSeedScore = -1;
    for (let vi = 0; vi < dimensions[seedI].values.length; vi++) {
      for (let vj = 0; vj < dimensions[seedJ].values.length; vj++) {
        if (!uncovered.has(pairId(seedI, vi, seedJ, vj))) continue;
        const score = valueRemaining[seedI][vi] + valueRemaining[seedJ][vj];
        if (score > bestSeedScore) {
          bestSeedScore = score;
          bestSeedVi = vi;
          bestSeedVj = vj;
        }
      }
    }

    row[seedI] = bestSeedVi;
    row[seedJ] = bestSeedVj;

    // 2. Greedily fill remaining dimensions: pick the unassigned dimension whose
    //    domain has the most remaining uncovered pairs against assigned dims
    //    (tie-break: larger domain size, then lowest dimension index).
    const assigned = [seedI, seedJ];
    while (assigned.length < k) {
      let nextDim = -1;
      let nextDimPotential = -1;
      let nextDimDomain = -1;

      for (let d = 0; d < k; d++) {
        if (row[d] !== -1) continue;
        let potential = 0;
        for (const a of assigned) {
          const i = d < a ? d : a;
          const j = d < a ? a : d;
          potential += dimPairRemaining.get(`${i}:${j}`);
        }
        const dom = dimensions[d].values.length;
        if (
          potential > nextDimPotential ||
          (potential === nextDimPotential && dom > nextDimDomain)
        ) {
          nextDim = d;
          nextDimPotential = potential;
          nextDimDomain = dom;
        }
      }

      // Pick the value for `nextDim` that covers the most currently uncovered
      // pairs with already-assigned dimensions (tie-break: highest total
      // remaining uncovered pairs for that value, then lowest value index).
      let bestVal = 0;
      let bestNewPairs = -1;
      let bestValRemaining = -1;
      for (let v = 0; v < dimensions[nextDim].values.length; v++) {
        let newPairs = 0;
        for (const a of assigned) {
          const key = nextDim < a ? pairId(nextDim, v, a, row[a]) : pairId(a, row[a], nextDim, v);
          if (uncovered.has(key)) newPairs += 1;
        }
        const rem = valueRemaining[nextDim][v];
        if (
          newPairs > bestNewPairs ||
          (newPairs === bestNewPairs && rem > bestValRemaining)
        ) {
          bestNewPairs = newPairs;
          bestValRemaining = rem;
          bestVal = v;
        }
      }

      row[nextDim] = bestVal;
      assigned.push(nextDim);
    }

    markCovered(row);

    const cfg = {};
    for (let d = 0; d < k; d++) {
      cfg[dimensions[d].name] = dimensions[d].values[row[d]];
    }
    configs.push(cfg);
  }

  return configs;
}

/**
 * Verifies 2-wise pair coverage of `configs` against `dimensions`.
 * @param {Array<{ name: string, values: Array<any> }>} dimensions
 * @param {Array<Record<string, any>>} configs
 * @returns {{ ok: boolean, totalPairs: number, coveredPairs: number, missingPairs: number, coveragePct: number, missing: Array<{ dimA: string, valueA: any, dimB: string, valueB: any }> }}
 */
export function verifyPairwiseCoverage(dimensions, configs) {
  validateDimensions(dimensions);
  if (!Array.isArray(configs)) {
    throw new TypeError('configs must be an array of config objects');
  }

  const k = dimensions.length;
  if (k < 2) {
    return {
      ok: true,
      totalPairs: 0,
      coveredPairs: 0,
      missingPairs: 0,
      coveragePct: 100,
      missing: [],
    };
  }

  const covered = new Set();
  for (const cfg of configs) {
    if (!cfg || typeof cfg !== 'object') continue;
    for (let i = 0; i < k; i++) {
      const dimA = dimensions[i];
      if (!(dimA.name in cfg)) continue;
      const vi = findValueIndex(dimA.values, cfg[dimA.name]);
      if (vi === -1) continue;
      for (let j = i + 1; j < k; j++) {
        const dimB = dimensions[j];
        if (!(dimB.name in cfg)) continue;
        const vj = findValueIndex(dimB.values, cfg[dimB.name]);
        if (vj === -1) continue;
        covered.add(pairId(i, vi, j, vj));
      }
    }
  }

  let totalPairs = 0;
  let coveredPairs = 0;
  const missing = [];

  for (let i = 0; i < k; i++) {
    const dimA = dimensions[i];
    for (let j = i + 1; j < k; j++) {
      const dimB = dimensions[j];
      for (let vi = 0; vi < dimA.values.length; vi++) {
        for (let vj = 0; vj < dimB.values.length; vj++) {
          totalPairs += 1;
          if (covered.has(pairId(i, vi, j, vj))) {
            coveredPairs += 1;
          } else if (missing.length < 50) {
            missing.push({
              dimA: dimA.name,
              valueA: dimA.values[vi],
              dimB: dimB.name,
              valueB: dimB.values[vj],
            });
          }
        }
      }
    }
  }

  const missingPairs = totalPairs - coveredPairs;
  const coveragePct =
    totalPairs === 0 ? 100 : Math.round(((coveredPairs / totalPairs) * 100) * 100) / 100;

  return {
    ok: missingPairs === 0,
    totalPairs,
    coveredPairs,
    missingPairs,
    coveragePct,
    missing,
  };
}
