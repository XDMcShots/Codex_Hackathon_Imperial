// Dishes: all 324 dishes, their ingredients, provenance and linked herbs.
import { esc, join, chip, options, SOURCE_LABEL, isInferred, plantName } from '../lib/dom.js';
import { evidenceScore } from '../lib/scoring.js';

export const title = 'Dishes';

const LINK_FILTERS = [['all', 'All dishes'], ['linked', 'Linked to herbs'], ['direct', 'Directly named herbs'], ['none', 'No herb link'], ['generic', 'Says only "herbs"']];

function visibleDishes({ data, state }) {
  const s = state.dishes;
  const q = s.q.trim().toLowerCase();
  return data.dishes.filter((d) => {
    if (s.course && d.course !== s.course) return false;
    if (s.region && d.region !== s.region) return false;
    if (s.linked === 'linked' && !d.plants.length) return false;
    if (s.linked === 'direct' && !d.plants.some((l) => !isInferred(l.source))) return false;
    if (s.linked === 'none' && d.plants.length) return false;
    if (s.linked === 'generic' && !d.genericHerbs) return false;
    return !q || [d.name, d.thai, d.ingredientsRaw, d.province].some((f) => f.toLowerCase().includes(q));
  });
}

function listHtml(c) {
  const list = visibleDishes(c);
  return `<div class="count">${list.length} of ${c.data.dishes.length} dishes</div>
    <div class="scroll-list">${join(list, (d) => `
      <a class="item ${d.id === c.route.id ? 'on' : ''}" href="#/dishes/${esc(d.id)}">
        <span><span class="t">${esc(d.name)}</span><span class="s"><span lang="th">${esc(d.thai)}</span>, ${esc(d.course.toLowerCase())}, ${esc(d.region)}</span></span>
        <span class="badge ${d.plants.length ? 'green' : ''}" title="Linked herbs">${d.plants.length} ${d.plants.length === 1 ? 'herb' : 'herbs'}</span>
      </a>`) || '<p class="note">No dishes match.</p>'}</div>`;
}

function detailHtml(c) {
  const d = c.data.dishById.get(c.route.id) || visibleDishes(c)[0] || c.data.dishes[0];
  const prov = d.provenance.filledFields;
  const sorted = [...d.plants].sort((a, b) => Number(isInferred(a.source)) - Number(isInferred(b.source)));
  return `<article class="card detail">
    <div class="detail-head">
      <h2>${esc(d.name)}<span class="latin" lang="th" style="font-style:normal">${esc(d.thai)}</span></h2>
      <p class="sub">A ${esc(d.course.toLowerCase())} from ${esc(d.province)}, ${esc(d.region)}${d.regionRaw !== d.region ? ` (listed as "${esc(d.regionRaw)}")` : ''}.</p>
    </div>
    <div class="field"><div class="k">Ingredients</div>
      <div class="links">${join(d.ingredients, (i) => `<span class="link-chip">${esc(i)}</span>`)}</div></div>
    ${prov.length ? `<div class="callout">Filled in after the original draft (thai_dish.csv had "Unknown" for: ${esc(prov.join(', '))}). Check before relying on it.</div>` : ''}
    ${d.genericHerbs ? '<div class="callout">The recipe lists "herbs" without naming them, so some herb links may be missing.</div>' : ''}
    <div class="field"><div class="k">Linked herbs (${d.plants.length})</div>
      ${sorted.length ? `<div class="table-wrap"><table style="min-width:520px">
        <thead><tr><th>Herb</th><th>How it's linked</th><th>Evidence</th><th>Marker</th></tr></thead>
        <tbody>${join(sorted, (l) => {
          const p = c.data.plantById.get(l.plant);
          return `<tr>
            <td><a href="#/herbs/${esc(p.id)}"><strong>${esc(plantName(p))}</strong></a><div class="note">${esc(p.thai)}</div></td>
            <td>${esc(SOURCE_LABEL[l.source])}<div class="note">${esc(l.detail)}</div></td>
            <td><span class="score">${evidenceScore(p)}/7</span></td>
            <td>${p.marker ? esc(p.marker) : '<span class="note">None</span>'}</td></tr>`;
        })}</tbody></table></div>` : '<p class="note">No herb from the plants file could be linked to this dish.</p>'}
    </div>
  </article>`;
}

export function render(c) {
  const s = c.state.dishes;
  return `
    <header class="page-head"><h1>Dishes<span class="th" lang="th">อาหารไทยและสมุนไพรในจาน</span></h1>
      <p>All ${c.data.dishes.length} dishes from the cleaned dish table, linked to the plants they use. Inferred links come from curry pastes and typical recipes.</p></header>
    <div class="row">${join(LINK_FILTERS, ([v, l]) => chip(l, s.linked === v, 'linked', v))}</div>
    <div class="split">
      <div class="list-col">
        <input class="input" type="search" placeholder="Search dish, Thai name, ingredient, province…" value="${esc(s.q)}" data-input="q" aria-label="Search dishes">
        <div class="row">
          <select class="select" data-change="course" aria-label="Course"><option value="">All courses</option>${options(c.data.courses.map((x) => [x, x]), s.course)}</select>
          <select class="select" data-change="region" aria-label="Region"><option value="">All regions</option>${options(c.data.regions.map((x) => [x, x]), s.region)}</select>
        </div>
        <div id="dish-list">${listHtml(c)}</div>
      </div>
      <div class="detail-col">${detailHtml(c)}</div>
    </div>`;
}

export const parts = { 'dish-list': listHtml };

export const actions = {
  linked: (el, c) => { c.state.dishes.linked = el.dataset.value; c.rerender(); },
};

export const inputs = {
  q: (el, c) => { c.state.dishes.q = el.value; c.refresh('dish-list'); },
};

export const changes = {
  course: (el, c) => { c.state.dishes.course = el.value; c.rerender(); },
  region: (el, c) => { c.state.dishes.region = el.value; c.rerender(); },
};
