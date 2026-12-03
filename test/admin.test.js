'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spendwise-admin-test-')), 'test.db');
process.env.SEED_DEMO = '0';
process.env.PORT = '0';

const { server } = require('../src/server');

let base;
test.before(async () => {
  await new Promise(resolve => server.on('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('admin state starts unset; stats require auth', async () => {
  const state = await (await fetch(`${base}/api/admin/state`)).json();
  assert.strictEqual(state.passwordSet, false);
  const stats = await fetch(`${base}/api/admin/stats`);
  assert.strictEqual(stats.status, 401);
});

test('first login sets the password; wrong password rejected after', async () => {
  const login = pw => fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: pw }),
  });
  const first = await login('s3cret-admin');
  assert.strictEqual(first.status, 200);
  const { token } = await first.json();
  assert.ok(token.length > 20);

  const stats = await fetch(`${base}/api/admin/stats`, { headers: { Authorization: `Bearer ${token}` } });
  assert.strictEqual(stats.status, 200);
  const body = await stats.json();
  assert.ok('transactions' in body);

  const wrong = await login('nope-nope');
  assert.strictEqual(wrong.status, 401);
  const right = await login('s3cret-admin');
  assert.strictEqual(right.status, 200);
});

test('admin can list and delete transactions; wipe clears all', async () => {
  const login = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 's3cret-admin' }),
  });
  const { token } = await login.json();
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const boot = await (await fetch(`${base}/api/bootstrap`)).json();
  const cat = boot.categories.find(c => c.kind === 'expense');
  await fetch(`${base}/api/transactions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'expense', amount: 10, category_id: cat.id, date: '2027-02-01', note: 'admin test' }),
  });

  const list = await (await fetch(`${base}/api/admin/transactions`, { headers: auth })).json();
  assert.strictEqual(list.rows.length, 1);
  assert.strictEqual(list.rows[0].note, 'admin test');

  const del = await fetch(`${base}/api/admin/transactions/${list.rows[0].id}`, { method: 'DELETE', headers: auth });
  assert.strictEqual(del.status, 200);

  await fetch(`${base}/api/transactions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'expense', amount: 5, category_id: cat.id, date: '2027-02-02' }),
  });
  const wipe = await fetch(`${base}/api/admin/wipe`, { method: 'POST', headers: auth });
  assert.strictEqual(wipe.status, 200);
  const list2 = await (await fetch(`${base}/api/admin/transactions`, { headers: auth })).json();
  assert.strictEqual(list2.rows.length, 0);
});

test('logout invalidates the session', async () => {
  const login = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 's3cret-admin' }),
  });
  const { token } = await login.json();
  const auth = { Authorization: `Bearer ${token}` };
  await fetch(`${base}/api/admin/logout`, { method: 'POST', headers: auth });
  const stats = await fetch(`${base}/api/admin/stats`, { headers: auth });
  assert.strictEqual(stats.status, 401);
});

test('admin page served', async () => {
  const res = await fetch(`${base}/admin.html`);
  assert.strictEqual(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('SpendWise Admin'));
});
