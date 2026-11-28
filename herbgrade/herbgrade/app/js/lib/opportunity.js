// Opportunity Finder scoring: which Thai plants look most promising for a health area?
// Pure functions over atlas records (app/data/atlas.json), so they run in Node tests too.

export const DEFAULT_OPP_WEIGHTS = { depth: 45, focus: 20, breadth: 15, food: 20 };
export const FOCUS_FULL = 0.25; // a plant whose research is 25%+ about this area gets full focus marks

/**
 * How familiar the plant is as food:
 *  1.0  core herb that appears in Thai dishes
 *  0.8  core herb (in the food plants file) without a dish link
 *  0.5  PHARM lists food, beverage or nutrition uses
 *  0    no food signal
 */
export function foodScore(rec, corePlant) {
  if (corePlant && corePlant.dishes && corePlant.dishes.length) return 1;
  if (corePlant) return 0.8;
  if (rec.foodSignal > 0) return 0.5;
  return 0;
}

export function areaMaxima(atlas, area) {
  let refs = 0;
  let acts = 0;
  for (const r of atlas) {
    refs = Math.max(refs, r.areaRefs[area] || 0);
    acts = Math.max(acts, r.areaActivities[area] || 0);
  }
  return { refs, acts };
}

const logNorm = (x, max) => (max > 0 ? Math.log1p(x) / Math.log1p(max) : 0);

/** Component scores (each 0-1) for one plant and area. */
export function components(rec, area, maxima, corePlant) {
  const refs = rec.areaRefs[area] || 0;
  const acts = rec.areaActivities[area] || 0;
  const share = rec.healthRefs ? refs / rec.healthRefs : 0;
  return {
    refs, acts, share,
    depth: logNorm(refs, maxima.refs),
    focus: Math.min(1, share / FOCUS_FULL),
    breadth: logNorm(acts, maxima.acts),
    food: foodScore(rec, corePlant),
  };
}

/**
 * Penalty for plants whose research is heavily about harm. Uses the share of safety references,
 * not the number of safety topics: well-studied foods (ginger, turmeric) have many topics studied
 * but a tiny share, while tobacco's research is dominated by toxicity. Share x 2, capped at 50%.
 */
export function safetyShare(rec) {
  const s = rec.safetyRefs || 0;
  const total = (rec.healthRefs || 0) + s;
  return total ? s / total : 0;
}

export function safetyPenalty(rec) {
  return Math.min(0.5, 2 * safetyShare(rec));
}

export function opportunityScore(comp, weights = DEFAULT_OPP_WEIGHTS, penalty = 0) {
  const total = weights.depth + weights.focus + weights.breadth + weights.food;
  if (total <= 0) return 0;
  const raw = (weights.depth * comp.depth + weights.focus * comp.focus + weights.breadth * comp.breadth + weights.food * comp.food) / total;
  return Math.round(100 * raw * (1 - penalty));
}

/**
 * Rank atlas plants for an area.
 * opts: { minRefs, foodOnly, coreOnly, hideSevere, penalise, q, family }
 * corePlants: Map of core plant id -> plant (for the food score and names)
 */
export function rankOpportunities(atlas, area, weights = DEFAULT_OPP_WEIGHTS, opts = {}, corePlants = new Map()) {
  const o = { minRefs: 5, foodOnly: false, coreOnly: false, hideSevere: false, penalise: true, q: '', family: '', ...opts };
  const maxima = areaMaxima(atlas, area);
  const q = o.q.trim().toLowerCase();
  const rows = [];
  for (const rec of atlas) {
    const core = rec.core ? corePlants.get(rec.core) : null;
    const comp = components(rec, area, maxima, core);
    if (comp.refs < o.minRefs) continue;
    if (o.coreOnly && !core) continue;
    if (o.foodOnly && comp.food === 0) continue;
    if (o.hideSevere && safetyShare(rec) >= 0.1) continue;
    if (o.family && rec.family !== o.family) continue;
    if (q && ![rec.binomial, rec.family, ...rec.thaiNames, ...rec.englishNames].some((s) => s && s.toLowerCase().includes(q))) continue;
    const penalty = o.penalise ? safetyPenalty(rec) : 0;
    rows.push({ rec, core, comp, penalty, score: opportunityScore(comp, weights, penalty) });
  }
  rows.sort((a, b) => b.score - a.score || b.comp.refs - a.comp.refs);
  return rows.map((r, i) => ({ ...r, rank: i + 1 }));
}

/** A one-line, plain-English reason for a ranking. */
export function explain(row, areaLabel) {
  const c = row.comp;
  const bits = [`${c.refs} references across ${c.acts} ${areaLabel.toLowerCase()} activities (${Math.round(c.share * 100)}% of its health research)`];
  if (row.core && row.core.dishes && row.core.dishes.length) bits.push(`used in ${row.core.dishes.length} Thai dishes`);
  else if (row.core) bits.push('in the Thai food plants file');
  else if (c.food) bits.push('PHARM lists food or drink uses');
  const share = safetyShare(row.rec);
  if (share >= 0.05) bits.push(`${Math.round(share * 100)}% of its research is on harm (${row.rec.safetySevere.map((s) => s.name.toLowerCase()).slice(0, 2).join(', ')})`);
  else if (row.rec.safetySevere.length) bits.push(`some safety topics studied (${row.rec.safetySevere.length})`);
  return bits.join('; ');
}

/** Display name for an atlas plant. */
export function atlasName(rec, corePlant) {
  if (corePlant && corePlant.english) return corePlant.english;
  return rec.englishNames[0] || rec.thaiNames[0] || rec.binomial;
}

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function shortlistCSV(recs, corePlants, areaRefsFor = null) {
  const head = ['pharm_record', 'name', 'binomial', 'family', 'thai_names', 'health_refs', 'top_areas', 'severe_safety_listings', 'core_herb', 'pharm_url'];
  const rows = recs.map((r) => {
    const top = Object.entries(r.areaRefs).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}:${v}`).join(' ');
    return [r.recordId, atlasName(r, corePlants.get(r.core)), r.binomial, r.family, r.thaiNames.slice(0, 3).join(' / '),
      r.healthRefs, areaRefsFor ? areaRefsFor(r) : top, r.safetySevere.map((s) => s.name).join('; '), r.core || '', r.url];
  });
  return [head, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
}
