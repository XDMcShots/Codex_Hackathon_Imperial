// Opportunity Finder: rank Thai plants as "next manuka" candidates for one health area.
import { esc, join, chip } from '../lib/dom.js';
import { rankOpportunities, explain, atlasName, shortlistCSV, safetyShare, DEFAULT_OPP_WEIGHTS } from '../lib/opportunity.js';
import { loadShortlist, saveShortlist, toggle } from '../lib/shortlist.js';

export const title = 'Opportunity Finder';

const WEIGHTS = [
  ['depth', 'Research depth', 'How much research exists in this area (log scale)'],
  ['focus', 'Focus', 'How much of the plant\'s research is about this area'],
  ['breadth', 'Breadth', 'How many different activities in this area were studied'],
  ['food', 'Food familiarity', 'Eaten in Thai dishes, or listed with food or drink uses'],
];

function st(c) { return c.state.opportunity; }

function rows(c) {
  const s = st(c);
  return rankOpportunities(c.data.atlas.plants, s.area, s.weights,
    { minRefs: s.minRefs, foodOnly: s.foodOnly, coreOnly: s.coreOnly, hideSevere: s.hideSevere, penalise: s.penalise, q: s.q },
    c.data.plantById);
}

function tableHtml(c) {
  const s = st(c);
  const label = c.data.areaLabel[s.area];
  const list = rows(c);
  const shown = list.slice(0, s.limit);
  return `<div class="count">${list.length} plants with at least ${s.minRefs} ${esc(label.toLowerCase())} references</div>
    <table style="min-width:760px">
      <thead><tr><th>#</th><th>Plant</th><th style="width:22%">Opportunity score</th><th>Area refs</th><th>Focus</th><th>Food</th><th></th></tr></thead>
      <tbody>${join(shown, (r) => {
        const listed = c.state.shortlist.includes(r.rec.id);
        return `<tr>
          <td class="note">${r.rank}</td>
          <td><a href="#/atlas/${esc(r.rec.id)}"><strong>${esc(atlasName(r.rec, r.core))}</strong></a>
            ${r.core ? '<span class="badge green">core</span>' : ''}
            ${safetyShare(r.rec) >= 0.05 ? `<span class="badge red" title="${esc(r.rec.safetySevere.map((x) => x.name).join(', '))}">${Math.round(safetyShare(r.rec) * 100)}% harm research</span>` : ''}
            <div class="note">${esc(r.rec.thaiNames[0] || '')} · <i>${esc(r.rec.binomial)}</i></div>
            <div class="note why">${esc(explain(r, label))}</div></td>
          <td><div class="bar-cell"><div class="bar-track"><div class="bar ${r.rank <= 10 ? '' : 'quiet'}" style="width:${r.score}%"></div></div><strong>${r.score}</strong></div>
            ${r.penalty >= 0.01 ? `<div class="note">−${Math.round(r.penalty * 100)}% for harm research</div>` : ''}</td>
          <td>${r.comp.refs}</td>
          <td>${Math.round(r.comp.share * 100)}%</td>
          <td>${r.comp.food === 1 ? 'In dishes' : r.comp.food >= 0.8 ? 'Food herb' : r.comp.food ? 'Listed' : '<span class="note">—</span>'}</td>
          <td style="white-space:nowrap">
            <button class="btn ghost small" data-action="shortlist" data-value="${esc(r.rec.id)}" aria-pressed="${listed}" title="Shortlist">${listed ? '★' : '☆'}</button>
            <a class="btn small" href="#/research/${esc(r.rec.id)}~${esc(s.area)}" title="Search the literature for this plant and area">Research</a></td>
        </tr>`;
      }) || '<tr><td colspan="7" class="note">No plants match. Lower the minimum references or clear filters.</td></tr>'}</tbody>
    </table>
    ${list.length > shown.length ? `<button class="btn ghost small" style="margin:12px 16px" data-action="more">Show 30 more</button>` : ''}`;
}

function shortlistHtml(c) {
  const ids = c.state.shortlist;
  if (!ids.length) return '<p class="note">Star plants to build a shortlist. It is saved in this browser.</p>';
  const recs = ids.map((id) => c.data.atlasById.get(id)).filter(Boolean);
  return `<div class="links">${join(recs, (r) => `<span class="link-chip"><a href="#/atlas/${esc(r.id)}">${esc(atlasName(r, c.data.plantById.get(r.core)))}</a>
      <button class="x" data-action="shortlist" data-value="${esc(r.id)}" aria-label="Remove ${esc(r.binomial)}">×</button></span>`)}</div>
    <div class="row" style="margin-top:10px"><button class="btn ghost small" data-action="exportShortlist">Download shortlist (CSV)</button>
      <button class="btn ghost small" data-action="clearShortlist">Clear</button></div>`;
}

