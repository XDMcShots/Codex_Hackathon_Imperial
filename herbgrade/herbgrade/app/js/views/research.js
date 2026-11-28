// Research: search published studies on a herb (or anything) and weigh them against a hypothesis.
import { esc, join, chip, plantName } from '../lib/dom.js';
import { getHealth, runResearch, checkAI } from '../lib/api.js';
import {
  DESIGN_ORDER, DIRECTIONS, DIRECTION_LABEL, DIRECTION_TONE, VERDICT_TONE, EXAMPLES,
  routeLabel, filterPapers, sortPapers, supportShare, toCSV, summaryText,
} from '../lib/research.js';

import { evidenceCard } from '../lib/evidence.js';
import { landscapeHtml, landscapeSummary } from '../lib/landscape.js';

export const title = 'Research';

const SOURCES = [
  ['europepmc', 'Europe PMC'], ['pubmed', 'PubMed'], ['openalex', 'OpenAlex'], ['trials', 'ClinicalTrials.gov'],
  ['orgs', 'Who is researching it'],
];
const HISTORY_KEY = 'herbgrade.research.history';
let controller = null;

function rs(c) { return c.state.research; }

function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch { return []; }
}
function saveHistory(list) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 8))); } catch { /* storage off */ }
}

function subjectLabel(c) {
  const s = rs(c);
  if (s.subjectText.trim()) return s.subjectText.trim();
  const p = c.data.plantById.get(s.subject);
  if (p) return plantName(p).replace(/\s*\(.*\)/, '');
  const lx = c.data.research_lexicon.subjects[s.subject];
  return lx ? lx.label : s.subject;
}

// ------------------------------------------------------------------ form
function subjectSelect(c) {
  const s = rs(c);
  const heroes = c.data.plants.filter((p) => p.hero);
  const rest = c.data.plants.filter((p) => !p.hero).sort((a, b) => plantName(a).localeCompare(plantName(b)));
  const lex = Object.entries(c.data.research_lexicon.subjects);
  const opt = (v, l) => `<option value="${esc(v)}" ${s.subject === v ? 'selected' : ''}>${esc(l)}</option>`;
  return `<select class="select" data-change="subject" aria-label="Herb or product" style="width:100%">
    <optgroup label="Hero herbs">${join(heroes, (p) => opt(p.id, plantName(p)))}</optgroup>
    <optgroup label="Bee products">${join(lex, ([id, x]) => opt(id, x.label))}</optgroup>
    <optgroup label="All plants in the database">${join(rest, (p) => opt(p.id, `${plantName(p)} (${p.binomial})`))}</optgroup>
  </select>`;
}

