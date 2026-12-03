// SpendWise server: zero-dependency Node HTTP server + JSON API + static files.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { db, getSetting, setSetting, seedDemoData } = require('./db');
const { buildXlsx } = require('./xlsx');
const admin = require('./admin');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// ---- tiny per-IP rate limiter for mutations ----
const buckets = new Map(); // ip -> {count, reset}
function rateLimited(ip) {
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b || now > b.reset) { b = { count: 0, reset: now + 60_000 }; buckets.set(ip, b); }
  b.count++;
  if (buckets.size > 5000) { // basic hygiene
    for (const [k, v] of buckets) if (now > v.reset) buckets.delete(k);
  }
  return b.count > 60; // 60 mutations/min per IP
}

function send(res, status, body, headers = {}) {
  const isObj = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  const data = isObj ? JSON.stringify(body) : body;
  res.writeHead(status, {
    'Content-Type': isObj ? 'application/json; charset=utf-8' : (headers['Content-Type'] || 'text/plain; charset=utf-8'),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    ...headers,
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 1_000_000) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

const currentMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const VALID_METHODS = new Set(['cash', 'card', 'wallet', 'bank']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

function validateTx(body) {
  const errors = [];
  const type = body.type === 'income' ? 'income' : 'expense';
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) errors.push('amount must be a positive number');
  const amount_cents = Math.round(amount * 100);
  const date = DATE_RE.test(body.date || '') ? body.date : null;
  if (!date) errors.push('date must be yyyy-mm-dd');
  const catId = Number(body.category_id);
  const cat = Number.isInteger(catId) ? db.prepare('SELECT id, kind FROM categories WHERE id = ?').get(catId) : null;
  if (!cat) errors.push('unknown category');
  else if (cat.kind !== type) errors.push('category kind does not match transaction type');
  const method = VALID_METHODS.has(body.method) ? body.method : 'cash';
  const note = String(body.note || '').slice(0, 200);
  return { errors, tx: { type, amount_cents, category_id: catId, date, note, method } };
}

function monthSummary(month) {
  const like = month + '%';
  const totals = db.prepare(`
    SELECT type, COALESCE(SUM(amount_cents),0) AS total, COUNT(*) AS n
    FROM transactions WHERE date LIKE ? GROUP BY type`).all(like);
  const income = totals.find(t => t.type === 'income')?.total || 0;
  const expense = totals.find(t => t.type === 'expense')?.total || 0;

  const byCategory = db.prepare(`
    SELECT c.id, c.name, c.color, c.icon, c.kind, SUM(t.amount_cents) AS total, COUNT(*) AS n
    FROM transactions t JOIN categories c ON c.id = t.category_id
    WHERE t.date LIKE ? GROUP BY c.id ORDER BY total DESC`).all(like);

  const daily = db.prepare(`
    SELECT date, type, SUM(amount_cents) AS total
    FROM transactions WHERE date LIKE ? GROUP BY date, type ORDER BY date`).all(like);

  const budgets = db.prepare(`
    SELECT b.category_id, b.amount_cents AS budget, c.name, c.color,
           COALESCE((SELECT SUM(t.amount_cents) FROM transactions t
             WHERE t.category_id = b.category_id AND t.type='expense' AND t.date LIKE ?), 0) AS spent
    FROM budgets b JOIN categories c ON c.id = b.category_id
    WHERE b.month = ?`).all(like, month);

  return { month, income_cents: income, expense_cents: expense, net_cents: income - expense, byCategory, daily, budgets };
}

function exportWorkbook(month) {
  const params = [];
  let where = '';
  if (month) { where = 'WHERE t.date LIKE ?'; params.push(month + '%'); }
  const tx = db.prepare(`
    SELECT t.date, t.type, c.name AS category, t.note, t.method, t.amount_cents
    FROM transactions t JOIN categories c ON c.id = t.category_id ${where}
    ORDER BY t.date DESC, t.id DESC`).all(...params);

  const txRows = [['Date', 'Type', 'Category', 'Note', 'Method', 'Amount']];
  for (const r of tx) {
    txRows.push([r.date, r.type, r.category, r.note, r.method,
      { v: (r.type === 'expense' ? -1 : 1) * r.amount_cents / 100, style: 2 }]);
  }

  const catRows = [['Category', 'Type', 'Transactions', 'Total']];
  const byCat = db.prepare(`
    SELECT c.name, c.kind, COUNT(*) AS n, SUM(t.amount_cents) AS total
    FROM transactions t JOIN categories c ON c.id = t.category_id ${where}
    GROUP BY c.id ORDER BY total DESC`).all(...params);
  for (const r of byCat) catRows.push([r.name, r.kind, r.n, { v: r.total / 100, style: 2 }]);

  const monthRows = [['Month', 'Income', 'Expenses', 'Net', 'Savings rate %']];
  const byMonth = db.prepare(`
    SELECT substr(date,1,7) AS m,
      SUM(CASE WHEN type='income' THEN amount_cents ELSE 0 END) AS inc,
      SUM(CASE WHEN type='expense' THEN amount_cents ELSE 0 END) AS exp
    FROM transactions t ${where} GROUP BY m ORDER BY m DESC`).all(...params);
  for (const r of byMonth) {
    const rate = r.inc > 0 ? Math.round(((r.inc - r.exp) / r.inc) * 1000) / 10 : 0;
    monthRows.push([r.m, { v: r.inc / 100, style: 2 }, { v: r.exp / 100, style: 2 }, { v: (r.inc - r.exp) / 100, style: 2 }, rate]);
  }

  return buildXlsx([
    { name: 'Transactions', rows: txRows },
    { name: 'By Category', rows: catRows },
    { name: 'Monthly Summary', rows: monthRows },
  ]);
}

async function handleApi(req, res, url, ip) {
  const p = url.pathname;
  const method = req.method;

  if (method !== 'GET' && rateLimited(ip)) {
    return send(res, 429, { error: 'Too many requests, slow down.' });
  }

  // GET /api/bootstrap
  if (p === '/api/bootstrap' && method === 'GET') {
    const categories = db.prepare('SELECT * FROM categories ORDER BY kind, name').all();
    const months = db.prepare("SELECT DISTINCT substr(date,1,7) AS m FROM transactions ORDER BY m DESC").all().map(r => r.m);
    return send(res, 200, {
      categories,
      months,
      currency: getSetting('currency', 'EGP'),
      currentMonth: currentMonth(),
    });
  }

  // GET /api/summary?month=yyyy-mm
  if (p === '/api/summary' && method === 'GET') {
    const month = MONTH_RE.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : currentMonth();
    return send(res, 200, monthSummary(month));
  }

  // GET /api/trends  (last 6 months income vs expense)
  if (p === '/api/trends' && method === 'GET') {
    const rows = db.prepare(`
      SELECT substr(date,1,7) AS m,
        SUM(CASE WHEN type='income' THEN amount_cents ELSE 0 END) AS inc,
        SUM(CASE WHEN type='expense' THEN amount_cents ELSE 0 END) AS exp
      FROM transactions GROUP BY m ORDER BY m DESC LIMIT 6`).all();
    return send(res, 200, { months: rows.reverse() });
  }

  // GET /api/transactions?month=&type=&category=&q=&page=
  if (p === '/api/transactions' && method === 'GET') {
    const conds = [], params = [];
    const month = url.searchParams.get('month');
    if (month && MONTH_RE.test(month)) { conds.push('t.date LIKE ?'); params.push(month + '%'); }
    const type = url.searchParams.get('type');
    if (type === 'income' || type === 'expense') { conds.push('t.type = ?'); params.push(type); }
    const cat = Number(url.searchParams.get('category'));
    if (Number.isInteger(cat) && cat > 0) { conds.push('t.category_id = ?'); params.push(cat); }
    const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
    if (q) { conds.push('t.note LIKE ?'); params.push('%' + q.replace(/[%_]/g, '') + '%'); }
    const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
    const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
    const per = 15;
    const total = db.prepare(`SELECT COUNT(*) AS n FROM transactions t ${where}`).get(...params).n;
    const rows = db.prepare(`
      SELECT t.*, c.name AS category_name, c.color AS category_color, c.icon AS category_icon
      FROM transactions t JOIN categories c ON c.id = t.category_id ${where}
      ORDER BY t.date DESC, t.id DESC LIMIT ? OFFSET ?`).all(...params, per, (page - 1) * per);
    return send(res, 200, { rows, total, page, per });
  }

  // POST /api/transactions
  if (p === '/api/transactions' && method === 'POST') {
    const body = await readBody(req);
    const { errors, tx } = validateTx(body);
    if (errors.length) return send(res, 400, { error: errors.join('; ') });
    const info = db.prepare(
      'INSERT INTO transactions (type, amount_cents, category_id, date, note, method) VALUES (?,?,?,?,?,?)'
    ).run(tx.type, tx.amount_cents, tx.category_id, tx.date, tx.note, tx.method);
    return send(res, 201, { id: Number(info.lastInsertRowid) });
  }

  // PUT /api/transactions/:id
  const txMatch = p.match(/^\/api\/transactions\/(\d+)$/);
  if (txMatch && method === 'PUT') {
    const id = Number(txMatch[1]);
    if (!db.prepare('SELECT id FROM transactions WHERE id = ?').get(id)) return send(res, 404, { error: 'not found' });
    const body = await readBody(req);
    const { errors, tx } = validateTx(body);
    if (errors.length) return send(res, 400, { error: errors.join('; ') });
    db.prepare('UPDATE transactions SET type=?, amount_cents=?, category_id=?, date=?, note=?, method=? WHERE id=?')
      .run(tx.type, tx.amount_cents, tx.category_id, tx.date, tx.note, tx.method, id);
    return send(res, 200, { ok: true });
  }
  if (txMatch && method === 'DELETE') {
    const info = db.prepare('DELETE FROM transactions WHERE id = ?').run(Number(txMatch[1]));
    return send(res, info.changes ? 200 : 404, { ok: !!info.changes });
  }

  // POST /api/categories
  if (p === '/api/categories' && method === 'POST') {
    const body = await readBody(req);
    const name = String(body.name || '').trim().slice(0, 40);
    const kind = body.kind === 'income' ? 'income' : 'expense';
    const color = /^#[0-9a-fA-F]{6}$/.test(body.color || '') ? body.color : '#0ea5e9';
    if (!name) return send(res, 400, { error: 'name required' });
    try {
      const info = db.prepare('INSERT INTO categories (name, kind, color) VALUES (?,?,?)').run(name, kind, color);
      return send(res, 201, { id: Number(info.lastInsertRowid) });
    } catch {
      return send(res, 409, { error: 'category already exists' });
    }
  }
  const catMatch = p.match(/^\/api\/categories\/(\d+)$/);
  if (catMatch && method === 'DELETE') {
    const id = Number(catMatch[1]);
    const used = db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?').get(id).n;
    if (used > 0) return send(res, 409, { error: `category has ${used} transactions` });
    db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    return send(res, 200, { ok: true });
  }

  // PUT /api/budgets  {month, category_id, amount}
  if (p === '/api/budgets' && method === 'PUT') {
    const body = await readBody(req);
    const month = MONTH_RE.test(body.month || '') ? body.month : currentMonth();
    const catId = Number(body.category_id);
    const amount = Number(body.amount);
    if (!Number.isInteger(catId)) return send(res, 400, { error: 'category_id required' });
    if (!Number.isFinite(amount) || amount < 0) return send(res, 400, { error: 'amount must be >= 0' });
    if (amount === 0) {
      db.prepare('DELETE FROM budgets WHERE month = ? AND category_id = ?').run(month, catId);
    } else {
      db.prepare(`INSERT INTO budgets (month, category_id, amount_cents) VALUES (?,?,?)
        ON CONFLICT(month, category_id) DO UPDATE SET amount_cents = excluded.amount_cents`)
        .run(month, catId, Math.round(amount * 100));
    }
    return send(res, 200, { ok: true });
  }

  // PUT /api/settings {currency}
  if (p === '/api/settings' && method === 'PUT') {
    const body = await readBody(req);
    if (body.currency && /^[A-Z]{3}$/.test(body.currency)) setSetting('currency', body.currency);
    return send(res, 200, { ok: true, currency: getSetting('currency', 'EGP') });
  }

  // POST /api/demo/reset  (clear and reseed demo data)
  if (p === '/api/demo/reset' && method === 'POST') {
    db.exec('DELETE FROM transactions; DELETE FROM budgets;');
    seedDemoData();
    return send(res, 200, { ok: true });
  }

  // ---- admin (password-protected; first password set becomes the admin password) ----

  // GET /api/admin/state  {passwordSet: bool}
  if (p === '/api/admin/state' && method === 'GET') {
    return send(res, 200, { passwordSet: admin.isSet(), authed: admin.check(req) });
  }

  // POST /api/admin/login {password}
  if (p === '/api/admin/login' && method === 'POST') {
    if (admin.loginLimited(ip)) return send(res, 429, { error: 'Too many attempts, try again in a few minutes.' });
    const body = await readBody(req);
    const result = admin.login(String(body.password || ''));
    if (result.error) return send(res, 401, { error: result.error });
    return send(res, 200, { token: result.token });
  }

  // POST /api/admin/logout
  if (p === '/api/admin/logout' && method === 'POST') {
    admin.logout(req);
    return send(res, 200, { ok: true });
  }

  // GET /api/admin/stats
  if (p === '/api/admin/stats' && method === 'GET') {
    if (!admin.check(req)) return send(res, 401, { error: 'unauthorized' });
    return send(res, 200, admin.stats());
  }

  // GET /api/admin/transactions  (latest 200, all months)
  if (p === '/api/admin/transactions' && method === 'GET') {
    if (!admin.check(req)) return send(res, 401, { error: 'unauthorized' });
    const rows = db.prepare(`
      SELECT t.*, c.name AS category_name, c.color AS category_color
      FROM transactions t JOIN categories c ON c.id = t.category_id
      ORDER BY t.date DESC, t.id DESC LIMIT 200`).all();
    return send(res, 200, { rows });
  }

  // DELETE /api/admin/transactions/:id
  const adminTxMatch = p.match(/^\/api\/admin\/transactions\/(\d+)$/);
  if (adminTxMatch && method === 'DELETE') {
    if (!admin.check(req)) return send(res, 401, { error: 'unauthorized' });
    const info = db.prepare('DELETE FROM transactions WHERE id = ?').run(Number(adminTxMatch[1]));
    return send(res, info.changes ? 200 : 404, { ok: !!info.changes });
  }

  // POST /api/admin/wipe  (delete ALL transactions + budgets, keep categories)
  if (p === '/api/admin/wipe' && method === 'POST') {
    if (!admin.check(req)) return send(res, 401, { error: 'unauthorized' });
    db.exec('DELETE FROM transactions; DELETE FROM budgets;');
    return send(res, 200, { ok: true });
  }

  // GET /api/export.xlsx?month=
  if (p === '/api/export.xlsx' && method === 'GET') {
    const month = MONTH_RE.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : null;
    const buf = exportWorkbook(month);
    const name = month ? `spendwise-${month}.xlsx` : 'spendwise-all.xlsx';
    return send(res, 200, buf, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${name}"`,
    });
  }

  return send(res, 404, { error: 'unknown endpoint' });
}

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR)) return send(res, 403, 'forbidden');
  fs.readFile(filePath, (err, data) => {
    if (err) return send(res, 404, 'not found');
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': type,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    };
    const accept = String(req.headers['accept-encoding'] || '');
    if (accept.includes('gzip') && (ext === '.html' || ext === '.css' || ext === '.js') && data.length > 1024) {
      zlib.gzip(data, (e, gz) => {
        if (e) { res.writeHead(200, headers); res.end(data); return; }
        res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' });
        res.end(gz);
      });
      return;
    }
    res.writeHead(200, headers);
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url, ip);
    if (req.method !== 'GET') return send(res, 405, 'method not allowed');
    return serveStatic(req, res, url);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, err.message === 'invalid JSON' || err.message === 'body too large' ? 400 : 500, { error: err.message });
  }
});

server.listen(PORT, () => console.log(`SpendWise listening on :${PORT}`));
module.exports = { server, exportWorkbook, monthSummary };
