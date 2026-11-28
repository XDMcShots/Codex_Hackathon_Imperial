// Batch grading against a herb's band thresholds. Pure functions.

/**
 * Turn thresholds [20, 50, 100] into bands:
 * below 20, 20+, 50+, 100+  (level 0 = below the lowest grade).
 */
export function bandsFor(scheme) {
  const t = scheme.bands;
  const bands = [{ level: 0, label: 'Below grade', min: 0, max: t[0] }];
  t.forEach((min, i) => {
    bands.push({ level: i + 1, label: `${scheme.code} ${min}+`, min, max: t[i + 1] ?? Infinity });
  });
  return bands;
}

/** The band a measured value falls in. Non-numbers and negatives count as below grade. */
export function gradeFor(value, scheme) {
  const v = Number(value);
  const bands = bandsFor(scheme);
  if (!Number.isFinite(v) || v < 0) return bands[0];
  return bands.find((b) => v >= b.min && v < b.max) || bands[bands.length - 1];
}

export function rangeLabel(band, unit) {
  if (band.level === 0) return `under ${band.max} ${unit}`;
  if (band.max === Infinity) return `${band.min}+ ${unit}`;
  return `${band.min} to <${band.max} ${unit}`;  // lower-inclusive, upper-exclusive
}
