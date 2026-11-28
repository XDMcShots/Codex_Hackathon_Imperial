// Loads the JSON built by scripts/build_data.py and adds lookup maps.

const FILES = ['plants', 'dishes', 'quality', 'markets', 'grading', 'research_lexicon', 'atlas', 'pharm_quality', 'evidence'];

export async function loadData(base = 'data') {
  const entries = await Promise.all(FILES.map(async (name) => {
    const res = await fetch(`${base}/${name}.json`);
    if (!res.ok) throw new Error(`Could not load ${name}.json (${res.status}). Run scripts/build_data.py first.`);
    return [name, await res.json()];
  }));
  const data = Object.fromEntries(entries);
  data.plantById = new Map(data.plants.map((p) => [p.id, p]));
  data.dishById = new Map(data.dishes.map((d) => [d.id, d]));
  data.families = [...new Set(data.plants.map((p) => p.family))].sort();
  data.courses = [...new Set(data.dishes.map((d) => d.course))].sort();
  data.regions = [...new Set(data.dishes.map((d) => d.region))].sort();
  // PHARM atlas (Mahidol University): 1,149 plants
  data.atlasById = new Map(data.atlas.plants.map((r) => [r.id, r]));
  data.atlasFamilies = [...new Set(data.atlas.plants.map((r) => r.family))].sort();
  data.areaLabel = Object.fromEntries(data.atlas.areas.map((a) => [a.id, a.label]));
  data.evidenceById = new Map(data.evidence.records.map((r) => [r.id, r]));
  return data;
}

const shardCache = new Map();

/** Full activity list for one PHARM record, loaded on demand (app/data/pharm/<id>.json). */
export function loadShard(recordId, base = 'data') {
  if (!shardCache.has(recordId)) {
    shardCache.set(recordId, fetch(`${base}/pharm/${recordId}.json`).then((r) => {
      if (!r.ok) throw new Error(`No PHARM record ${recordId}`);
      return r.json();
    }));
  }
  return shardCache.get(recordId);
}


