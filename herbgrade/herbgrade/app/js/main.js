// App shell: loads data, routes by URL hash, renders views and dispatches events.
//
// Each view module exports:
//   title                     nav label
//   render(ctx)               returns the page HTML
//   parts?  { id: fn(ctx) }   partial re-renders for regions that change while typing
//   actions? { name: fn(el, ctx) }  click handlers  (elements with data-action="name")
//   inputs?  { name: fn(el, ctx) }  input handlers  (elements with data-input="name")
//   changes? { name: fn(el, ctx) }  change handlers (elements with data-change="name")

import { loadData } from './data.js';
import { DEFAULT_WEIGHTS } from './lib/scoring.js';
import * as herbs from './views/herbs.js';
import * as dishes from './views/dishes.js';
import * as potency from './views/potency.js';
import * as grade from './views/grade.js';
import * as markets from './views/markets.js';
import * as quality from './views/quality.js';
import * as research from './views/research.js';
import * as atlas from './views/atlas.js';
import * as opportunity from './views/opportunity.js';
import * as evidence from './views/evidence.js';
import { DEFAULT_OPP_WEIGHTS } from './lib/opportunity.js';

import * as home from './views/home.js';
import * as liver from './views/liver.js';

const VIEWS = { home, liver, herbs, dishes, atlas, opportunity, evidence, research, potency, grade, markets, data: quality };

// The rail follows the story of a product: grade it, prove what it can claim, find the next herbs, then sell.
// It is a real sequence, so its stages are numbered.
const NAV = [
  { step: 1, label: 'Grade', thai: 'ให้เกรด', items: [['grade', 'Grade a batch', 'ให้เกรดผลิตภัณฑ์']] },
  { step: 2, label: 'Prove', thai: 'พิสูจน์', items: [['research', 'Research', 'งานวิจัย'], ['evidence', 'Evidence', 'หลักฐาน']] },
  { step: 3, label: 'Discover', thai: 'ค้นหา', items: [['opportunity', 'Opportunities', 'โอกาส'], ['potency', 'Pilot shortlist', 'รายชื่อนำร่อง'], ['atlas', 'Plant atlas', 'แผนที่พืช'], ['herbs', 'Core herbs', 'สมุนไพรหลัก'], ['dishes', 'Dishes', 'อาหาร']] },
  { step: 4, label: 'Sell', thai: 'ขาย', items: [['markets', 'Markets', 'ตลาด']] },
];

const state = {
  herbs: { q: '', filter: 'all', family: '', sort: 'evidence', inferred: true },
  dishes: { q: '', course: '', region: '', linked: 'all' },
  potency: { weights: { ...DEFAULT_WEIGHTS }, inferred: true, filter: 'all' },
  grade: { herb: 'boesenbergia-rotunda', value: 62, lot: 'KR-2026-014' },
  markets: { herb: 'boesenbergia-rotunda', form: 'honey' },
  atlas: { q: '', filter: 'all', family: '', area: '', sort: 'refs', limit: 80, shards: {}, loading: {}, actQ: '', actArea: '', showNonMedical: false },
  opportunity: { area: 'respiratory', weights: { ...DEFAULT_OPP_WEIGHTS }, minRefs: 5, foodOnly: false, coreOnly: false, hideSevere: false, penalise: true, q: '', limit: 30 },
  evidence: { q: '', group: '', herb: '', drug: '' },
  shortlist: [],
  shortlistLoaded: false,
  research: {
    subject: 'manuka-honey', subjectText: '', hypothesis: 'Manuka honey is good for the lungs',
    sources: { europepmc: true, pubmed: true, openalex: true, trials: true, orgs: true }, perSource: 40, yearFrom: '',
    useAI: true, showAdvanced: false, loading: false, error: null, result: null, health: null, history: [],
    filter: { design: '', direction: '', onTopic: true, human: false, org: '' }, sort: 'strength', showAll: false, routeSubject: null,
  },
};

let data = null;
const viewEl = document.getElementById('view');
const navEl = document.getElementById('nav-links');

function route() {
  const [name = 'home', id = null] = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  return { name: VIEWS[name] ? name : 'home', id };
}

function ctx() {
  return { data, state, route: route(), rerender: render, refresh: renderPart, go };
}

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function navLink([id, label, th], current) {
  const on = id === current;
  return `<a class="nav-link ${on ? 'on' : ''}" href="#/${id}" ${on ? 'aria-current="page"' : ''}><span class="en">${label}</span><span class="th" lang="th">${th}</span></a>`;
}

function renderNav(current) {
  navEl.innerHTML = `<div class="nav-group"><div class="nav-stage">Workspace</div>${navLink(['home', 'Overview', 'ภาพรวม'], current)}${navLink(['liver', 'Liver research', 'งานวิจัยตับ'], current)}</div>` + NAV.map((g) => `<div class="nav-group">
      <div class="nav-stage"><span class="nav-step">${g.step}</span>${g.label}<span class="th" lang="th">${g.thai}</span></div>
      ${g.items.map((it) => navLink(it, current)).join('')}
    </div>`).join('') + `<div class="nav-group nav-end">${navLink(['data', 'Data quality', 'คุณภาพข้อมูล'], current)}</div>`;
  // on phones the rail is a horizontal strip: keep the current screen in view
  const on = navEl.querySelector('.nav-link.on');
  if (on && window.matchMedia('(max-width: 860px)').matches) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function render() {
  const r = route();
  renderNav(r.name);
  viewEl.innerHTML = VIEWS[r.name].render(ctx());
  document.title = `${VIEWS[r.name].title} | Health & Discovery`;
}

/** Re-render one region (by element id) without touching inputs elsewhere on the page. */
function renderPart(id) {
  const view = VIEWS[route().name];
  const el = document.getElementById(id);
  if (el && view.parts && view.parts[id]) el.innerHTML = view.parts[id](ctx());
}

function dispatch(kind, attr) {
  return (e) => {
    const el = e.target.closest(`[${attr}]`);
    if (!el || !viewEl.contains(el)) return;
    const handler = VIEWS[route().name][kind]?.[el.getAttribute(attr)];
    if (handler) handler(el, ctx(), e);
  };
}

document.addEventListener('click', dispatch('actions', 'data-action'));
document.addEventListener('input', dispatch('inputs', 'data-input'));
document.addEventListener('change', dispatch('changes', 'data-change'));

window.addEventListener('hashchange', () => { render(); viewEl.focus({ preventScroll: true }); window.scrollTo(0, 0); });

loadData()
  .then((d) => { data = d; render(); })
  .catch((err) => {
    viewEl.innerHTML = `<div class="callout"><strong>Could not start.</strong> ${err.message}<br>
      Serve the <code>app</code> folder over HTTP, for example <code>python3 -m http.server -d app 8000</code>, then open http://localhost:8000.</div>`;
    console.error(err);
  });