function formHtml(c) {
  const s = rs(c);
  const h = s.health;
  const noServer = h && h.ok === false;
  const label = subjectLabel(c);
  return `<section class="card pad research-form">
    <div class="form-grid">
      <label class="field-label">Herb or product
        ${subjectSelect(c)}
        <input class="input" type="text" placeholder="Or type anything, for example black seed oil" value="${esc(s.subjectText)}" data-input="subjectText" style="margin-top:6px">
      </label>
      <label class="field-label">Your hypothesis
        <textarea class="input" rows="3" data-input="hypothesis" placeholder="e.g. ${esc(label)} is good for the lungs">${esc(s.hypothesis)}</textarea>
      </label>
    </div>
    <div class="row" style="margin-top:4px">
      <span class="note">Try:</span>
      ${join(EXAMPLES, (e) => `<button class="chip small" data-action="example" data-value="${esc(e)}">${esc(label)} ${esc(e)}</button>`)}
    </div>
    <details class="advanced" ${s.showAdvanced ? 'open' : ''}>
      <summary data-action="toggleAdvanced">Search options</summary>
      <div class="row" style="margin-top:10px;gap:16px">
        ${join(SOURCES, ([k, l]) => `<label class="toggle"><input type="checkbox" data-action="source" data-value="${k}" ${s.sources[k] ? 'checked' : ''}> ${l}</label>`)}
      </div>
      <div class="row" style="margin-top:10px;gap:16px">
        <label class="toggle">Papers per source
          <select class="select" data-change="perSource">${join([20, 40, 80], (n) => `<option ${s.perSource === n ? 'selected' : ''}>${n}</option>`)}</select></label>
        <label class="toggle">From year <input class="input" type="number" min="1950" max="2100" placeholder="any" value="${esc(s.yearFrom)}" data-input="yearFrom" style="width:100px"></label>
        <label class="toggle" title="${h && h.ai ? `Uses OpenAI ${esc(h.model)}` : 'Set OPENAI_API_KEY before starting server.py'}">
          <input type="checkbox" data-action="useAI" ${s.useAI && h && h.ai ? 'checked' : ''} ${h && h.ai ? '' : 'disabled'}>
          AI reading and summary ${h && h.ai ? '' : '<span class="note">(off: no OpenAI key)</span>'}</label>
        ${h && h.ai ? `<button class="btn ghost small" data-action="checkAI">Test the OpenAI key</button>
          <span class="note" id="ai-check" aria-live="polite">${esc(s.aiCheck || '')}</span>` : ''}
      </div>
    </details>
    <div class="row" style="justify-content:space-between;margin-top:14px">
      <button class="btn" data-action="run" ${s.loading || noServer ? 'disabled' : ''}>${s.loading ? 'Searching' : 'Search the research'}</button>
      ${s.loading ? '<button class="btn ghost" data-action="cancel">Cancel</button>' : ''}
    </div>
    ${noServer ? `<div class="callout" style="margin-top:12px">The research search needs the HerbGrade server. Stop the plain web server and run
      <code>python3 server.py</code> from the project folder, then reload this page.</div>` : ''}
    ${s.error ? `<div class="callout red" style="margin-top:12px">${esc(s.error)}</div>` : ''}
  </section>`;
}

// ------------------------------------------------------------------ results
function meter(verdict) {
  const { side, share } = supportShare(verdict);
  if (share === null) return '';
  return `<div class="meter" role="img" aria-label="${share}% of weighted ${side === 'human' ? 'human' : 'lab'} evidence supports the hypothesis">
    <div class="meter-fill" style="width:${share}%"></div></div>
    <div class="row note" style="justify-content:space-between"><span>Against</span><span>${share}% of weighted ${side === 'human' ? 'human' : 'lab/animal'} evidence supports it</span><span>Supports</span></div>`;
}

function verdictHtml(r) {
  const v = r.verdict;
  const tone = VERDICT_TONE[v.key];
  const outcome = r.hypothesis.outcomes.map((o) => o.label).join(', ') || (r.hypothesis.terms.join(', ') || 'any outcome');
  return `<section class="card pad verdict ${tone}">
    <p class="sub">Verdict on “${esc(r.hypothesis.text || `research on ${r.subject.label}`)}”</p>
    <h2 class="verdict-label">${esc(v.label)}</h2>
    <div class="row" style="margin:6px 0 12px">
      <span class="badge ${v.confidence === 'moderate' ? 'green' : v.confidence === 'low' ? 'amber' : 'red'}">Confidence: ${esc(v.confidence)}</span>
      <span class="badge">${esc(v.method)}</span>
      <span class="note">Searched ${esc(r.subject.terms.join(' or '))} with ${esc(outcome)} in ${r.seconds} seconds</span>
    </div>
    ${meter(v)}
    <div class="kpis" style="margin-top:16px">
      <div class="kpi-sm"><b>${v.counts.found}</b> papers found</div>
      <div class="kpi-sm"><b>${v.counts.onTopic}</b> on topic</div>
      <div class="kpi-sm"><b>${v.counts.human}</b> in humans</div>
      <div class="kpi-sm"><b>${v.counts.trials}</b> registered trials</div>
    </div>
    ${v.caveats.length ? `<ul class="caveats">${join(v.caveats, (x) => `<li>${esc(x)}</li>`)}</ul>` : ''}
  </section>`;
}

