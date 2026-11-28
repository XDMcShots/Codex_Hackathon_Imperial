// Evidence library: the curated Thai traditional medicine evidence file, with an interaction checker.
import { esc, join, chip } from '../lib/dom.js';
import { GROUPS, groupOf, evidenceCard, interactionAgents, checkInteractions, searchRecords, recordsFor, tierRank } from '../lib/evidence.js';

export const title = 'Evidence';
export const thai = 'หลักฐาน';

function st(c) { return c.state.evidence; }

/** Route ids: a record id (HERB-001) opens it; herb:<core or atlas id> filters to that plant. */
function routeFilter(c) {
  const id = c.route.id || '';
  if (id.startsWith('herb:')) return { herb: id.slice(5) };
  if (id && c.data.evidenceById.has(id)) return { record: id };
  return {};
}

function plantLabel(c, key) {
  const p = c.data.plantById.get(key);
  if (p) return p.english || p.local;
  const a = c.data.atlasById.get(key);
  return a ? a.binomial : key;
}

function checkerHtml(c) {
  const s = st(c);
  const { a, b } = interactionAgents(c.data);
  const hits = checkInteractions(c.data, s.herb, s.drug);
  const asked = s.herb || s.drug;
  return `<div class="checker-form">
      <label class="field-label">Herb or food
        <input class="input" list="ev-agents-a" value="${esc(s.herb)}" data-input="herb" placeholder="For example turmeric, grapefruit, andrographis"></label>
      <span class="checker-with" aria-hidden="true">with</span>
      <label class="field-label">Medicine
        <input class="input" list="ev-agents-b" value="${esc(s.drug)}" data-input="drug" placeholder="For example warfarin, tacrolimus"></label>
      <datalist id="ev-agents-a">${join(a, (x) => `<option value="${esc(x)}">`)}</datalist>
      <datalist id="ev-agents-b">${join(b, (x) => `<option value="${esc(x)}">`)}</datalist>
    </div>
    <div id="ev-checker-out">${checkerOut(c, hits, asked)}</div>`;
}

function checkerOut(c, hits, asked) {
  if (!asked) {
    return `<p class="note">${interactions(c)} recorded interactions between herbs or foods and medicines. Type either side to see them.</p>`;
  }
  if (!hits.length) {
    return `<div class="callout">No recorded interaction for that pair in this file. That is not proof of safety: the file covers ${interactions(c)} interactions, not all of them.
      Check the medicine's label and ask a pharmacist.</div>`;
  }
  return `<p class="note">${hits.length} recorded interaction${hits.length === 1 ? '' : 's'}. Labels and drug-specific guidance take precedence over this list.</p>
    <div class="ev-list">${join(hits, (r) => evidenceCard(r, { data: c.data }))}</div>`;
}

const interactions = (c) => c.data.evidence.records.filter((r) => r.recordType === 'interaction_evidence').length;

function libraryHtml(c) {
  const s = st(c);
  const rf = routeFilter(c);
  let base = c.data.evidence.records;
  let scope = '';
  if (rf.herb) {
    base = recordsFor(c.data, c.data.plantById.has(rf.herb) ? { core: rf.herb } : { atlas: rf.herb }).map((x) => x.rec);
    scope = `<div class="scope">Showing records for <strong>${esc(plantLabel(c, rf.herb))}</strong> <a href="#/evidence">Show all</a></div>`;
  }
  const counts = Object.fromEntries(GROUPS.map(([g]) => [g, 0]));
  base.forEach((r) => { counts[groupOf(r)] += 1; });
  const list = searchRecords(base, s.q).filter((r) => !s.group || groupOf(r) === s.group)
    .sort((x, y) => tierRank(x) - tierRank(y) || x.recordId.localeCompare(y.recordId));
  return `${scope}
    <div class="row">${chip(`All ${base.length}`, !s.group, 'group', '')}${join(GROUPS.filter(([g]) => counts[g]), ([g, label]) => chip(`${label} ${counts[g]}`, s.group === g, 'group', g))}</div>
    <div class="count">${list.length} record${list.length === 1 ? '' : 's'}, strongest evidence first</div>
    <div class="ev-grid">${join(list, (r) => evidenceCard(r, { data: c.data }))}</div>
    ${list.length ? '' : '<p class="note">Nothing matches. Clear the search or pick another group.</p>'}`;
}

export function render(c) {
  const ev = c.data.evidence;
  const s = st(c);
  const rf = routeFilter(c);
  const focus = rf.record ? c.data.evidenceById.get(rf.record) : null;
  const q = ev.quality;
  return `
    <header class="page-head">
      <h1>Evidence library<span class="th">คลังหลักฐานสมุนไพรไทย</span></h1>
      <p>${q.records} hand-checked records on Thai herbs and formulas: trials, marker chemistry, lab work and interactions with medicines.
        Each finding is shown with its limits, because the strength of a claim matters as much as the claim.</p>
    </header>
    ${focus ? `<section class="focus-record">${evidenceCard(focus, { data: c.data })}<a class="btn ghost small" href="#/evidence">Back to the library</a></section>` : ''}
    <section class="panel checker">
      <div class="panel-head"><h2>Interaction checker</h2><span class="note">${interactions(c)} interactions, ${q.drugsOrAgents} medicines and agents</span></div>
      ${checkerHtml(c)}
    </section>
    <section class="library">
      <div class="panel-head"><h2>Library</h2>
        <input class="input" style="max-width:320px" type="search" placeholder="Search the library" value="${esc(s.q)}" data-input="q" aria-label="Search the evidence library"></div>
      <div id="ev-library">${libraryHtml(c)}</div>
    </section>
    <p class="note fine">${esc(ev.caution)}. ${esc(ev.note)}.</p>`;
}

export const parts = {
  'ev-library': libraryHtml,
  'ev-checker-out': (c) => checkerOut(c, checkInteractions(c.data, st(c).herb, st(c).drug), st(c).herb || st(c).drug),
};

export const actions = {
  group: (el, c) => { st(c).group = el.dataset.value; c.refresh('ev-library'); },
};

export const inputs = {
  q: (el, c) => { st(c).q = el.value; c.refresh('ev-library'); },
  herb: (el, c) => { st(c).herb = el.value; c.refresh('ev-checker-out'); },
  drug: (el, c) => { st(c).drug = el.value; c.refresh('ev-checker-out'); },
};

