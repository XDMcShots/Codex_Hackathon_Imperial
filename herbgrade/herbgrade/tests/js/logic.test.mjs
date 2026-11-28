// Unit tests for the pure logic modules. Run:  node --test tests/js
import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceScore, heritageScore, potencyIndex, rankPlants, DEFAULT_WEIGHTS } from '../../app/js/lib/scoring.js';
import { gradeFor, bandsFor, rangeLabel } from '../../app/js/lib/grading.js';
import { fitFor, rankMarkets, matches } from '../../app/js/lib/markets.js';
import { esc } from '../../app/js/lib/dom.js';

const plant = (over = {}) => ({
  id: 'x', english: 'X', local: 'x', marker: null, supply: null, dishes: [],
  evidence: { antibacterialPositive: 0, hasAntiviral: false, hasAntiInflammatoryAssay: false },
  ...over,
});

test('evidenceScore adds strains, antiviral (x2) and anti-inflammatory', () => {
  assert.equal(evidenceScore(plant({ evidence: { antibacterialPositive: 4, hasAntiviral: true, hasAntiInflammatoryAssay: true } })), 7);
  assert.equal(evidenceScore(plant({ evidence: { antibacterialPositive: 2, hasAntiviral: false, hasAntiInflammatoryAssay: true } })), 3);
});

test('heritageScore is 0 with no dishes and 1 at the maximum', () => {
  assert.equal(heritageScore(0, 89), 0);
  assert.equal(heritageScore(89, 89), 1);
  assert.equal(heritageScore(3, 0), 0);
});

test('potencyIndex weights are relative', () => {
  const comp = { evidence: 1, heritage: 0, marker: 1, supply: 0.5 };
  assert.equal(potencyIndex(comp, { evidence: 1, heritage: 1, marker: 1, supply: 1 }), 63);
  assert.equal(potencyIndex(comp, { evidence: 2, heritage: 2, marker: 2, supply: 2 }), 63);
  assert.equal(potencyIndex(comp, { evidence: 0, heritage: 0, marker: 0, supply: 0 }), 0);
  // missing supply is excluded and the remaining weights renormalised
  assert.equal(potencyIndex({ evidence: 1, heritage: 0, marker: 1, supply: null }, { evidence: 1, heritage: 1, marker: 1, supply: 1 }), 67);
});

test('rankPlants puts stronger evidence first and can ignore inferred links', () => {
  const a = plant({ id: 'a', english: 'A', evidence: { antibacterialPositive: 4, hasAntiviral: true, hasAntiInflammatoryAssay: true } });
  const b = plant({ id: 'b', english: 'B', dishes: [{ dish: 'd', source: 'paste' }] });
  const ranked = rankPlants([b, a], DEFAULT_WEIGHTS, false);
  assert.deepEqual(ranked.map((r) => r.plant.id), ['a', 'b']);
  assert.equal(ranked[1].dishes, 0);
  assert.equal(rankPlants([b, a], DEFAULT_WEIGHTS, true)[1].dishes, 1);
});

test('gradeFor picks the right band, edges included', () => {
  const scheme = { code: 'PA', bands: [20, 50, 100] };
  assert.equal(gradeFor(19.9, scheme).level, 0);
  assert.equal(gradeFor(20, scheme).label, 'PA 20+');
  assert.equal(gradeFor(62, scheme).label, 'PA 50+');
  assert.equal(gradeFor(1000, scheme).label, 'PA 100+');
  assert.equal(gradeFor('abc', scheme).level, 0);
  assert.equal(gradeFor(-5, scheme).level, 0);
  assert.equal(bandsFor(scheme).length, 4);
  assert.equal(rangeLabel(bandsFor(scheme)[1], 'mg/kg'), '20 to <50 mg/kg');
});

test('market rules: first match wins and herb lists apply', () => {
  const market = { rules: [
    { when: { herbIn: ['k'] }, fit: 'Check first', why: 'novel' },
    { when: { form: 'extract' }, fit: 'Strong', why: 'ext' },
    { when: {}, fit: 'Later', why: 'default' },
  ] };
  assert.equal(fitFor(market, 'k', 'extract').fit, 'Check first');
  assert.equal(fitFor(market, 'g', 'extract').fit, 'Strong');
  assert.equal(fitFor(market, 'g', 'honey').fit, 'Later');
  assert.equal(matches({ herbNotIn: ['g'] }, 'g', 'honey'), false);
});

test('rankMarkets sorts by fit order then priority', () => {
  const config = { fitOrder: ['Strong', 'Possible', 'Later'], markets: [
    { id: 'a', priority: 2, rules: [{ when: {}, fit: 'Later', why: '' }] },
    { id: 'b', priority: 3, rules: [{ when: {}, fit: 'Strong', why: '' }] },
    { id: 'c', priority: 1, rules: [{ when: {}, fit: 'Strong', why: '' }] },
  ] };
  assert.deepEqual(rankMarkets(config, 'x', 'honey').map((m) => m.id), ['c', 'b', 'a']);
});

test('esc neutralises HTML', () => {
  assert.equal(esc('<b>"x" & y</b>'), '&lt;b&gt;&quot;x&quot; &amp; y&lt;/b&gt;');
  assert.equal(esc(null), '');
});
