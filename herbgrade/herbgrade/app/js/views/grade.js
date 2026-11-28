// Grade a batch: the front page. Enter a lab result for one lot and see which example band it falls in,
// on the jar's seal and the trace printed on its label. Bands and markers are demo values, not specifications.
import { esc, join, options, plantName, botanicalNameHtml } from '../lib/dom.js';
import { bandsFor, gradeFor, rangeLabel } from '../lib/grading.js';

export const title = 'Grade a batch';

function current({ data, state }) {
  const s = state.grade;
  const scheme = data.grading.schemes[s.herb];
  const plant = data.plantById.get(s.herb);
  return { s, scheme, plant, unit: data.grading.unit, band: gradeFor(s.value, scheme) };
}

function bandsHtml(c) {
  const { scheme, unit, band } = current(c);
  return `<ol class="grade-steps" aria-label="Example grading cutoffs">${join(bandsFor(scheme), (b) => `
    <li class="grade-step ${b.level === band.level ? 'on' : ''}"><span>${esc(b.level === 0 ? 'Below the first cutoff' : `Band ${b.label}`)}</span>
      <strong>${esc(rangeLabel(b, unit))}</strong>${b.level === band.level ? '<span class="grade-step-current">This batch falls here</span>' : ''}</li>`)}</ol>`;
}

/** Simple string hash, so each lot gets its own (decorative) code pattern and trace noise. */
function hash(str) {
  let h = 2166136261;
  for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed) {
  let x = seed || 1;
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return ((x >>> 0) % 10000) / 10000; };
}

/** The HPLC trace printed on the label: a few minor peaks plus the marker peak, whose height follows the result. */
function labelTrace(value, scheme, lot, x0, y0, w, h) {
  const top = scheme.bands[scheme.bands.length - 1] * 1.25;
  const v = Math.max(0, Math.min(1, (Number(value) || 0) / top));
  const r = rng(hash(lot));
  const peaks = [[0.12, 0.18 + r() * 0.12], [0.24, 0.1 + r() * 0.1], [0.38, 0.22 + r() * 0.14], [0.78, 0.12 + r() * 0.1], [0.88, 0.06 + r() * 0.08]];
  const marker = [0.58, Math.max(0.03, v)];
  const all = [...peaks, marker];
  const pts = [];
  for (let i = 0; i <= 120; i++) {
    const x = i / 120;
    let y = 0.015 * Math.sin(i * 1.7) * r();
    for (const [c, a] of all) y += a * Math.exp(-0.5 * ((x - c) / 0.018) ** 2);
    pts.push([x0 + x * w, y0 + h - Math.min(1, y) * h]);
  }
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
  const mx = x0 + marker[0] * w;
  const my = y0 + h - marker[1] * h;
  const seg = pts.filter(([x]) => Math.abs(x - mx) < w * 0.05);
  const fill = `${seg.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')}L${seg.at(-1)[0].toFixed(1)} ${y0 + h}L${seg[0][0].toFixed(1)} ${y0 + h}Z`;
  return { d, fill, mx, my };
}

/** A decorative 2D code pattern with finder squares. It is not a scannable QR code. */
function codePattern(seed, size = 96) {
  const n = 21;
  const cell = size / n;
  const r = rng(seed);
  const finder = (x, y) => `<rect x="${x * cell}" y="${y * cell}" width="${7 * cell}" height="${7 * cell}" fill="#1D2C55"/>
    <rect x="${(x + 1) * cell}" y="${(y + 1) * cell}" width="${5 * cell}" height="${5 * cell}" fill="#F7F9F4"/>
    <rect x="${(x + 2) * cell}" y="${(y + 2) * cell}" width="${3 * cell}" height="${3 * cell}" fill="#1D2C55"/>`;
  const inFinder = (i, j) => (i < 8 && j < 8) || (i > n - 9 && j < 8) || (i < 8 && j > n - 9);
  let cells = '';
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (!inFinder(i, j) && r() > 0.52) cells += `<rect x="${(i * cell).toFixed(2)}" y="${(j * cell).toFixed(2)}" width="${cell.toFixed(2)}" height="${cell.toFixed(2)}"/>`;
  }
  return `<svg viewBox="0 0 ${size} ${size}" role="img" aria-label="Demo code pattern for this lot"><rect width="${size}" height="${size}" fill="#F7F9F4"/>
    <g fill="#1D2C55">${cells}</g>${finder(0, 0)}${finder(n - 7, 0)}${finder(0, n - 7)}</svg>`;
}

