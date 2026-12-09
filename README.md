# Divvy

Split trip expenses with friends — no Venmo required.

Everyone opens the same trip link and logs what they paid (in any currency).
Divvy works out the **fewest possible payments** to settle everyone up, so you
can pay each other back however you like: cash, Zelle, ATH Móvil, PayPal…

**Live:** https://sebastianjc2.github.io/divvy/

## Features

- Shared trips via a private link — no accounts or sign-ups
- Real-time sync between phones (Firebase Firestore), and works offline
- Splits: equal (default), custom amounts that auto-rebalance, percent, or shares
- Multiple currencies per trip with live exchange rates (editable)
- Minimum-transaction settle-up (exact algorithm, not just greedy)
- "Mark paid" to record settle-up payments; copy a summary for the group chat
- Each person can add how they'd like to be paid
- Installable on your home screen (PWA), light & dark mode

## How it works

No build step — it's plain HTML, CSS and JavaScript modules, served by GitHub Pages.

| File | What it does |
| --- | --- |
| `js/ledger.js` | Money math, splitting, balances and the settle-up algorithm |
| `js/store.js` | Firestore (shared) or localStorage (demo) data layer |
| `js/rates.js` | Exchange rates from open.er-api.com |
| `js/app.js` | UI |
| `firebase-config.js` | Your Firebase web config (`null` = single-device demo mode) |
| `firestore.rules` | Security rules to paste into the Firebase console |

### The settle-up algorithm

Each person's balance = what they paid − their share. Finding the fewest
payments is equivalent to splitting people into the largest number of groups
whose balances sum to zero (a group of *k* people needs *k − 1* payments). Divvy
solves that exactly with a bitmask dynamic program (up to 20 people with
non-zero balances; it falls back to a greedy match beyond that).

## Setting up Firebase (one time, ~5 minutes)

1. Go to https://console.firebase.google.com → **Add project** (Google Analytics not needed).
2. **Build → Firestore Database → Create database** → pick a location → start in **production mode**.
3. In Firestore, open the **Rules** tab, paste the contents of [`firestore.rules`](firestore.rules), and **Publish**.
4. **Project settings (⚙) → General → Your apps → Web (`</>`)** → register an app (no hosting needed).
5. Copy the `firebaseConfig` object into `firebase-config.js`:

   ```js
   export const firebaseConfig = {
     apiKey: "…",
     authDomain: "….firebaseapp.com",
     projectId: "…",
     storageBucket: "…",
     messagingSenderId: "…",
     appId: "…",
   };
   ```

   These values are meant to be public; the security rules control access.

6. Commit and push. GitHub Pages redeploys in about a minute.

> **Privacy model:** there are no accounts. Anyone with a trip's link can view
> and edit that trip, but trips can't be listed or guessed (20-character random IDs).

## Run locally

```bash
python3 -m http.server 8080
# open http://localhost:8080
node --test tests/*.mjs   # unit tests
```
