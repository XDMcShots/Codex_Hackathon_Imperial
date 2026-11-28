// Loads the JSON built by scripts/build_data.py and adds lookup maps.

const FILES = ['plants', 'dishes', 'quality', 'markets', 'grading', 'research_lexicon'];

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
  return data;
}