function pharmHtml(c, r) {
  const ph = r.pharm;
  if (!ph) return '';
  const label = (id) => (c.data.areaLabel && c.data.areaLabel[id]) || id;
  const outcomes = r.hypothesis.outcomes.map((o) => o.label).join(', ');
  return `<section class="card pad">
    <div class="row" style="justify-content:space-between"><h3>Already in the Mahidol PHARM database</h3>
      <a class="note" href="${esc(ph.records[0].url)}" target="_blank" rel="noopener">Open ${esc(ph.records[0].heading)} in PHARM</a></div>
    <p style="margin:0 0 10px">${ph.healthRefs.toLocaleString()} health references in total${outcomes ? `; <strong>${ph.outcomeRefs.toLocaleString()}</strong> on ${esc(outcomes.toLowerCase())}` : ''}.
      PHARM indexes Thai and international studies the web search may miss.</p>
    ${ph.matched.length ? `<div class="table-wrap"><table style="min-width:420px"><thead><tr><th>Activity</th><th>References</th></tr></thead><tbody>
      ${join(ph.matched, (a) => `<tr><td>${esc(a.name.toLowerCase())}</td><td><a href="${esc(a.url)}" target="_blank" rel="noopener">${a.refs}</a></td></tr>`)}
      </tbody></table></div>` : `<p class="note">No PHARM activities in this area. Its research is mostly on: ${esc(Object.keys(ph.areaRefs).slice(0, 4).map(label).join(', ').toLowerCase())}.</p>`}
    ${ph.safety.length ? `<p class="note" style="margin-top:8px">Safety topics studied: ${join(ph.safety, (a) => `<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name.toLowerCase())} (${a.refs})</a>`).replace(/<\/a><a/g, '</a>, <a')}.</p>` : ''}
    <p class="note">PHARM counts studies of any design, mostly lab and animal work, so these counts don't change the verdict above.</p>
  </section>`;
}

function nextHtml(c, r) {
  const id = r.subject.id;
  const scheme = c.data.grading.schemes[id];
  const plant = c.data.plantById.get(id);
  if (!plant && !scheme) return '';
  return `<section class="next-steps" aria-label="Next steps">
    ${scheme ? `<a class="next" href="#/grade"><span class="next-k">Back to the product</span><strong>Grade a batch of ${esc(scheme.product)}</strong>
      <span class="note">Enter a lab result for ${esc(plant ? plantName(plant) : r.subject.label)}</span></a>` : ''}
    <a class="next" href="#/evidence/herb:${esc(id)}"><span class="next-k">Next</span><strong>Hand-checked Thai evidence</strong><span class="note">Records with their limits, and interactions with medicines</span></a>
    ${plant ? `<a class="next" href="#/markets/${esc(id)}"><span class="next-k">Then</span><strong>Markets for ${esc(plantName(plant))}</strong><span class="note">Fit and regulatory route in 8 markets</span></a>` : ''}
  </section>`;
}

function curatedHtml(c, r) {
  const list = (r.curated || []).map((x) => (c.data.evidenceById && c.data.evidenceById.get(x.id)) || { ...x, recordId: x.id, core: [], atlas: [] });
  if (!list.length) return '';
  return `<section class="card pad" style="display:flex;flex-direction:column;gap:12px">
    <div class="panel-head"><h3>Hand-checked Thai evidence</h3><a class="note" href="#/evidence">Open the Evidence library</a></div>
    <p class="note">${list.length} record${list.length === 1 ? '' : 's'} from the curated Thai evidence file. They are listed with their limits and do not change the automated verdict above.</p>
    <div class="ev-list">${join(list.slice(0, 4), (x) => evidenceCard(x, { compact: true, data: c.data }))}</div>
    ${list.length > 4 ? `<p class="note">${list.length - 4} more in the Evidence library.</p>` : ''}
  </section>`;
}

function aiHtml(r) {
  const a = r.ai;
  if (!a.available) return `<p class="note">Set <code>OPENAI_API_KEY</code> in <code>.env</code> and restart server.py to add an AI reading of the abstracts and a plain-English summary with citations.</p>`;
  if (a.error) return `<div class="callout">AI summary unavailable (${esc(a.error)}). The verdict uses the keyword rules only.</div>`;
  if (!a.used) return '';
  return `<section class="card pad">
    <div class="row" style="justify-content:space-between"><h3>AI summary</h3>
      ${a.verdictLabel ? `<span class="badge ${VERDICT_TONE[a.verdict]}">AI verdict: ${esc(a.verdictLabel)}</span>` : ''}</div>
    <p style="margin:0 0 12px;font-size:15px">${esc(a.answer)}</p>
    ${a.keyFindings.length ? `<ul class="findings">${join(a.keyFindings, (f) => `<li>${esc(f.text)} ${join(f.cite, (id) => `<a class="cite" href="#p-${esc(id)}" data-action="jump" data-value="${esc(id)}">${esc(id)}</a>`)}</li>`)}</ul>` : ''}
    ${a.gaps.length ? `<div class="field"><div class="k">Gaps in the evidence</div><ul class="caveats">${join(a.gaps, (g) => `<li>${esc(g)}</li>`)}</ul></div>` : ''}
    ${a.bestNextStudy ? `<div class="field"><div class="k">Study that would settle it</div><p>${esc(a.bestNextStudy)}</p></div>` : ''}
    <p class="note">Written by OpenAI ${esc(a.model)} from the abstracts below. Check the cited papers before relying on it.</p>
  </section>`;
}

