// Database layer: built-in SQLite (node:sqlite), no external dependencies.
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'spendwise.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('expense','income')),
  color TEXT NOT NULL DEFAULT '#0ea5e9',
  icon TEXT NOT NULL DEFAULT 'tag',
  UNIQUE(name, kind)
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('expense','income')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  date TEXT NOT NULL,              -- ISO yyyy-mm-dd
  note TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','card','wallet','bank')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_tx_cat ON transactions(category_id);

CREATE TABLE IF NOT EXISTS budgets (
  month TEXT NOT NULL,             -- yyyy-mm
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  PRIMARY KEY (month, category_id)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

const DEFAULT_CATEGORIES = [
  // expenses
  ['Groceries', 'expense', '#10b981', 'cart'],
  ['Rent & Housing', 'expense', '#6366f1', 'home'],
  ['Transport', 'expense', '#f59e0b', 'car'],
  ['Dining Out', 'expense', '#ef4444', 'food'],
  ['Utilities', 'expense', '#0ea5e9', 'bolt'],
  ['Health', 'expense', '#ec4899', 'health'],
  ['Shopping', 'expense', '#8b5cf6', 'bag'],
  ['Entertainment', 'expense', '#14b8a6', 'film'],
  ['Education', 'expense', '#f97316', 'book'],
  ['Other', 'expense', '#64748b', 'tag'],
  // income
  ['Salary', 'income', '#22c55e', 'cash'],
  ['Freelance', 'income', '#84cc16', 'laptop'],
  ['Other Income', 'income', '#a3e635', 'tag'],
];

function seedCategories() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM categories').get().n;
  if (count > 0) return;
  const ins = db.prepare('INSERT INTO categories (name, kind, color, icon) VALUES (?,?,?,?)');
  for (const c of DEFAULT_CATEGORIES) ins.run(...c);
}

function monthKey(d) { return d.slice(0, 7); }

// Deterministic-ish demo data so a fresh deploy looks alive.
function seedDemoData() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n;
  if (count > 0) return;
  const cats = db.prepare('SELECT id, name, kind FROM categories').all();
  const byName = Object.fromEntries(cats.map(c => [c.name, c.id]));
  const ins = db.prepare(
    'INSERT INTO transactions (type, amount_cents, category_id, date, note, method) VALUES (?,?,?,?,?,?)'
  );
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const rand = mulberry32(20261203);
  const pick = arr => arr[Math.floor(rand() * arr.length)];

  const expenseSeeds = [
    ['Groceries', [900, 4200], ['Carrefour run', 'Weekly groceries', 'Vegetables & fruit', 'Bakery & dairy'], ['cash', 'card']],
    ['Rent & Housing', [650000, 650000], ['Monthly rent'], ['bank']],
    ['Transport', [3000, 22000], ['Uber ride', 'Metro & microbus', 'Fuel top-up'], ['cash', 'wallet']],
    ['Dining Out', [4500, 38000], ['Dinner with friends', 'Coffee & snacks', 'Friday lunch'], ['card', 'wallet', 'cash']],
    ['Utilities', [15000, 62000], ['Electricity bill', 'Home internet', 'Mobile recharge', 'Water & gas'], ['wallet', 'card']],
    ['Health', [8000, 55000], ['Pharmacy', 'Dentist visit', 'Lab tests'], ['cash', 'card']],
    ['Shopping', [12000, 95000], ['New running shoes', 'T-shirts', 'Phone case'], ['card']],
    ['Entertainment', [5000, 30000], ['Cinema tickets', 'Streaming subscription', 'PlayStation top-up'], ['card', 'wallet']],
    ['Education', [10000, 80000], ['Online course', 'Technical books'], ['card']],
  ];

  for (let m = 5; m >= 0; m--) {
    const d = new Date(now.getFullYear(), now.getMonth() - m, 1);
    const y = d.getFullYear(), mo = d.getMonth();
    const daysInMonth = new Date(y, mo + 1, 0).getDate();
    const maxDay = m === 0 ? now.getDate() : daysInMonth;

    // salary on the 1st
    ins.run('income', 2850000, byName['Salary'], `${y}-${pad(mo + 1)}-01`, 'Monthly salary', 'bank');
    if (rand() > 0.5) ins.run('income', Math.round((30000 + rand() * 90000) / 50) * 50, byName['Freelance'], `${y}-${pad(mo + 1)}-${pad(Math.min(maxDay, 3 + Math.floor(rand() * 20)))}`, 'Freelance project', 'bank');

    ins.run('expense', 650000, byName['Rent & Housing'], `${y}-${pad(mo + 1)}-02`, 'Monthly rent', 'bank');

    for (const [cat, [lo, hi], notes, methods] of expenseSeeds) {
      if (cat === 'Rent & Housing') continue;
      const n = 2 + Math.floor(rand() * 5);
      for (let i = 0; i < n; i++) {
        const day = 1 + Math.floor(rand() * maxDay);
        const amt = Math.round((lo + rand() * (hi - lo)) / 50) * 50;
        ins.run('expense', amt, byName[cat], `${y}-${pad(mo + 1)}-${pad(day)}`, pick(notes), pick(methods));
      }
    }
  }
}

// Tiny seeded PRNG so demo data is stable across fresh deploys.
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

seedCategories();
if (process.env.SEED_DEMO !== '0') seedDemoData();

module.exports = { db, monthKey, getSetting, setSetting, seedCategories, seedDemoData };
