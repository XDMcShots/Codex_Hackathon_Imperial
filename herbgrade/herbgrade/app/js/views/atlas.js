// Plant Atlas: all 1,149 plants in the Mahidol University PHARM database.
import { esc, join, chip, options, plantName, botanicalNameHtml } from '../lib/dom.js';
import { loadShard } from '../data.js';
import { atlasName } from '../lib/opportunity.js';
import { loadShortlist, saveShortlist, toggle } from '../lib/shortlist.js';

import { fingerprintSVG, fingerprintLabels, fingerprintSummary } from '../lib/fingerprint.js';
import { curatedPanel } from '../lib/evidence.js';

export const title = 'Plant atlas';

const FILTERS = [['all', 'All plants'], ['core', 'Core food herbs'], ['food', 'Food or drink use'], ['nosafety', 'No severe safety listings']];
const SORTS = [['refs', 'Most researched'], ['name', 'Name'], ['area', 'Most research in chosen area']];
const PAGE = 80;

function st(c) { return c.state.atlas; }

function visible(c) {
  const s = st(c);
  const q = s.q.trim().toLowerCase();
  const list = c.data.atlas.plants.filter((r) => {
    if (s.filter === 'core' && !r.core) return false;
    if (s.filter === 'food' && !(r.core || r.foodSignal > 0)) return false;
    if (s.filter === 'nosafety' && r.safetySevere.length) return false;
    if (s.family && r.family !== s.family) return false;
    if (s.area && !(r.areaRefs[s.area] > 0)) return false;
    return !q || [r.binomial, r.family, r.scientificName, ...r.thaiNames, ...r.englishNames].some((x) => x && x.toLowerCase().includes(q));
  });
  const sorters = {
    refs: (a, b) => b.healthRefs - a.healthRefs,
    name: (a, b) => a.binomial.localeCompare(b.binomial),
    area: (a, b) => (b.areaRefs[s.area] || 0) - (a.areaRefs[s.area] || 0) || b.healthRefs - a.healthRefs,
  };
  return list.sort(sorters[s.sort === 'area' && !s.area ? 'refs' : s.sort]);
}

function name(c, r) { return atlasName(r, r.core ? c.data.plantById.get(r.core) : null); }

function listHtml(c) {
  const s = st(c);
  const list = visible(c);
  const shown = list.slice(0, s.limit);
  return `<div class="count">${list.length} of ${c.data.atlas.plants.length} plants</div>
    <div class="scroll-list">${join(shown, (r) => `
      <a class="item ${r.id === c.route.id ? 'on' : ''}" href="#/atlas/${esc(r.id)}">
        <span><span class="t">${esc(name(c, r))}${r.core ? ' <span class="badge">core</span>' : ''}</span>
          <span class="s"><span lang="th">${esc(r.thaiNames[0] || '')}</span>${r.thaiNames[0] ? ', ' : ''}<i>${esc(r.binomial)}</i></span></span>
        <span class="score" title="${s.area ? `References in ${esc(c.data.areaLabel[s.area])}` : 'Health references in PHARM'}">${(s.area ? (r.areaRefs[s.area] || 0) : r.healthRefs).toLocaleString()}</span>
        ${fingerprintSVG(r.areaRefs, { w: 300, h: 22, highlight: s.area, baseline: false, label: `Research fingerprint for ${r.binomial}` })}
      </a>`) || '<p class="note">No plants match.</p>'}
      ${list.length > shown.length ? `<button class="btn ghost small" data-action="more">Show ${Math.min(PAGE, list.length - shown.length)} more</button>` : ''}
    </div>`;
}

function areaBars(c, r) {
  const entries = Object.entries(r.areaRefs).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '<p class="note">No health activities listed.</p>';
  const max = entries[0][1];
  return `<div class="hbars">${join(entries, ([k, v]) => `
    <button class="hbar-row ${st(c).actArea === k ? 'on' : ''}" data-action="area" data-value="${esc(k)}" title="Show ${esc(c.data.areaLabel[k])} activities">
      <span class="hbar-label">${esc(c.data.areaLabel[k])}</span>
      <span class="hbar-track"><span class="hbar" style="width:${(100 * v) / max}%"></span></span>
      <span class="hbar-val">${v}</span></button>`)}</div>`;
}