function jarSVG(c) {
  const { s, scheme, plant, unit, band } = current(c);
  const balm = /balm/i.test(scheme.product);
  const fill = balm ? ['#F3D27A', '#E2B348', '#C98F22'] : ['#F2B33D', '#D98A10', '#9A5406'];
  const t = labelTrace(s.value, scheme, s.lot, 92, 270, 122, 48);
  const titleSize = Math.min(22, Math.floor(330 / Math.max(8, scheme.product.length)));
  const graded = band.level > 0;
  const seal = graded ? `${band.min}+` : 'None';
  return `<svg class="jar" viewBox="0 0 360 470" role="img" aria-label="${esc(scheme.product)} jar, ${graded ? `grade ${esc(band.label)}` : 'below grade'}, lot ${esc(s.lot)}">
    <defs>
      <linearGradient id="glass" x1="0" x2="1"><stop offset="0" stop-color="${fill[2]}"/><stop offset=".18" stop-color="${fill[1]}"/><stop offset=".5" stop-color="${fill[0]}"/><stop offset=".82" stop-color="${fill[1]}"/><stop offset="1" stop-color="${fill[2]}"/></linearGradient>
      <linearGradient id="lid" x1="0" x2="1"><stop offset="0" stop-color="#6E5418"/><stop offset=".25" stop-color="#D8B65A"/><stop offset=".45" stop-color="#F6E3A1"/><stop offset=".7" stop-color="#B58C2C"/><stop offset="1" stop-color="#5E4612"/></linearGradient>
      <linearGradient id="paper" x1="0" x2="1"><stop offset="0" stop-color="#D9DED2"/><stop offset=".12" stop-color="#F7F9F4"/><stop offset=".85" stop-color="#F3F6EF"/><stop offset="1" stop-color="#CDD3C6"/></linearGradient>
      <linearGradient id="depth" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".18"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#3A1C00" stop-opacity=".35"/></linearGradient>
      <linearGradient id="shine" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
      <clipPath id="body"><path d="M60 118 Q60 96 84 92 H276 Q300 96 300 118 V420 Q300 452 268 456 H92 Q60 452 60 420Z"/></clipPath>
    </defs>
    <!-- lid -->
    <rect x="70" y="36" width="220" height="62" rx="10" fill="url(#lid)"/>
    <g stroke="#5E4612" stroke-opacity=".35" stroke-width="1.2">${join(Array.from({ length: 36 }, (_, i) => 76 + i * 6), (x) => `<line x1="${x}" y1="42" x2="${x}" y2="92"/>`)}</g>
    <rect x="70" y="36" width="220" height="8" rx="4" fill="#F9EDC0" opacity=".55"/>
    <rect x="66" y="92" width="228" height="10" rx="4" fill="#4E3A0E"/>
    <!-- glass and honey -->
    <path d="M60 118 Q60 96 84 92 H276 Q300 96 300 118 V420 Q300 452 268 456 H92 Q60 452 60 420Z" fill="url(#glass)"/>
    <g clip-path="url(#body)">
      <rect x="60" y="92" width="240" height="370" fill="url(#depth)"/>
      <ellipse cx="180" cy="126" rx="124" ry="10" fill="${fill[0]}" opacity=".7"/>
      <rect x="60" y="100" width="240" height="24" fill="#fff" opacity=".12"/>
      ${balm ? '' : join([[120, 380, 3], [214, 410, 2.2], [246, 170, 2.6], [104, 200, 1.8], [256, 360, 1.6]], ([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" opacity=".35"/>`)}
    </g>
    <!-- label -->
    <path d="M72 168 Q180 158 288 168 V352 Q180 342 72 352Z" fill="url(#paper)"/>
    <path d="M72 168 Q180 158 288 168" fill="none" stroke="#1D2C55" stroke-width="3"/>
    <path d="M72 352 Q180 342 288 352" fill="none" stroke="#1D2C55" stroke-width="3"/>
    <text x="96" y="196" class="lbl-text" font-size="11" fill="#4B5A7C">HerbGrade, Thailand. Demo lot</text>
    <text x="96" y="222" class="lbl-title" font-size="${titleSize}">${esc(scheme.product)}</text>
    <text x="96" y="240" class="lbl-text" font-size="11.5" font-style="italic" fill="#4B5A7C">${esc(plant.binomial)}</text>
    <!-- seal -->
    <g transform="translate(250 296)">
      <circle r="31" fill="${graded ? '#E3A21A' : '#C9CFC3'}"/>
      <circle r="26" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="1.5" stroke-dasharray="2 3"/>
      <text text-anchor="middle" y="-6" class="lbl-text" font-size="10">${esc(scheme.code)}</text>
      <text text-anchor="middle" y="13" class="lbl-title" font-size="${seal.length > 5 ? 13 : 17}">${esc(seal)}</text>
    </g>
    <!-- printed trace -->
    <line x1="92" y1="318" x2="214" y2="318" stroke="#AEB8AA" stroke-width="1"/>
    <path class="peak-marker" d="${t.fill}" fill="#E3A21A" opacity=".85"/>
    <path d="${t.d}" fill="none" stroke="#1D2C55" stroke-width="1.4" stroke-linejoin="round"/>
    <text x="${t.mx.toFixed(1)}" y="${Math.max(262, t.my - 6).toFixed(1)}" text-anchor="middle" class="lbl-text" font-size="9.5" fill="#4B5A7C">${esc(String(plant.marker).split('/')[0].trim())}</text>
    <text x="96" y="338" class="lbl-text" font-size="10.5" fill="#4B5A7C">Lot ${esc(String(s.lot).slice(0, 18))}, ${esc(s.value)} ${esc(unit)}</text>
    <!-- glass highlights -->
    <path d="M78 130 Q74 280 80 430" stroke="url(#shine)" stroke-width="14" fill="none" opacity=".7"/>
    <path d="M276 140 Q282 260 278 420" stroke="#fff" stroke-opacity=".25" stroke-width="4" fill="none"/>
  </svg>`;
}

function resultHtml(c) {
  const { s, scheme, plant, unit, band } = current(c);
  const directDishes = plant.dishes.filter((l) => l.source === 'ingredient' || l.source === 'plant_db')
    .map((l) => c.data.dishById.get(l.dish).name);
  const kitchen = directDishes.length
    ? `Used in ${directDishes.slice(0, 3).join(', ')}${directDishes.length > 3 ? ` and ${directDishes.length - 3} more dishes` : ''}.`
    : `${(plant.foodPreparation || 'Traditional Thai food plant').replace(/[.\s]+$/, '')}.`;
  const method = plant.curated?.markerEvidence?.[0];
  return `<div class="shelf">${jarSVG(c)}</div>
    <div class="scan" aria-live="polite">
      ${codePattern(hash(s.lot))}
      <div>
        <div class="row" style="justify-content:space-between"><strong>${band.level === 0 ? 'Below the lowest band' : `Example band ${esc(band.label)}`}</strong><span class="badge amber">Demo</span></div>
        <p class="note">Lot ${esc(s.lot)}: ${esc(s.value)} ${esc(unit)} of ${esc(plant.marker)}, as entered. In a live system the code would open this lot's certificate.</p>
        <div class="meta" style="margin-top:10px">
          <div><div class="k">Herb</div>${esc(plantName(plant))}, ${botanicalNameHtml(plant.botanical)}</div>
          <div><div class="k">Origin</div>Not entered</div>
          <div><div class="k">Lab and method</div>${method ? `Method on file: ${esc(method.method.split(';')[0])}` : 'Not entered'}</div>
          <div><div class="k">Certificate</div>Not connected in prototype</div>
        </div>
        <p class="note" style="margin-top:8px">${esc(kitchen)} This shows a proposed compound level. It does not establish potency, a health effect or a certified grade.</p>
      </div>
    </div>`;
}

function methodHtml(plant) {
  const ev = plant.curated?.markerEvidence || [];
  if (!ev.length) {
    return `<div class="method"><div class="k">Assay method</div>No marker method in the curated evidence file yet. Validate one before grading for sale.</div>`;
  }
  return `<div class="method"><div class="k">Assay method on file</div>
    ${join(ev.slice(0, 2), (m) => `<p style="margin-top:4px">${esc(m.method)} for ${esc(m.markers.replace(/;?\s*ester artifacts/i, ''))}, in ${esc(m.context)}.
      <a href="#/evidence/${esc(m.record)}">Record ${esc(m.record)}</a></p>`)}</div>`;
}

function nextStepsHtml(c, plant, scheme) {
  const ev = c.data.evidence ? (c.data.evidence.byCore[plant.id] || []).length : 0;
  return `<section class="next-steps" aria-label="Next steps">
    <a class="next" href="#/research/${esc(plant.id)}"><span class="next-k">Next</span><strong>Check the research on ${esc(plantName(plant))}</strong>
      <span class="note">Published studies, ongoing trials and who is researching it</span></a>
    <a class="next" href="#/evidence/herb:${esc(plant.id)}"><span class="next-k">Then</span><strong>Hand-checked Thai evidence</strong>
      <span class="note">${ev ? `${ev} record${ev === 1 ? '' : 's'} on file, with their limits` : 'Interactions with medicines and what is on file'}</span></a>
    <a class="next" href="#/markets/${esc(plant.id)}"><span class="next-k">Then</span><strong>Where ${esc(scheme.product)} could sell</strong>
      <span class="note">Fit and regulatory route in 8 markets</span></a>
  </section>`;
}

export function render(c) {
  const { s, scheme, plant, unit } = current(c);
  const herbs = Object.keys(c.data.grading.schemes).map((id) => [id, `${plantName(c.data.plantById.get(id))}: ${c.data.grading.schemes[id].product}`]);
  return `
    <header class="page-head"><h1>Grade a product batch<span class="th" lang="th">ให้เกรดผลิตภัณฑ์ตามสารสำคัญ</span></h1>
      <p>The manuka model for Thai herbs: measure one marker compound in every lot and grade it. Enter a lab result and the jar's seal and the trace printed on its label update.
        This helps a supplier and a buyer discuss a future specification. It is not a certified grade.</p></header>
    <div class="grade">
      <div class="card lot">
        <label>Herb and product
          <select class="select" data-change="herb">${options(herbs, s.herb)}</select></label>
        <label>Lot ID
          <input class="input" type="text" value="${esc(s.lot)}" data-input="lot"></label>
        <label>Amount of ${esc(plant.marker)} in the finished product (${esc(unit)})
          <input class="input" type="number" min="0" step="any" value="${esc(s.value)}" data-input="value" style="font-family:var(--display);font-size:20px;font-weight:600"></label>
        <div><div class="note" style="font-weight:600;margin-bottom:6px">Example cutoffs, not validated</div>
          <div id="grade-bands">${bandsHtml(c)}</div></div>
        ${methodHtml(plant)}
      </div>
      <div id="grade-result">${resultHtml(c)}</div>
    </div>
    ${nextStepsHtml(c, plant, scheme)}
    <section class="panel grade-explainer" aria-label="What is a marker compound?">
      <div class="explain-cols">
        <div><h3>What is a marker compound?</h3>
          <p>A named chemical that a lab can measure in a product, shown here as milligrams per kilogram of finished product. It helps compare batches for consistency.
            It may not be the main active ingredient, and measuring it does not prove a health benefit.</p></div>
        <div><h3>What this demo leaves out</h3>
          <p>The compound choices and cutoffs are placeholders. A real buyer specification needs an agreed product and sample basis, a validated analytical method,
            and evidence that the compound suits the purpose. For ${esc(plantName(plant))} the prototype proposes ${esc(plant.marker)} for ${esc(scheme.product)}.
            The marker is set in config/plants_extra.json${plant.markerSource ? ` or taken from evidence record ${esc(plant.markerSource)}` : ''}; the cutoffs in config/grading.json.</p></div>
      </div>
    </section>`;
}

export const parts = { 'grade-result': resultHtml, 'grade-bands': bandsHtml };

export const inputs = {
  value: (el, c) => { c.state.grade.value = el.value; c.refresh('grade-result'); c.refresh('grade-bands'); },
  lot: (el, c) => { c.state.grade.lot = el.value; c.refresh('grade-result'); },
};

export const changes = {
  herb: (el, c) => {
    const s = c.state.grade;
    s.herb = el.value;
    // Start at the middle band of the new scheme so the demo shows a grade.
    s.value = c.data.grading.schemes[s.herb].bands[1];
    c.rerender();
  },
};
