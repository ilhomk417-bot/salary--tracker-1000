import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { FinanceDatabase } from './db.js';
import { createServer } from './server.js';

describe('Salary Tracker Backend API & SQLite', () => {
  let db;
  let server;
  let baseUrl;

  before(async () => {
    db = new FinanceDatabase(':memory:');
    server = createServer(db);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  it('GET /api/health returns ok', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });

  it('GET /api/state seeds default categories and settings', async () => {
    const res = await fetch(`${baseUrl}/api/state`);
    assert.equal(res.status, 200);
    const state = await res.json();
    assert.deepEqual(state.transactions, []);
    assert.ok(state.categories.expense.length >= 10);
    assert.ok(state.categories.income.length >= 6);
    assert.deepEqual(state.settings, { currency: '₽', theme: 'light' });
  });

  it('CRUD /api/transactions works with SQLite', async () => {
    // Create
    const createRes = await fetch(`${baseUrl}/api/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'expense',
        categoryId: 'products',
        amount: 1250.5,
        description: 'Молоко и хлеб',
        date: '2026-12-18'
      })
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.ok(created.id);
    assert.equal(created.amount, 1250.5);

    // Read
    const listRes = await fetch(`${baseUrl}/api/transactions?type=expense`);
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, created.id);

    // Update
    const updateRes = await fetch(`${baseUrl}/api/transactions/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 1500, description: 'Супермаркет' })
    });
    assert.equal(updateRes.status, 200);
    const updated = await updateRes.json();
    assert.equal(updated.amount, 1500);
    assert.equal(updated.description, 'Супермаркет');

    // Delete
    const delRes = await fetch(`${baseUrl}/api/transactions/${created.id}`, {
      method: 'DELETE'
    });
    assert.equal(delRes.status, 200);
    assert.deepEqual(await delRes.json(), { deleted: true });

    const emptyRes = await fetch(`${baseUrl}/api/transactions`);
    assert.deepEqual(await emptyRes.json(), []);
  });

  it('CRUD /api/categories protects system categories', async () => {
    // Cannot delete system category
    const sysDelRes = await fetch(`${baseUrl}/api/categories/expense/products`, {
      method: 'DELETE'
    });
    assert.equal(sysDelRes.status, 400);

    // Create custom category
    const createRes = await fetch(`${baseUrl}/api/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'expense', name: 'Кофе', icon: '☕' })
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.system, false);

    // Update custom category
    const updateRes = await fetch(`${baseUrl}/api/categories/expense/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Кофейни', icon: '🥐' })
    });
    assert.equal(updateRes.status, 200);
    assert.equal((await updateRes.json()).name, 'Кофейни');

    // Delete custom category
    const delRes = await fetch(`${baseUrl}/api/categories/expense/${created.id}`, {
      method: 'DELETE'
    });
    assert.equal(delRes.status, 200);
  });

  it('PUT /api/settings and POST /api/reset work', async () => {
    const putRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currency: '$', theme: 'dark' })
    });
    assert.equal(putRes.status, 200);
    assert.deepEqual(await putRes.json(), { currency: '$', theme: 'dark' });

    const resetRes = await fetch(`${baseUrl}/api/reset`, { method: 'POST' });
    assert.equal(resetRes.status, 200);
    const state = await resetRes.json();
    assert.deepEqual(state.settings, { currency: '₽', theme: 'light' });
    assert.deepEqual(state.transactions, []);
  });

  it('serves index.html on GET /', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('Учёт личных финансов'));
  });
});