function activitiesHtml(c, r) {
  const s = st(c);
  const shard = s.shards[r.recordId];
  if (!shard) {
    if (!s.loading[r.recordId]) {
      s.loading[r.recordId] = true;
      loadShard(r.recordId).then((sh) => { s.shards[r.recordId] = sh; c.refresh('atlas-activities'); })
        .catch((e) => { s.shards[r.recordId] = { error: e.message, activities: [] }; c.refresh('atlas-activities'); });
    }
    return '<p class="note">Loading activities</p>';
  }
  if (shard.error) return `<div class="callout">${esc(shard.error)}</div>`;
  const q = s.actQ.trim().toLowerCase();
  const rows = shard.activities.filter((a) => (s.showNonMedical || !a.nonMedical)
    && (!s.actArea || a.areas.includes(s.actArea))
    && (!q || a.name.toLowerCase().includes(q)));
  return `<div class="row" style="margin-bottom:8px">
      <input class="input" style="max-width:280px" type="search" placeholder="Filter activities" value="${esc(s.actQ)}" data-input="actQ" aria-label="Filter activities">
      ${s.actArea ? `<span class="badge amber">${esc(c.data.areaLabel[s.actArea])} <button class="x" data-action="area" data-value="" aria-label="Clear area filter">×</button></span>` : ''}
      <label class="toggle"><input type="checkbox" data-action="nonMedical" ${s.showNonMedical ? 'checked' : ''}> Include crop, insect and livestock studies</label>
      <span class="count">${rows.length} of ${shard.activities.length} activities</span>
    </div>
    <div class="table-wrap" style="max-height:440px;overflow-y:auto"><table style="min-width:560px">
      <thead><tr><th>Activity</th><th>References</th><th>Health areas</th></tr></thead>
      <tbody>${join(rows.slice(0, 300), (a) => `<tr>
        <td>${a.safety === 'severe' ? '<span class="badge red">safety</span> ' : a.safety ? '<span class="badge">tox</span> ' : ''}${esc(a.name.toLowerCase())}</td>
        <td><a href="${esc(a.url)}" target="_blank" rel="noopener">${a.refs}</a></td>
        <td class="note">${esc(a.areas.map((x) => c.data.areaLabel[x]).join(', '))}${a.nonMedical ? 'Not medical' : ''}</td></tr>`)}</tbody></table></div>
    ${rows.length > 300 ? `<p class="note">Showing the top 300 by references.</p>` : ''}`;
}

function detailHtml(c) {
  const r = c.data.atlasById.get(c.route.id) || visible(c)[0];
  if (!r) return '<div class="card pad"><p class="note">Pick a plant.</p></div>';
  const core = r.core ? c.data.plantById.get(r.core) : null;
  const listed = c.state.shortlist.includes(r.id);
  return `<article class="card detail">
    <div class="detail-head">
      <h2>${esc(name(c, r))}<span class="h2-latin">${botanicalNameHtml(r.scientificName)}</span></h2>
      <p class="sub"><span lang="th">${esc(r.thaiNames.join(', '))}</span>${r.englishNames.length ? `. Also called ${esc(r.englishNames.join(', '))}` : ''}.</p>
      <p class="note">${esc(r.family)} family${r.subfamily ? `, ${esc(r.subfamily)}` : ''}. PHARM record ${esc(r.recordId)}.</p>
      <div class="row" style="margin-top:6px">
        ${core ? `<a class="badge green" href="#/herbs/${esc(core.id)}">Core herb: ${esc(plantName(core))}</a>` : ''}
        ${r.foodSignal ? '<span class="badge amber">Food or drink use listed</span>' : ''}
        <span class="badge">${r.healthRefs.toLocaleString()} health references</span>
        <span class="badge">${r.activityCount} activities</span>
      </div>
      <div class="row" style="margin-top:12px">
        <a class="btn small" href="#/research/${esc(r.id)}">Research this plant</a>
        <button class="btn ghost small" data-action="shortlist" data-value="${esc(r.id)}">${listed ? '★ On shortlist' : '☆ Add to shortlist'}</button>
        <a class="btn ghost small" href="${esc(r.url)}" target="_blank" rel="noopener">Open in PHARM</a>
      </div>
    </div>
    <div class="detail-fp">
      <div class="row" style="justify-content:space-between"><span class="note">Research fingerprint</span><span class="note">${esc(fingerprintSummary(r.areaRefs, c.data.areaLabel))}</span></div>
      ${fingerprintSVG(r.areaRefs, { w: 600, h: 70, highlight: st(c).actArea })}
      ${fingerprintLabels(r.areaRefs)}</div>
    <div class="field"><div class="k">Research by health area. Pick one to filter the activities below.</div>${areaBars(c, r)}</div>
    ${curatedPanel(c.data, { atlas: r.id, core: r.core }, { quiet: true })}
    ${r.safetySevere.length ? `<div class="callout"><strong>Safety studies listed:</strong> ${esc(r.safetySevere.map((x) => `${x.name.toLowerCase()} (${x.refs})`).join(', '))}.
      A listing means the topic was studied, not that harm was found. Read the references before using this plant.</div>` : ''}
    <div class="field"><div class="k">Other literature in PHARM</div>
      <div class="row">${join(Object.entries(r.articles), ([k, v]) => `<span class="badge">${esc(k)}: ${v}</span>`)}</div></div>
    <div class="field"><div class="k">All biological activities</div><div id="atlas-activities">${activitiesHtml(c, r)}</div></div>
    <p class="note">Source: Mahidol University PHARM database, retrieved ${esc((c.data.atlas.retrievedAt || '').slice(0, 10))}. Reference counts link to PHARM's article lists.</p>
  </article>`;
}

