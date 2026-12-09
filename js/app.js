import { createStore } from './store.js';
import {
  computeSplit, computeBalances, settle, expenseInBase, conversionFactor,
  formatMoney, toMinor, minorToInput, currencyDigits, randomId, cleanTrip, cleanExpense,
} from './ledger.js';
import { rateFor } from './rates.js';

// ---------------------------------------------------------------------------
// Helpers
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayISO = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const parseNum = s => { const n = parseFloat(String(s).replace(/[^\d.,-]/g, '').replace(',', '.')); return isFinite(n) ? n : NaN; };

const COMMON = ['USD', 'EUR', 'GBP', 'CAD', 'MXN', 'JPY', 'AUD', 'CHF', 'COP', 'DOP', 'CRC', 'BRL', 'PEN', 'ARS', 'CLP', 'THB', 'INR', 'KRW', 'CNY', 'SEK', 'NOK', 'DKK', 'ISK', 'CZK', 'PLN', 'HUF', 'TRY', 'NZD', 'SGD', 'HKD', 'PHP', 'IDR', 'VND', 'AED', 'MAD', 'EGP', 'ZAR'];
const ALL = (() => { try { return Intl.supportedValuesOf('currency'); } catch { return COMMON; } })();
const currencyName = (() => {
  let dn; try { dn = new Intl.DisplayNames(undefined, { type: 'currency' }); } catch { /* old browser */ }
  return c => { try { return dn ? dn.of(c) : c; } catch { return c; } };
})();
function currencyOptions(selected) {
  const opt = c => `<option value="${c}" ${c === selected ? 'selected' : ''}>${c} — ${esc(currencyName(c))}</option>`;
  const rest = ALL.filter(c => !COMMON.includes(c));
  return `<optgroup label="Common">${COMMON.map(opt).join('')}</optgroup><optgroup label="All currencies">${rest.map(opt).join('')}</optgroup>`;
}
function currencySymbol(cur) {
  try {
    const p = new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol' }).formatToParts(0);
    return p.find(x => x.type === 'currency')?.value || cur;
  } catch { return cur; }
}

const PALETTE = ['#0f766e', '#c2410c', '#1d4ed8', '#b45309', '#be123c', '#4d7c0f', '#0e7490', '#a16207', '#9f1239', '#15803d', '#334155', '#7c2d12'];
function colorFor(id) { let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; }
const initials = name => (name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
const avatar = (m, size = '') => `<span class="avatar ${size}" style="--c:${colorFor(m?.id)}" aria-hidden="true">${esc(initials(m?.name))}</span>`;

function toast(msg, { action, onAction, timeout = 4200, kind = '' } = {}) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button class="toast-action">${esc(action)}</button>` : ''}`;
  $('#toasts').appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const close = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 250); };
  if (action) $('.toast-action', el).onclick = () => { onAction?.(); close(); };
  setTimeout(close, timeout);
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  }
}

function formatDay(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const sameYear = y === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

// ---------------------------------------------------------------------------
// Local device memory (recent trips, which person "I" am)
const recent = {
  list() { try { return JSON.parse(localStorage.getItem('divvy:recent')) || []; } catch { return []; } },
  remember(id, name) {
    const l = recent.list().filter(t => t.id !== id);
    l.unshift({ id, name, opened: Date.now() });
    localStorage.setItem('divvy:recent', JSON.stringify(l.slice(0, 20)));
  },
  forget(id) { localStorage.setItem('divvy:recent', JSON.stringify(recent.list().filter(t => t.id !== id))); },
};
const meKey = id => `divvy:me:${id}`;

// ---------------------------------------------------------------------------
// State
const state = {
  store: null,
  tripId: null,
  trip: undefined,      // undefined = loading, null = not found
  expenses: [],
  meta: {},
  me: null,
  tab: 'expenses',
  unsubs: [],
};
const app = $('#app');

const memberById = id => state.trip?.members?.find(m => m.id === id) || { id, name: 'Former member' };
const base = () => state.trip?.baseCurrency || 'USD';
const money = (minor, cur = base()) => formatMoney(minor, cur);

// ---------------------------------------------------------------------------
// Routing
function route() {
  state.unsubs.forEach(u => u?.());
  state.unsubs = [];
  $$('dialog[open]').forEach(d => d.close());
  const m = location.hash.match(/^#\/trip\/([A-Za-z0-9]{8,40})/);
  if (m) openTrip(m[1]);
  else renderHome();
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------------------
// Home
let newPeople = [];

function renderHome() {
  state.tripId = null;
  state.trip = undefined;
  document.title = 'Divvy — split trip expenses with friends';
  const trips = recent.list();
  app.innerHTML = `
    <section class="hero">
      <h1>Split the trip,<br>not the friendship.</h1>
      <p class="lede">Everyone logs what they paid, in any currency. Divvy works out the fewest payments to square up — cash, Zelle, ATH&nbsp;Móvil, whatever. No Venmo needed.</p>
    </section>
    <div class="home-grid">
      <form class="card create-card" id="create-form" autocomplete="off">
        <h2>Start a trip</h2>
        <label class="field">
          <span class="field-label">Trip name</span>
          <input id="trip-name" required maxlength="60" placeholder="e.g. Rincón, spring break">
        </label>
        <label class="field">
          <span class="field-label">Main currency</span>
          <select id="trip-currency">${currencyOptions(guessCurrency())}</select>
          <small class="hint">Everyone settles up in this. Individual expenses can be in any currency.</small>
        </label>
        <div class="field">
          <label class="field-label" for="person-name">Who's going?</label>
          <div class="chip-input" id="chip-input">
            <span id="people-chips" class="chips"></span>
            <input id="person-name" maxlength="30" placeholder="Type a name, press Enter" enterkeyhint="enter">
          </div>
          <small class="hint">You can add more people later.</small>
        </div>
        <button class="btn primary lg block" type="submit" id="create-btn">Create trip</button>
      </form>
      <div class="home-side">
        <section class="card">
          <h2>Your trips</h2>
          ${trips.length ? `<ul class="trip-list">${trips.map(t => `
            <li><a href="#/trip/${esc(t.id)}" class="trip-link">
              <span class="trip-link-name">${esc(t.name || 'Untitled trip')}</span>
              <span class="trip-link-meta">Opened ${new Date(t.opened).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </a></li>`).join('')}</ul>`
            : `<p class="muted">Trips you create or open from a shared link show up here.</p>`}
        </section>
        <ol class="steps">
          <li><span><strong>Create a trip</strong> and send the link to the group chat.</span></li>
          <li><span><strong>Everyone adds what they paid</strong> — split equally, by amount, percent or shares.</span></li>
          <li><span><strong>Settle up</strong> with the fewest possible payments.</span></li>
        </ol>
      </div>
    </div>`;
  newPeople = [];
  renderPeopleChips();

  const input = $('#person-name');
  const addPerson = () => {
    const names = input.value.split(',').map(s => s.trim()).filter(Boolean);
    names.forEach(n => { if (!newPeople.some(p => p.toLowerCase() === n.toLowerCase())) newPeople.push(n); });
    input.value = '';
    renderPeopleChips();
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addPerson(); }
    else if (e.key === 'Backspace' && !input.value && newPeople.length) { newPeople.pop(); renderPeopleChips(); }
  });
  input.addEventListener('blur', addPerson);
  $('#chip-input').addEventListener('click', e => { if (e.target.id === 'chip-input') input.focus(); });

  $('#trip-name').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); input.focus(); }
  });

  $('#create-form').addEventListener('submit', async e => {
    e.preventDefault();
    // Enter inside the people box adds a person; it shouldn't create the trip.
    if (document.activeElement === input) { addPerson(); return; }
    addPerson();
    const name = $('#trip-name').value.trim();
    if (!name) return $('#trip-name').focus();
    if (!newPeople.length) { toast('Add at least one person first.'); return input.focus(); }
    const btn = $('#create-btn');
    btn.disabled = true; btn.textContent = 'Creating…';
    try {
      const members = newPeople.map(n => ({ id: randomId(10), name: n, pay: '' }));
      const id = await state.store.createTrip({ name, baseCurrency: $('#trip-currency').value, members });
      recent.remember(id, name);
      location.hash = `#/trip/${id}`;
    } catch (err) {
      console.error(err);
      toast(`Couldn't create the trip: ${err.message}`, { kind: 'error' });
      btn.disabled = false; btn.textContent = 'Create trip';
    }
  });
}

