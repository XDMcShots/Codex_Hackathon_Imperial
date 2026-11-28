// Pilot shortlist: ranks plants for a potential batch-grading programme.
import { esc, join, chip, plantName } from '../lib/dom.js';
import { rankPlants } from '../lib/scoring.js';

export const title = 'Pilot shortlist';

const WEIGHTS = [
  ['evidence', 'Study signals', 'Recorded lab/biology results'],
  ['heritage', 'Food use', 'How often it appears in indexed dishes'],
  ['marker', 'Candidate compound', 'A compound is proposed for measurement'],
  ['supply', 'Supply data', 'Used only when real data is available'],
];
const COMPONENTS = ['evidence', 'heritage', 'marker', 'supply'];
const FILTERS = [['all', 'All plants'], ['hero', 'Hero herbs'], ['marker', 'Candidate compound named']];
const pct = (x) => `${Math.round(x * 100)}%`;
const scoreParts = (r, weights) => {
  const included = COMPONENTS.filter((key) => r.comp[key] != null && weights[key] > 0);
  const total = included.reduce((sum, key) => sum + weights[key], 0);
  return COMPONENTS.map((key) => total > 0 && r.comp[key] != null ? (100 * weights[key] * r.comp[key]) / total : 0);
};

function tableHtml({ data, state }) {
  const s = state.potency;
  let rows = rankPlants(data.plants, s.weights, s.inferred);
  if (s.filter === 'hero') rows = rows.filter((r) => r.plant.hero);
  if (s.filter === 'marker') rows = rows.filter((r) => r.plant.marker);
  return `<table>
    <thead><tr><th>#</th><th>Herb</th><th>Study signals</th><th>Food use</th><th>Candidate compound</th><th>Supply data</th><th style="width:30%">Pilot shortlist score (0–100)</th></tr></thead>
    <tbody>${join(rows, (r) => `<tr>
      <td class="note">${r.rank}</td>
      <td><a href="#/herbs/${esc(r.plant.id)}"><strong>${esc(plantName(r.plant))}</strong></a>${r.plant.hero ? ' <span class="badge green">hero</span>' : ''}<div class="note">${esc(r.plant.thai)}</div></td>
      <td><strong>${pct(r.comp.evidence)}</strong><div class="note">${Math.round(r.comp.evidence * 7)}/7 recorded assay signals</div></td>
      <td><strong>${pct(r.comp.heritage)}</strong><div class="note">${r.dishes} linked dishes</div></td>
      <td>${r.plant.marker ? `<strong>${esc(r.plant.marker)}</strong><div class="note">proposed for measurement</div>` : '<span class="note">Not proposed yet</span>'}</td>
      <td>${r.plant.supply == null ? '<span class="note">Not reported<br>excluded from score</span>' : `<strong>${pct(r.comp.supply)}</strong>`}</td>
      <td><div class="bar-cell"><strong>${r.index}</strong><div class="bar-track contribution-track" role="img" aria-label="${r.index} points: study signals ${Math.round(scoreParts(r, s.weights)[0])}, food use ${Math.round(scoreParts(r, s.weights)[1])}, candidate compound ${Math.round(scoreParts(r, s.weights)[2])}, supply ${Math.round(scoreParts(r, s.weights)[3])}">${scoreParts(r, s.weights).map((n, i) => `<div class="bar-part part-${i}" style="width:${n}%"></div>`).join('')}</div></div></td>
    </tr>`)}</tbody></table>`;
}

export function render(c) {
  const s = c.state.potency;
  const hasSupplyData = c.data.plants.some((plant) => plant.supply != null);
  return `
    <header class="page-head"><h1>Shortlist herbs to grade</h1>
      <p>Compare herbs for a possible product grading pilot. A higher score means more of the selected planning signals are present; it does not mean the herb is more potent, effective or better quality.</p></header>
    <section class="callout score-explainer" aria-label="How to read this shortlist">
      <strong>How to read this score</strong>
      <p>It is a rough 0–100 planning score. Study signals count recorded lab/biology assay items—not study quality or proof in people. Food use counts linked dishes—not demand. A candidate compound is only a proposal to measure, not a validated quality marker. Supply data is missing for all plants, so it is excluded from the score.</p>
      <p>The colored bar in each row shows how many score points each input contributes. Use this shortlist to decide what to investigate next, then validate the compound, test method, sourcing and product specification with a lab and buyer.</p>
    </section>
    <div class="row score-key" aria-label="Score bar colors">
      <span><i class="key-swatch part-0"></i>Dark green · Study signals</span><span><i class="key-swatch part-1"></i>Light green · Food use</span>
      <span><i class="key-swatch part-2"></i>Amber · Candidate compound</span><span><i class="key-swatch part-3"></i>Grey · Supply data</span>
    </div>
    <p class="note score-key-note">Bar length shows points contributed to the total score, not potency. Grey is absent while supply data is missing.</p>
    <div class="weights-heading"><strong>Set the relative priority</strong><span class="note">Points indicate how much each input influences the ranking; they are not grades.</span></div>
    <div class="card weights">${join(WEIGHTS.filter(([k]) => k !== 'supply' || hasSupplyData), ([k, label, help]) => `
      <label><span>${label} · <strong id="w-${k}">${s.weights[k]} points</strong></span><span class="note">${help}</span>
        <input type="range" min="0" max="60" step="5" value="${s.weights[k]}" data-input="weight" data-key="${k}"></label>`)}
    </div>
    ${!hasSupplyData ? '<p class="note">Supply is shown in the table as “not reported”. Add sourcing data before using supply as a ranking factor.</p>' : ''}
    <div class="row" style="justify-content:space-between">
      <div class="row">${join(FILTERS, ([v, l]) => chip(l, s.filter === v, 'filter', v))}</div>
      <label class="toggle"><input type="checkbox" data-action="toggleInferred" ${s.inferred ? 'checked' : ''}> Include estimated dish links</label>
    </div>
    <div class="card table-wrap" id="potency-table">${tableHtml(c)}</div>
    <p class="note">Study signal is calculated as positive antibacterial strains (up to 4) + 2 if antiviral data is recorded + 1 if an anti-inflammatory assay is recorded, out of 7. Food use is scaled from linked dish counts. A named candidate compound gets a yes/no planning signal. The score uses available inputs only; compare the component values as well when data coverage differs.</p>`;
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
    document.getElementById(`w-${k}`).textContent = `${el.value} points`;
    c.refresh('potency-table');
  },
};
