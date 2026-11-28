// Herb Explorer: all 70 plants with their compounds, lab evidence and linked dishes.
import { esc, join, chip, options, SOURCE_LABEL, isInferred, plantName, botanicalNameHtml } from '../lib/dom.js';
import { evidenceScore, dishCount } from '../lib/scoring.js';

export const title = 'Herb Explorer';

const FILTERS = [
  ['all', 'All'],
  ['hero', 'Hero herbs'],
  ['ab4', 'Antibacterial 4/4'],
  ['antiviral', 'Antiviral data'],
  ['antiinflam', 'Anti-inflammatory assay'],
  ['marker', 'Has a marker'],
  ['dishes', 'In dishes'],
];

const FILTER_FN = {
  all: () => true,
  hero: (p) => p.hero,
  ab4: (p) => p.evidence.antibacterialPositive === 4,
  antiviral: (p) => p.evidence.hasAntiviral,
  antiinflam: (p) => p.evidence.hasAntiInflammatoryAssay,
  marker: (p) => !!p.marker,
  dishes: (p) => p.dishes.length > 0,
};

const SORTS = [['evidence', 'Evidence score'], ['dishes', 'Dish count'], ['name', 'Name'], ['no', 'Plants file order']];

// Manually checked primary-paper links for the lemongrass citations. Extend only after
// matching author, year, plant and study topic against an authoritative record.
const VERIFIED_PAPERS = {
  'cymbopogon-citratus|Oladeji et al. (2019)': ['https://doi.org/10.1016/j.sciaf.2019.e00137', 'Phytochemistry and pharmacological activities of Cymbopogon citratus: A review'],
  'cymbopogon-citratus|Subramaniam, Yew & Sivasamugham (2020)': ['https://doi.org/10.1016/j.sajce.2020.05.010', 'Antibacterial activity of Cymbopogon citratus against clinically important bacteria'],
  'cymbopogon-citratus|Rosmalena et al. (2019)': ['https://doi.org/10.3390/pathogens8020085', 'The antiviral effect of Indonesian medicinal plant extracts against dengue virus in vitro and in silico'],
};

function referenceItem(p, ref) {
  const paper = VERIFIED_PAPERS[`${p.id}|${ref}`];
  return `<li>${paper ? `<a href="${esc(paper[0])}" target="_blank" rel="noopener noreferrer" title="${esc(paper[1])}">${esc(ref)} ↗</a> <span class="note">Verified paper link</span>` : `${esc(ref)} <span class="note">Paper link not verified yet</span>`}</li>`;
}

function spiderMap(p) {
  const groups = Object.entries(p.referenceGroups || {});
  const active = groups.filter(([, refs]) => refs?.length);
  if (active.length < 2) return '';
  const width = 440, height = 300, cx = 220, cy = 145, radius = 88, max = 5;
  const point = (i, value) => {
    const a = -Math.PI / 2 + i * Math.PI * 2 / groups.length;
    const r = radius * Math.min(value, max) / max;
    return `${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`;
  };
  const rings = [1, 2, 3, 4, 5].map((n) => `<polygon class="spider-grid" points="${groups.map((_, i) => point(i, n)).join(' ')}"/>`).join('');
  const axes = groups.map(([label], i) => {
    const a = -Math.PI / 2 + i * Math.PI * 2 / groups.length;
    const x = cx + Math.cos(a) * radius, y = cy + Math.sin(a) * radius;
    const lx = cx + Math.cos(a) * (radius + 25), ly = cy + Math.sin(a) * (radius + 25);
    const count = p.referenceGroups[label].length;
    return `<line class="spider-axis" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/><text class="spider-count" x="${(cx + Math.cos(a) * (radius * Math.min(count, max) / max + 9)).toFixed(1)}" y="${(cy + Math.sin(a) * (radius * Math.min(count, max) / max + 9)).toFixed(1)}">${count}</text><text class="spider-label" text-anchor="middle" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}">${esc(label)}</text>`;
  }).join('');
  const polygon = groups.map(([label], i) => point(i, p.referenceGroups[label].length)).join(' ');
  const refLists = groups.map(([label, refs]) => `<div class="spider-refgroup"><strong>${esc(label)} · ${refs.length}</strong>${refs.length ? `<ul class="refs">${join(refs, (ref) => referenceItem(p, ref))}</ul>` : '<p class="note">No citations recorded in this category.</p>'}</div>`).join('');
  return `<section class="field spider-section"><div class="k">Research evidence map</div><p class="note">Each axis counts distinct citations recorded for this topic (scale 0–5; values above 5 are capped visually). This shows coverage in the source dataset, not strength, safety or clinical effectiveness.</p><svg class="spider" viewBox="0 0 ${width} ${height}" role="img" aria-label="Spider map of cited research coverage by topic for ${esc(p.thai)}"><title>Research citations by topic</title><desc>${groups.map(([label, refs]) => `${label}: ${refs.length}`).join('; ')}</desc>${rings}${axes}<polygon class="spider-area" points="${polygon}"/></svg><div class="spider-refs">${refLists}</div></section>`;
}

