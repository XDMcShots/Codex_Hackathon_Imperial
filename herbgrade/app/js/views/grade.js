// Grade a batch: enter a lab result, see the grade and the consumer QR page.
import { esc, join, options, plantName, botanicalNameHtml } from '../lib/dom.js';
import { bandsFor, gradeFor, rangeLabel } from '../lib/grading.js';

export const title = 'Batch grading';

function current({ data, state }) {
  const s = state.grade;
  const scheme = data.grading.schemes[s.herb];
  const plant = data.plantById.get(s.herb);
  return { s, scheme, plant, unit: data.grading.unit, band: gradeFor(s.value, scheme) };
}

function bandsHtml(c) {
  const { scheme, unit, band } = current(c);
  return `<ol class="grade-steps" aria-label="Example grading ranges">${join(bandsFor(scheme), (b) =>
    `<li class="grade-step ${b.level === band.level ? 'on' : ''}"><span class="grade-step-name">${esc(b.level === 0 ? 'Below first cutoff' : `Band ${b.min}+`)}</span><strong>${esc(rangeLabel(b, unit))}</strong>${b.level === band.level ? '<span class="grade-step-current">This batch falls here</span>' : ''}</li>`)}</ol>`;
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
      <div class="row" style="justify-content:space-between"><strong>Example batch label</strong><span class="badge amber">Demo</span></div>
      <div class="note">Lot ${esc(s.lot)} · sample display only</div>
      <div class="display" style="font-size:22px">${esc(scheme.product)}</div>
      <div class="row" style="gap:14px;flex-wrap:nowrap">
        <div class="seal"><span class="code">${esc(scheme.code)}</span><span class="lvl">${band.level === 0 ? '–' : `${esc(band.min)}+`}</span></div>
        <div><div style="font-weight:600">${band.level === 0 ? 'Below the lowest grade' : `Grade ${esc(band.label)}`}</div>
          <div class="note" style="font-size:13px">${esc(s.value)} ${esc(unit)} ${esc(plant.marker)} · example entered value</div></div>
      </div>
      <div class="meta">
        <div><div class="k">Herb</div>${esc(plantName(plant))} ${botanicalNameHtml(plant.botanical)}</div>
        <div><div class="k">Origin</div>Not entered</div>
        <div><div class="k">Lab and method</div>Not entered</div>
        <div><div class="k">Certificate</div>Not connected in prototype</div>
      </div>
      <div style="border-top:1px solid var(--soft);padding-top:12px;font-size:13px"><strong>In the Thai kitchen:</strong> ${esc(kitchen)}</div>
      <div class="note" style="font-size:11px">This example shows a proposed compound level. It does not establish potency, a health effect or a certified grade.</div>
    </div></div>`;
}

export function render(c) {
  const { s, scheme, plant, unit } = current(c);
  const herbs = Object.keys(c.data.grading.schemes).map((id) => [id, plantName(c.data.plantById.get(id))]);
  return `
    <header class="page-head"><h1>Grade a product batch</h1>
      <p>Enter a lab result for one product lot and see which example band it falls into. This can help a supplier and buyer discuss a future specification; it is not a certified grade.</p></header>
    <section class="callout grade-explainer" aria-label="What is a marker compound?">
      <strong>What is a marker compound?</strong>
      <p>It is a named chemical that a lab can measure in a product, here shown as milligrams per kilogram of finished product. It can help compare batches for consistency. It may not be the main active ingredient, and measuring it does not prove a health benefit.</p>
      <p><strong>For this demo:</strong> the compound choices and cutoffs are placeholders. A real buyer specification needs an agreed product/sample basis, a validated analytical method, and evidence that the chosen compound is suitable for that purpose.</p>
    </section>
    <div class="grade">
      <div class="card lot">
        <label>Herb and product
          <select class="select" data-change="herb">${options(herbs, s.herb)}</select></label>
        <label>Lot ID
          <input class="input" type="text" value="${esc(s.lot)}" data-input="lot"></label>
        <label>Amount of ${esc(plant.marker)} in finished product (${esc(unit)})
          <input class="input" type="number" min="0" step="any" value="${esc(s.value)}" data-input="value"></label>
        <div><div class="note" style="font-weight:600;margin-bottom:6px">Example grading cutoffs · not validated</div>
          <div class="bands" id="grade-bands">${bandsHtml(c)}</div></div>
        <p class="note">For ${esc(plantName(plant))}, this prototype proposes ${esc(plant.marker)} as the compound to measure in ${esc(scheme.product)}. The method, sample preparation and cutoffs still need validation.</p>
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
