// Pilot shortlist scoring. Pure functions: no DOM, so they run in Node tests too.
// The score is a planning aid for choosing herbs to pilot, not a measure of potency, efficacy or quality.

export const DEFAULT_WEIGHTS = { evidence: 35, heritage: 15, marker: 20, supply: 15, depth: 15 };
export const COMPONENTS = ['evidence', 'heritage', 'marker', 'supply', 'depth'];

/** Evidence score 0-7: antibacterial strains positive (0-4) + 2 if antiviral data + 1 if anti-inflammatory assay. */
export function evidenceScore(plant) {
  const e = plant.evidence;
  return e.antibacterialPositive + (e.hasAntiviral ? 2 : 0) + (e.hasAntiInflammatoryAssay ? 1 : 0);
}

/** Number of dishes linked to a plant, optionally counting inferred links. */
export function dishCount(plant, includeInferred = true) {
  return plant.dishes.filter((d) => includeInferred || (d.source !== 'paste' && d.source !== 'recipe')).length;
}

/** Heritage 0-1 on a log scale, so garlic's ~90 dishes don't flatten everyone else. */
export function heritageScore(count, maxCount) {
  if (maxCount <= 0) return 0;
  return Math.log(1 + count) / Math.log(1 + maxCount);
}

/** The component scores, each 0-1. A component is null when its data is missing. */
export function components(plant, maxCount, includeInferred = true) {
  return {
    evidence: evidenceScore(plant) / 7,
    heritage: heritageScore(dishCount(plant, includeInferred), maxCount),
    marker: plant.marker ? 1 : 0,
    // Missing supply is unknown, not an average: it is left out and the other weights are renormalised.
    supply: plant.supply ?? null,
    // research depth from the PHARM database (0 when the plant isn't in PHARM)
    depth: plant.pharm ? plant.pharm.depth : 0,
  };
}

/** Components that count: data present and weight above zero. */
export function activeKeys(comp, weights = DEFAULT_WEIGHTS) {
  return Object.keys(weights).filter((k) => comp[k] != null && weights[k] > 0);
}

/** Points each component adds to the 0-100 score (they sum to the score before rounding). */
export function contributions(comp, weights = DEFAULT_WEIGHTS) {
  const keys = activeKeys(comp, weights);
  const total = keys.reduce((sum, k) => sum + weights[k], 0);
  return Object.fromEntries(Object.keys(weights).map((k) => [k, total > 0 && keys.includes(k) ? (100 * weights[k] * comp[k]) / total : 0]));
}

/** Weighted score 0-100 over the components with data. Weights are relative: they need not sum to 100. */
export function potencyIndex(comp, weights = DEFAULT_WEIGHTS) {
  const parts = contributions(comp, weights);
  return Math.round(Object.values(parts).reduce((a, b) => a + b, 0));
}

/** Rank all plants by index, highest first. Ties break by evidence, then name. */
export function rankPlants(plants, weights = DEFAULT_WEIGHTS, includeInferred = true) {
  const maxCount = Math.max(0, ...plants.map((p) => dishCount(p, includeInferred)));
  return plants
    .map((p) => {
      const comp = components(p, maxCount, includeInferred);
      return { plant: p, comp, dishes: dishCount(p, includeInferred), index: potencyIndex(comp, weights) };
    })
    .sort((a, b) => b.index - a.index || b.comp.evidence - a.comp.evidence
      || (a.plant.english || a.plant.local).localeCompare(b.plant.english || b.plant.local))
    .map((r, i) => ({ ...r, rank: i + 1 }));
}
