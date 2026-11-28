// Pilot shortlist: ranks the 70 core plants for a possible batch-grading pilot.
// The score is a planning aid. It does not measure potency, efficacy or quality.
import { esc, join, chip, plantName } from '../lib/dom.js';
import { rankPlants, contributions, COMPONENTS } from '../lib/scoring.js';

export const title = 'Pilot shortlist';

const INPUTS = {
  evidence: ['Study signals', 'Recorded lab and biology results in the plants file'],
  heritage: ['Food use', 'How often it appears in the indexed Thai dishes'],
  marker: ['Candidate compound', 'A compound is proposed for measurement'],
  supply: ['Supply data', 'Used only when real sourcing data exists'],
  depth: ['Research depth', 'Health references in the Mahidol PHARM database'],
};
const FILTERS = [['all', 'All plants'], ['hero', 'Hero herbs'], ['marker', 'Candidate compound named']];
const pct = (x) => `${Math.round(x * 100)}%`;

function barHtml(r, weights) {
  const parts = contributions(r.comp, weights);
  const label = COMPONENTS.map((k) => `${INPUTS[k][0].toLowerCase()} ${Math.round(parts[k])}`).join(', ');
  return `<div class="bar-cell"><strong>${r.index}</strong>
    <div class="bar-track contribution-track" role="img" aria-label="${r.index} points: ${esc(label)}">
      ${join(COMPONENTS, (k) => (parts[k] > 0 ? `<span class="bar-part part-${k}" style="width:${parts[k].toFixed(1)}%"></span>` : ''))}</div></div>`;
}

function tableHtml({ data, state }) {
  const s = state.potency;
  let rows = rankPlants(data.plants, s.weights, s.inferred);
  if (s.filter === 'hero') rows = rows.filter((r) => r.plant.hero);
  if (s.filter === 'marker') rows = rows.filter((r) => r.plant.marker);
  return `<table>
    <thead><tr><th class="num">Rank</th><th>Herb</th><th>Study signals</th><th>Food use</th><th>Candidate compound</th><th>Supply data</th><th>Research depth</th><th style="width:24%">Shortlist score (0 to 100)</th></tr></thead>
    <tbody>${join(rows, (r) => `<tr>
      <td class="num rank">${r.rank}</td>
      <td><a class="plant-name" href="#/herbs/${esc(r.plant.id)}">${esc(plantName(r.plant))}</a>${r.plant.hero ? ' <span class="badge">hero</span>' : ''}<div class="note" lang="th">${esc(r.plant.thai)}</div></td>
      <td><strong>${pct(r.comp.evidence)}</strong><div class="note">${Math.round(r.comp.evidence * 7)} of 7 assay signals</div></td>
      <td><strong>${pct(r.comp.heritage)}</strong><div class="note">${r.dishes} linked dishes</div></td>
      <td>${r.plant.marker ? `<strong>${esc(r.plant.marker)}</strong><div class="note">Proposed for measurement</div>` : '<span class="note">Not proposed yet</span>'}</td>
      <td>${r.plant.supply == null ? '<span class="note">Not reported, left out of the score</span>' : `<strong>${pct(r.comp.supply)}</strong>`}</td>
      <td>${r.plant.pharm ? `<strong>${pct(r.comp.depth)}</strong><div class="note">${r.plant.pharm.healthRefs.toLocaleString()} PHARM refs</div>` : '<span class="note">Not in PHARM</span>'}</td>
      <td>${barHtml(r, s.weights)}</td>
    </tr>`)}</tbody></table>`;
}

export function render(c) {
  const s = c.state.potency;
  const hasSupply = c.data.plants.some((p) => p.supply != null);
  const shown = COMPONENTS.filter((k) => k !== 'supply' || hasSupply);
  return `
    <header class="page-head"><h1>Shortlist herbs to grade<span class="th" lang="th">คัดเลือกสมุนไพรสำหรับโครงการนำร่อง</span></h1>
      <p>Compare the 70 core herbs for a possible grading pilot. A higher score means more of the chosen planning signals are present. It does not mean the herb is more potent, effective or better quality.</p></header>
    <section class="callout score-explainer" aria-label="How to read this shortlist">
      <strong>How to read the score</strong>
      <p>It is a rough 0 to 100 planning score. Study signals count recorded lab and biology assays, not study quality or proof in people. Food use counts linked dishes, not demand.
        A candidate compound is a proposal to measure, not a validated quality marker. Research depth counts PHARM references of any study design.
        ${hasSupply ? '' : 'Supply data is missing for every plant, so it is left out and the other weights are rescaled.'}</p>
      <p>The bar in each row shows how many points each input adds. Use the list to decide what to investigate next, then validate the compound, test method, sourcing and specification with a lab and a buyer.</p>
    </section>
    <div class="row score-key" aria-label="Score bar colours">
      ${join(shown, (k) => `<span><i class="key-swatch part-${k}"></i>${INPUTS[k][0]}</span>`)}
    </div>
    <div class="weights-heading"><strong>Set the relative priority</strong><span class="note">Points set how much each input moves the ranking. They are not grades.</span></div>
    <div class="card weights">${join(shown, (k) => `
      <label><span>${INPUTS[k][0]}: <strong id="w-${k}">${s.weights[k]} points</strong></span><span class="note">${INPUTS[k][1]}</span>
        <input type="range" min="0" max="60" step="5" value="${s.weights[k]}" data-input="weight" data-key="${k}"></label>`)}
    </div>
    <div class="row" style="justify-content:space-between">
      <div class="row">${join(FILTERS, ([v, l]) => chip(l, s.filter === v, 'filter', v))}</div>
      <label class="toggle"><input type="checkbox" data-action="toggleInferred" ${s.inferred ? 'checked' : ''}> Include estimated dish links</label>
    </div>
    <div class="card table-wrap" id="potency-table">${tableHtml(c)}</div>
    <p class="note fine">Study signals are positive antibacterial strains (up to 4), plus 2 if antiviral data is recorded, plus 1 if an anti-inflammatory assay is recorded, out of 7.
      Food use is the linked dish count on a log scale against the most-used plant. A named candidate compound counts as yes or no.
      Research depth is PHARM health references on a log scale against the most-researched of its 1,149 plants.
      The score uses the inputs that have data, so compare the component values too when coverage differs.</p>`;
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
