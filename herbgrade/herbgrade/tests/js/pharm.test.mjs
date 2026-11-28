// Tests for the PHARM-powered parts: opportunity scoring, Atlas and Opportunity Finder views.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTestData } from './_data.mjs';
import { foodScore, components, areaMaxima, opportunityScore, safetyPenalty, safetyShare, rankOpportunities, explain, shortlistCSV, DEFAULT_OPP_WEIGHTS } from '../../app/js/lib/opportunity.js';
import { components as potencyComponents, potencyIndex, DEFAULT_WEIGHTS } from '../../app/js/lib/scoring.js';
import { toggle } from '../../app/js/lib/shortlist.js';
import * as atlas from '../../app/js/views/atlas.js';
import * as opportunity from '../../app/js/views/opportunity.js';

const data = loadTestData();
const rec = (over = {}) => ({ id: 'pharm-x', recordId: 'x', binomial: 'Testus plantus', family: 'Testaceae', thaiNames: ['ทดสอบ'], englishNames: [],
  healthRefs: 100, areaRefs: { respiratory: 40 }, areaActivities: { respiratory: 5 }, safetySevere: [], foodSignal: 0, core: null, url: 'u', ...over });

test('food score ladder', () => {
  assert.equal(foodScore(rec(), { dishes: [1] }), 1);
  assert.equal(foodScore(rec(), { dishes: [] }), 0.8);
  assert.equal(foodScore(rec({ foodSignal: 3 }), null), 0.5);
  assert.equal(foodScore(rec(), null), 0);
});

test('components: depth is relative to the area maximum, focus caps at 1', () => {
  const max = areaMaxima([rec(), rec({ areaRefs: { respiratory: 400 }, areaActivities: { respiratory: 20 } })], 'respiratory');
  const c = components(rec(), 'respiratory', max, null);
  assert.ok(c.depth > 0 && c.depth < 1);
  assert.equal(c.focus, 1); // 40% of its research > 25% threshold
  assert.equal(c.share, 0.4);
});

test('safety penalty follows the share of harm research, capped at 50%', () => {
  assert.equal(safetyPenalty(rec({ healthRefs: 1000, safetyRefs: 10 })) < 0.03, true);
  assert.equal(safetyPenalty(rec({ healthRefs: 100, safetyRefs: 100 })), 0.5);
  assert.equal(opportunityScore({ depth: 1, focus: 1, breadth: 1, food: 1 }, DEFAULT_OPP_WEIGHTS, 0.3), 70);
});

test('heavily toxic plants drop out of the top of the lungs ranking', () => {
  const rows = rankOpportunities(data.atlas.plants, 'respiratory', DEFAULT_OPP_WEIGHTS, { minRefs: 5 }, data.plantById);
  const tobacco = rows.find((r) => r.rec.binomial === 'Nicotiana tabacum');
  assert.ok(!tobacco || tobacco.rank > 10);
});

test('rankOpportunities on the real atlas: filters work and ranks are ordered', () => {
  const rows = rankOpportunities(data.atlas.plants, 'respiratory', DEFAULT_OPP_WEIGHTS, { minRefs: 5 }, data.plantById);
  assert.ok(rows.length > 20);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].score >= rows[i].score);
  assert.ok(rows.every((r) => r.comp.refs >= 5));
  const core = rankOpportunities(data.atlas.plants, 'respiratory', DEFAULT_OPP_WEIGHTS, { minRefs: 1, coreOnly: true }, data.plantById);
  assert.ok(core.length > 0 && core.every((r) => r.core));
  const safe = rankOpportunities(data.atlas.plants, 'respiratory', DEFAULT_OPP_WEIGHTS, { minRefs: 1, hideSevere: true }, data.plantById);
  assert.ok(safe.every((r) => safetyShare(r.rec) < 0.1));
  assert.match(explain(rows[0], 'Lungs and breathing'), /references across/);
});

test('every area ranks without errors', () => {
  for (const a of data.atlas.areas) rankOpportunities(data.atlas.plants, a.id, DEFAULT_OPP_WEIGHTS, { minRefs: 1 }, data.plantById);
});

test('potency index gains a research-depth component from PHARM', () => {
  const ginger = data.plantById.get('zingiber-officinale');
  const comp = potencyComponents(ginger, 90);
  assert.ok(comp.depth > 0.5);
  assert.ok(potencyIndex(comp, DEFAULT_WEIGHTS) > 0);
  assert.equal(potencyComponents(data.plantById.get('gnetum-gnemon'), 90).depth, 0); // not in PHARM
});

test('core herbs carry their PHARM summary', () => {
  const krachai = data.plantById.get('boesenbergia-rotunda');
  assert.ok(krachai.pharm.healthRefs > 100);
  assert.deepEqual(krachai.pharm.records, ['0007']);
});

test('shortlist toggle and CSV', () => {
  assert.deepEqual(toggle(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(toggle(['a', 'b'], 'a'), ['b']);
  const csv = shortlistCSV([data.atlas.plants[0]], data.plantById);
  assert.equal(csv.split('\n').length, 2);
});

const state = () => ({
  atlas: { q: '', filter: 'all', family: '', area: '', sort: 'refs', limit: 80, shards: {}, loading: {}, actQ: '', actArea: '', showNonMedical: false },
  opportunity: { area: 'respiratory', weights: { ...DEFAULT_OPP_WEIGHTS }, minRefs: 5, foodOnly: false, coreOnly: false, hideSevere: false, penalise: true, q: '', limit: 30 },
  shortlist: ['pharm-0007'], shortlistLoaded: true,
});
const ctx = (name, id = null, s = state()) => ({ data, state: s, route: { name, id }, rerender() {}, refresh() {}, go() {} });

test('atlas renders list and a detail with activities from a loaded shard', async () => {
  const s = state();
  const { readFileSync } = await import('node:fs');
  s.atlas.shards['0007'] = JSON.parse(readFileSync(new URL('../../app/data/pharm/0007.json', import.meta.url)));
  const html = atlas.render(ctx('atlas', 'pharm-0007', s));
  assert.ok(html.replace(/<[^>]+>/g, '').includes('Boesenbergia rotunda'));
  assert.ok(html.includes('All biological activities'));
  assert.ok(html.includes('antibacterial activity'));
  for (const f of ['core', 'food', 'nosafety']) { const s2 = state(); s2.atlas.filter = f; s2.atlas.area = 'liver'; s2.atlas.sort = 'area'; atlas.render(ctx('atlas', null, s2)); }
});

test('opportunity finder renders for every area', () => {
  for (const a of data.atlas.areas) {
    const s = state(); s.opportunity.area = a.id;
    const html = opportunity.render(ctx('opportunity', null, s));
    assert.ok(html.includes('next manuka'));
  }
});
