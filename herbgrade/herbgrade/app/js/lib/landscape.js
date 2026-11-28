// "Who is researching this": big tech, research companies, leading universities and research institutes,
// with trials that are still running. Built from result.landscape (research/orgs.py).
import { esc, join } from './dom.js';

export const STATUS_LABEL = {
  RECRUITING: 'Recruiting',
  NOT_YET_RECRUITING: 'Starting soon',
  ACTIVE_NOT_RECRUITING: 'Running, not recruiting',
  ENROLLING_BY_INVITATION: 'Enrolling by invitation',
};

const n = (x) => Number(x || 0).toLocaleString();
const plural = (k, one, many) => `${n(k)} ${k === 1 ? one : many}`;

/** One-line summary for the panel head and the copied text summary. */
export function landscapeSummary(L, subjectLabel) {
  if (!L) return '';
  const t = L.totals;
  const named = L.groups.reduce((a, g) => a + g.orgs.length, 0);
  const parts = [];
  if (t.works) parts.push(`${n(t.works)} works on ${subjectLabel} in OpenAlex, ${n(t.recentWorks)} since ${L.recentFrom}`);
  parts.push(t.ongoingTrials ? `${plural(t.ongoingTrials, 'trial', 'trials')} still running` : 'no running trials found');
  parts.push(`${plural(named, 'listed organisation', 'listed organisations')} involved`);
  return `${parts.join('; ')}.`;
}

function trialLine(trials) {
  const lead = trials.filter((t) => t.role === 'Lead sponsor').length;
  const recruiting = trials.filter((t) => t.status === 'RECRUITING').length;
  const bits = [lead ? `leads ${lead}` : '', recruiting ? `${recruiting} recruiting` : ''].filter(Boolean);
  return `<span class="trial-status s-RECRUITING">In ${plural(trials.length, 'running trial', 'running trials')}</span>${bits.length ? ` <span class="note">${esc(bits.join(', '))}</span>` : ''}`;
}

function trialMeta(t) {
  const who = [t.sponsor && `Led by ${t.sponsor}`, t.collaborators.length && `with ${t.collaborators.join(', ')}`].filter(Boolean).join(' ');
  const phase = t.phases.length ? t.phases.join(', ').replace(/_/g, ' ').toLowerCase().replace(/phase(\d)/g, 'phase $1') : '';
  const facts = [phase, t.enrollment && `${t.enrollment} people`, t.start && `starts ${t.start}`].filter(Boolean).join(', ');
  return [who, facts && facts[0].toUpperCase() + facts.slice(1)].filter(Boolean).join('. ') + '.';
}

function orgHtml(o, recentFrom) {
  const facts = [];
  if (o.works) facts.push(`${plural(o.works, 'work', 'works')}${o.recentWorks ? `, ${n(o.recentWorks)} since ${recentFrom}` : ''}`);
  else if (o.recentWorks) facts.push(`${n(o.recentWorks)} works since ${recentFrom}`);
  if (o.paperCount) facts.push(`${plural(o.paperCount, 'paper', 'papers')} in this search`);
  return `<li class="org ${o.active ? 'active' : ''}">
    <div class="org-name">${o.active ? '<span class="live-dot" title="Active now: recent work or a running trial"></span>' : ''}${esc(o.name)}${o.thai ? ' <span class="tag">Thai</span>' : ''}</div>
    ${facts.length ? `<div class="note">${esc(facts.join('. '))}</div>` : ''}
    ${o.trials.length ? `<div class="org-trials">${trialLine(o.trials)} ${join(o.trials.slice(0, 4), (t) => `<a href="${esc(t.url || '#')}" target="_blank" rel="noopener" title="${esc(t.title)}">${esc(t.nct)}</a>`)}</div>` : ''}
    ${o.paperCount ? `<button class="linkish" data-action="orgFilter" data-value="${esc(o.name)}">Show its papers here</button>` : ''}
  </li>`;
}