function breakdownHtml(r) {
  const rows = DESIGN_ORDER.filter((d) => r.verdict.byDesign[d]);
  if (!rows.length) return '';
  const max = Math.max(...rows.map((d) => r.verdict.byDesign[d].total));
  return `<section class="card pad">
    <h3>Evidence by study type</h3>
    <p class="note" style="margin:-4px 0 12px">Strongest designs first. Human studies count far more than lab or animal work in the verdict.</p>
    <div class="breakdown">${join(rows, (d) => {
      const b = r.verdict.byDesign[d];
      return `<div class="bd-row">
        <div class="bd-label">${esc(b.label)}</div>
        <div class="bd-bar" style="width:${(100 * b.total) / max}%">${join(DIRECTIONS.filter((x) => b[x]), (x) =>
          `<span class="seg ${x}" style="flex:${b[x]}" title="${DIRECTION_LABEL[x]}: ${b[x]}">${b[x]}</span>`)}</div>
      </div>`;
    })}</div>
    <div class="row legend">${join(DIRECTIONS, (x) => `<span><i class="sw ${x}"></i>${DIRECTION_LABEL[x]}</span>`)}</div>
    ${Object.keys(r.verdict.routes).length ? `<div class="row" style="margin-top:10px"><span class="note">How it was given${r.verdict.counts.human ? ' (human studies)' : ''}:</span>
      ${join(Object.entries(r.verdict.routes).sort((a, b) => b[1] - a[1]), ([k, n]) => `<span class="badge">${esc(routeLabel(k))}: ${n}</span>`)}</div>` : ''}
  </section>`;
}

function sourcesHtml(r) {
  return `<div class="row">${join(Object.values(r.sourceStatus), (s) =>
    `<span class="badge ${s.ok ? '' : 'red'}" title="${esc(s.error || '')}">${esc(s.name)}: ${s.ok ? `${s.count} results` : 'failed'}</span>`)}
    ${r.subject.usedMarkerFallback ? '<span class="badge amber">Searched marker compound instead</span>' : ''}</div>`;
}

function paperHtml(p) {
  const meta = [p.authors, p.journal, p.year].filter(Boolean).join(', ');
  return `<article class="paper ${p.onTopic ? '' : 'off'}" id="p-${esc(p.id)}">
    <div class="row" style="gap:6px">
      <span class="badge ${p.human ? 'green' : ''}">${esc(p.designLabel)}</span>
      <span class="badge ${DIRECTION_TONE[p.direction]}">${DIRECTION_LABEL[p.direction]}${p.hedged ? ' (tentative)' : ''}</span>
      <span class="badge">${esc(routeLabel(p.route))}</span>
      ${p.method === 'ai' ? '<span class="badge amber">AI-read</span>' : ''}
      ${p.onTopic ? '' : '<span class="badge">Background</span>'}
    </div>
    ${(p.orgs || []).length ? `<div class="row" style="gap:4px">${join(p.orgs, (o) => `<span class="tag">${esc(o)}</span>`)}</div>` : ''}
    <h4><a href="${esc(p.url || '#')}" target="_blank" rel="noopener">${esc(p.title)}</a></h4>
    <div class="note">${esc(meta)}.${p.citedBy ? ` Cited ${p.citedBy} times.` : ''} Found in ${esc(p.sources.join(', '))}.${p.openAccess ? ' Open access.' : ''}</div>
    ${p.aiNote ? `<p class="ai-note">${esc(p.aiNote)}</p>` : ''}
    ${p.keySentence ? `<blockquote>${esc(p.keySentence)}</blockquote>` : p.noAbstract ? '<p class="note">No abstract available; classified from the title only.</p>' : ''}
    <details><summary class="note">Why it was classified this way</summary>
      <p class="note">Design: ${esc(p.designReason)}. Supporting cues: ${esc(p.cues.positive.join(', ') || 'none')}. Against: ${esc(p.cues.negative.join(', ') || 'none')}. Harm: ${esc(p.cues.harm.join(', ') || 'none')}.</p>
      ${p.abstract ? `<p class="abstract">${esc(p.abstract)}</p>` : ''}
    </details>
  </article>`;
}

