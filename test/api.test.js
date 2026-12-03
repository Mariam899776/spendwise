'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spendwise-test-')), 'test.db');
process.env.SEED_DEMO = '0';
process.env.PORT = '0'; // random port

const { server } = require('../src/server');

let base;
test.before(async () => {
  await new Promise(resolve => server.on('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('bootstrap returns categories and current month', async () => {
  const res = await fetch(`${base}/api/bootstrap`);
  assert.strictEqual(res.status, 200);
  const data = await res.json();
  assert.ok(data.categories.length >= 10);
  assert.match(data.currentMonth, /^\d{4}-\d{2}$/);
  assert.strictEqual(data.currency, 'EGP');
});

test('create, read, update, delete a transaction', async () => {
  const boot = await (await fetch(`${base}/api/bootstrap`)).json();
  const cat = boot.categories.find(c => c.kind === 'expense');

  const create = await fetch(`${base}/api/transactions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'expense', amount: 42.5, category_id: cat.id, date: '2026-12-01', note: 'Test coffee', method: 'card' }),
  });
  assert.strictEqual(create.status, 201);
  const { id } = await create.json();
  assert.ok(id > 0);

  const list = await (await fetch(`${base}/api/transactions?month=2026-12&q=coffee`)).json();
  assert.strictEqual(list.total, 1);
  assert.strictEqual(list.rows[0].amount_cents, 4250);
  assert.strictEqual(list.rows[0].category_name, cat.name);

  const upd = await fetch(`${base}/api/transactions/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'expense', amount: 50, category_id: cat.id, date: '2026-12-02', note: 'Bigger coffee', method: 'cash' }),
  });
  assert.strictEqual(upd.status, 200);

  const list2 = await (await fetch(`${base}/api/transactions?month=2026-12`)).json();
  assert.strictEqual(list2.rows[0].amount_cents, 5000);

  const del = await fetch(`${base}/api/transactions/${id}`, { method: 'DELETE' });
  assert.strictEqual(del.status, 200);
  const list3 = await (await fetch(`${base}/api/transactions?month=2026-12`)).json();
  assert.strictEqual(list3.total, 0);
});

test('rejects invalid input', async () => {
  const bad = await fetch(`${base}/api/transactions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'expense', amount: -5, category_id: 999, date: 'not-a-date' }),
  });
  assert.strictEqual(bad.status, 400);
  const { error } = await bad.json();
  assert.ok(error.length > 0);
});

test('category kind must match transaction type', async () => {
  const boot = await (await fetch(`${base}/api/bootstrap`)).json();
  const incomeCat = boot.categories.find(c => c.kind === 'income');
  const res = await fetch(`${base}/api/transactions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'expense', amount: 10, category_id: incomeCat.id, date: '2026-12-01' }),
  });
  assert.strictEqual(res.status, 400);
});

test('summary math and budgets', async () => {
  const boot = await (await fetch(`${base}/api/bootstrap`)).json();
  const expCat = boot.categories.find(c => c.name === 'Groceries');
  const incCat = boot.categories.find(c => c.name === 'Salary');
  const post = (type, amount, category_id, date) => fetch(`${base}/api/transactions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, amount, category_id, date }),
  });
  await post('income', 1000, incCat.id, '2027-01-05');
  await post('expense', 250, expCat.id, '2027-01-10');
  await post('expense', 150, expCat.id, '2027-01-11');

  const summary = await (await fetch(`${base}/api/summary?month=2027-01`)).json();
  assert.strictEqual(summary.income_cents, 100000);
  assert.strictEqual(summary.expense_cents, 40000);
  assert.strictEqual(summary.net_cents, 60000);

  await fetch(`${base}/api/budgets`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ month: '2027-01', category_id: expCat.id, amount: 300 }),
  });
  const s2 = await (await fetch(`${base}/api/summary?month=2027-01`)).json();
  const b = s2.budgets.find(x => x.category_id === expCat.id);
  assert.strictEqual(b.budget, 30000);
  assert.strictEqual(b.spent, 40000); // over budget

  // amount 0 removes the budget
  await fetch(`${base}/api/budgets`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ month: '2027-01', category_id: expCat.id, amount: 0 }),
  });
  const s3 = await (await fetch(`${base}/api/summary?month=2027-01`)).json();
  assert.strictEqual(s3.budgets.length, 0);
});

test('excel export returns a workbook', async () => {
  const res = await fetch(`${base}/api/export.xlsx`);
  assert.strictEqual(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.strictEqual(buf.readUInt32LE(0), 0x04034b50);
  assert.ok(buf.length > 1000);
});

test('demo reset reseeds data', async () => {
  const res = await fetch(`${base}/api/demo/reset`, { method: 'POST' });
  assert.strictEqual(res.status, 200);
  const list = await (await fetch(`${base}/api/transactions`)).json();
  assert.ok(list.total > 50);
});

test('static index served with security headers', async () => {
  const res = await fetch(`${base}/`);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
  const html = await res.text();
  assert.ok(html.includes('SpendWise'));
});

test('path traversal blocked', async () => {
  const res = await fetch(`${base}/../src/server.js`, { headers: { host: 'x' } });
  assert.ok([403, 404].includes(res.status));
});
