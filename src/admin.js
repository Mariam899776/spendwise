// Admin auth + handlers: first-run password setup (PBKDF2), bearer sessions.
'use strict';
const crypto = require('node:crypto');
const { db, getSetting, setSetting } = require('./db');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessions = new Map(); // token -> expiresAt

// stricter limiter for login attempts: ip -> {count, reset}
const loginBuckets = new Map();
function loginLimited(ip) {
  const now = Date.now();
  let b = loginBuckets.get(ip);
  if (!b || now > b.reset) { b = { count: 0, reset: now + 5 * 60_000 }; loginBuckets.set(ip, b); }
  b.count++;
  return b.count > 10;
}

function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 120_000, 32, 'sha256').toString('hex');
  return { salt, hash };
}

function isSet() { return !!getSetting('admin_password_hash', ''); }

function login(password) {
  if (!password || typeof password !== 'string' || password.length < 4 || password.length > 100) {
    return { error: 'Password must be 4-100 characters.' };
  }
  if (!isSet()) {
    const { salt, hash } = hashPassword(password);
    setSetting('admin_password_hash', hash);
    setSetting('admin_password_salt', salt);
  }
  const salt = getSetting('admin_password_salt', '');
  const expected = getSetting('admin_password_hash', '');
  const { hash } = hashPassword(password, salt);
  const ok = crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(expected, 'hex'));
  if (!ok) return { error: 'Wrong password.' };
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  return { token, firstRun: false };
}

function check(req) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  const exp = token && sessions.get(token);
  if (!exp) return false;
  if (Date.now() > exp) { sessions.delete(token); return false; }
  return true;
}

function logout(req) {
  const h = req.headers['authorization'] || '';
  if (h.startsWith('Bearer ')) sessions.delete(h.slice(7));
}

function stats() {
  const tx = db.prepare(`SELECT COUNT(*) AS n,
    COALESCE(SUM(CASE WHEN type='income' THEN amount_cents END),0) AS inc,
    COALESCE(SUM(CASE WHEN type='expense' THEN amount_cents END),0) AS exp,
    MIN(date) AS first_date, MAX(date) AS last_date FROM transactions`).get();
  const cats = db.prepare('SELECT COUNT(*) AS n FROM categories').get().n;
  const budgets = db.prepare('SELECT COUNT(*) AS n FROM budgets').get().n;
  const topCats = db.prepare(`SELECT c.name, c.color, SUM(t.amount_cents) AS total
    FROM transactions t JOIN categories c ON c.id=t.category_id
    WHERE t.type='expense' GROUP BY c.id ORDER BY total DESC LIMIT 5`).all();
  return {
    transactions: tx.n,
    income_cents: tx.inc,
    expense_cents: tx.exp,
    first_date: tx.first_date, last_date: tx.last_date,
    categories: cats, budgets,
    top_categories: topCats,
    active_sessions: sessions.size,
    started_at: STARTED_AT,
  };
}

const STARTED_AT = new Date().toISOString();

module.exports = { login, check, logout, stats, isSet, loginLimited };
