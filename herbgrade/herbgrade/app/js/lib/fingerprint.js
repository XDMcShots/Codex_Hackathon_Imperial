// The research fingerprint: a plant's PHARM research across the 17 health areas, drawn as a
// chromatogram trace (one Gaussian peak per area, always in the same order) so any two plants
// can be compared at a glance. Pure string output: works in the browser and in Node tests.

export const AREA_ORDER = ['respiratory', 'digestive', 'liver', 'skin', 'inflammation', 'infection', 'viral', 'metabolic',
  'cardio', 'brain', 'cancer', 'oral', 'kidney', 'antioxidant', 'reproductive', 'bone', 'eye'];

export const AREA_SHORT = {
  respiratory: 'Lungs', digestive: 'Gut', liver: 'Liver', skin: 'Skin', inflammation: 'Pain', infection: 'Microbes',
  viral: 'Viruses', metabolic: 'Sugar & fats', cardio: 'Heart', brain: 'Brain', cancer: 'Cancer', oral: 'Mouth',
  kidney: 'Kidney', antioxidant: 'Ageing', reproductive: 'Hormones', bone: 'Bones', eye: 'Eyes',
};

/** Peak heights 0-1, square-root scaled against the plant's own top area (or `max`), so each trace shows its shape. */
export function peakHeights(areaRefs, max, scale = 'sqrt') {
  const top = max || Math.max(1, ...AREA_ORDER.map((a) => areaRefs[a] || 0));
  const fn = scale === 'sqrt' ? Math.sqrt : Math.log1p;
  return AREA_ORDER.map((a) => (top > 0 ? fn(areaRefs[a] || 0) / fn(top) : 0));
}

/** Sampled trace: sum of Gaussians centred on each area slot. Returns [[x, y], ...] in 0-1 space. */
export function trace(heights, samples = 170, width = 0.32) {
  const n = heights.length;
  const pts = [];
  for (let i = 0; i <= samples; i++) {
    const x = i / samples;
    const pos = x * n - 0.5;
    let y = 0;
    for (let k = 0; k < n; k++) {
      const d = (pos - k) / width;
      y += heights[k] * Math.exp(-0.5 * d * d);
    }
    pts.push([x, Math.min(1, y)]);
  }
  return pts;
}

const f = (v) => Math.round(v * 10) / 10;

/**
 * SVG markup for a fingerprint.
 * opts: { w, h, max, highlight (area id), baseline (bool), label (aria text), className, pad }
 */
export function fingerprintSVG(areaRefs, opts = {}) {
  const w = opts.w || 180;
  const h = opts.h || 36;
  const pad = opts.pad ?? 2;
  const heights = peakHeights(areaRefs || {}, opts.max);
  const pts = trace(heights, 170, 0.28);
  const X = (x) => f(pad + x * (w - 2 * pad));
  const Y = (y) => f(h - pad - y * (h - 2 * pad));
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x)} ${Y(y)}`).join('');
  const area = `${line}L${X(1)} ${Y(0)}L${X(0)} ${Y(0)}Z`;
  let hi = '';
  const idx = opts.highlight ? AREA_ORDER.indexOf(opts.highlight) : -1;
  if (idx >= 0) {
    // the selected area's slot, filled in turmeric
    const n = AREA_ORDER.length;
    const x0 = idx / n;
    const x1 = (idx + 1) / n;
    const seg = pts.filter(([x]) => x >= x0 && x <= x1);
    if (seg.length > 1) {
      const d = seg.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x)} ${Y(y)}`).join('');
      hi = `<path class="fp-hi" d="${d}L${X(seg.at(-1)[0])} ${Y(0)}L${X(seg[0][0])} ${Y(0)}Z"/>`;
    }
  }
  const label = opts.label || 'Research fingerprint across 17 health areas';
  return `<svg class="fp ${opts.className || ''}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${label}" preserveAspectRatio="none">`
    + `<path class="fp-fill" d="${area}"/>${hi}`
    + (opts.baseline === false ? '' : `<line class="fp-base" x1="${X(0)}" y1="${Y(0)}" x2="${X(1)}" y2="${Y(0)}"/>`)
    + `<path class="fp-line" d="${line}"/></svg>`;
}

/** Text summary of the strongest areas, for screen readers and tooltips. */
export function fingerprintSummary(areaRefs, labels, n = 3) {
  const top = AREA_ORDER.filter((a) => areaRefs[a]).sort((a, b) => areaRefs[b] - areaRefs[a]).slice(0, n);
  return top.length ? `Most research on ${top.map((a) => (labels[a] || a).toLowerCase()).join(', ')}` : 'No health research listed';
}

/** Large chromatogram for the Opportunity Finder: totals per area, selected area in turmeric. */
export function chromatogramSVG(areaRefs, highlight) {
  const w = 1000;
  const h = 180;
  const heights = peakHeights(areaRefs, 0, 'sqrt');
  const pts = trace(heights, 400, 0.26);
  const X = (x) => f(x * w);
  const Y = (y) => f(h - 6 - y * (h - 16));
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x)} ${Y(y)}`).join('');
  const n = AREA_ORDER.length;
  const idx = AREA_ORDER.indexOf(highlight);
  let hi = '';
  if (idx >= 0) {
    const seg = pts.filter(([x]) => x >= idx / n && x <= (idx + 1) / n);
    hi = `<path class="peak-hi" d="${seg.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x)} ${Y(y)}`).join('')}L${X(seg.at(-1)[0])} ${Y(0)}L${X(seg[0][0])} ${Y(0)}Z"/>`;
  }
  const grid = [0.25, 0.5, 0.75].map((g) => `<line x1="0" x2="${w}" y1="${Y(g)}" y2="${Y(g)}"/>`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="chroma-grad" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#1D2C55" stop-opacity=".16"/><stop offset="1" stop-color="#1D2C55" stop-opacity="0"/></linearGradient></defs>
    <g class="grid">${grid}<line x1="0" x2="${w}" y1="${Y(0)}" y2="${Y(0)}" style="stroke:#B7C3B4"/></g>
    <path class="under" d="${line}L${w} ${Y(0)}L0 ${Y(0)}Z"/>${hi}<path class="trace" d="${line}" vector-effect="non-scaling-stroke"/></svg>`;
}

/** Labels under a large fingerprint: only the top areas, placed under their own peaks. */
export function fingerprintLabels(areaRefs, n = 4) {
  const top = new Set(AREA_ORDER.filter((a) => areaRefs[a]).sort((a, b) => areaRefs[b] - areaRefs[a]).slice(0, n));
  return `<div class="fp-labels" aria-hidden="true">${AREA_ORDER.map((a) => `<span>${top.has(a) ? AREA_SHORT[a] : ''}</span>`).join('')}</div>`;
}
