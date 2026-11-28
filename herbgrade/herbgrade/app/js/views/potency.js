// Potency Index: ranks all plants for a manuka-style grading programme.
import { esc, join, chip, plantName } from '../lib/dom.js';
import { rankPlants, UNKNOWN_SUPPLY } from '../lib/scoring.js';

export const title = 'Potency index';

const WEIGHTS = [['evidence', 'Evidence'], ['heritage', 'Heritage'], ['marker', 'Measurable marker'], ['supply', 'Supply'], ['depth', 'Research depth']];
const FILTERS = [['all', 'All plants'], ['hero', 'Hero herbs'], ['marker', 'With a marker']];
const pct = (x) => `${Math.round(x * 100)}%`;

function tableHtml({ data, state }) {
  const s = state.potency;
  let rows = rankPlants(data.plants, s.weights, s.inferred);
  if (s.filter === 'hero') rows = rows.filter((r) => r.plant.hero);
  if (s.filter === 'marker') rows = rows.filter((r) => r.plant.marker);
  return `<table>
    <thead><tr><th>#</th><th>Herb</th><th>Evidence</th><th>Heritage</th><th>Marker</th><th>Supply</th><th title="Health references in the PHARM database, log scale">Research depth</th><th style="width:26%">Index (0–100)</th></tr></thead>
    <tbody>${join(rows, (r) => `<tr>
      <td class="note">${r.rank}</td>
      <td><a href="#/herbs/${esc(r.plant.id)}"><strong>${esc(plantName(r.plant))}</strong></a>${r.plant.hero ? ' <span class="badge green">hero</span>' : ''}<div class="note">${esc(r.plant.thai)}</div></td>
      <td>${pct(r.comp.evidence)}</td>
      <td>${pct(r.comp.heritage)} <span class="note">(${r.dishes} dishes)</span></td>
      <td>${r.plant.marker ? esc(r.plant.marker) : '<span class="note">None</span>'}</td>
      <td>${r.plant.supply == null ? `<span class="note">${pct(UNKNOWN_SUPPLY)} assumed</span>` : pct(r.comp.supply)}</td>
      <td>${r.plant.pharm ? `${pct(r.comp.depth)} <span class="note">(${r.plant.pharm.healthRefs.toLocaleString()} refs)</span>` : '<span class="note">Not in PHARM</span>'}</td>
      <td><div class="bar-cell"><div class="bar-track"><div class="bar ${r.rank <= 10 ? '' : 'quiet'}" style="width:${r.index}%"></div></div><strong>${r.index}</strong></div></td>
    </tr>`)}</tbody></table>`;
}

export function render(c) {
  const s = c.state.potency;
  return `
    <header class="page-head"><h1>Potency index<span class="th" lang="th">ดัชนีศักยภาพสมุนไพร</span></h1>
      <p>Which herbs are worth a manuka-style grade? Each plant scores on evidence, kitchen heritage, a measurable marker and supply. Move the weights to re-rank.</p></header>
    <div class="card weights">${join(WEIGHTS, ([k, label]) => `
      <label><span>${label}: <strong id="w-${k}">${s.weights[k]}</strong></span>
        <input type="range" min="0" max="60" step="5" value="${s.weights[k]}" data-input="weight" data-key="${k}"></label>`)}
    </div>
    <div class="row" style="justify-content:space-between">
      <div class="row">${join(FILTERS, ([v, l]) => chip(l, s.filter === v, 'filter', v))}</div>
      <label class="toggle"><input type="checkbox" data-action="toggleInferred" ${s.inferred ? 'checked' : ''}> Count inferred dish links in heritage</label>
    </div>
    <div class="card table-wrap" id="potency-table">${tableHtml(c)}</div>
    <p class="note">Evidence = (antibacterial strains positive of 4 + 2 if antiviral data + 1 if anti-inflammatory assay) ÷ 7, from the plants file.
      Heritage = dishes using the plant, on a log scale against the most-used plant. Marker = 1 if config/plants_extra.json names one assayable compound.
      Supply is assumed at ${pct(UNKNOWN_SUPPLY)} until cultivation data is added to that file.
      Research depth = health references listed in Mahidol's PHARM database, on a log scale against the most-researched of its 1,149 plants.</p>`;
}

export const parts = { 'potency-table': tableHtml };

export const actions = {
  filter: (el, c) => { c.state.potency.filter = el.dataset.value; c.rerender(); },
  toggleInferred: (el, c) => { c.state.potency.inferred = el.checked; c.refresh('potency-table'); },
};

export const inputs = {
  // Update the label and table only, so the slider keeps focus while dragging.
  weight: (el, c) => {
    const k = el.dataset.key;
    c.state.potency.weights[k] = Number(el.value);
    document.getElementById(`w-${k}`).textContent = el.value;
    c.refresh('potency-table');
  },
};