function papersHtml(c) {
  const s = rs(c);
  const r = s.result;
  const list = sortPapers(filterPapers(r.papers, s.filter), s.sort).filter((p) => !s.filter.org || (p.orgs || []).includes(s.filter.org));
  return `<div class="count">${list.length} of ${r.papers.length} papers${s.filter.org ? `, with authors at ${esc(s.filter.org)} <button class="linkish" data-action="orgFilter" data-value="">Show all</button>` : ''}</div>
    ${join(list.slice(0, s.showAll ? list.length : 25), paperHtml) || '<p class="note">No papers match these filters.</p>'}
    ${!s.showAll && list.length > 25 ? `<button class="btn ghost" data-action="showAll">Show all ${list.length}</button>` : ''}`;
}

function trialsHtml(r) {
  if (!r.trials.length) return '';
  return `<section class="card pad table-wrap"><h3>Registered human trials (${r.trials.length})</h3>
    <table style="min-width:600px"><thead><tr><th>Trial</th><th>Status</th><th>Type / phase</th><th>Size</th><th>Results</th></tr></thead>
    <tbody>${join(r.trials, (t) => `<tr>
      <td><a href="${esc(t.url)}" target="_blank" rel="noopener">${esc(t.title)}</a><div class="note">${esc(t.nct)}${t.conditions.length ? `, ${esc(t.conditions.join(', '))}` : ''}</div></td>
      <td>${esc(t.status.replace(/_/g, ' ').toLowerCase())}</td><td>${esc([t.studyType, ...t.phases].filter(Boolean).join(', ').toLowerCase())}</td>
      <td>${t.enrollment ?? ''}</td><td>${t.hasResults ? '<span class="badge green">Posted</span>' : '<span class="note">None</span>'}</td></tr>`)}</tbody></table></section>`;
}

function resultsHtml(c) {
  const s = rs(c);
  const r = s.result;
  if (s.loading) {
    return `<section class="card pad loading-card"><div class="spinner" aria-hidden="true"></div>
      <div><strong>Searching ${esc(SOURCES.filter(([k]) => s.sources[k]).map(([, l]) => l).join(', '))}</strong>
      <div class="note">Reading abstracts and classifying each study${s.useAI && s.health && s.health.ai ? ', then asking the AI to review the top papers' : ''}. First searches take 10–40 seconds; repeats are cached.</div></div></section>`;
  }
  if (!r) return '';
  const f = s.filter;
  return `
    ${r.fixture ? '<div class="callout red"><strong>Test data.</strong> This result was built from invented offline fixtures (server started with --fixtures). Papers, counts and trials are not real.</div>' : ''}
    ${verdictHtml(r)}
    ${landscapeHtml(r.landscape, r.subject.label)}
    ${nextHtml(c, r)}
    ${curatedHtml(c, r)}
    ${pharmHtml(c, r)}
    ${aiHtml(r)}
    <div class="row" style="justify-content:space-between">${sourcesHtml(r)}
      <div class="row"><button class="btn ghost small" data-action="copy">Copy summary</button>
        <button class="btn ghost small" data-action="csv">Download CSV</button>
        <button class="btn ghost small" data-action="json">Download JSON</button></div></div>
    ${breakdownHtml(r)}
    ${trialsHtml(r)}
    <section class="card pad">
      <h3>Papers</h3>
      <div class="row" style="margin-bottom:10px">
        <select class="select" data-change="fDesign" aria-label="Study type"><option value="">All study types</option>
          ${join(DESIGN_ORDER, (d) => `<option value="${d}" ${f.design === d ? 'selected' : ''}>${esc(d)}</option>`)}</select>
        ${join([['', 'Any direction'], ...DIRECTIONS.map((d) => [d, DIRECTION_LABEL[d]])], ([v, l]) => chip(l, f.direction === v, 'fDirection', v))}
        <label class="toggle"><input type="checkbox" data-action="fOnTopic" ${f.onTopic ? 'checked' : ''}> On topic only</label>
        <label class="toggle"><input type="checkbox" data-action="fHuman" ${f.human ? 'checked' : ''}> Human studies only</label>
        <select class="select" data-change="sort" aria-label="Sort"><option value="strength" ${s.sort === 'strength' ? 'selected' : ''}>Strongest evidence first</option>
          <option value="newest" ${s.sort === 'newest' ? 'selected' : ''}>Newest first</option><option value="cited" ${s.sort === 'cited' ? 'selected' : ''}>Most cited</option></select>
      </div>
      <div id="paper-list" class="papers">${papersHtml(c)}</div>
    </section>
    <p class="note">Automated reading of titles and abstracts, not of full papers. A verdict here is a starting point for review, not medical advice or a substantiated health claim.</p>`;
}

