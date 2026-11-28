// Curated evidence, interaction checker, fingerprint and the redesigned screens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTestData } from './_data.mjs';
import { GROUPS, groupOf, recordsFor, checkInteractions, interactionAgents, searchRecords, evidenceCard, curatedPanel, tierTone } from '../../app/js/lib/evidence.js';
import { peakHeights, trace, fingerprintSVG, chromatogramSVG, AREA_ORDER } from '../../app/js/lib/fingerprint.js';
import * as evidence from '../../app/js/views/evidence.js';
import * as herbs from '../../app/js/views/herbs.js';
import * as atlas from '../../app/js/views/atlas.js';
import * as grade from '../../app/js/views/grade.js';
import * as opportunity from '../../app/js/views/opportunity.js';
import * as quality from '../../app/js/views/quality.js';
import { DEFAULT_OPP_WEIGHTS } from '../../app/js/lib/opportunity.js';

const data = loadTestData();
const state = () => ({
  herbs: { q: '', filter: 'all', family: '', sort: 'evidence', inferred: true },
  grade: { herb: 'zingiber-cassumunar', value: 1600, lot: 'PL-1' },
  atlas: { q: '', filter: 'all', family: '', area: '', sort: 'refs', limit: 80, shards: {}, loading: { }, actQ: '', actArea: '', showNonMedical: false },
  opportunity: { area: 'respiratory', weights: { ...DEFAULT_OPP_WEIGHTS }, minRefs: 5, foodOnly: false, coreOnly: false, hideSevere: false, penalise: true, q: '', limit: 30 },
  evidence: { q: '', group: '', herb: '', drug: '' },
  shortlist: [], shortlistLoaded: true,
});
const ctx = (name, id = null, s = state()) => ({ data, state: s, route: { name, id }, rerender() {}, refresh() {}, go() {} });

test('every record falls in exactly one library group', () => {
  const ids = new Set(GROUPS.map(([g]) => g));
  for (const r of data.evidence.records) assert.ok(ids.has(groupOf(r)), r.id);
  assert.equal(groupOf(data.evidenceById.get('FDI-001')), 'interactions');
});

test('records for turmeric come subject-first and strongest first', () => {
  const list = recordsFor(data, { core: 'curcuma-longa' });
  assert.ok(list.length >= 3);
  const firstMention = list.findIndex((x) => x.role === 'mentioned');
  if (firstMention >= 0) assert.ok(list.slice(firstMention).every((x) => x.role === 'mentioned'));
});

test('interaction checker matches either side and both', () => {
  assert.ok(checkInteractions(data, 'grapefruit', '').length >= 1);
  assert.ok(checkInteractions(data, '', 'felodipine').some((r) => r.id === 'FDI-001'));
  assert.equal(checkInteractions(data, 'grapefruit', 'no-such-drug-xyz').length, 0);
  const { a, b } = interactionAgents(data);
  assert.ok(a.length > 5 && b.length > 5);
});

test('search finds records by Thai name', () => {
  assert.ok(searchRecords(data.evidence.records, 'ฟ้าทะลายโจร').length >= 1);
});

test('every card shows its finding and its limits', () => {
  for (const r of data.evidence.records) {
    const html = evidenceCard(r, { data });
    assert.ok(html.includes('Finding') && html.includes('Limits'), r.id);
  }
  assert.equal(tierTone('human-rct'), 'strong');
  assert.equal(tierTone('in-vitro'), 'weak');
});

test('curated panel says plainly when nothing is on file', () => {
  const none = data.plants.find((p) => !p.curated);
  assert.match(curatedPanel(data, { core: none.id }), /not that there is no evidence/);
  assert.equal(curatedPanel(data, { core: none.id }, { quiet: true }), '');
});

test('fingerprint traces are bounded and keep area order', () => {
  const h = peakHeights({ respiratory: 100, eye: 1 }, 100);
  assert.equal(h.length, AREA_ORDER.length);
  assert.equal(h[0], 1);
  for (const [, y] of trace(h)) assert.ok(y >= 0 && y <= 1);
  const svg = fingerprintSVG({ liver: 10 }, { highlight: 'liver' });
  assert.match(svg, /fp-hi/);
  assert.match(chromatogramSVG({ liver: 10, skin: 4 }, 'skin'), /peak-hi/);
  assert.doesNotMatch(fingerprintSVG({}), /NaN/);
});

test('evidence screen renders for the library, a record and a herb filter', () => {
  assert.match(evidence.render(ctx('evidence')), /Interaction checker/);
  assert.match(evidence.render(ctx('evidence', 'TRIAL-002')), /focus-record/);
  assert.match(evidence.render(ctx('evidence', 'herb:curcuma-longa')), /Showing records for/);
  const s = state(); s.evidence.herb = 'grapefruit';
  assert.match(evidence.parts['ev-checker-out'](ctx('evidence', null, s)), /recorded interaction/);
  s.evidence.group = 'interactions';
  assert.ok(evidence.parts['ev-library'](ctx('evidence', null, s)).includes('FDI-001'));
});

test('herb, atlas, grade, opportunity and data screens carry the new evidence', () => {
  assert.match(herbs.render(ctx('herbs', 'curcuma-longa')), /Curated Thai evidence/);
  const rec = data.atlas.plants.find((r) => data.evidence.byAtlas[r.id]);
  assert.match(atlas.render(ctx('atlas', rec.id)), /Curated Thai evidence/);
  const g = grade.render(ctx('grade'));
  assert.match(g, /Assay method on file/);
  assert.match(g, /class="jar"/);
  assert.doesNotMatch(g, /NaN/);
  assert.match(opportunity.render(ctx('opportunity')), /class="chroma/);
  assert.match(quality.render(ctx('data')), /Curated Thai evidence file/);
});

test('the redesign drops the old default patterns', () => {
  const s = state();
  const pages = [herbs.render(ctx('herbs', 'curcuma-longa', s)), atlas.render(ctx('atlas', null, s)), opportunity.render(ctx('opportunity', null, s)), evidence.render(ctx('evidence', null, s))];
  for (const html of pages) {
    assert.doesNotMatch(html, /class="eyebrow"/);
    assert.doesNotMatch(html, / · /);
    assert.doesNotMatch(html, /→/);
  }
});