function visiblePlants({ data, state }) {
  const s = state.herbs;
  const q = s.q.trim().toLowerCase();
  const list = data.plants.filter((p) => FILTER_FN[s.filter](p)
    && (!s.family || p.family === s.family)
    && (!q || [p.english, p.local, p.thai, p.botanical, p.phytochemicals, p.ethnomedicinalUses, p.marker]
      .some((f) => f && f.toLowerCase().includes(q))));
  const by = {
    evidence: (a, b) => evidenceScore(b) - evidenceScore(a) || plantName(a).localeCompare(plantName(b)),
    dishes: (a, b) => dishCount(b, s.inferred) - dishCount(a, s.inferred) || plantName(a).localeCompare(plantName(b)),
    name: (a, b) => plantName(a).localeCompare(plantName(b)),
    no: (a, b) => a.no - b.no,
  };
  return list.sort(by[s.sort]);
}

function listHtml(c) {
  const list = visiblePlants(c);
  const selected = c.route.id;
  return `<div class="count">${list.length} of ${c.data.plants.length} plants</div>
    <div class="scroll-list">${join(list, (p) => `
      <a class="item ${p.id === selected ? 'on' : ''}" href="#/herbs/${esc(p.id)}">
        <span><span class="t">${esc(plantName(p))}</span><span class="s">${esc(p.thai)} · ${botanicalNameHtml(p.binomial)}</span></span>
        <span class="score" title="Evidence score out of 7">${evidenceScore(p)}/7</span>
      </a>`) || '<p class="note">No plants match.</p>'}</div>`;
}

function strainsHtml(p) {
  return `<div class="strains">${join(Object.entries(p.antibacterial), ([name, result]) =>
    `<span class="strain ${result.replace(' ', '-')}" title="${esc(name)}: ${esc(result)}"><i>${esc(name)}</i>${result === 'positive' ? '+' : result === 'negative' ? '−' : '–'}</span>`)}</div>`;
}

function field(label, value) {
  return value ? `<div class="field"><div class="k">${esc(label)}</div><p>${esc(value)}</p></div>` : '';
}

function dishesHtml(p, { data, state }) {
  const links = p.dishes.filter((l) => state.herbs.inferred || !isInferred(l.source));
  if (!links.length) return '<p class="note">Not linked to any dish in the dish table.</p>';
  const groups = {};
  links.forEach((l) => { (groups[l.source] ||= []).push(l); });
  return join(['ingredient', 'plant_db', 'paste', 'recipe'].filter((s) => groups[s]), (s) => `
    <div><div class="note" style="margin-bottom:4px">${SOURCE_LABEL[s]} (${groups[s].length})</div>
      <div class="links">${join(groups[s], (l) => {
        const d = data.dishById.get(l.dish);
        return `<a class="link-chip ${isInferred(s) ? 'inferred' : ''}" href="#/dishes/${esc(d.id)}" title="${esc(l.detail)}">${esc(d.name)}</a>`;
      })}</div></div>`);
}

