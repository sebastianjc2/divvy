// Pure ledger logic: money helpers, splitting, balances and settlement.
// All amounts are stored as integers in the currency's minor unit (e.g. cents)
// so that nothing ever drifts because of floating point.

const digitsCache = new Map();

/** Number of minor-unit digits for a currency (USD → 2, JPY → 0, KWD → 3). */
export function currencyDigits(cur) {
  if (!digitsCache.has(cur)) {
    let d = 2;
    try {
      d = new Intl.NumberFormat('en', { style: 'currency', currency: cur })
        .resolvedOptions().maximumFractionDigits;
    } catch { /* unknown code → assume 2 */ }
    digitsCache.set(cur, d);
  }
  return digitsCache.get(cur);
}

export const toMinor = (major, cur) => Math.round(Number(major) * 10 ** currencyDigits(cur));
export const toMajor = (minor, cur) => minor / 10 ** currencyDigits(cur);

export function formatMoney(minor, cur, opts = {}) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, ...opts })
      .format(toMajor(minor, cur));
  } catch {
    return `${toMajor(minor, cur).toFixed(currencyDigits(cur))} ${cur}`;
  }
}

/** Plain number string for an input field, e.g. 1999 USD → "19.99". */
export const minorToInput = (minor, cur) => toMajor(minor, cur).toFixed(currencyDigits(cur));

/**
 * Split an integer `total` across `weights` ([{id, w}]) proportionally,
 * using largest-remainder rounding so the parts always add up exactly.
 */
export function distribute(total, weights) {
  const out = {};
  const W = weights.reduce((s, x) => s + Math.max(0, x.w), 0);
  if (!weights.length) return out;
  if (W <= 0) { weights.forEach(x => { out[x.id] = 0; }); return out; }
  let assigned = 0;
  const parts = weights.map((x, i) => {
    const raw = (total * Math.max(0, x.w)) / W;
    const fl = Math.floor(raw);
    assigned += fl;
    return { id: x.id, fl, frac: raw - fl, i };
  });
  let rem = total - assigned;
  [...parts].sort((a, b) => b.frac - a.frac || a.i - b.i).forEach(p => {
    if (rem > 0) { p.fl += 1; rem -= 1; }
  });
  parts.forEach(p => { out[p.id] = p.fl; });
  return out;
}

/**
 * Work out each participant's share of an expense.
 *
 *  mode 'amount'  – equal split; any person in `custom` has a fixed amount
 *                   (minor units) and the rest is shared equally by everyone else.
 *  mode 'percent' – same idea with percentages that must total 100.
 *  mode 'shares'  – proportional to `custom[id]` (defaults to 1 share each).
 *
 * Returns { split: {id: minor}, display: {id: value shown in the input},
 *           locked: Set, diff, error }.
 * `diff` > 0 means money still unassigned, < 0 means over-assigned.
 */
export function computeSplit({ total, participants, mode = 'amount', custom = {} }) {
  const res = { split: {}, display: {}, locked: new Set(), diff: 0, error: null };
  const ids = participants.slice();
  if (!ids.length) { res.error = 'Pick at least one person to split with.'; return res; }
  total = Math.max(0, Math.round(total || 0));

  if (mode === 'shares') {
    const weights = ids.map(id => ({ id, w: custom[id] == null ? 1 : Number(custom[id]) }));
    weights.forEach(x => { res.display[x.id] = x.w; if (custom[x.id] != null) res.locked.add(x.id); });
    if (weights.reduce((s, x) => s + Math.max(0, x.w), 0) <= 0) {
      res.error = 'Give at least one person a share.';
      return res;
    }
    res.split = distribute(total, weights);
    return res;
  }

  // 'amount' and 'percent' share the same "lock some, spread the rest" logic.
  const whole = mode === 'percent' ? 100 : total;
  const locked = ids.filter(id => custom[id] != null);
  const free = ids.filter(id => custom[id] == null);
  locked.forEach(id => res.locked.add(id));
  const lockedSum = locked.reduce((s, id) => s + Number(custom[id]), 0);
  const rest = whole - lockedSum;

  if (mode === 'amount') {
    locked.forEach(id => { res.split[id] = Math.round(Number(custom[id])); });
    if (free.length) {
      if (rest < 0) {
        free.forEach(id => { res.split[id] = 0; });
        res.diff = rest;
      } else {
        Object.assign(res.split, distribute(rest, free.map(id => ({ id, w: 1 }))));
      }
    } else {
      res.diff = rest;
    }
    ids.forEach(id => { res.display[id] = res.split[id]; });
    if (res.diff !== 0) res.error = res.diff > 0 ? 'unassigned' : 'over';
    return res;
  }

  // percent
  const pct = {};
  locked.forEach(id => { pct[id] = Number(custom[id]); });
  if (free.length) {
    const each = Math.max(0, rest) / free.length;
    free.forEach(id => { pct[id] = each; });
  }
  const pctTotal = ids.reduce((s, id) => s + pct[id], 0);
  res.diff = Math.round((100 - pctTotal) * 100) / 100;
  ids.forEach(id => { res.display[id] = Math.round(pct[id] * 100) / 100; });
  if (Math.abs(res.diff) > 0.005) {
    res.error = res.diff > 0 ? 'unassigned' : 'over';
    ids.forEach(id => { res.split[id] = 0; });
    return res;
  }
  res.diff = 0;
  res.split = distribute(total, ids.map(id => ({ id, w: pct[id] })));
  return res;
}