const EMPTY = {
  tech: 'No big tech lab appears on papers or running trials about this subject.',
  companies: 'No listed research company appears on papers or running trials about this subject.',
  universities: 'No listed university appears in these results.',
  institutes: 'No listed research institute appears in these results.',
};

export function landscapeHtml(L, subjectLabel) {
  if (!L) return '';
  const failed = Object.values(L.status || {}).filter((s) => !s.ok);
  const trials = L.ongoingTrials || [];
  return `<section class="card pad landscape" aria-labelledby="land-h">
    <div class="panel-head"><h3 id="land-h">Who is researching ${esc(subjectLabel)}</h3><span class="note"><span class="live-dot" aria-hidden="true"></span> marks work since ${L.recentFrom} or a running trial</span></div>
    <p class="sub">${esc(landscapeSummary(L, subjectLabel))}</p>
    ${failed.length ? `<div class="callout">Some lookups failed, so this picture is partial: ${esc(failed.map((s) => s.name).join(', '))}.</div>` : ''}
    ${trials.length ? `<div class="ongoing">
      <h4>Research under way now</h4>
      <ul class="ongoing-list">${join(trials.slice(0, 8), (t) => `<li>
        <span class="trial-status s-${esc(t.status)}">${esc(STATUS_LABEL[t.status] || t.status)}</span>
        <div><a href="${esc(t.url || '#')}" target="_blank" rel="noopener">${esc(t.title)}</a>
          <div class="note">${esc(trialMeta(t))}</div>
          ${t.orgs.length ? `<div class="row" style="gap:4px;margin-top:4px">${join(t.orgs, (o) => `<span class="tag">${esc(o)}</span>`)}</div>` : ''}</div>
      </li>`)}</ul>
      ${trials.length > 8 ? `<p class="note">${trials.length - 8} more running trials on ClinicalTrials.gov.</p>` : ''}
    </div>` : ''}
    <div class="org-groups">${join(L.groups, (g) => `<div class="org-group g-${esc(g.id)}">
      <h4>${esc(g.label)}<span class="th" lang="th">${esc(g.thai)}</span></h4>
      ${g.orgs.length ? `<ul class="org-list">${join(g.orgs.slice(0, 8), (o) => orgHtml(o, L.recentFrom))}</ul>${g.orgs.length > 8 ? `<p class="note">${g.orgs.length - 8} more.</p>` : ''}`
        : `<p class="note">${EMPTY[g.id] || 'None found.'}</p>`}
    </div>`)}</div>
    ${L.mostActive.length || L.otherCompanies.length ? `<details class="more-orgs"><summary>Most active institutions overall, and other companies</summary>
      <div class="more-cols">
        ${L.mostActive.length ? `<div><h4>Most works on ${esc(subjectLabel)}</h4><table class="mini"><thead><tr><th>Institution</th><th class="num">Works</th><th class="num">Since ${L.recentFrom}</th></tr></thead>
          <tbody>${join(L.mostActive, (m) => `<tr><td>${esc(m.name)}${m.thai ? ' <span class="tag">Thai</span>' : ''}</td><td class="num">${n(m.works)}</td><td class="num">${n(m.recentWorks)}</td></tr>`)}</tbody></table></div>` : ''}
        ${L.otherCompanies.length ? `<div><h4>Other companies publishing on it</h4><table class="mini"><thead><tr><th>Company</th><th class="num">Works</th><th class="num">Since ${L.recentFrom}</th></tr></thead>
          <tbody>${join(L.otherCompanies, (m) => `<tr><td>${esc(m.name)}</td><td class="num">${n(m.works)}</td><td class="num">${n(m.recentWorks)}</td></tr>`)}</tbody></table></div>` : ''}
      </div></details>` : ''}
    <p class="note fine">An organisation is listed when its people are authors on works about ${esc(subjectLabel)} (OpenAlex), on the papers in this search, or when it sponsors or collaborates on a trial that is still running (ClinicalTrials.gov).
      Being listed says nothing about what the research found, and is not an endorsement. Counts roll several OpenAlex institutions into one organisation, so they are approximate.
      The organisation list is in config/research_orgs.json.</p>
  </section>`;
}