export function render(c) {
  const s = st(c);
  if (!c.state.shortlistLoaded) { c.state.shortlist = loadShortlist(); c.state.shortlistLoaded = true; }
  return `
    <header class="page-head"><h1>Plant atlas<span class="th" lang="th">แผนที่พืชสมุนไพรไทย</span></h1>
      <p>All ${c.data.atlas.plants.length.toLocaleString()} plants in Mahidol University's PHARM database: Thai names, research by health area, every listed activity and safety signals.
      ${new Set(c.data.atlas.plants.filter((r) => r.core).map((r) => r.core)).size} of the 70 core food herbs are among them.</p></header>
    <div class="row">${join(FILTERS, ([v, l]) => chip(l, s.filter === v, 'filter', v))}</div>
    <div class="split">
      <div class="list-col">
        <input class="input" type="search" placeholder="Search a Thai, English or Latin name" value="${esc(s.q)}" data-input="q" aria-label="Search plants">
        <div class="row">
          <select class="select" data-change="area" aria-label="Health area"><option value="">Any health area</option>${options(c.data.atlas.areas.map((a) => [a.id, a.label]), s.area)}</select>
          <select class="select" data-change="family" aria-label="Family"><option value="">All families</option>${options(c.data.atlasFamilies.map((f) => [f, f]), s.family)}</select>
          <select class="select" data-change="sort" aria-label="Sort">${options(SORTS, s.sort)}</select>
        </div>
        <div id="atlas-list">${listHtml(c)}</div>
      </div>
      <div class="detail-col">${detailHtml(c)}</div>
    </div>`;
}

export const parts = { 'atlas-list': listHtml, 'atlas-activities': (c) => {
  const r = c.data.atlasById.get(c.route.id) || visible(c)[0];
  return r ? activitiesHtml(c, r) : '';
} };

export const actions = {
  filter: (el, c) => { st(c).filter = el.dataset.value; st(c).limit = PAGE; c.rerender(); },
  more: (el, c) => { st(c).limit += PAGE; c.refresh('atlas-list'); },
  area: (el, c) => { st(c).actArea = el.dataset.value; c.rerender(); },
  nonMedical: (el, c) => { st(c).showNonMedical = el.checked; c.refresh('atlas-activities'); },
  shortlist: (el, c) => { c.state.shortlist = toggle(c.state.shortlist, el.dataset.value); saveShortlist(c.state.shortlist); c.rerender(); },
};

export const inputs = {
  q: (el, c) => { st(c).q = el.value; st(c).limit = PAGE; c.refresh('atlas-list'); },
  actQ: (el, c) => { st(c).actQ = el.value; const at = el.selectionStart; c.refresh('atlas-activities');
    const n = document.querySelector('[data-input="actQ"]'); if (n) { n.focus(); n.setSelectionRange(at, at); } },
};

export const changes = {
  area: (el, c) => { st(c).area = el.value; if (el.value) st(c).sort = 'area'; st(c).limit = PAGE; c.rerender(); },
  family: (el, c) => { st(c).family = el.value; st(c).limit = PAGE; c.rerender(); },
  sort: (el, c) => { st(c).sort = el.value; c.rerender(); },
};
