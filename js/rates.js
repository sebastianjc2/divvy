// Exchange rates from open.er-api.com (free, no key). Cached for 12 hours.
const TTL = 12 * 60 * 60 * 1000;

export async function getRates(base) {
  const key = `divvy:rates:${base}`;
  try {
    const cached = JSON.parse(localStorage.getItem(key));
    if (cached && Date.now() - cached.fetchedAt < TTL) return cached;
  } catch { /* ignore */ }
  const res = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(base)}`);
  if (!res.ok) throw new Error('Rate service unavailable');
  const json = await res.json();
  if (json.result !== 'success') throw new Error('Rate service error');
  const data = { rates: json.rates, updated: json.time_last_update_utc, fetchedAt: Date.now() };
  localStorage.setItem(key, JSON.stringify(data));
  return data;
}

/** How many `base` units one unit of `cur` is worth, e.g. (EUR, USD) → 1.08. */
export async function rateFor(cur, base) {
  if (cur === base) return { rate: 1 };
  const data = await getRates(base);
  const r = data.rates[cur];
  if (!r) throw new Error(`No rate for ${cur}`);
  return { rate: roundRate(1 / r), updated: data.updated };
}

export function roundRate(x) {
  if (!x || !isFinite(x)) return 0;
  const digits = Math.max(4, 6 - Math.floor(Math.log10(Math.abs(x))) - 1);
  return Number(x.toFixed(Math.min(digits, 10)));
}
