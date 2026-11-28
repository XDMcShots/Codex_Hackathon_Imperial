// Loads the built app data the same way app/js/data.js does, for Node tests.
import { readFileSync } from 'node:fs';

const load = (n) => JSON.parse(readFileSync(new URL(`../../app/data/${n}.json`, import.meta.url)));

export function loadTestData() {
  const data = Object.fromEntries(['plants', 'dishes', 'quality', 'markets', 'grading', 'research_lexicon', 'atlas', 'pharm_quality', 'evidence']
    .map((n) => [n, load(n)]));
  data.plantById = new Map(data.plants.map((p) => [p.id, p]));
  data.dishById = new Map(data.dishes.map((d) => [d.id, d]));
  data.families = [...new Set(data.plants.map((p) => p.family))].sort();
  data.courses = [...new Set(data.dishes.map((d) => d.course))].sort();
  data.regions = [...new Set(data.dishes.map((d) => d.region))].sort();
  data.atlasById = new Map(data.atlas.plants.map((r) => [r.id, r]));
  data.atlasFamilies = [...new Set(data.atlas.plants.map((r) => r.family))].sort();
  data.areaLabel = Object.fromEntries(data.atlas.areas.map((a) => [a.id, a.label]));
  data.evidenceById = new Map(data.evidence.records.map((r) => [r.id, r]));
  return data;
}
