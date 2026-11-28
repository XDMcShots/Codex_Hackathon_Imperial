// Data quality: what the build script found in the four source files.
import { esc, join, SOURCE_LABEL } from '../lib/dom.js';

export const title = 'Data quality';

const kpi = (v, k) => `<div class="card kpi"><div class="v">${esc(v)}</div><div class="k">${esc(k)}</div></div>`;

function countTable(obj, head) {
  return `<table style="min-width:280px"><thead><tr><th>${esc(head)}</th><th>Dishes</th></tr></thead>
    <tbody>${join(Object.entries(obj).sort((a, b) => b[1] - a[1]), ([k, v]) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`)}</tbody></table>`;
}

function evidenceQualityHtml(data) {
  const ev = data.evidence;
  if (!ev) return '';
  const q = ev.quality;
  return `<section class="card pad">
    <h3>Curated Thai evidence file</h3>
    <p class="note" style="margin-bottom:12px">thai_traditional_medicine_herb_evidence.csv, accessed ${esc(q.accessDates.join(', '))}. ${esc(ev.note)}.</p>
    <div class="kpis">
      <div class="kpi-sm"><b>${q.records}</b> records</div>
      <div class="kpi-sm"><b>${q.humanRecords}</b> in people</div>
      <div class="kpi-sm"><b>${q.interactions}</b> interactions</div>
      <div class="kpi-sm"><b>${q.coreHerbsWithEvidence}</b> of 70 core herbs covered</div>
      <div class="kpi-sm"><b>${q.atlasPlantsWithEvidence}</b> atlas plants covered</div>
    </div>
    <div class="row" style="margin-top:12px">${join(Object.entries(q.byTier).sort((a, b) => b[1] - a[1]), ([k, v]) => `<span class="badge">${esc(k)}: ${v}</span>`)}</div>
    ${q.unlinkedHerbRecords.length ? `<p class="note" style="margin-top:10px">Herb records not matched to any plant: ${join(q.unlinkedHerbRecords, (id) => `<a href="#/evidence/${esc(id)}">${esc(id)}</a>`).replace(/<\/a><a/g, '</a>, <a')}. Add a synonym in scripts/build_evidence.py to link them.</p>` : ''}
  </section>`;
}

function pharmHtml(data) {
  const p = data.pharm_quality;
  if (!p) return '';
  const max = p.areaTotals.length ? p.areaTotals[0].refs : 1;
  return `<section class="card pad">
    <h3>Mahidol PHARM database</h3>
    <div class="kpis" style="margin-bottom:14px">
      ${kpi(p.profiles.toLocaleString(), 'plant profiles')}
      ${kpi(p.activityRows.toLocaleString(), 'activity rows')}
      ${kpi(p.distinctActivities.toLocaleString(), 'distinct activities')}
      ${kpi(p.totalReferences.toLocaleString(), 'references counted')}
      ${kpi(`${Math.round(p.referencesMapped * 100)}%`, 'of references mapped to a health area or category')}
      ${kpi(`${p.core.linked}/${p.core.total}`, 'core herbs linked')}
    </div>
    <table style="min-width:520px"><thead><tr><th>Check</th><th>Result</th></tr></thead><tbody>
      <tr><td>CSV vs JSONL</td><td>${p.csvMatchesJsonl ? `Identical: all ${p.csvRows.toLocaleString()} activity rows match` : `<span class="badge red">Differ</span> CSV ${p.csvRows} rows vs JSONL ${p.activityRows}`}</td></tr>
      <tr><td>Collection errors (errors.jsonl)</td><td>${p.collectionErrors ? `<span class="badge red">${p.collectionErrors}</span>` : 'None: the export ran cleanly'}</td></tr>
      <tr><td>Profiles with no activities</td><td>${(p.profiles - p.profilesWithActivities).toLocaleString()} (kept in the Atlas with names only)</td></tr>
      <tr><td>Latin names with more than one PHARM record</td><td>${p.duplicateBinomials.length}: ${esc(p.duplicateBinomials.join(', '))} (merged for core herbs)</td></tr>
      <tr><td>Core herbs linked</td><td>${esc(Object.entries(p.core.byMatch).map(([k, v]) => `${v} by ${k}`).join(', '))}. Not in PHARM: ${esc(p.core.notLinked.join(', '))}</td></tr>
      <tr><td>Plants with a severe safety listing</td><td>${p.plantsWithSevereSafety.toLocaleString()} (a studied topic, not proof of harm)</td></tr>
    </tbody></table>
    <div class="split" style="margin-top:16px">
      <div style="flex:1 1 320px"><h3>References by health area</h3>
        <div class="hbars">${join(p.areaTotals, (a) => `<div class="hbar-row static"><span class="hbar-label">${esc(a.label)}</span>
          <span class="hbar-track"><span class="hbar" style="width:${(100 * a.refs) / max}%"></span></span><span class="hbar-val">${a.refs.toLocaleString()}</span></div>`)}</div></div>
      <div style="flex:1 1 320px"><h3>Largest unmapped activities</h3>
        <p class="note">Add patterns to config/pharm_areas.json to map these.</p>
        <table style="min-width:280px"><thead><tr><th>Activity</th><th>Refs</th></tr></thead><tbody>
          ${join(p.topUnmappedActivities.slice(0, 12), (a) => `<tr><td>${esc(a.name.toLowerCase())}</td><td>${a.refs}</td></tr>`)}</tbody></table></div>
    </div>
  </section>`;
}

export function render({ data }) {
  const q = data.quality;
  const f = q.files;
  return `
    <header class="page-head"><h1>Data quality<span class="th" lang="th">คุณภาพข้อมูล</span></h1>
      <p>What scripts/build_data.py and scripts/build_pharm.py found in the source files. Built ${esc(new Date(q.generatedAt).toLocaleString())}.</p></header>

    <div class="kpis">
      ${kpi(f.plants.rows, 'plants in the plants file')}
      ${kpi(f.dishes.rows, 'dishes in the cleaned dish table')}
      ${kpi(q.links.total, 'dish–herb links')}
      ${kpi(q.dishes.withAnyLink, 'dishes linked to at least one herb')}
      ${kpi(q.plants.linkedToDishes, 'plants linked to at least one dish')}
      ${kpi(q.plants.withMarker, 'plants with a marker compound')}
    </div>

    <section class="card pad">
      <h3>The four source files</h3>
      <table style="min-width:520px"><thead><tr><th>File</th><th>Role</th><th>Finding</th></tr></thead><tbody>
        <tr><td>thai_food_plants_database.csv</td><td>Plants, compounds, evidence</td><td>${f.plants.rows} plants; ${q.plants.antibacterialAllFour} positive on all 4 bacteria, ${q.plants.withAntiviral} with antiviral data, ${q.plants.withAntiInflammatoryAssay} with an anti-inflammatory assay</td></tr>
        <tr><td>thai_dish_filled_complete.csv</td><td>Working dish table</td><td>${f.dishes.rows} dishes; duplicate names kept as separate dishes: ${esc(q.dishes.duplicateNames.join(', ') || 'none')}</td></tr>
        <tr><td>thai_dish.csv</td><td>Original draft, used for provenance</td><td>${f.draft.rows} rows; ${f.draft.unknownIngredients} had "Unknown" ingredients; duplicate rows: ${esc(f.draft.duplicateNames.join(', '))}. ${q.dishes.filledFromDraft} dishes were filled in later and are flagged in the app.</td></tr>
        <tr><td>thai_dish_filled_complete_analysis_copy.csv</td><td>Checked for duplication</td><td>${f.analysisCopy.identicalToDishTable ? 'Byte-for-byte identical to the dish table, so it is not used' : 'Differs from the dish table: review it'}</td></tr>
      </tbody></table>
    </section>

    <div class="split">
      <section class="card pad" style="flex:1 1 320px">
        <h3>How dishes link to herbs</h3>
        <table style="min-width:280px"><thead><tr><th>Source</th><th>Links</th></tr></thead><tbody>
          ${join(Object.entries(q.links.bySource), ([k, v]) => `<tr><td>${esc(SOURCE_LABEL[k] || k)}</td><td>${v}</td></tr>`)}
        </tbody></table>
        <p class="note">Rules are in config/ingredient_rules.json. ${q.dishes.withDirectLink} dishes have a directly named herb; ${q.dishes.withNoLink} have no link at all (mostly desserts and snacks).</p>
      </section>
      <section class="card pad" style="flex:1 1 320px">
        <h3>Gaps to fix in the dish table</h3>
        <ul style="margin:0;padding-left:18px;line-height:1.7">
          <li>${q.dishes.genericHerbs} dishes list just "herbs" without naming them</li>
          <li>${q.dishes.curryPaste} dishes list a curry paste; its herbs are inferred from typical recipes</li>
          <li>Region labels merged: Northern → North, Southern → South</li>
          <li>Supply data is missing for all ${f.plants.rows} plants (${q.plants.supplyKnown} known)</li>
          ${q.links.unknownPlantIdsInRules.length ? `<li>Rules name unknown plants: ${esc(q.links.unknownPlantIdsInRules.join(', '))}</li>` : ''}
        </ul>
      </section>
    </div>

    ${pharmHtml(data)}
    ${evidenceQualityHtml(data)}

    <div class="split">
      <section class="card pad table-wrap" style="flex:1 1 280px"><h3>Regions as listed</h3>${countTable(q.dishes.regionLabelsRaw, 'Raw label')}</section>
      <section class="card pad table-wrap" style="flex:1 1 280px"><h3>Regions after cleaning</h3>${countTable(q.dishes.regionLabelsClean, 'Region')}</section>
    </div>`;
}
