// Potency Index scoring. Pure functions: no DOM, so they run in Node tests too.

export const DEFAULT_WEIGHTS = { evidence: 35, heritage: 15, marker: 20, supply: 15, depth: 15 };
export const UNKNOWN_SUPPLY = 0.5;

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

/** The four component scores, each 0-1. */
export function components(plant, maxCount, includeInferred = true) {
  return {
    evidence: evidenceScore(plant) / 7,
    heritage: heritageScore(dishCount(plant, includeInferred), maxCount),
    marker: plant.marker ? 1 : 0,
    supply: plant.supply ?? UNKNOWN_SUPPLY,
    // research depth from the PHARM database (0 when the plant isn't in PHARM)
    depth: plant.pharm ? plant.pharm.depth : 0,
  };
}

/** Weighted index 0-100. Weights are relative: they need not sum to 100. */
export function potencyIndex(comp, weights = DEFAULT_WEIGHTS) {
  const wd = weights.depth || 0;
  const total = weights.evidence + weights.heritage + weights.marker + weights.supply + wd;
  if (total <= 0) return 0;
  const sum = weights.evidence * comp.evidence + weights.heritage * comp.heritage
    + weights.marker * comp.marker + weights.supply * comp.supply + wd * (comp.depth || 0);
  return Math.round((100 * sum) / total);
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
