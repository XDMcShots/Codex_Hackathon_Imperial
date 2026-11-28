// Grade a batch: enter a lab result, see the grade and the consumer QR page.
import { esc, join, options, plantName } from '../lib/dom.js';
import { bandsFor, gradeFor, rangeLabel } from '../lib/grading.js';

export const title = 'Grade a batch';

function current({ data, state }) {
  const s = state.grade;
  const scheme = data.grading.schemes[s.herb];
  const plant = data.plantById.get(s.herb);
  return { s, scheme, plant, unit: data.grading.unit, band: gradeFor(s.value, scheme) };
}

function bandsHtml(c) {
  const { scheme, unit, band } = current(c);
  return join(bandsFor(scheme), (b) =>
    `<div class="band ${b.level === band.level ? 'on' : ''}"><span>${esc(b.label)}</span><span>${esc(rangeLabel(b, unit))}</span></div>`);
}

function resultHtml(c) {
  const { s, scheme, plant, unit, band } = current(c);
  const directDishes = plant.dishes.filter((l) => l.source === 'ingredient' || l.source === 'plant_db')
    .map((l) => c.data.dishById.get(l.dish).name);
  const kitchen = directDishes.length
    ? `Used in ${directDishes.slice(0, 4).join(', ')}${directDishes.length > 4 ? ` and ${directDishes.length - 4} more` : ''}.`
    : (plant.foodPreparation || 'Traditional Thai food plant.');
  return `
    <div class="phone" aria-live="polite"><div class="screen">
      <div class="note">Scanned from jar · herbgrade.example/${esc(s.lot)}</div>
      <div class="display" style="font-size:22px">${esc(scheme.product)}</div>
      <div class="row" style="gap:14px;flex-wrap:nowrap">
        <div class="seal"><span class="code">${esc(scheme.code)}</span><span class="lvl">${band.level === 0 ? '–' : `${esc(band.min)}+`}</span></div>
        <div><div style="font-weight:600">${band.level === 0 ? 'Below the lowest grade' : `Grade ${esc(band.label)}`}</div>
          <div class="note" style="font-size:13px">${esc(s.value)} ${esc(unit)} ${esc(plant.marker)}, lab-verified</div></div>
      </div>
      <div class="meta">
        <div><div class="k">Herb</div>${esc(plantName(plant))} <span class="latin">${esc(plant.binomial)}</span></div>
        <div><div class="k">Origin</div>[Province], Thailand</div>
        <div><div class="k">Lab</div>[Accredited lab]</div>
        <div><div class="k">Certificate</div><a href="#/grade">View COA</a></div>
      </div>
      <div style="border-top:1px solid var(--soft);padding-top:12px;font-size:13px"><strong>In the Thai kitchen:</strong> ${esc(kitchen)}</div>
      <div class="note" style="font-size:11px">The grade states a measured compound level, not a health effect.</div>
    </div></div>`;
}

export function render(c) {
  const { s, scheme, plant, unit } = current(c);
  const herbs = Object.keys(c.data.grading.schemes).map((id) => [id, plantName(c.data.plantById.get(id))]);
  return `
    <header class="page-head"><h1>Grade a batch</h1>
      <p>Enter the lab result for a lot. The grade and the consumer QR page update. Grade bands come from config/grading.json and are demo values.</p></header>
    <div class="grade">
      <div class="card lot">
        <label>Herb and product
          <select class="select" data-change="herb">${options(herbs, s.herb)}</select></label>
        <label>Lot ID
          <input class="input" type="text" value="${esc(s.lot)}" data-input="lot"></label>
        <label>${esc(plant.marker)}, ${esc(unit)} (lab result)
          <input class="input" type="number" min="0" step="any" value="${esc(s.value)}" data-input="value"></label>
        <div><div class="note" style="font-weight:600;margin-bottom:6px">Grade bands (demo)</div>
          <div class="bands" id="grade-bands">${bandsHtml(c)}</div></div>
        <p class="note">Marker for ${esc(plantName(plant))} is set in config/plants_extra.json; product name "${esc(scheme.product)}" in config/grading.json.</p>
      </div>
      <div id="grade-result" style="flex:0 1 380px">${resultHtml(c)}</div>
    </div>`;
}

export const parts = { 'grade-result': resultHtml, 'grade-bands': bandsHtml };

export const inputs = {
  value: (el, c) => { c.state.grade.value = el.value; c.refresh('grade-result'); c.refresh('grade-bands'); },
  lot: (el, c) => { c.state.grade.lot = el.value; c.refresh('grade-result'); },
};

export const changes = {
  herb: (el, c) => {
    const s = c.state.grade;
    s.herb = el.value;
    // Start at the middle band of the new scheme so the demo shows a grade.
    s.value = c.data.grading.schemes[s.herb].bands[1];
    c.rerender();
  },
};
