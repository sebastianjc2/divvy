// Run with: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { distribute, computeSplit, computeBalances, settle, expenseInBase } from '../js/ledger.js';

const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

test('distribute always adds up', () => {
  const d = distribute(1000, [{ id: 'a', w: 1 }, { id: 'b', w: 1 }, { id: 'c', w: 1 }]);
  assert.equal(sum(d), 1000);
  assert.deepEqual(Object.values(d).sort(), [333, 333, 334]);
});

test('amount split: equal by default, locked amounts rebalance the rest', () => {
  let r = computeSplit({ total: 10000, participants: ['a', 'b', 'c', 'd'] });
  assert.deepEqual(r.split, { a: 2500, b: 2500, c: 2500, d: 2500 });
  r = computeSplit({ total: 10000, participants: ['a', 'b', 'c', 'd'], custom: { a: 4000 } });
  assert.deepEqual(r.split, { a: 4000, b: 2000, c: 2000, d: 2000 });
  assert.equal(r.error, null);
  r = computeSplit({ total: 10000, participants: ['a', 'b'], custom: { a: 4000, b: 5000 } });
  assert.equal(r.diff, 1000);
  assert.equal(r.error, 'unassigned');
  r = computeSplit({ total: 10000, participants: ['a', 'b', 'c'], custom: { a: 12000 } });
  assert.equal(r.error, 'over');
});

test('percent and shares split', () => {
  let r = computeSplit({ total: 9000, participants: ['a', 'b', 'c'], mode: 'percent', custom: { a: 50 } });
  assert.deepEqual(r.split, { a: 4500, b: 2250, c: 2250 });
  r = computeSplit({ total: 1000, participants: ['a', 'b', 'c'], mode: 'percent' });
  assert.equal(sum(r.split), 1000);
  r = computeSplit({ total: 1000, participants: ['a', 'b'], mode: 'shares', custom: { a: 3 } });
  assert.deepEqual(r.split, { a: 750, b: 250 });
});

test('balances with multiple currencies sum to zero', () => {
  const members = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const expenses = [
    { paidBy: 'a', amount: 3000, currency: 'USD', split: { a: 1000, b: 1000, c: 1000 } },
    { paidBy: 'b', amount: 1001, currency: 'EUR', rate: 1.0873, split: { a: 334, b: 334, c: 333 } },
    { paidBy: 'c', amount: 5000, currency: 'JPY', rate: 0.0067, split: { a: 2500, b: 2500 } },
    { type: 'payment', paidBy: 'c', amount: 500, currency: 'USD', split: { a: 500 } },
  ];
  const { stats, tripTotal } = computeBalances(members, expenses, 'USD');
  const total = Object.values(stats).reduce((s, x) => s + x.balance, 0);
  assert.equal(total, 0);
  assert.equal(tripTotal, 3000 + expenseInBase(expenses[1], 'USD') + expenseInBase(expenses[2], 'USD'));
  assert.equal(expenseInBase(expenses[2], 'USD'), 3350); // ¥5000 * 0.0067 = $33.50
});

test('settle finds the minimum number of payments', () => {
  // Two independent pairs → 2 payments, not 3.
  let tx = settle({ a: 500, b: -500, c: 300, d: -300 });
  assert.equal(tx.length, 2);
  // Classic case greedy gets wrong: {+6,+4,-5,-5} vs pairs... and a 3-way zero group.
  tx = settle({ a: 400, b: 600, c: -500, d: -500, e: 700, f: -700 });
  assert.equal(tx.length, 4);
  tx = settle({ a: 0, b: 0 });
  assert.equal(tx.length, 0);
});

test('settle results actually settle everyone (random fuzz)', () => {
  for (let t = 0; t < 300; t++) {
    const n = 2 + Math.floor(Math.random() * 10);
    const bal = {};
    let s = 0;
    for (let i = 0; i < n - 1; i++) { const v = Math.round((Math.random() - 0.5) * 20000); bal['p' + i] = v; s += v; }
    bal['p' + (n - 1)] = -s;
    const txs = settle(bal);
    const after = { ...bal };
    for (const x of txs) {
      assert.ok(x.amount > 0);
      after[x.from] += x.amount;
      after[x.to] -= x.amount;
    }
    Object.values(after).forEach(v => assert.equal(v, 0));
    const nonzero = Object.values(bal).filter(v => v !== 0).length;
    assert.ok(txs.length <= Math.max(0, nonzero - 1));
  }
});

test('cleanExpense / cleanTrip neutralise malformed or malicious documents', async () => {
  const { cleanExpense, cleanTrip, formatMoney } = await import('../js/ledger.js');
  assert.equal(cleanExpense({ id: 'x', paidBy: 'a', currency: 'USD', split: { a: 'lots' } }), null);
  assert.equal(cleanExpense({ id: 'x', paidBy: '<img>', currency: 'USD', split: { a: 5 } }), null);
  assert.equal(cleanExpense({ id: 'x', paidBy: 'a', currency: '<b>', split: { a: 5 } }), null);
  const e = cleanExpense({ id: 'x', paidBy: 'a', currency: 'USD', rate: 'abc', amount: 1e30, split: { a: 5, '<x>': 9, b: NaN }, date: '<script>' });
  assert.deepEqual(e.split, { a: 5 });
  assert.equal(e.date, '');
  assert.ok(e.amount <= 1e12);
  const t = cleanTrip({ name: 42, baseCurrency: '<svg onload=1>', members: [{ id: 'a', name: { evil: 1 } }, 'junk', { id: 'a', name: 'dup' }] });
  assert.equal(t.baseCurrency, 'USD');
  assert.equal(t.members.length, 1);
  assert.equal(t.members[0].name, 'Unnamed');
  assert.ok(!formatMoney(100, '<b>').includes('<'));
});