/** Factor converting an expense's minor units into base-currency minor units. */
export function conversionFactor(expense, base) {
  if (!expense.currency || expense.currency === base) return 1;
  const rate = Number(expense.rate) || 0; // base units per 1 unit of expense currency
  return rate * 10 ** (currencyDigits(base) - currencyDigits(expense.currency));
}

/** Converted total of one expense in base minor units (sum of rounded shares). */
export function expenseInBase(expense, base) {
  const f = conversionFactor(expense, base);
  if (expense.split) {
    return Object.values(expense.split).reduce((s, v) => s + Math.round(v * f), 0);
  }
  return Math.round((expense.amount || 0) * f);
}

/**
 * Net balance per person in base minor units (positive = is owed money),
 * plus totals for display. Payments are stored as expenses with
 * type 'payment' (paidBy = sender, split = { receiver: amount }).
 */
export function computeBalances(members, expenses, base) {
  const stats = {};
  const ensure = id => (stats[id] ??= { balance: 0, paid: 0, share: 0, sent: 0, received: 0 });
  members.forEach(m => ensure(m.id));
  let tripTotal = 0;

  for (const e of expenses) {
    if (!e.split || !e.paidBy) continue;
    const f = conversionFactor(e, base);
    let credited = 0;
    for (const [id, amt] of Object.entries(e.split)) {
      const s = Math.round(amt * f);
      if (!s) continue;
      ensure(id).balance -= s;
      if (e.type === 'payment') stats[id].received += s;
      else stats[id].share += s;
      credited += s;
    }
    ensure(e.paidBy).balance += credited;
    if (e.type === 'payment') stats[e.paidBy].sent += credited;
    else { stats[e.paidBy].paid += credited; tripTotal += credited; }
  }
  return { stats, tripTotal };
}

/**
 * Fewest possible payments that settle every balance.
 *
 * Minimising the number of transfers is equivalent to splitting the people
 * into the largest number of groups whose balances sum to zero: a group of k
 * people can always be settled with k-1 payments, so the total is n - groups.
 * We find that partition exactly with a bitmask DP (fine for up to ~20 people
 * with a non-zero balance), then settle each group greedily.
 */
export function settle(balances) {
  const people = Object.entries(balances)
    .filter(([, v]) => Math.round(v) !== 0)
    .map(([id, v]) => ({ id, v: Math.round(v) }))
    .sort((a, b) => a.id < b.id ? -1 : 1);
  if (!people.length) return [];

  const groups = people.length <= 20 ? zeroSumGroups(people) : [people];
  const txs = [];
  for (const g of groups) txs.push(...greedy(g));
  return txs.sort((a, b) => b.amount - a.amount);
}

function zeroSumGroups(people) {
  const n = people.length;
  const N = 1 << n;
  const sum = new Float64Array(N);
  const dp = new Int8Array(N);
  for (let mask = 1; mask < N; mask++) {
    const low = mask & -mask;
    sum[mask] = sum[mask ^ low] + people[31 - Math.clz32(low)].v;
    let best = 0;
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) {
        const d = dp[mask ^ (1 << i)];
        if (d > best) best = d;
      }
    }
    dp[mask] = best + (sum[mask] === 0 ? 1 : 0);
  }
  // Walk back to recover an order whose zero-sum prefixes mark group edges.
  const order = [];
  let mask = N - 1;
  while (mask) {
    const z = sum[mask] === 0 ? 1 : 0;
    for (let i = 0; i < n; i++) {
      if ((mask & (1 << i)) && dp[mask ^ (1 << i)] + z === dp[mask]) {
        order.push(i);
        mask ^= 1 << i;
        break;
      }
    }
  }
  order.reverse();
  const groups = [];
  let cur = [], s = 0;
  for (const i of order) {
    cur.push(people[i]);
    s += people[i].v;
    if (s === 0) { groups.push(cur); cur = []; }
  }
  if (cur.length) groups.push(cur); // only if balances didn't sum to 0
  return groups;
}

function greedy(group) {
  const cred = group.filter(p => p.v > 0).map(p => ({ ...p }));
  const debt = group.filter(p => p.v < 0).map(p => ({ id: p.id, v: -p.v }));
  const txs = [];
  while (cred.length && debt.length) {
    cred.sort((a, b) => b.v - a.v);
    debt.sort((a, b) => b.v - a.v);
    const c = cred[0], d = debt[0];
    const amount = Math.min(c.v, d.v);
    txs.push({ from: d.id, to: c.id, amount });
    c.v -= amount; d.v -= amount;
    if (!c.v) cred.shift();
    if (!d.v) debt.shift();
  }
  return txs;
}

/** URL-safe random id (used for trips, people and expenses). */
export function randomId(len = 20) {
  const abc = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, b => abc[b % abc.length]).join('');
}
