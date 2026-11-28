// v0.5: the teammate's changes (pilot shortlist, batch grading wording, evidence map, botanical names),
// the Grade-first flow, and the "Who is researching" panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadTestData } from './_data.mjs';
import { botanicalNameHtml } from '../../app/js/lib/dom.js';
import { contributions, potencyIndex, rankPlants, DEFAULT_WEIGHTS } from '../../app/js/lib/scoring.js';
import { landscapeHtml, landscapeSummary, STATUS_LABEL } from '../../app/js/lib/landscape.js';
import * as potency from '../../app/js/views/potency.js';
import * as grade from '../../app/js/views/grade.js';
import * as herbs from '../../app/js/views/herbs.js';
import * as research from '../../app/js/views/research.js';
import * as markets from '../../app/js/views/markets.js';

const data = loadTestData();
const result = JSON.parse(readFileSync(new URL('../fixtures/research_result.json', import.meta.url)));
const state = () => ({
  herbs: { q: '', filter: 'all', family: '', sort: 'evidence', inferred: true },
  potency: { weights: { ...DEFAULT_WEIGHTS }, inferred: true, filter: 'all' },
  grade: { herb: 'boesenbergia-rotunda', value: 62, lot: 'KR-1' },
  markets: { herb: 'boesenbergia-rotunda', form: 'honey' },
  research: { subject: 'manuka-honey', subjectText: '', hypothesis: 'x', sources: { orgs: true }, perSource: 40, yearFrom: '', useAI: false,
    showAdvanced: false, loading: false, error: null, result, health: { ok: true, ai: false }, history: [{ subjectLabel: 'a', hypothesis: 'b' }],
    filter: { design: '', direction: '', onTopic: false, human: false, org: '' }, sort: 'strength', showAll: false, routeSubject: null },
  evidence: { q: '', group: '', herb: '', drug: '' }, shortlist: [], shortlistLoaded: true,
});
const ctx = (name, id = null, s = state()) => ({ data, state: s, route: { name, id }, rerender() {}, refresh() {}, go() {} });

test('botanical names: epithets italic, authors roman, hybrid sign roman', () => {
  const html = botanicalNameHtml('Allium cepa var. aggregatum G. Don');
  assert.match(html, /<i class="taxon-name">Allium<\/i> <i class="taxon-name">cepa<\/i>/);
  assert.match(html, /<i class="taxon-rank">var\. aggregatum<\/i>/);
  assert.match(html, /<span class="taxon-author">Don<\/span>/);
  assert.match(botanicalNameHtml('Citrus × paradisi Macfad.'), /taxon-hybrid/);
  assert.equal(botanicalNameHtml('Single'), 'Single');
});

test('pilot shortlist leaves out missing supply and the bar adds up to the score', () => {
  const rows = rankPlants(data.plants, DEFAULT_WEIGHTS);
  for (const r of rows.slice(0, 10)) {
    assert.equal(r.comp.supply, null);
    const sum = Object.values(contributions(r.comp, DEFAULT_WEIGHTS)).reduce((a, b) => a + b, 0);
    assert.equal(Math.round(sum), r.index);
    assert.equal(potencyIndex(r.comp, DEFAULT_WEIGHTS), r.index);
  }
  const html = potency.render(ctx('potency'));
  assert.match(html, /Shortlist herbs to grade/);
  assert.match(html, /Not reported, left out of the score/);
  assert.doesNotMatch(html, /data-key="supply"/); // no supply slider while no plant has supply data
  assert.match(html, /part-depth/);
});

test('batch grading shows demo states, the current band and the next steps', () => {
  const html = grade.render(ctx('grade'));
  assert.match(html, /This batch falls here/);
  assert.match(html, /Not connected in prototype/);
  assert.match(html, /What is a marker compound\?/);
  assert.match(html, /href="#\/research\/boesenbergia-rotunda"/);
  assert.match(html, /20 to &lt;50 mg\/kg|20 to <50 mg\/kg/);
});

test('herb page has the evidence map and marks unverified paper links', () => {
  const html = herbs.render(ctx('herbs', 'cymbopogon-citratus'));
  assert.match(html, /Research evidence map/);
  assert.match(html, /class="spider"/);
  assert.match(html, /doi\.org\/10\.1016\/j\.sciaf\.2019\.e00137/);
  const other = herbs.render(ctx('herbs', 'curcuma-longa'));
  assert.match(other, /Paper link not verified yet/);
  assert.doesNotMatch(other, /NaN/);
});

test('markets preselects the herb from the route', () => {
  const s = state();
  markets.render(ctx('markets', 'curcuma-longa', s));
  assert.equal(s.markets.herb, 'curcuma-longa');
});

test('who is researching: groups, running trials and a plain summary', () => {
  const L = result.landscape;
  const html = landscapeHtml(L, 'Manuka honey');
  for (const label of ['Big tech', 'Research companies', 'Leading universities', 'Research institutes']) assert.ok(html.includes(label), label);
  assert.match(html, /Research under way now/);
  assert.match(html, new RegExp(STATUS_LABEL.RECRUITING));
  assert.match(html, /Mahidol University/);
  assert.match(html, /is not an endorsement/);
  assert.match(landscapeSummary(L, 'Manuka honey'), /3 trials still running/);
  const empty = landscapeHtml({ ...L, groups: L.groups.map((g) => ({ ...g, orgs: [] })), ongoingTrials: [], otherCompanies: [], mostActive: [] }, 'X');
  assert.match(empty, /No big tech lab appears/);
  assert.equal(landscapeHtml(null, 'X'), '');
});

test('research results show the test-data banner, the panel and organisation tags on papers', () => {
  const html = research.render(ctx('research'));
  assert.match(html, /Test data\./);
  assert.match(html, /Who is researching/);
  const s = state(); s.research.filter.org = 'Mahidol University';
  const list = research.parts['paper-list'](ctx('research', null, s));
  assert.match(list, /with authors at Mahidol University/);
});
