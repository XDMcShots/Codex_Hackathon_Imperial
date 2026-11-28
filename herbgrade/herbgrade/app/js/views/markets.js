// Market Matcher: where a graded herb product can sell, and the regulatory route.
import { esc, join, chip, options, plantName } from '../lib/dom.js';
import { rankMarkets } from '../lib/markets.js';

export const title = 'Markets';

const BADGE = { Strong: 'green', Possible: 'amber', 'Check first': 'red', Later: '' };

function tableHtml({ data, state }) {
  const s = state.markets;
  const rows = rankMarkets(data.markets, s.herb, s.form);
  return `<table style="min-width:760px">
    <thead><tr><th>Market</th><th>Fit</th><th>Route</th><th>Why</th><th>Market evidence</th></tr></thead>
    <tbody>${join(rows, (m) => `<tr>
      <td><strong>${esc(m.name)}</strong><div class="note">Priority ${m.priority}</div></td>
      <td><span class="badge ${BADGE[m.fit]}">${esc(m.fit)}</span></td>
      <td>${esc(m.route)}</td>
      <td>${esc(m.why)}</td>
      <td>${esc(m.evidence)} <a href="${esc(m.source)}" target="_blank" rel="noopener">source</a></td>
    </tr>`)}</tbody></table>`;
}

export function render(c) {
  const s = c.state.markets;
  // arriving from Grade a batch or a herb page (#/markets/<herb id>) preselects that herb
  if (c.route.id && c.route.id !== s.routeHerb && c.data.plantById.has(c.route.id)) { s.herb = c.route.id; s.routeHerb = c.route.id; }
  const heroes = c.data.plants.filter((p) => p.hero);
  const others = c.data.plants.filter((p) => !p.hero).sort((a, b) => plantName(a).localeCompare(plantName(b)));
  const isHero = heroes.some((p) => p.id === s.herb);
  return `
    <header class="page-head"><h1>Markets<span class="th" lang="th">ตลาดที่เหมาะกับผลิตภัณฑ์</span></h1>
      <p>Choose a herb and a product form. Rules live in config/markets.json: edit them as regulatory advice comes in.</p></header>
    <div class="row">
      ${join(heroes, (p) => chip(plantName(p), s.herb === p.id, 'herb', p.id))}
      <select class="select" data-change="herb" aria-label="Other herb">
        <option value="" ${isHero ? 'selected' : ''}>Other herb</option>
        ${options(others.map((p) => [p.id, plantName(p)]), isHero ? null : s.herb)}
      </select>
    </div>
    <div class="row">${join(c.data.markets.forms, (f) => chip(f.label, s.form === f.id, 'form', f.id))}</div>
    <div class="card table-wrap" id="market-table">${tableHtml(c)}</div>
    <p class="note">Fits are a first-pass judgement from the concept doc. Confirm each route with a regulatory adviser before launch.</p>`;
}

export const parts = { 'market-table': tableHtml };

export const actions = {
  herb: (el, c) => { c.state.markets.herb = el.dataset.value; c.rerender(); },
  form: (el, c) => { c.state.markets.form = el.dataset.value; c.rerender(); },
};

export const changes = {
  herb: (el, c) => { if (el.value) { c.state.markets.herb = el.value; c.rerender(); } },
};
