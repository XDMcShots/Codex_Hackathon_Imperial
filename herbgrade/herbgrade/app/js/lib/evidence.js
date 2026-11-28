// Curated Thai traditional medicine evidence (thai_traditional_medicine_herb_evidence.csv):
// grouping, lookups, the interaction checker and the shared record card.
import { esc, join } from './dom.js';

/** Library groups, in reading order. Each record belongs to exactly one. */
export const GROUPS = [
  ['human', 'Human studies', (r) => r.human && r.recordType !== 'interaction_evidence'],
  ['interactions', 'Interactions', (r) => r.recordType === 'interaction_evidence'],
  ['formulas', 'Formulas and products', (r) => r.recordType === 'product_formula'],
  ['chemistry', 'Marker chemistry', (r) => r.recordType === 'analytical_chemistry'],
  ['lab', 'Lab and animal', (r) => ['in-vitro', 'animal'].includes(r.tier) || r.recordType === 'bioactivity_evidence'],
  ['herbs', 'Herb summaries', (r) => r.recordType === 'herb_record'],
  ['gaps', 'Gaps', (r) => r.recordType === 'research_gap' || r.tier === 'gap'],
  ['sources', 'Sources and databases', () => true],
];

export function groupOf(r) {
  return GROUPS.find(([, , fn]) => fn(r))[0];
}

/** Tier tone: how much weight a reader can put on it. */
export function tierTone(tier) {
  if (['human-rct', 'human-controlled', 'review', 'clinical-guidance'].includes(tier)) return 'strong';
  if (['synthesis', 'official', 'analytical'].includes(tier)) return 'medium';
  return 'weak';
}

export function recordsFor(data, { core, atlas } = {}) {
  const ev = data.evidence;
  if (!ev) return [];
  const byId = data.evidenceById;
  const refs = [...(core ? ev.byCore[core] || [] : []), ...(atlas ? ev.byAtlas[atlas] || [] : [])];
  const seen = new Map();
  for (const ref of refs) {
    const prev = seen.get(ref.id);
    if (!prev || (prev === 'mentioned' && ref.role === 'subject')) seen.set(ref.id, ref.role);
  }
  return [...seen].map(([id, role]) => ({ rec: byId.get(id), role })).filter((x) => x.rec)
    .sort((a, b) => (a.role === b.role ? 0 : a.role === 'subject' ? -1 : 1) || rank(a.rec) - rank(b.rec));
}

const TIER_RANK = ['human-rct', 'human-controlled', 'review', 'clinical-guidance', 'synthesis', 'analytical', 'official', 'traditional', 'animal', 'in-vitro', 'gap', 'other', 'catalogue'];
const rank = (r) => { const i = TIER_RANK.indexOf(r.tier); return i < 0 ? 99 : i; };
export { rank as tierRank };

/** All interaction records, with the two agents. */
export function interactions(data) {
  return (data.evidence?.records || []).filter((r) => r.recordType === 'interaction_evidence');
}

const norm = (s) => (s || '').toLowerCase();

/** Unique herb/food agents (side A) and medicines (side B) for the checker's pickers. */
export function interactionAgents(data) {
  const list = interactions(data);
  const a = [...new Set(list.map((r) => r.interactingAgentA).filter(Boolean))].sort();
  const b = [...new Set(list.map((r) => r.interactingAgentB).filter(Boolean))].sort();
  return { a, b };
}

/** Interaction records matching a herb/food text and a medicine text (either may be blank). */
export function checkInteractions(data, herb, drug) {
  const h = norm(herb).trim();
  const d = norm(drug).trim();
  return interactions(data).filter((r) => {
    const hay = norm([r.interactingAgentA, r.scientificName, r.herbNameEn, r.herbNameTh, r.keyFindingOrCoverage].join(' '));
    const hayD = norm([r.interactingAgentB, r.keyFindingOrCoverage, r.mechanisticPathway, r.interactionOrMechanism].join(' '));
    return (!h || hay.includes(h)) && (!d || hayD.includes(d));
  }).sort((x, y) => rank(x) - rank(y));
}

export function searchRecords(records, q) {
  const t = norm(q).trim();
  if (!t) return records;
  return records.filter((r) => norm([r.title, r.recordId, r.herbNameEn, r.herbNameTh, r.scientificName, r.keyFindingOrCoverage,
    r.traditionalOrMedicalContext, r.productOrFormula, r.interactingAgentA, r.interactingAgentB, r.domain].join(' ')).includes(t));
}

function linkedHerbs(r, data) {
  const core = r.core.map((id) => data.plantById.get(id)).filter(Boolean);
  const atlas = r.atlas.filter((id) => !core.some((p) => p.pharm && `pharm-${p.pharm.records[0]}` === id))
    .map((id) => data.atlasById.get(id)).filter(Boolean);
  return [
    ...core.map((p) => `<a class="tag" href="#/herbs/${esc(p.id)}">${esc(p.english || p.local)}</a>`),
    ...atlas.map((a) => `<a class="tag" href="#/atlas/${esc(a.id)}"><i>${esc(a.binomial)}</i></a>`),
  ].join('');
}

