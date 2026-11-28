// Market Matcher: evaluates the data-driven rules in markets.json. Pure functions.

/** Does a rule's `when` clause match this herb and form? */
export function matches(when, herbId, form) {
  if (when.form && when.form !== form) return false;
  if (when.herbIn && !when.herbIn.includes(herbId)) return false;
  if (when.herbNotIn && when.herbNotIn.includes(herbId)) return false;
  return true;
}

/** First matching rule for one market. */
export function fitFor(market, herbId, form) {
  const rule = market.rules.find((r) => matches(r.when || {}, herbId, form));
  return rule ? { fit: rule.fit, why: rule.why } : { fit: 'Later', why: 'No rule matched.' };
}

/** All markets with their fit, sorted best first, then by priority. */
export function rankMarkets(config, herbId, form) {
  const order = config.fitOrder;
  return config.markets
    .map((m) => ({ ...m, ...fitFor(m, herbId, form) }))
    .sort((a, b) => order.indexOf(a.fit) - order.indexOf(b.fit) || a.priority - b.priority);
}
