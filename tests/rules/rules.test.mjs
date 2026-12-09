// Security-rules tests against the local Firestore emulator.
// Run with: npm run test:rules
import test, { before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs,
} from 'firebase/firestore';

let env, db;
const TRIP = 'AbCdEfGhIjKlMnOpQrSt'; // 20 chars
const EXP = 'Ab12Cd34Ef56Gh78';      // 16 chars

const trip = (over = {}) => ({
  name: 'Rincón', baseCurrency: 'USD', createdAt: 1700000000000, updatedAt: 1700000000000,
  members: [{ id: 'a1', name: 'Ana', pay: '' }, { id: 'b2', name: 'Ben', pay: '' }], ...over,
});
const expense = (over = {}) => ({
  type: 'expense', description: 'Dinner', amount: 1000, currency: 'USD', rate: 1, paidBy: 'a1',
  date: '2026-12-08', participants: ['a1', 'b2'], splitMode: 'amount', custom: {},
  split: { a1: 500, b2: 500 }, createdAt: 1700000000000, createdBy: 'a1', updatedAt: 1700000000000, ...over,
});

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'divvy-rules-test',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
  });
});
after(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  db = env.unauthenticatedContext().firestore();
});

const seed = async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'trips', TRIP), trip());
    await setDoc(doc(ctx.firestore(), 'trips', TRIP, 'expenses', EXP), expense());
  });
};

test('anyone can create a well-formed trip', async () => {
  await assertSucceeds(setDoc(doc(db, 'trips', TRIP), trip()));
});

test('trip ids must be 20 random characters', async () => {
  await assertFails(setDoc(doc(db, 'trips', 'short'), trip()));
  await assertFails(setDoc(doc(db, 'trips', 'AbCdEfGhIjKlMnOpQr$t'), trip()));
});

test('trips cannot be listed or deleted', async () => {
  await seed();
  await assertSucceeds(getDoc(doc(db, 'trips', TRIP)));
  await assertFails(getDocs(collection(db, 'trips')));
  await assertFails(deleteDoc(doc(db, 'trips', TRIP)));
});

test('trip shape is enforced', async () => {
  await assertFails(setDoc(doc(db, 'trips', TRIP), trip({ evil: 'x' })));
  await assertFails(setDoc(doc(db, 'trips', TRIP), trip({ name: '' })));
  await assertFails(setDoc(doc(db, 'trips', TRIP), trip({ name: 'x'.repeat(81) })));
  await assertFails(setDoc(doc(db, 'trips', TRIP), trip({ baseCurrency: '<b>' })));
  await assertFails(setDoc(doc(db, 'trips', TRIP), trip({ members: 'nope' })));
  await assertFails(setDoc(doc(db, 'trips', TRIP), trip({ members: Array.from({ length: 61 }, (_, i) => ({ id: 'm' + i, name: 'x' })) })));
});

test('createdAt cannot be rewritten', async () => {
  await seed();
  await assertSucceeds(updateDoc(doc(db, 'trips', TRIP), { name: 'New name', updatedAt: 1700000000001 }));
  await assertFails(updateDoc(doc(db, 'trips', TRIP), { createdAt: 5 }));
});

test('valid expenses and payments can be written, edited and deleted', async () => {
  await seed();
  const ref = doc(db, 'trips', TRIP, 'expenses', 'Zz12Cd34Ef56Gh78');
  await assertSucceeds(setDoc(ref, expense()));
  await assertSucceeds(setDoc(ref, expense({ type: 'payment', split: { b2: 1000 }, participants: ['b2'] })));
  await assertSucceeds(setDoc(ref, expense({ currency: 'EUR', rate: 1.0861 })));
  await assertSucceeds(getDocs(collection(db, 'trips', TRIP, 'expenses')));
  await assertSucceeds(deleteDoc(ref));
});

test('expenses can only be added to trips that exist', async () => {
  await assertFails(setDoc(doc(db, 'trips', 'NoSuchTrip0000000000', 'expenses', EXP), expense()));
});

test('expense shape is enforced', async () => {
  await seed();
  const ref = doc(db, 'trips', TRIP, 'expenses', 'Zz12Cd34Ef56Gh78');
  const bad = [
    { evil: 'x' },
    { type: 'hack' },
    { amount: -5 },
    { amount: 10.5 },
    { amount: '1000' },
    { currency: '<script>' },
    { currency: 'usd' },
    { rate: 0 },
    { rate: 'abc' },
    { paidBy: '<img src=x>' },
    { description: 'x'.repeat(121) },
    { split: {} },
    { split: 'nope' },
    { splitMode: 'weird' },
    { createdBy: '<b>' },
  ];
  for (const over of bad) await assertFails(setDoc(ref, expense(over)));
  await assertFails(setDoc(doc(db, 'trips', TRIP, 'expenses', 'bad-id'), expense()));
});
