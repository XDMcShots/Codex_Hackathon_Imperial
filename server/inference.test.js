import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {predict,report} from './inference.js';
const fixtures=JSON.parse(fs.readFileSync(new URL('./parity.json',import.meta.url)));
test('JavaScript predictions match Python models',()=>{for(const f of fixtures){const p=predict(f.inputs);assert.ok(Math.abs(p.estimated_ggt-f.ggt)<1e-8);assert.ok(Math.abs(p.probability-f.probability)<1e-8)}});
test('reject extra GGT and invalid inputs',()=>{assert.throws(()=>predict({...fixtures[0].inputs,GGT:40}));assert.throws(()=>predict({...fixtures[0].inputs,Age:-1}));});
test('exactly one active external result per country',()=>{assert.deepEqual(report.active_external.map(r=>r.Cohort),['Malaysia','India']);for(const r of report.active_external)assert.equal(r.TN+r.FP+r.FN+r.TP,r.Cohort==='Malaysia'?147:97)});