export function render(c) {
  const s = st(c);
  if (!c.state.shortlistLoaded) { c.state.shortlist = loadShortlist(); c.state.shortlistLoaded = true; }
  const totals = Object.fromEntries((c.data.pharm_quality.areaTotals || []).map((a) => [a.id, a.refs]));
  return `
    <header class="page-head"><h1>Opportunity Finder</h1>
      <p>Which Thai plants could be the next manuka? Pick a health area. Plants are ranked by how much research PHARM lists for it, how focused that research is,
      and whether Thai people already eat the plant. Then research the best candidates against the wider literature.</p></header>
    <div class="row">${join(c.data.atlas.areas, (a) => chip(`${a.label}${totals[a.id] ? ` · ${totals[a.id].toLocaleString()}` : ''}`, s.area === a.id, 'area', a.id))}</div>
    <div class="card weights">${join(WEIGHTS, ([k, label, hint]) => `
      <label title="${esc(hint)}"><span>${label} · <strong id="ow-${k}">${s.weights[k]}</strong></span>
        <input type="range" min="0" max="60" step="5" value="${s.weights[k]}" data-input="weight" data-key="${k}"></label>`)}
    </div>
    <div class="row" style="gap:16px">
      <input class="input" style="max-width:260px" type="search" placeholder="Filter by name…" value="${esc(s.q)}" data-input="q" aria-label="Filter plants">
      <label class="toggle">Min. references <select class="select" data-change="minRefs">${join([1, 5, 10, 25, 50], (n) => `<option ${s.minRefs === n ? 'selected' : ''}>${n}</option>`)}</select></label>
      <label class="toggle"><input type="checkbox" data-action="opt" data-value="foodOnly" ${s.foodOnly ? 'checked' : ''}> Food plants only</label>
      <label class="toggle"><input type="checkbox" data-action="opt" data-value="coreOnly" ${s.coreOnly ? 'checked' : ''}> Core herbs only</label>
      <label class="toggle"><input type="checkbox" data-action="opt" data-value="hideSevere" ${s.hideSevere ? 'checked' : ''}> Hide plants with heavy harm research</label>
      <label class="toggle"><input type="checkbox" data-action="opt" data-value="penalise" ${s.penalise ? 'checked' : ''}> Penalise harm research</label>
      <button class="btn ghost small" data-action="reset">Reset weights</button>
    </div>
    <div class="card table-wrap" id="opp-table">${tableHtml(c)}</div>
    <section class="card pad"><h3>Shortlist</h3><div id="opp-shortlist">${shortlistHtml(c)}</div></section>
    <p class="note">The score measures how much research exists, not whether the plant works: PHARM counts studies of any quality, mostly lab and animal work.
      Use Research on each candidate to see what human studies show. The harm-research share counts studies on toxicity and side effects; a study on a harm topic may have found none.</p>`;
}

export const parts = { 'opp-table': tableHtml, 'opp-shortlist': shortlistHtml };

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const actions = {
  area: (el, c) => { st(c).area = el.dataset.value; st(c).limit = 30; c.rerender(); },
  opt: (el, c) => { st(c)[el.dataset.value] = el.checked; st(c).limit = 30; c.refresh('opp-table'); },
  more: (el, c) => { st(c).limit += 30; c.refresh('opp-table'); },
  reset: (el, c) => { st(c).weights = { ...DEFAULT_OPP_WEIGHTS }; c.rerender(); },
  shortlist: (el, c) => {
    c.state.shortlist = toggle(c.state.shortlist, el.dataset.value);
    saveShortlist(c.state.shortlist);
    c.refresh('opp-table');
    c.refresh('opp-shortlist');
  },
  clearShortlist: (el, c) => { c.state.shortlist = []; saveShortlist([]); c.refresh('opp-table'); c.refresh('opp-shortlist'); },
  exportShortlist: (el, c) => {
    const recs = c.state.shortlist.map((id) => c.data.atlasById.get(id)).filter(Boolean);
    const area = st(c).area;
    download('herbgrade-shortlist.csv', shortlistCSV(recs, c.data.plantById, (r) => `${area}:${r.areaRefs[area] || 0}`));
  },
};

export const inputs = {
  weight: (el, c) => {
    const k = el.dataset.key;
    st(c).weights[k] = Number(el.value);
    document.getElementById(`ow-${k}`).textContent = el.value;
    c.refresh('opp-table');
  },
  q: (el, c) => { st(c).q = el.value; c.refresh('opp-table'); },
};

export const changes = {
  minRefs: (el, c) => { st(c).minRefs = Number(el.value); st(c).limit = 30; c.refresh('opp-table'); },
};
