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

/**
 * Format a botanical taxon name: genus/species and infraspecific rank + epithet
 * are italic; nomenclatural author citations stay roman. The supplied authority
 * string is preserved verbatim and should follow IPNI's standard author forms.
 */
export function botanicalNameHtml(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return esc(name);
  const italic = (s, cls = 'taxon-name') => `<i class="${cls}">${esc(s)}</i>`;
  const html = [italic(parts[0]), ' '];
  let i = 1;
  if (parts[i] === '×' || parts[i].toLowerCase() === 'x') {
    html.push(`<span class="taxon-hybrid">×</span> `);
    i += 1;
  }
  if (parts[i]) html.push(italic(parts[i]));
  i += 1;
  const ranks = new Set(['subsp.', 'ssp.', 'var.', 'f.', 'forma']);
  while (i < parts.length) {
    if (ranks.has(parts[i]) && parts[i + 1]) {
      html.push(` ${italic(`${parts[i]} ${parts[i + 1]}`, 'taxon-rank')}`);
      i += 2;
    } else {
      html.push(` <span class="taxon-author">${esc(parts[i])}</span>`);
      i += 1;
    }
  }
  return `<span class="latin">${html.join('')}</span>`;
}
