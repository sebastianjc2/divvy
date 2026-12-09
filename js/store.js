// Data layer. Uses Firebase Firestore when firebase-config.js has a config
// (shared, real-time, works offline), otherwise falls back to localStorage
// so the app still runs as a single-device demo.
import { firebaseConfig } from '../firebase-config.js';
import { randomId } from './ledger.js';

const FB = 'https://www.gstatic.com/firebasejs/13.4.0';

export async function createStore() {
  const hasConfig = firebaseConfig && firebaseConfig.projectId && !String(firebaseConfig.apiKey || '').startsWith('PASTE');
  if (hasConfig) {
    try { return await firebaseStore(firebaseConfig); }
    catch (err) { console.error('Firebase failed to load, falling back to local mode', err); }
  }
  return localStore();
}

async function firebaseStore(config) {
  const [{ initializeApp }, fs] = await Promise.all([
    import(`${FB}/firebase-app.js`),
    import(`${FB}/firebase-firestore.js`),
  ]);
  const app = initializeApp(config);
  let db;
  try {
    db = fs.initializeFirestore(app, {
      localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
    });
  } catch {
    db = fs.getFirestore(app);
  }
  const tripRef = id => fs.doc(db, 'trips', id);
  const expRef = (tripId, id) => fs.doc(db, 'trips', tripId, 'expenses', id);

  return {
    shared: true,
    async createTrip(data) {
      const id = randomId(20);
      await withTimeout(fs.setDoc(tripRef(id), { ...data, createdAt: Date.now(), updatedAt: Date.now() }));
      return id;
    },
    watchTrip(id, cb, onError) {
      return fs.onSnapshot(tripRef(id), { includeMetadataChanges: true }, snap => {
        cb(snap.exists() ? { id: snap.id, ...snap.data() } : null, {
          pending: snap.metadata.hasPendingWrites, fromCache: snap.metadata.fromCache,
        });
      }, onError);
    },
    watchExpenses(tripId, cb, onError) {
      return fs.onSnapshot(fs.collection(db, 'trips', tripId, 'expenses'), snap => {
        cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      }, onError);
    },
    updateTrip(id, patch) {
      return fs.updateDoc(tripRef(id), { ...patch, updatedAt: Date.now() });
    },
    addMember(id, member) {
      return fs.updateDoc(tripRef(id), { members: fs.arrayUnion(member), updatedAt: Date.now() });
    },
    saveExpense(tripId, expense) {
      const { id, ...data } = expense;
      // Don't await: with offline persistence the write is queued locally and
      // the snapshot listener updates the UI immediately.
      const p = fs.setDoc(expRef(tripId, id), data);
      p.catch(err => window.dispatchEvent(new CustomEvent('divvy:error', { detail: err })));
      return Promise.resolve();
    },
    deleteExpense(tripId, id) {
      const p = fs.deleteDoc(expRef(tripId, id));
      p.catch(err => window.dispatchEvent(new CustomEvent('divvy:error', { detail: err })));
      return Promise.resolve();
    },
  };
}

function withTimeout(promise, ms = 12000) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('Timed out — are you online?')), ms)),
  ]);
}

// ---------------------------------------------------------------------------
// localStorage fallback (single device)
function localStore() {
  const KEY = 'divvy:local-db';
  const listeners = new Set();
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || { trips: {} }; } catch { return { trips: {} }; } };
  const save = db => { localStorage.setItem(KEY, JSON.stringify(db)); emit(); };
  const emit = () => listeners.forEach(fn => fn());
  window.addEventListener('storage', e => { if (e.key === KEY) emit(); });

  const sub = fn => { listeners.add(fn); fn(); return () => listeners.delete(fn); };

  return {
    shared: false,
    async createTrip(data) {
      const db = load();
      const id = randomId(20);
      db.trips[id] = { trip: { ...data, createdAt: Date.now(), updatedAt: Date.now() }, expenses: {} };
      save(db);
      return id;
    },
    watchTrip(id, cb) {
      return sub(() => {
        const t = load().trips[id];
        cb(t ? { id, ...t.trip } : null, { pending: false, fromCache: false });
      });
    },
    watchExpenses(id, cb) {
      return sub(() => {
        const t = load().trips[id];
        cb(t ? Object.entries(t.expenses).map(([eid, e]) => ({ id: eid, ...e })) : []);
      });
    },
    async updateTrip(id, patch) {
      const db = load();
      Object.assign(db.trips[id].trip, patch, { updatedAt: Date.now() });
      save(db);
    },
    async addMember(id, member) {
      const db = load();
      db.trips[id].trip.members.push(member);
      save(db);
    },
    async saveExpense(tripId, expense) {
      const db = load();
      const { id, ...data } = expense;
      db.trips[tripId].expenses[id] = data;
      save(db);
    },
    async deleteExpense(tripId, id) {
      const db = load();
      delete db.trips[tripId].expenses[id];
      save(db);
    },
  };
}
