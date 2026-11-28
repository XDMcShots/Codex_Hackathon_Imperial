// Small DOM helpers shared by the views.

/** Escape text for safe insertion into HTML. */
export function esc(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** Join an array of HTML strings. */
export const join = (items, fn) => items.map(fn).join('');

/** A chip button wired to a view action. */
export function chip(label, on, action, value) {
  return `<button class="chip ${on ? 'on' : ''}" data-action="${esc(action)}" data-value="${esc(value)}" aria-pressed="${on}">${esc(label)}</button>`;
}

/** <option> list for a <select>. */
export function options(items, selected) {
  return join(items, ([value, label]) => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`);
}

export const SOURCE_LABEL = {
  ingredient: 'Named in ingredients',
  plant_db: 'Mentioned in plants file',
  paste: 'Inferred from curry paste',
  recipe: 'Inferred from typical recipe',
};

export const isInferred = (source) => source === 'paste' || source === 'recipe';

/** Display name for a plant: English name, falling back to the local name. */
export const plantName = (p) => p.english || p.local;