/**
 * The record card. Finding and limitation always appear together.
 * opts: { compact, role, data }
 */
export function evidenceCard(r, opts = {}) {
  const data = opts.data;
  const tone = tierTone(r.tier);
  const herbName = r.herbNameEn || r.interactingAgentA || '';
  const heading = r.recordType === 'interaction_evidence'
    ? `${esc(r.interactingAgentA || '')} with ${esc(r.interactingAgentB || 'medicines')}`
    : esc(r.title || herbName);
  const sub = [r.herbNameTh, r.scientificName ? `<i>${esc(r.scientificName)}</i>` : '', r.populationOrModel && opts.compact ? '' : r.populationOrModel]
    .filter(Boolean).map((x, i) => (i === 1 ? x : esc(x)));
  const urls = r.sourceUrls || [];
  return `<article class="ev ev-${tone}" id="ev-${esc(r.id)}">
    <div class="ev-head">
      <span class="tier tier-${tone}" title="Evidence level as recorded: ${esc(r.evidenceLevel || r.tierLabel)}">${esc(r.tierLabel)}</span>
      ${opts.role === 'mentioned' ? '<span class="tag quiet">Mentioned in a formula or note</span>' : ''}
      <a class="ev-id" href="#/evidence/${esc(r.id)}">${esc(r.recordId)}</a>
    </div>
    <h4>${heading}</h4>
    ${sub.length ? `<p class="ev-sub">${sub.join('<br>')}</p>` : ''}
    ${r.recordType === 'interaction_evidence' ? `<dl class="ev-dl">
      ${r.interactionDirection ? `<div><dt>Effect</dt><dd>${esc(r.interactionDirection)}</dd></div>` : ''}
      ${r.mechanisticPathway ? `<div><dt>How</dt><dd>${esc(r.mechanisticPathway)}</dd></div>` : ''}
      ${r.interactionStatus ? `<div><dt>Status</dt><dd>${esc(r.interactionStatus)}</dd></div>` : ''}
    </dl>` : ''}
    ${r.productOrFormula ? `<p class="ev-formula">${esc(r.productOrFormula)}</p>` : ''}
    <div class="ev-pair">
      <div class="ev-find"><span class="ev-k">Finding</span><p>${esc(r.keyFindingOrCoverage || 'Not captured')}</p></div>
      <div class="ev-limit"><span class="ev-k">Limits</span><p>${esc(r.limitationsOrInterpretation || 'Not stated in the source row. Treat with care.')}</p></div>
    </div>
    ${r.markerOrActiveCompounds ? `<p class="ev-markers">Markers: ${esc(r.markerOrActiveCompounds)}</p>` : ''}
    ${r.analyticalChemistryMethods ? `<p class="ev-markers">Method: ${esc(r.analyticalChemistryMethods)}</p>` : ''}
    <div class="ev-foot">
      ${urls.length ? join(urls.slice(0, 2), (u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener">${i ? 'Second source' : esc(shortTitle(r.sourceTitle) || 'Source')}</a>`) : '<span class="note">No source link</span>'}
      ${r.doiOrIdentifier ? `<span class="note">${esc(r.doiOrIdentifier)}</span>` : ''}
      ${data && !opts.compact ? linkedHerbs(r, data) : ''}
    </div>
  </article>`;
}

function shortTitle(t) {
  if (!t) return '';
  return t.length > 70 ? `${t.slice(0, 67).trimEnd()}…` : t;
}

/** Panel listing curated records for a herb, used by Herb Explorer, Atlas and Research. */
export function curatedPanel(data, keys, opts = {}) {
  const list = recordsFor(data, keys);
  if (!list.length) {
    return opts.quiet ? '' : `<section class="panel curated"><h3>Curated Thai evidence</h3>
      <p class="note">No record in the curated Thai evidence file names this plant. That means not captured, not that there is no evidence.</p></section>`;
  }
  const subject = list.filter((x) => x.role === 'subject');
  const human = subject.filter((x) => x.rec.human).length;
  const inter = subject.filter((x) => x.rec.recordType === 'interaction_evidence').length;
  const shown = list.slice(0, opts.limit || 4);
  return `<section class="panel curated">
    <div class="panel-head"><h3>Curated Thai evidence</h3>
      <a href="#/evidence/herb:${esc(keys.core || keys.atlas)}">All ${list.length} in the Evidence library</a></div>
    <p class="note">${subject.length} record${subject.length === 1 ? '' : 's'} about this plant: ${human} in people${inter ? `, ${inter} on interactions with medicines` : ''}.
      ${list.length > subject.length ? `${list.length - subject.length} more mention it inside a formula.` : ''}</p>
    <div class="ev-list">${join(shown, (x) => evidenceCard(x.rec, { compact: true, role: x.role, data }))}</div>
  </section>`;
}