function renderPeopleChips() {
  const el = $('#people-chips');
  if (!el) return;
  el.innerHTML = newPeople.map((n, i) => `
    <span class="chip">${avatar({ id: n, name: n }, 'xs')}${esc(n)}
      <button type="button" class="chip-x" data-i="${i}" aria-label="Remove ${esc(n)}">×</button></span>`).join('');
  $$('.chip-x', el).forEach(b => b.onclick = () => { newPeople.splice(+b.dataset.i, 1); renderPeopleChips(); });
}

function guessCurrency() {
  try {
    const region = new Intl.Locale(navigator.language).maximize().region;
    const map = { US: 'USD', PR: 'USD', GB: 'GBP', CA: 'CAD', MX: 'MXN', JP: 'JPY', AU: 'AUD', DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', IE: 'EUR', PT: 'EUR', CO: 'COP', BR: 'BRL', IN: 'INR' };
    return map[region] || 'USD';
  } catch { return 'USD'; }
}

// ---------------------------------------------------------------------------
// Trip
function openTrip(id) {
  state.tripId = id;
  state.trip = undefined;
  state.expenses = [];
  state.me = localStorage.getItem(meKey(id));
  state.tab = sessionStorage.getItem(`divvy:tab:${id}`) || 'expenses';
  renderTrip();
  const onError = err => {
    console.error(err);
    state.trip = null;
    renderTrip(err);
  };
  state.unsubs.push(state.store.watchTrip(id, (trip, meta) => {
    if (!trip && meta.fromCache) return; // wait for the server
    state.trip = cleanTrip(trip);
    trip = state.trip;
    state.meta = meta;
    if (trip) {
      recent.remember(id, trip.name);
      if (state.me && !trip.members.some(m => m.id === state.me)) state.me = null;
    }
    renderTrip();
  }, onError));
  state.unsubs.push(state.store.watchExpenses(id, list => {
    state.expenses = list.map(cleanExpense).filter(Boolean);
    renderTrip();
  }, onError));
}

function sortedExpenses() {
  return [...state.expenses].sort((a, b) =>
    (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
}

function renderTrip(err) {
  if (state.trip === undefined) {
    app.innerHTML = `<div class="loading"><span class="spinner"></span></div>`;
    return;
  }
  if (!state.trip) {
    app.innerHTML = `
      <div class="empty card">
        <h1>Trip not found</h1>
        <p class="muted">${err ? 'Something went wrong loading this trip. Check your connection and try again.' : 'Double-check the link — it may have been copied incompletely.'}</p>
        <a class="btn" href="#/">Back to my trips</a>
      </div>`;
    return;
  }
  const t = state.trip;
  document.title = `${t.name} · Divvy`;
  const { stats, tripTotal } = computeBalances(t.members, state.expenses, base());
  const balances = Object.fromEntries(Object.entries(stats).map(([id, s]) => [id, s.balance]));
  const txs = settle(balances);
  const me = state.me && stats[state.me];
  const realCount = state.expenses.filter(e => e.type !== 'payment').length;

  const myLine = !state.me ? `<button class="link" id="pick-me">Choose who you are</button>`
    : me.balance > 0 ? `<strong class="pos">You're owed ${money(me.balance)}</strong>`
    : me.balance < 0 ? `<strong class="neg">You owe ${money(-me.balance)}</strong>`
    : `<strong>You're all square</strong>`;

  // Live updates re-render the view; keep whatever the user is typing.
  const activeEl = app.contains(document.activeElement) ? document.activeElement : null;
  const active = activeEl?.id;
  const activeVal = activeEl && 'value' in activeEl ? activeEl.value : null;

  app.innerHTML = `
    <div class="trip">
      <div class="trip-head">
        <a href="#/" class="back"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 5-5 5 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>Trips</a>
        <div class="trip-title-row">
          <h1>${esc(t.name)}</h1>
          <span class="title-actions">
          <button class="btn primary desktop-only" id="add-expense-top">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
            Add expense
          </button>
          <button class="btn" id="share-btn">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9M6.5 6.5 10 3l3.5 3.5M4 11v4.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>
            Invite
          </button>
          </span>
        </div>
        <p class="trip-meta">${t.members.length} ${t.members.length === 1 ? 'person' : 'people'} · settles in ${esc(base())} ${syncChip()}</p>
      </div>

      ${!state.me ? whoAmIBanner(t.members) : ''}

      <section class="summary card" aria-label="Summary">
        <div class="stat"><span class="stat-label">Trip total</span><strong class="stat-value money">${money(tripTotal)}</strong><span class="stat-sub">${realCount} expense${realCount === 1 ? '' : 's'}</span></div>
        <div class="stat"><span class="stat-label">${state.me ? esc(memberById(state.me).name) : 'Your balance'}</span><span class="stat-value">${myLine}</span>${state.me ? `<button class="stat-sub link" id="switch-me">Not you?</button>` : ''}</div>
        <div class="stat"><span class="stat-label">To settle up</span><strong class="stat-value">${txs.length ? `${txs.length} payment${txs.length === 1 ? '' : 's'}` : 'Nothing owed'}</strong><button class="stat-sub link" data-tab-jump="settle">See who pays whom</button></div>
      </section>

      <nav class="tabs" role="tablist">
        ${[['expenses', 'Expenses'], ['settle', 'Settle up'], ['people', 'People']].map(([k, label]) =>
          `<button role="tab" class="tab ${state.tab === k ? 'active' : ''}" aria-selected="${state.tab === k}" data-tab="${k}" id="tab-${k}">${label}${k === 'settle' && txs.length ? `<span class="tab-count">${txs.length}</span>` : ''}</button>`).join('')}
      </nav>

      <section class="panel" role="tabpanel" aria-labelledby="tab-${state.tab}">
        ${state.tab === 'expenses' ? expensesPanel()
          : state.tab === 'settle' ? settlePanel(stats, txs)
          : peoplePanel(stats)}
      </section>
    </div>
    <button class="fab" id="add-expense" aria-label="Add expense">
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v12M4 10h12" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
      <span>Add expense</span>
    </button>`;

  bindTrip(txs);
  const again = active && document.getElementById(active);
  if (again) {
    if (activeVal != null && 'value' in again && again.tagName !== 'BUTTON') again.value = activeVal;
    again.focus();
  }
}

function syncChip() {
  if (!state.store.shared) return `<span class="sync local">This device only</span>`;
  if (!navigator.onLine) return `<span class="sync offline">Offline · changes will sync</span>`;
  if (state.meta.pending) return `<span class="sync pending">Syncing…</span>`;
  return `<span class="sync live">Live</span>`;
}

function whoAmIBanner(members) {
  return `
    <section class="who card">
      <div>
        <h2>Who are you?</h2>
        <p class="muted">So Divvy can show what <em>you</em> owe. Only saved on this device.</p>
      </div>
      <div class="who-chips">${members.map(m => `<button class="chip chip-btn" data-me="${esc(m.id)}">${avatar(m, 'xs')}${esc(m.name)}</button>`).join('')}</div>
    </section>`;
}

function expensesPanel() {
  const list = sortedExpenses();
  if (!list.length) {
    return `
      <div class="empty">
        <svg class="empty-art" viewBox="0 0 120 80" aria-hidden="true">
          <rect x="18" y="14" width="64" height="52" rx="8" fill="var(--surface-2)" stroke="var(--line-strong)"/>
          <path d="M30 30h40M30 40h28M30 50h34" stroke="var(--line-strong)" stroke-width="3" stroke-linecap="round"/>
          <circle cx="88" cy="54" r="16" fill="var(--accent)"/><path d="M88 46v16M80 54h16" stroke="var(--surface)" stroke-width="3" stroke-linecap="round"/>
        </svg>
        <h2>No expenses yet</h2>
        <p class="muted">Flights, the Airbnb, that 2am taco run — add the first one.</p>
        <button class="btn primary" id="empty-add">Add an expense</button>
      </div>`;
  }
  let lastDay = null;
  let html = '<ul class="expense-list">';
  for (const e of list) {
    if (e.date !== lastDay) {
      lastDay = e.date;
      html += `<li class="day">${esc(formatDay(e.date))}</li>`;
    }
    html += `<li>${e.type === 'payment' ? paymentRow(e) : expenseRow(e)}</li>`;
  }
  return html + '</ul>';
}

function expenseRow(e) {
  const payer = memberById(e.paidBy);
  const inBase = expenseInBase(e, base());
  const foreign = e.currency && e.currency !== base();
  const n = Object.values(e.split || {}).filter(v => v > 0).length;
  let you = '';
  if (state.me) {
    const f = conversionFactor(e, base());
    const myShare = Math.round((e.split?.[state.me] || 0) * f);
    if (e.paidBy === state.me) {
      const lent = inBase - myShare;
      you = lent > 0 ? `<span class="you pos">you lent ${money(lent)}</span>` : `<span class="you">just you</span>`;
    } else if (myShare > 0) {
      you = `<span class="you neg">you owe ${money(myShare)}</span>`;
    } else {
      you = `<span class="you faint">not involved</span>`;
    }
  }
  const splitText = e.splitMode === 'amount' && Object.keys(e.custom || {}).length ? 'custom split'
    : e.splitMode === 'percent' ? 'split by %' : e.splitMode === 'shares' ? 'split by shares'
    : n === 1 ? `for ${esc(memberById(Object.keys(e.split).find(k => e.split[k] > 0)).name)}` : `split ${n} ways`;
  return `
    <button class="row" data-edit="${esc(e.id)}">
      ${avatar(payer)}
      <span class="row-main">
        <span class="row-title">${esc(e.description)}</span>
        <span class="row-sub">${esc(payer.name)} paid · ${splitText}</span>
      </span>
      <span class="row-end">
        <span class="row-amt money">${formatMoney(e.amount, e.currency || base())}</span>
        ${foreign ? `<span class="row-conv">≈ ${money(inBase)}</span>` : ''}
        ${you}
      </span>
    </button>`;
}

function paymentRow(e) {
  const from = memberById(e.paidBy);
  const toId = Object.keys(e.split || {})[0];
  const to = memberById(toId);
  const amt = expenseInBase(e, base());
  let you = '';
  if (state.me === e.paidBy) you = `<span class="you">you paid</span>`;
  else if (state.me === toId) you = `<span class="you">you received</span>`;
  return `
    <button class="row payment" data-edit="${esc(e.id)}">
      <span class="avatar pay-icon" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="m5 10.5 3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
      <span class="row-main">
        <span class="row-title">${esc(from.name)} paid ${esc(to.name)}</span>
        <span class="row-sub">Settle-up payment${e.description && e.description !== 'Payment' ? ` · ${esc(e.description)}` : ''}</span>
      </span>
      <span class="row-end">
        <span class="row-amt money">${money(amt)}</span>
        ${you}
      </span>
    </button>`;
}

function settlePanel(stats, txs) {
  const members = state.trip.members;
  const ids = [...new Set([...members.map(m => m.id), ...Object.keys(stats)])]
    .filter(id => members.some(m => m.id === id) || stats[id].balance !== 0);
  const max = Math.max(1, ...ids.map(id => Math.abs(stats[id]?.balance || 0)));
  const nonzero = ids.filter(id => stats[id]?.balance).length;

  const balanceRows = ids
    .sort((a, b) => (stats[b]?.balance || 0) - (stats[a]?.balance || 0))
    .map(id => {
      const b = stats[id]?.balance || 0;
      const pct = Math.round((Math.abs(b) / max) * 100);
      const m = memberById(id);
      return `
        <li class="bal">
          <span class="bal-who">${avatar(m, 'sm')}<span>${esc(m.name)}${id === state.me ? ' <span class="tag">you</span>' : ''}</span></span>
          <span class="bal-bar ${b > 0 ? 'pos' : b < 0 ? 'neg' : ''}"><span style="--w:${pct}%"></span></span>
          <span class="bal-amt money ${b > 0 ? 'pos' : b < 0 ? 'neg' : 'faint'}">${b > 0 ? '+' : b < 0 ? '−' : ''}${money(Math.abs(b))}</span>
        </li>`;
    }).join('');

  const txRows = txs.map((x, i) => {
    const from = memberById(x.from), to = memberById(x.to);
    return `
      <li class="tx ${x.from === state.me || x.to === state.me ? 'mine' : ''}">
        <div class="tx-people">
          ${avatar(from, 'sm')}
          <span class="tx-names"><span><strong>${esc(from.name)}</strong> pays <strong>${esc(to.name)}</strong></span>${to.pay ? `<span class="tx-pay">${esc(to.name.split(' ')[0])}: ${esc(to.pay)}</span>` : ''}</span>
        </div>
        <span class="tx-amt money">${money(x.amount)}</span>
        <button class="btn sm" data-markpaid="${i}">Mark paid</button>
      </li>`;
  }).join('');

  return `
    <div class="stack">
      <section class="card">
        <div class="card-head">
          <h2>Who pays whom</h2>
          ${txs.length ? `<button class="btn ghost sm" id="copy-summary">
            <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="7" width="9" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M13 4.5V4a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
            Copy for group chat</button>` : ''}
        </div>
        ${txs.length ? `
          <p class="muted small">The fewest payments that square everyone up${nonzero > 2 ? ` — ${txs.length} instead of up to ${nonzero * (nonzero - 1) / 2} if everyone paid each other back directly` : ''}.</p>
          <ul class="tx-list">${txRows}</ul>`
        : `<div class="square"><span class="square-icon"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10.5 3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span><div><strong>Everyone's square.</strong><p class="muted small">${state.expenses.length ? 'No payments needed.' : 'Add some expenses and payments will show up here.'}</p></div></div>`}
        <button class="link small" id="record-payment">Record a payment manually</button>
      </section>
      <section class="card">
        <h2>Balances</h2>
        <p class="muted small">What each person paid minus their share. Green is owed money, red owes.</p>
        <ul class="bal-list">${balanceRows}</ul>
      </section>
    </div>`;
}

function peoplePanel(stats) {
  const t = state.trip;
  const hasForeign = state.expenses.length > 0;
  return `
    <div class="stack">
      <section class="card">
        <div class="card-head"><h2>People</h2></div>
        <ul class="people-list">
          ${t.members.map(m => {
            const s = stats[m.id] || { paid: 0, share: 0 };
            return `
            <li>
              <button class="person" data-person="${esc(m.id)}">
                ${avatar(m)}
                <span class="row-main">
                  <span class="row-title">${esc(m.name)}${m.id === state.me ? ' <span class="tag">you</span>' : ''}</span>
                  <span class="row-sub">${m.pay ? `Pay via ${esc(m.pay)}` : '<span class="faint">Add how to pay them</span>'}</span>
                </span>
                <span class="row-end">
                  <span class="small">paid <strong class="money">${money(s.paid)}</strong></span>
                  <span class="small faint">share ${money(s.share)}</span>
                </span>
              </button>
            </li>`;
          }).join('')}
        </ul>
        <form class="inline-form" id="add-person-form" autocomplete="off">
          <input id="new-person" maxlength="30" placeholder="Add someone" aria-label="New person's name">
          <button class="btn" type="submit">Add</button>
        </form>
      </section>
      <section class="card">
        <h2>Trip settings</h2>
        <form class="settings" id="settings-form">
          <label class="field">
            <span class="field-label">Trip name</span>
            <input id="set-name" maxlength="60" value="${esc(t.name)}">
          </label>
          <label class="field">
            <span class="field-label">Main currency</span>
            <select id="set-currency" ${hasForeign ? 'disabled' : ''}>${currencyOptions(t.baseCurrency)}</select>
            ${hasForeign ? '<small class="hint">Locked once expenses exist, so exchange rates stay correct.</small>' : ''}
          </label>
          <div class="settings-actions">
            <button class="btn" type="submit">Save changes</button>
            <button class="btn ghost danger" type="button" id="forget-trip">Remove from my trips</button>
          </div>
        </form>
      </section>
    </div>`;
}

function setTab(tab) {
  state.tab = tab;
  sessionStorage.setItem(`divvy:tab:${state.tripId}`, tab);
  renderTrip();
}

function setMe(id) {
  state.me = id;
  if (id) localStorage.setItem(meKey(state.tripId), id);
  else localStorage.removeItem(meKey(state.tripId));
  renderTrip();
}

function bindTrip(txs) {
  $$('[data-tab]').forEach(b => b.onclick = () => setTab(b.dataset.tab));
  $$('[data-tab-jump]').forEach(b => b.onclick = () => setTab(b.dataset.tabJump));
  $$('[data-me]').forEach(b => b.onclick = () => { setMe(b.dataset.me); toast(`Hi ${memberById(b.dataset.me).name}!`); });
  $('#switch-me')?.addEventListener('click', () => setMe(null));
  $('#pick-me')?.addEventListener('click', () => $('.who')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  $('#add-expense').onclick = () => openExpense();
  $('#add-expense-top').onclick = () => openExpense();
  $('#empty-add')?.addEventListener('click', () => openExpense());
  $$('[data-edit]').forEach(b => b.onclick = () => {
    const e = state.expenses.find(x => x.id === b.dataset.edit);
    if (!e) return;
    e.type === 'payment' ? openPayment(e) : openExpense(e);
  });
  $('#share-btn').onclick = shareTrip;
  $('#record-payment')?.addEventListener('click', () => openPayment());
  $$('[data-markpaid]').forEach(b => b.onclick = () => {
    const x = txs[+b.dataset.markpaid];
    openPayment(null, { from: x.from, to: x.to, amount: x.amount });
  });
  $('#copy-summary')?.addEventListener('click', async () => {
    const lines = txs.map(x => {
      const to = memberById(x.to);
      return `• ${memberById(x.from).name} → ${to.name}: ${money(x.amount)}${to.pay ? ` (${to.pay})` : ''}`;
    });
    const text = `${state.trip.name} — settle up\n${lines.join('\n')}\n\nDetails: ${tripUrl()}`;
    if (await copyText(text)) toast('Copied — paste it in the group chat.');
  });
  $$('[data-person]').forEach(b => b.onclick = () => openPerson(b.dataset.person));
  $('#add-person-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#new-person').value.trim();
    if (!name) return;
    if (state.trip.members.some(m => m.name.toLowerCase() === name.toLowerCase())) return toast(`${name} is already on this trip.`);
    await state.store.addMember(state.tripId, { id: randomId(10), name, pay: '' });
    toast(`Added ${name}.`);
  });
  $('#settings-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#set-name').value.trim();
    if (!name) return;
    const patch = { name };
    if (!$('#set-currency').disabled) patch.baseCurrency = $('#set-currency').value;
    await state.store.updateTrip(state.tripId, patch);
    toast('Saved.');
  });
  $('#forget-trip')?.addEventListener('click', () => {
    if (!confirm('Remove this trip from your list on this device? Anyone with the link can still open it.')) return;
    recent.forget(state.tripId);
    location.hash = '#/';
  });
}

const tripUrl = () => `${location.origin}${location.pathname}#/trip/${state.tripId}`;

async function shareTrip() {
  const url = tripUrl();
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title: state.trip.name, text: `Add your expenses for ${state.trip.name}:`, url }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  if (await copyText(url)) toast(state.store.shared ? 'Link copied — send it to the group.' : 'Link copied. Note: demo mode only saves on this device.');
}

// ---------------------------------------------------------------------------
// Expense editor
let draft = null;

function openExpense(existing) {
  const t = state.trip;
  const isNew = !existing;
  const cur = existing?.currency || base();
  const participants = existing ? existing.participants || Object.keys(existing.split || {}) : t.members.map(m => m.id);
  draft = {
    id: existing?.id || randomId(16),
    isNew,
    createdAt: existing?.createdAt || Date.now(),
    createdBy: existing?.createdBy || state.me || null,
    description: existing?.description || '',
    amount: existing?.amount || 0,
    currency: cur,
    rate: existing?.rate || (cur === base() ? 1 : null),
    rateTouched: !!existing?.rate,
    rateInfo: '',
    paidBy: existing?.paidBy || state.me || t.members[0]?.id,
    date: existing?.date || todayISO(),
    participants: new Set(participants),
    mode: existing?.splitMode || 'amount',
    custom: { amount: {}, percent: {}, shares: {} },
  };
  if (existing?.custom) draft.custom[draft.mode] = { ...existing.custom };

  const dlg = $('#expense-dialog');
  const sym = currencySymbol(draft.currency);
  // Show anyone referenced by the expense, even if later removed from the trip.
  const people = [...t.members];
  [draft.paidBy, ...draft.participants].forEach(id => { if (id && !people.some(m => m.id === id)) people.push(memberById(id)); });
  draft.people = people;

  dlg.innerHTML = `
    <form method="dialog" class="sheet-body" id="expense-form" novalidate autocomplete="off">
      <header class="sheet-head">
        <h2 id="expense-title">${isNew ? 'Add expense' : 'Edit expense'}</h2>
        <button type="button" class="icon-btn" data-close aria-label="Close"><svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5 5 15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
      </header>

      <div class="amount-row">
        <label class="amount-field">
          <span class="sr-only">Amount</span>
          <span class="amount-sym" id="amount-sym">${esc(sym)}</span>
          <input id="exp-amount" inputmode="decimal" placeholder="0.00" value="${draft.amount ? minorToInput(draft.amount, draft.currency) : ''}" required>
        </label>
        <label class="currency-field">
          <span class="sr-only">Currency</span>
          <span class="currency-face" id="currency-face" aria-hidden="true">${esc(draft.currency)}</span>
          <select id="exp-currency">${currencyOptions(draft.currency)}</select>
        </label>
      </div>
      <div class="rate-row" id="rate-row" hidden>
        <span>1 <span id="rate-cur"></span> =</span>
        <input id="exp-rate" inputmode="decimal" aria-label="Exchange rate">
        <span>${esc(base())}</span>
        <span class="rate-info" id="rate-info"></span>
      </div>

      <label class="field">
        <span class="field-label">What was it for?</span>
        <input id="exp-desc" maxlength="80" placeholder="Groceries, gas, Airbnb…" value="${esc(draft.description)}" required>
      </label>

      <div class="field-row">
        <label class="field">
          <span class="field-label">Paid by</span>
          <select id="exp-payer">${people.map(m => `<option value="${esc(m.id)}" ${m.id === draft.paidBy ? 'selected' : ''}>${esc(m.name)}${m.id === state.me ? ' (you)' : ''}</option>`).join('')}</select>
        </label>
        <label class="field">
          <span class="field-label">Date</span>
          <input id="exp-date" type="date" value="${esc(draft.date)}">
        </label>
      </div>

      <fieldset class="split">
        <legend class="field-label">Split</legend>
        <div class="seg" role="radiogroup" aria-label="Split method">
          ${[['amount', 'Equally / amounts'], ['percent', 'Percent'], ['shares', 'Shares']].map(([k, l]) =>
            `<button type="button" role="radio" class="seg-btn ${draft.mode === k ? 'active' : ''}" aria-checked="${draft.mode === k}" data-mode="${k}">${l}</button>`).join('')}
        </div>
        <p class="hint" id="split-hint"></p>
        <div class="split-tools">
          <button type="button" class="link small" id="split-all">Everyone</button>
          <button type="button" class="link small" id="split-none">No one</button>
          <button type="button" class="link small" id="split-reset">Reset to equal</button>
        </div>
        <div id="split-rows" class="split-rows"></div>
        <div class="split-foot" id="split-foot"></div>
      </fieldset>

      <p class="form-error" id="exp-error" role="alert"></p>

      <footer class="sheet-foot">
        ${isNew ? '' : '<button type="button" class="btn ghost danger" id="exp-delete">Delete</button>'}
        <span class="spacer"></span>
        <button type="button" class="btn ghost" data-close>Cancel</button>
        <button type="submit" class="btn primary" id="exp-save">${isNew ? 'Add expense' : 'Save'}</button>
      </footer>
    </form>`;

  bindExpenseDialog(dlg);
  renderSplitRows();
  updateRateUI(true);
  dlg.showModal();
  if (isNew) setTimeout(() => $('#exp-amount').focus(), 50);
}

function bindExpenseDialog(dlg) {
  $$('[data-close]', dlg).forEach(b => b.onclick = () => dlg.close());
  dlg.onclick = e => { if (e.target === dlg) dlg.close(); };

  $('#exp-amount').addEventListener('input', e => {
    const v = parseNum(e.target.value);
    draft.amount = isNaN(v) ? 0 : toMinor(v, draft.currency);
    refreshSplit();
    updateRateUI();
  });
  $('#exp-currency').addEventListener('change', e => {
    const prev = draft.currency;
    draft.currency = e.target.value;
    $('#currency-face').textContent = draft.currency;
    $('#amount-sym').textContent = currencySymbol(draft.currency);
    // Re-interpret the typed amount in the new currency's minor units.
    const v = parseNum($('#exp-amount').value);
    draft.amount = isNaN(v) ? 0 : toMinor(v, draft.currency);
    if (currencyDigits(prev) !== currencyDigits(draft.currency)) draft.custom.amount = {};
    draft.rateTouched = false;
    draft.rate = draft.currency === base() ? 1 : null;
    renderSplitRows();
    updateRateUI(true);
  });
  $('#exp-rate').addEventListener('input', e => {
    const v = parseNum(e.target.value);
    draft.rate = isNaN(v) || v <= 0 ? null : v;
    draft.rateTouched = true;
    $('#rate-info').textContent = conversionText();
  });
  $('#exp-desc').addEventListener('input', e => { draft.description = e.target.value; });
  $('#exp-payer').addEventListener('change', e => { draft.paidBy = e.target.value; });
  $('#exp-date').addEventListener('change', e => { draft.date = e.target.value; });

  $$('[data-mode]', dlg).forEach(b => b.onclick = () => {
    draft.mode = b.dataset.mode;
    $$('[data-mode]', dlg).forEach(x => { x.classList.toggle('active', x === b); x.setAttribute('aria-checked', x === b); });
    renderSplitRows();
  });
  $('#split-all').onclick = () => { draft.people.forEach(m => draft.participants.add(m.id)); renderSplitRows(); };
  $('#split-none').onclick = () => { draft.participants.clear(); draft.custom[draft.mode] = {}; renderSplitRows(); };
  $('#split-reset').onclick = () => { draft.custom[draft.mode] = {}; renderSplitRows(); };

  $('#expense-form').addEventListener('submit', e => { e.preventDefault(); saveExpense(); });
  $('#exp-delete')?.addEventListener('click', () => {
    const existing = state.expenses.find(x => x.id === draft.id);
    state.store.deleteExpense(state.tripId, draft.id);
    dlg.close();
    toast(`Deleted “${existing?.description || 'expense'}”.`, {
      action: 'Undo', onAction: () => existing && state.store.saveExpense(state.tripId, existing),
    });
  });
}

function orderedParticipants() {
  return draft.people.map(m => m.id).filter(id => draft.participants.has(id));
}

function currentSplit() {
  return computeSplit({
    total: draft.amount,
    participants: orderedParticipants(),
    mode: draft.mode,
    custom: draft.custom[draft.mode],
  });
}

function renderSplitRows() {
  const rows = $('#split-rows');
  const sym = currencySymbol(draft.currency);
  rows.innerHTML = draft.people.map(m => {
    const on = draft.participants.has(m.id);
    const suffix = draft.mode === 'percent' ? '%' : draft.mode === 'shares' ? '×' : '';
    return `
      <div class="split-row ${on ? '' : 'off'}" data-id="${esc(m.id)}">
        <label class="split-who">
          <input type="checkbox" ${on ? 'checked' : ''} data-toggle="${esc(m.id)}">
          <span class="check" aria-hidden="true"></span>
          ${avatar(m, 'sm')}
          <span class="split-name">${esc(m.name)}</span>
        </label>
        <div class="split-val">
          <button type="button" class="auto-btn" data-unlock="${esc(m.id)}" title="Back to automatic" tabindex="-1">auto</button>
          <span class="split-input">
            ${draft.mode === 'amount' ? `<span class="pre">${esc(sym)}</span>` : ''}
            <input inputmode="decimal" data-val="${esc(m.id)}" ${on ? '' : 'disabled'} aria-label="${esc(m.name)}'s ${draft.mode}">
            ${suffix ? `<span class="post">${suffix}</span>` : ''}
          </span>
        </div>
      </div>`;
  }).join('');

  $$('[data-toggle]', rows).forEach(cb => cb.onchange = () => {
    const id = cb.dataset.toggle;
    if (cb.checked) draft.participants.add(id);
    else { draft.participants.delete(id); delete draft.custom[draft.mode][id]; }
    cb.closest('.split-row').classList.toggle('off', !cb.checked);
    $(`[data-val="${CSS.escape(id)}"]`, rows).disabled = !cb.checked;
    refreshSplit();
  });
  $$('[data-val]', rows).forEach(inp => {
    inp.addEventListener('input', () => {
      const id = inp.dataset.val;
      const v = parseNum(inp.value);
      if (inp.value.trim() === '' || isNaN(v)) delete draft.custom[draft.mode][id];
      else draft.custom[draft.mode][id] = draft.mode === 'amount' ? toMinor(v, draft.currency) : Math.max(0, v);
      refreshSplit(inp);
    });
    inp.addEventListener('blur', () => refreshSplit());
    inp.addEventListener('focus', () => inp.select());
  });
  $$('[data-unlock]', rows).forEach(b => b.onclick = () => {
    delete draft.custom[draft.mode][b.dataset.unlock];
    refreshSplit();
  });

  const hints = {
    amount: 'Split equally by default. Type someone’s amount to change it — everyone else re-balances automatically.',
    percent: 'Type a percentage for anyone; the rest is shared equally. Must add up to 100%.',
    shares: 'E.g. a couple = 2 shares, everyone else 1.',
  };
  $('#split-hint').textContent = hints[draft.mode];
  refreshSplit();
}

/** Update split inputs and footer without re-rendering (keeps focus while typing). */
function refreshSplit(activeInput) {
  const res = currentSplit();
  const rows = $('#split-rows');
  if (!rows) return;
  for (const m of draft.people) {
    const row = $(`.split-row[data-id="${CSS.escape(m.id)}"]`, rows);
    const inp = $('input[data-val]', row);
    const on = draft.participants.has(m.id);
    row.classList.toggle('locked', on && res.locked.has(m.id) && draft.mode !== 'shares');
    if (inp === activeInput) continue;
    if (!on) { inp.value = ''; inp.placeholder = '—'; continue; }
    const d = res.display[m.id];
    inp.placeholder = '';
    if (draft.mode === 'amount') inp.value = minorToInput(d || 0, draft.currency);
    else if (draft.mode === 'percent') inp.value = fmtNum(d, 2);
    else inp.value = fmtNum(d, 2);
  }

  const foot = $('#split-foot');
  const n = draft.participants.size;
  let html = '', bad = false;
  if (!n) { html = 'Pick who this was for.'; bad = true; }
  else if (draft.mode === 'amount') {
    if (res.diff > 0) { html = `${formatMoney(res.diff, draft.currency)} left to assign`; bad = true; }
    else if (res.diff < 0) { html = `${formatMoney(-res.diff, draft.currency)} over the total`; bad = true; }
    else html = draft.amount ? `Adds up to ${formatMoney(draft.amount, draft.currency)}` : `${n} ${n === 1 ? 'person' : 'people'}`;
  } else if (draft.mode === 'percent') {
    if (res.diff > 0) { html = `${fmtNum(res.diff, 2)}% left to assign`; bad = true; }
    else if (res.diff < 0) { html = `${fmtNum(-res.diff, 2)}% over 100%`; bad = true; }
    else html = 'Adds up to 100%';
  } else {
    const total = orderedParticipants().reduce((s, id) => s + (res.display[id] || 0), 0);
    html = `${fmtNum(total, 2)} shares total`;
    if (res.error) { html = res.error; bad = true; }
  }
  // Preview actual amounts for percent/shares modes.
  if (draft.mode !== 'amount' && !bad && draft.amount) {
    for (const m of draft.people) {
      const row = $(`.split-row[data-id="${CSS.escape(m.id)}"]`, rows);
      let prev = $('.split-preview', row);
      if (!prev) { prev = document.createElement('span'); prev.className = 'split-preview'; $('.split-val', row).prepend(prev); }
      prev.textContent = draft.participants.has(m.id) ? formatMoney(res.split[m.id] || 0, draft.currency) : '';
    }
  } else {
    $$('.split-preview', rows).forEach(p => p.remove());
  }
  foot.className = `split-foot ${bad ? 'bad' : 'ok'}`;
  foot.innerHTML = `<span>${html}</span>`;
  const info = $('#rate-info');
  if (info && draft.currency !== base()) info.textContent = conversionText();
}

const fmtNum = (x, d) => (Math.round((x || 0) * 10 ** d) / 10 ** d).toString();

function conversionText() {
  if (draft.currency === base()) return '';
  if (!draft.rate) return draft.rateInfo || 'Enter a rate';
  const res = currentSplit();
  const conv = res.error || !Object.keys(res.split).length
    ? Math.round(draft.amount * conversionFactor({ currency: draft.currency, rate: draft.rate }, base()))
    : expenseInBase({ currency: draft.currency, rate: draft.rate, split: res.split }, base());
  return `≈ ${money(conv)}${draft.rateInfo ? ` · ${draft.rateInfo}` : ''}`;
}

async function updateRateUI(fetchIfNeeded = false) {
  const row = $('#rate-row');
  const foreign = draft.currency !== base();
  row.hidden = !foreign;
  if (!foreign) return;
  $('#rate-cur').textContent = draft.currency;
  const rateInput = $('#exp-rate');
  if (draft.rate && document.activeElement !== rateInput) rateInput.value = draft.rate;
  $('#rate-info').textContent = conversionText();
  if (fetchIfNeeded && !draft.rateTouched) {
    const cur = draft.currency;
    draft.rateInfo = 'Fetching rate…';
    $('#rate-info').textContent = draft.rateInfo;
    try {
      const { rate } = await rateFor(cur, base());
      if (draft.currency !== cur || draft.rateTouched) return;
      draft.rate = rate;
      draft.rateInfo = 'today’s rate';
      rateInput.value = rate;
    } catch {
      draft.rateInfo = 'couldn’t fetch — type the rate';
    }
    $('#rate-info').textContent = conversionText();
  }
}

function saveExpense() {
  const err = msg => { $('#exp-error').textContent = msg; return false; };
  draft.description = $('#exp-desc').value.trim();
  if (!draft.amount || draft.amount <= 0) return err('Enter an amount.'), $('#exp-amount').focus();
  if (!draft.description) return err('Add a short description.'), $('#exp-desc').focus();
  if (draft.currency !== base() && !(draft.rate > 0)) return err('Enter an exchange rate.'), $('#exp-rate').focus();
  if (!draft.paidBy) return err('Choose who paid.');
  const res = currentSplit();
  const parts = orderedParticipants();
  if (!parts.length) return err('Pick at least one person to split with.');
  if (res.error) return err(draft.mode === 'shares' ? res.error : 'The split doesn’t add up to the total yet.');

  const custom = {};
  for (const id of parts) if (draft.custom[draft.mode][id] != null) custom[id] = draft.custom[draft.mode][id];

  const expense = {
    id: draft.id,
    type: 'expense',
    description: draft.description.slice(0, 80),
    amount: draft.amount,
    currency: draft.currency,
    rate: draft.currency === base() ? 1 : Number(draft.rate),
    paidBy: draft.paidBy,
    date: draft.date || todayISO(),
    participants: parts,
    splitMode: draft.mode,
    custom,
    split: res.split,
    createdAt: draft.createdAt,
    createdBy: draft.createdBy,
    updatedAt: Date.now(),
  };
  state.store.saveExpense(state.tripId, expense);
  $('#expense-dialog').close();
  toast(draft.isNew ? `Added “${expense.description}”.` : 'Saved.');
  if (state.tab !== 'expenses' && draft.isNew) setTab('expenses');
}

// ---------------------------------------------------------------------------
// Payment editor
function openPayment(existing, prefill = {}) {
  const t = state.trip;
  const dlg = $('#payment-dialog');
  const from = existing?.paidBy || prefill.from || state.me || t.members[0]?.id;
  const to = existing ? Object.keys(existing.split)[0] : prefill.to || t.members.find(m => m.id !== from)?.id;
  const amount = existing ? existing.amount : prefill.amount || 0;
  const opts = sel => t.members.map(m => `<option value="${esc(m.id)}" ${m.id === sel ? 'selected' : ''}>${esc(m.name)}${m.id === state.me ? ' (you)' : ''}</option>`).join('');

  dlg.innerHTML = `
    <form method="dialog" class="sheet-body" id="payment-form" novalidate autocomplete="off">
      <header class="sheet-head">
        <h2 id="payment-title">${existing ? 'Edit payment' : 'Record a payment'}</h2>
        <button type="button" class="icon-btn" data-close aria-label="Close"><svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5 5 15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
      </header>
      <p class="muted small">Log money that changed hands (cash, Zelle, etc.) so balances update.</p>
      <div class="pay-grid">
        <label class="field"><span class="field-label">From</span><select id="pay-from">${opts(from)}</select></label>
        <span class="pay-arrow" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M4 10h12m-4-4 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
        <label class="field"><span class="field-label">To</span><select id="pay-to">${opts(to)}</select></label>
      </div>
      <div class="field-row">
        <label class="field">
          <span class="field-label">Amount (${esc(base())})</span>
          <span class="input-affix"><span class="pre">${esc(currencySymbol(base()))}</span><input id="pay-amount" inputmode="decimal" value="${amount ? minorToInput(amount, base()) : ''}"></span>
        </label>
        <label class="field"><span class="field-label">Date</span><input id="pay-date" type="date" value="${esc(existing?.date || todayISO())}"></label>
      </div>
      <label class="field"><span class="field-label">Note <span class="faint">(optional)</span></span><input id="pay-note" maxlength="60" placeholder="Zelle, cash…" value="${esc(existing && existing.description !== 'Payment' ? existing.description : '')}"></label>
      <p class="form-error" id="pay-error" role="alert"></p>
      <footer class="sheet-foot">
        ${existing ? '<button type="button" class="btn ghost danger" id="pay-delete">Delete</button>' : ''}
        <span class="spacer"></span>
        <button type="button" class="btn ghost" data-close>Cancel</button>
        <button type="submit" class="btn primary">${existing ? 'Save' : 'Record payment'}</button>
      </footer>
    </form>`;

  $$('[data-close]', dlg).forEach(b => b.onclick = () => dlg.close());
  dlg.onclick = e => { if (e.target === dlg) dlg.close(); };
  $('#pay-delete')?.addEventListener('click', () => {
    state.store.deleteExpense(state.tripId, existing.id);
    dlg.close();
    toast('Payment deleted.', { action: 'Undo', onAction: () => state.store.saveExpense(state.tripId, existing) });
  });
  $('#payment-form').addEventListener('submit', e => {
    e.preventDefault();
    const f = $('#pay-from').value, tt = $('#pay-to').value;
    const v = parseNum($('#pay-amount').value);
    const amt = isNaN(v) ? 0 : toMinor(v, base());
    const errEl = $('#pay-error');
    if (f === tt) return (errEl.textContent = 'Pick two different people.');
    if (amt <= 0) return (errEl.textContent = 'Enter an amount.');
    state.store.saveExpense(state.tripId, {
      id: existing?.id || randomId(16),
      type: 'payment',
      description: $('#pay-note').value.trim() || 'Payment',
      amount: amt,
      currency: base(),
      rate: 1,
      paidBy: f,
      date: $('#pay-date').value || todayISO(),
      participants: [tt],
      splitMode: 'amount',
      custom: {},
      split: { [tt]: amt },
      createdAt: existing?.createdAt || Date.now(),
      createdBy: existing?.createdBy || state.me || null,
      updatedAt: Date.now(),
    });
    dlg.close();
    toast(`${memberById(f).name} paid ${memberById(tt).name} ${money(amt)}.`);
  });
  dlg.showModal();
}

// ---------------------------------------------------------------------------
// Person editor
function openPerson(id) {
  const m = state.trip.members.find(x => x.id === id);
  if (!m) return;
  const used = state.expenses.some(e => e.paidBy === id || (e.split && e.split[id]));
  const dlg = $('#person-dialog');
  dlg.innerHTML = `
    <form method="dialog" class="sheet-body narrow" id="person-form" autocomplete="off">
      <header class="sheet-head">
        <h2 id="person-title">${avatar(m)} ${esc(m.name)}</h2>
        <button type="button" class="icon-btn" data-close aria-label="Close"><svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5 5 15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
      </header>
      <label class="field"><span class="field-label">Name</span><input id="person-name-edit" maxlength="30" value="${esc(m.name)}" required></label>
      <label class="field">
        <span class="field-label">How to pay them</span>
        <input id="person-pay" maxlength="60" placeholder="e.g. Zelle 787-555-0123, ATH Móvil, cash" value="${esc(m.pay || '')}">
        <small class="hint">Shown next to their name on the settle-up list.</small>
      </label>
      <label class="check-line"><input type="checkbox" id="person-me" ${state.me === id ? 'checked' : ''}> This is me (on this device)</label>
      <footer class="sheet-foot">
        <button type="button" class="btn ghost danger" id="person-remove" ${used ? 'disabled title="They’re part of existing expenses"' : ''}>Remove</button>
        <span class="spacer"></span>
        <button type="button" class="btn ghost" data-close>Cancel</button>
        <button type="submit" class="btn primary">Save</button>
      </footer>
      ${used ? '<p class="hint">People who are part of an expense can’t be removed. Delete or edit those expenses first.</p>' : ''}
    </form>`;
  $$('[data-close]', dlg).forEach(b => b.onclick = () => dlg.close());
  dlg.onclick = e => { if (e.target === dlg) dlg.close(); };
  $('#person-form').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#person-name-edit').value.trim();
    if (!name) return;
    const members = state.trip.members.map(x => x.id === id ? { ...x, name, pay: $('#person-pay').value.trim() } : x);
    if ($('#person-me').checked) localStorage.setItem(meKey(state.tripId), id), state.me = id;
    else if (state.me === id) localStorage.removeItem(meKey(state.tripId)), state.me = null;
    dlg.close();
    await state.store.updateTrip(state.tripId, { members });
    renderTrip();
  });
  $('#person-remove').addEventListener('click', async () => {
    if (!confirm(`Remove ${m.name} from this trip?`)) return;
    dlg.close();
    await state.store.updateTrip(state.tripId, { members: state.trip.members.filter(x => x.id !== id) });
    if (state.me === id) setMe(null);
    toast(`Removed ${m.name}.`);
  });
  dlg.showModal();
}

// ---------------------------------------------------------------------------
// Boot
window.addEventListener('divvy:error', e => {
  console.error(e.detail);
  toast(`Couldn't save: ${e.detail?.message || 'unknown error'}`, { kind: 'error', timeout: 7000 });
});
window.addEventListener('online', () => state.trip && renderTrip());
window.addEventListener('offline', () => state.trip && renderTrip());

(async function boot() {
  state.store = await createStore();
  const chip = $('#mode-chip');
  if (!state.store.shared) {
    chip.hidden = false;
    chip.textContent = 'Demo mode';
    chip.title = 'Firebase isn’t configured yet, so trips are only saved in this browser.';
  }
  window.addEventListener('hashchange', route);
  route();
})();
