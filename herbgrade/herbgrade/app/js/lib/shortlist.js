// Shortlist of atlas plants, kept in the browser (localStorage) so it survives reloads.
const KEY = 'herbgrade.shortlist';

export function loadShortlist() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function saveShortlist(ids) {
  try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch { /* storage unavailable: keep in memory */ }
}

export function toggle(ids, id) {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}