function detailHtml(c) {
  const p = c.data.plantById.get(c.route.id) || visiblePlants(c)[0] || c.data.plants[0];
  const e = p.evidence;
  const s = c.state.herbs;
  return `<article class="card detail">
    <div>
      <div class="eyebrow">${esc(p.thai)} · ${esc(p.local)} · ${esc(p.family)}</div>
      <h2>${esc(plantName(p))} ${botanicalNameHtml(p.botanical)}</h2>
      <div class="row" style="margin-top:8px">
        ${p.hero ? '<span class="badge green">Hero herb</span>' : ''}
        ${p.marker ? `<span class="badge amber">Marker: ${esc(p.marker)}</span>` : '<span class="badge">No single marker yet</span>'}
        <span class="badge">${e.referenceCount} references</span>
        <a class="btn small" href="#/research/${esc(p.id)}" style="margin-left:auto">Research this herb</a>
      </div>
    </div>
    <div class="stats">
      <div class="stat"><div class="k">Antibacterial</div><div class="v">${e.antibacterialPositive}/4 strains</div>${strainsHtml(p)}</div>
      <div class="stat"><div class="k">Antiviral data</div>
        <div class="v sm">${p.antiviral ? esc(p.antiviral.activity) : 'None recorded'}</div>
        ${p.antiviral && p.antiviral.dose ? `<div class="note" style="margin-top:4px">Dose as printed: ${esc(p.antiviral.dose)}</div>` : ''}</div>
      <div class="stat"><div class="k">Anti-inflammatory assay</div>
        <div class="v sm">${p.antiInflammatory ? esc(p.antiInflammatory.model) : 'None recorded'}</div></div>
    </div>
    ${p.antiInflammatory ? field('Anti-inflammatory result', `${p.antiInflammatory.result || ''}${p.antiInflammatory.sample ? ` (tested: ${p.antiInflammatory.sample})` : ''}`) : ''}
    ${field('Phytochemicals', p.phytochemicals)}
    ${field('Pharmacological properties', p.pharmacology)}
    ${field('Ethnomedicinal uses', p.ethnomedicinalUses)}
    ${spiderMap(p)}
    ${field('Food preparation', p.foodPreparation ? `${p.foodPreparation}${p.partUsedAsFood ? ` · Part eaten: ${p.partUsedAsFood}` : ''}` : null)}
    <div class="field">
      <div class="row" style="justify-content:space-between">
        <div class="k">In ${dishCount(p, s.inferred)} of ${c.data.dishes.length} dishes</div>
        <label class="toggle"><input type="checkbox" data-action="toggleInferred" ${s.inferred ? 'checked' : ''}> Include inferred links</label>
      </div>
      ${dishesHtml(p, c)}
    </div>
    ${p.references.length ? `<details><summary class="note">All source citations (${p.references.length})</summary><ul class="refs">${join(p.references, (r) => referenceItem(p, r))}</ul></details>` : ''}
    <p class="note">Lab and animal evidence as recorded in thai_food_plants_database.csv. Not clinical proof.</p>
  </article>`;
}

export function render(c) {
  const s = c.state.herbs;
  return `
    <header class="page-head"><h1>Herb Explorer</h1>
      <p>All ${c.data.plants.length} plants from the plants file, with compounds, lab evidence and the dishes they appear in.</p></header>
    <div class="row">${join(FILTERS, ([v, l]) => chip(l, s.filter === v, 'filter', v))}</div>
    <div class="split">
      <div class="list-col">
        <input class="input" type="search" placeholder="Search name, Thai name, compound, use…" value="${esc(s.q)}" data-input="q" aria-label="Search plants">
        <div class="row">
          <select class="select" data-change="family" aria-label="Family"><option value="">All families</option>${options(c.data.families.map((f) => [f, f]), s.family)}</select>
          <select class="select" data-change="sort" aria-label="Sort">${options(SORTS, s.sort)}</select>
        </div>
        <div id="herb-list">${listHtml(c)}</div>
      </div>
      <div class="detail-col">${detailHtml(c)}</div>
    </div>`;
}

export const parts = { 'herb-list': listHtml };

export const actions = {
  filter: (el, c) => { c.state.herbs.filter = el.dataset.value; c.rerender(); },
  toggleInferred: (el, c) => { c.state.herbs.inferred = el.checked; c.rerender(); },
};

export const inputs = {
  q: (el, c) => { c.state.herbs.q = el.value; c.refresh('herb-list'); },
};

export const changes = {
  family: (el, c) => { c.state.herbs.family = el.value; c.rerender(); },
  sort: (el, c) => { c.state.herbs.sort = el.value; c.rerender(); },
};
