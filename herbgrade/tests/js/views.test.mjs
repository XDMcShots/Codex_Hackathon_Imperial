// Smoke tests: render every view against the real built data, for many routes.
// Catches runtime errors and missing fields without a browser. Run after scripts/build_data.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_WEIGHTS } from '../../app/js/lib/scoring.js';
import * as herbs from '../../app/js/views/herbs.js';
import * as dishes from '../../app/js/views/dishes.js';
import * as potency from '../../app/js/views/potency.js';
import * as grade from '../../app/js/views/grade.js';
import * as markets from '../../app/js/views/markets.js';
import * as quality from '../../app/js/views/quality.js';

const load = (n) => JSON.parse(readFileSync(new URL(`../../app/data/${n}.json`, import.meta.url)));
const data = Object.fromEntries(['plants', 'dishes', 'quality', 'markets', 'grading', 'research_lexicon'].map((n) => [n, load(n)]));
data.plantById = new Map(data.plants.map((p) => [p.id, p]));
data.dishById = new Map(data.dishes.map((d) => [d.id, d]));
data.families = [...new Set(data.plants.map((p) => p.family))].sort();
data.courses = [...new Set(data.dishes.map((d) => d.course))].sort();
data.regions = [...new Set(data.dishes.map((d) => d.region))].sort();

const freshState = () => ({
  herbs: { q: '', filter: 'all', family: '', sort: 'evidence', inferred: true },
  dishes: { q: '', course: '', region: '', linked: 'all' },
  potency: { weights: { ...DEFAULT_WEIGHTS }, inferred: true, filter: 'all' },
  grade: { herb: 'boesenbergia-rotunda', value: 62, lot: 'KR-2026-014' },
  markets: { herb: 'boesenbergia-rotunda', form: 'honey' },
});
const ctx = (name, id = null, state = freshState()) => ({ data, state, route: { name, id }, rerender() {}, refresh() {}, go() {} });

test('every herb detail renders', () => {
  for (const p of data.plants) {
    const html = herbs.render(ctx('herbs', p.id));
    assert.ok(html.includes(p.thai), p.id);
  }
});

test('herb filters and search render', () => {
  for (const filter of ['all', 'hero', 'ab4', 'antiviral', 'antiinflam', 'marker', 'dishes']) {
    const s = freshState(); s.herbs.filter = filter; s.herbs.sort = 'dishes'; s.herbs.inferred = false;
    herbs.render(ctx('herbs', null, s));
  }
  const s = freshState(); s.herbs.q = 'curcumin';
  assert.ok(herbs.parts['herb-list'](ctx('herbs', null, s)).includes('Turmeric'));
});

test('every dish detail renders', () => {
  for (const d of data.dishes) {
    const html = dishes.render(ctx('dishes', d.id));
    assert.ok(html.includes(d.thai), d.id);
  }
});

test('dish filters render', () => {
  for (const linked of ['all', 'linked', 'direct', 'none', 'generic']) {
    const s = freshState(); s.dishes.linked = linked; s.dishes.region = 'South';
    dishes.render(ctx('dishes', null, s));
  }
});

test('potency table ranks all 70 plants', () => {
  const html = potency.parts['potency-table'](ctx('potency'));
  assert.equal((html.match(/<tr>/g) || []).length, 71); // header + 70
});

test('grade renders for every scheme and edge values', () => {
  for (const herb of Object.keys(data.grading.schemes)) {
    for (const value of [0, 20, 999999, '']) {
      const s = freshState(); s.grade.herb = herb; s.grade.value = value;
      grade.render(ctx('grade', null, s));
    }
  }
});

test('markets render for every plant and form', () => {
  for (const p of data.plants) {
    for (const f of data.markets.forms) {
      const s = freshState(); s.markets.herb = p.id; s.markets.form = f.id;
      markets.render(ctx('markets', null, s));
    }
  }
});

test('quality page renders', () => {
  assert.ok(quality.render(ctx('data')).includes('identical'));
});