function historyHtml(c) {
  const h = rs(c).history;
  if (!h.length) return '';
  return `<div class="row"><span class="note">Recent:</span>${join(h, (x, i) =>
    `<button class="chip small" data-action="history" data-value="${i}">${esc(x.subjectLabel)}: ${esc(x.hypothesis || 'all research')}</button>`)}</div>`;
}

export function render(c) {
  const s = rs(c);
  if (c.route.id && c.route.id !== s.routeSubject) {
    // arrived from "Research this herb/plant" or the Opportunity Finder: preselect it (id~area)
    s.routeSubject = c.route.id;
    const before = subjectLabel(c);
    const [sid, area] = c.route.id.split('~');
    const atlasRec = c.data.atlasById && c.data.atlasById.get(sid);
    if (c.data.plantById.has(sid) || c.data.research_lexicon.subjects[sid]) {
      s.subject = sid;
      s.subjectText = '';
    } else if (atlasRec) {
      if (atlasRec.core) { s.subject = atlasRec.core; s.subjectText = ''; }
      else { s.subjectText = atlasRec.binomial; }
    }
    if (area && c.data.areaLabel && c.data.areaLabel[area]) {
      s.hypothesis = `${subjectLabel(c)} helps ${c.data.areaLabel[area].toLowerCase()}`;
    } else if (s.hypothesis.startsWith(before)) {
      // keep the claim, swap in the new subject
      s.hypothesis = `${subjectLabel(c)}${s.hypothesis.slice(before.length)}`;
    }
    s.result = null;
  }
  if (!s.history.length) s.history = loadHistory();
  if (!s.health) {
    getHealth().then((h) => { s.health = h; if (!h.ai) s.useAI = false; c.rerender(); });
  }
  return `
    <header class="page-head"><h1>Research a hypothesis<span class="th" lang="th">ตรวจสอบสมมติฐานกับงานวิจัยทั่วโลก</span></h1>
      <p>Searches published studies and trial registries for a herb or product, classifies each study (design, direction, how it was taken),
      and weighs them into a verdict on your hypothesis.</p></header>
    ${formHtml(c)}
    ${historyHtml(c)}
    <div id="research-results" style="display:flex;flex-direction:column;gap:16px">${resultsHtml(c)}</div>`;
}

export const parts = {
  'paper-list': papersHtml,
  'research-results': resultsHtml,
};

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fileStem(r) {
  return `herbgrade-${r.subject.id}-${(r.hypothesis.text || 'research').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`;
}

