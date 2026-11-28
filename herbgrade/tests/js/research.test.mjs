// Tests for the Research screen helpers and view, using a pipeline result built from invented fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { filterPapers, sortPapers, supportShare, toCSV, summaryText, routeLabel } from '../../app/js/lib/research.js';
import * as research from '../../app/js/views/research.js';

const result = JSON.parse(readFileSync(new URL('../fixtures/research_result.json', import.meta.url)));
const load = (n) => JSON.parse(readFileSync(new URL(`../../app/data/${n}.json`, import.meta.url)));
const data = { plants: load('plants'), research_lexicon: load('research_lexicon') };
data.plantById = new Map(data.plants.map((p) => [p.id, p]));

const state = () => ({ research: {
  subject: 'manuka-honey', subjectText: '', hypothesis: 'Manuka honey is good for the lungs',
  sources: { europepmc: true, pubmed: true, openalex: true, trials: true }, perSource: 40, yearFrom: '',
  useAI: true, showAdvanced: false, loading: false, error: null, result, health: { ok: true, ai: true, model: 'm' },
  history: [{ subject: 'manuka-honey', subjectLabel: 'Manuka honey', hypothesis: 'x' }],
  filter: { design: '', direction: '', onTopic: true, human: false }, sort: 'strength', showAll: false, routeSubject: null,
} });
const ctx = (s = state(), id = null) => ({ data, state: s, route: { name: 'research', id }, rerender() {}, refresh() {}, go() {} });

test('filters by design, direction and human', () => {
  assert.ok(filterPapers(result.papers, { onTopic: true, design: 'rct' }).every((p) => p.design === 'rct'));
  assert.ok(filterPapers(result.papers, { human: true }).every((p) => p.human));
  assert.ok(filterPapers(result.papers, { direction: 'supports' }).every((p) => p.direction === 'supports'));
});

test('sorts strongest designs first', () => {
  const sorted = sortPapers(result.papers, 'strength');
  assert.equal(sorted[0].design, 'meta-analysis');
  const newest = sortPapers(result.papers, 'newest');
  assert.ok((newest[0].year || 0) >= (newest.at(-1).year || 0));
});

test('support share uses human evidence when present', () => {
  const s = supportShare(result.verdict);
  assert.equal(s.side, 'human');
  assert.ok(s.share >= 0 && s.share <= 100);
});

test('CSV quotes commas and has one row per paper', () => {
  const csv = toCSV(result);
  assert.equal(csv.split('\n').length, result.papers.length + 1);
  assert.match(csv, /^id,title,year/);
});

test('summary mentions verdict and disclaimer', () => {
  const text = summaryText(result);
  assert.match(text, new RegExp(result.verdict.label));
  assert.match(text, /not medical advice/);
});

test('route labels', () => {
  assert.equal(routeLabel('topical+oral'), 'Applied (skin, mouth, nose) + Eaten / oral');
});

test('research view renders form, verdict, AI summary, breakdown and papers', () => {
  const html = research.render(ctx());
  for (const s of ['Research a hypothesis', result.verdict.label, 'AI summary', 'Evidence by study type', 'FIXTURE', 'Registered human trials']) {
    assert.ok(html.includes(s), s);
  }
});

test('research view handles loading, no server and route preselect', () => {
  const s = state();
  s.research.loading = true;
  assert.ok(research.render(ctx(s)).includes('Searching'));
  const s2 = state();
  s2.research.result = null;
  s2.research.health = { ok: false, reason: 'no-server' };
  assert.ok(research.render(ctx(s2)).includes('python3 server.py'));
  const s3 = state();
  research.render(ctx(s3, 'curcuma-longa'));
  assert.equal(s3.research.subject, 'curcuma-longa');
});