async function run(c) {
  const s = rs(c);
  const sources = Object.keys(s.sources).filter((k) => s.sources[k]);
  if (!sources.length) { s.error = 'Pick at least one source.'; c.rerender(); return; }
  const subject = s.subjectText.trim() || s.subject;
  const params = { subject, hypothesis: s.hypothesis.trim(), sources, perSource: s.perSource,
    yearFrom: s.yearFrom || null, useAI: s.useAI };
  controller = new AbortController();
  Object.assign(s, { loading: true, error: null, showAll: false });
  c.rerender();
  try {
    s.filter.org = '';
    s.result = await runResearch(params, controller.signal);
    s.filter = { design: '', direction: '', onTopic: true, human: false };
    const entry = { ...params, subjectLabel: s.result.subject.label, subjectId: s.subject, subjectText: s.subjectText };
    s.history = [entry, ...s.history.filter((x) => !(x.subject === entry.subject && x.hypothesis === entry.hypothesis))].slice(0, 8);
    saveHistory(s.history);
  } catch (e) {
    if (e.name !== 'AbortError') s.error = e.message;
  } finally {
    s.loading = false;
    controller = null;
    c.rerender();
  }
}

export const actions = {
  run: (el, c) => run(c),
  orgFilter: (el, c) => {
    rs(c).filter.org = el.dataset.value || '';
    c.refresh('paper-list');
    if (el.dataset.value) document.getElementById('paper-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  checkAI: async (el, c) => {
    const out = document.getElementById('ai-check');
    if (out) out.textContent = 'Checking the key';
    const r = await checkAI();
    rs(c).aiCheck = r.ok ? `Working: ${r.model} answered.` : `Not working: ${r.error || 'no answer'}. Check OPENAI_API_KEY and OPENAI_MODEL in .env.`;
    const el2 = document.getElementById('ai-check');
    if (el2) el2.textContent = rs(c).aiCheck;
  },
  cancel: () => { if (controller) controller.abort(); },
  example: (el, c) => { rs(c).hypothesis = `${subjectLabel(c)} ${el.dataset.value}`; c.rerender(); },
  toggleAdvanced: (el, c, e) => { e.preventDefault(); rs(c).showAdvanced = !rs(c).showAdvanced; c.rerender(); },
  source: (el, c) => { rs(c).sources[el.dataset.value] = el.checked; },
  useAI: (el, c) => { rs(c).useAI = el.checked; },
  fDirection: (el, c) => { rs(c).filter.direction = el.dataset.value; c.rerender(); },
  fOnTopic: (el, c) => { rs(c).filter.onTopic = el.checked; c.refresh('paper-list'); },
  fHuman: (el, c) => { rs(c).filter.human = el.checked; c.refresh('paper-list'); },
  showAll: (el, c) => { rs(c).showAll = true; c.refresh('paper-list'); },
  jump: (el, c, e) => {
    e.preventDefault();
    const s = rs(c);
    Object.assign(s.filter, { design: '', direction: '', onTopic: false, human: false });
    s.showAll = true;
    c.rerender();
    const target = document.getElementById(`p-${el.dataset.value}`);
    if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); target.classList.add('flash'); }
  },
  history: (el, c) => {
    const s = rs(c);
    const h = s.history[Number(el.dataset.value)];
    Object.assign(s, { subject: h.subjectId || h.subject, subjectText: h.subjectText || '', hypothesis: h.hypothesis,
      perSource: h.perSource, yearFrom: h.yearFrom || '' });
    run(c);
  },
  copy: async (el, c) => {
    const r = rs(c).result;
    const extra = r.landscape ? `\n\nWho is researching: ${landscapeSummary(r.landscape, r.subject.label)}` : '';
    try { await navigator.clipboard.writeText(summaryText(r) + extra); el.textContent = 'Copied'; } catch { el.textContent = 'Copy failed'; }
  },
  csv: (el, c) => { const r = rs(c).result; download(`${fileStem(r)}.csv`, toCSV(r), 'text/csv'); },
  json: (el, c) => { const r = rs(c).result; download(`${fileStem(r)}.json`, JSON.stringify(r, null, 1), 'application/json'); },
};

export const inputs = {
  subjectText: (el, c) => { rs(c).subjectText = el.value; },
  hypothesis: (el, c) => { rs(c).hypothesis = el.value; },
  yearFrom: (el, c) => { rs(c).yearFrom = el.value; },
};

export const changes = {
  subject: (el, c) => { rs(c).subject = el.value; rs(c).subjectText = ''; c.rerender(); },
  perSource: (el, c) => { rs(c).perSource = Number(el.value); },
  fDesign: (el, c) => { rs(c).filter.design = el.value; c.refresh('paper-list'); },
  sort: (el, c) => { rs(c).sort = el.value; c.refresh('paper-list'); },
};
