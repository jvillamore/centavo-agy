import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createNotificationsServer } from '../src/server.js';

function createMockBudgetsClient(budgets = []) {
  return {
    async findBudget({ category, period }) {
      const normalizedCategory = String(category).trim().toLowerCase();
      const normalizedPeriod = String(period).trim().toLowerCase();
      return (
        budgets.find(
          (b) => b.category === normalizedCategory && b.period === normalizedPeriod,
        ) ?? null
      );
    },
  };
}

async function startTestServer(overrides = {}) {
  const defaultBudgets = [
    { id: 'budget-food', category: 'comida', limit: 200, period: '2026-12' },
    { id: 'budget-transport', category: 'transporte', limit: 100, period: '2026-12' },
  ];

  const { server, notificationStore, budgetsClient } = createNotificationsServer({
    config: {
      port: 0,
      budgetsServiceUrl: 'http://127.0.0.1:3003',
    },
    budgetsClient: createMockBudgetsClient(defaultBudgets),
    ...overrides,
  });

  await new Promise((resolve) => server.listen(0, resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    server,
    notificationStore,
    budgetsClient,
  };
}

describe('notifications-service', () => {
  let ctx;

  beforeEach(async () => {
    ctx = await startTestServer();
  });

  afterEach(async () => {
    await new Promise((resolve) => ctx.server.close(resolve));
  });

  it('responds ok on GET /health', async () => {
    const res = await fetch(`${ctx.baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, { status: 'ok', service: 'notifications-service' });
  });

  it('does not generate an alert when transaction is within budget', async () => {
    const res = await fetch(`${ctx.baseUrl}/events/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction: {
          id: 'tx-1',
          amount: 120,
          category: '  Comida ',
          date: '2026-12-10T12:00:00.000Z',
        },
      }),
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.alertGenerated, false);
    assert.equal(data.alert, null);
    assert.equal(data.evaluation.category, 'comida');
    assert.equal(data.evaluation.period, '2026-12');
    assert.equal(data.evaluation.totalSpent, 120);
    assert.equal(data.evaluation.remaining, 80);
  });

  it('generates an overspending alert when accumulated transactions exceed budget limit', async () => {
    const first = await fetch(`${ctx.baseUrl}/events/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'tx-1',
        amount: 150,
        category: 'Comida',
        date: '2026-12-10T12:00:00.000Z',
      }),
    });
    assert.equal(first.status, 200);
    assert.equal((await first.json()).alertGenerated, false);

    const second = await fetch(`${ctx.baseUrl}/events/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'tx-2',
        amount: 80.5,
        category: 'comida',
        date: '2026-12-15T15:00:00.000Z',
      }),
    });

    assert.equal(second.status, 201);
    const data = await second.json();
    assert.equal(data.alertGenerated, true);
    assert.ok(data.alert.id);
    assert.equal(data.alert.type, 'OVERSPENDING');
    assert.equal(data.alert.category, 'comida');
    assert.equal(data.alert.period, '2026-12');
    assert.equal(data.alert.budgetId, 'budget-food');
    assert.equal(data.alert.budgetLimit, 200);
    assert.equal(data.alert.transactionId, 'tx-2');
    assert.equal(data.alert.transactionAmount, 80.5);
    assert.equal(data.alert.totalSpent, 230.5);
    assert.equal(data.alert.exceededBy, 30.5);
    assert.ok(data.alert.createdAt);
  });

  it('returns alertGenerated false when no matching budget exists', async () => {
    const res = await fetch(`${ctx.baseUrl}/events/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: 500,
        category: 'entretenimiento',
        date: '2026-12-15T10:00:00.000Z',
      }),
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.alertGenerated, false);
    assert.equal(data.alert, null);
    assert.equal(data.evaluation.budgetLimit, null);
  });

  it('does not generate an alert when totalSpent equals budget limit exactly', async () => {
    const res = await fetch(`${ctx.baseUrl}/events/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'tx-exact',
        amount: 200,
        category: 'comida',
        date: '2026-12-10T12:00:00.000Z',
      }),
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.alertGenerated, false);
    assert.equal(data.alert, null);
    assert.equal(data.evaluation.totalSpent, 200);
    assert.equal(data.evaluation.remaining, 0);
  });

  it('supports accumulatedSpent and inline budget overrides in event payload', async () => {
    const res = await fetch(`${ctx.baseUrl}/events/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transaction: {
          id: 'tx-override',
          amount: 40,
          category: 'viajes',
          date: '2026-12-12T10:00:00.000Z',
        },
        budget: { id: 'budget-travel', limit: 300 },
        accumulatedSpent: 325.75,
      }),
    });

    assert.equal(res.status, 201);
    const data = await res.json();
    assert.equal(data.alertGenerated, true);
    assert.equal(data.alert.budgetId, 'budget-travel');
    assert.equal(data.alert.totalSpent, 325.75);
    assert.equal(data.alert.exceededBy, 25.75);
  });

  it('queries budgets-service over HTTP when no custom budgetsClient is injected', async () => {
    const stubBudgetsServer = createHttpServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/budgets') {
        const body = JSON.stringify({
          budgets: [{ id: 'b-http-1', category: 'salud', limit: 50, period: '2026-12' }],
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(body);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => stubBudgetsServer.listen(0, resolve));
    const stubPort = stubBudgetsServer.address().port;

    const { server: notifServer } = createNotificationsServer({
      config: {
        port: 0,
        budgetsServiceUrl: `http://127.0.0.1:${stubPort}`,
      },
    });
    await new Promise((resolve) => notifServer.listen(0, resolve));
    const notifUrl = `http://127.0.0.1:${notifServer.address().port}`;

    try {
      const res = await fetch(`${notifUrl}/events/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transaction: { amount: 75, category: 'Salud', date: '2026-12-15T18:00:00.000Z' },
        }),
      });

      assert.equal(res.status, 201);
      const data = await res.json();
      assert.equal(data.alertGenerated, true);
      assert.equal(data.alert.budgetId, 'b-http-1');
      assert.equal(data.alert.exceededBy, 25);
    } finally {
      await new Promise((resolve) => notifServer.close(resolve));
      await new Promise((resolve) => stubBudgetsServer.close(resolve));
    }
  });

  it('rejects invalid transaction event payloads with 400', async () => {
    const invalidPayloads = [
      [],
      { amount: -10, category: 'comida', date: '2026-12-15T10:00:00.000Z' },
      { amount: '100', category: 'comida', date: '2026-12-15T10:00:00.000Z' },
      { amount: 100, category: '   ', date: '2026-12-15T10:00:00.000Z' },
      { amount: 100, category: 'comida', date: 'not-a-date' },
      { amount: 100, category: 'comida' },
      { transaction: 'invalid' },
      { amount: 100, category: 'comida', period: '2026-12', budget: { limit: -5 } },
    ];

    for (const payload of invalidPayloads) {
      const res = await fetch(`${ctx.baseUrl}/events/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 400);
    }

    const badJsonRes = await fetch(`${ctx.baseUrl}/events/transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJsonRes.status, 400);
  });

  it('lists generated notifications and supports category and period filters', async () => {
    const events = [
      { amount: 250, category: 'Comida', date: '2026-12-10T10:00:00.000Z' },
      { amount: 150, category: 'Transporte', date: '2026-12-11T10:00:00.000Z' },
    ];

    for (const event of events) {
      const res = await fetch(`${ctx.baseUrl}/events/transactions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
      });
      assert.equal(res.status, 201);
    }

    const listRes = await fetch(`${ctx.baseUrl}/notifications`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.notifications.length, 2);

    const byCategoryRes = await fetch(`${ctx.baseUrl}/notifications?category=COMIDA`);
    assert.equal(byCategoryRes.status, 200);
    const byCategoryData = await byCategoryRes.json();
    assert.equal(byCategoryData.notifications.length, 1);
    assert.equal(byCategoryData.notifications[0].category, 'comida');

    const byPeriodRes = await fetch(`${ctx.baseUrl}/notifications?period=2026-12`);
    assert.equal(byPeriodRes.status, 200);
    const byPeriodData = await byPeriodRes.json();
    assert.equal(byPeriodData.notifications.length, 2);
  });

  it('returns 404 for unknown routes', async () => {
    const notFound = await fetch(`${ctx.baseUrl}/unknown`);
    assert.equal(notFound.status, 404);
  });

  it('uses functional components without classes in src/', () => {
    const srcDir = new URL('../src', import.meta.url);
    const files = readdirSync(srcDir);
    for (const file of files) {
      const content = readFileSync(
        join(srcDir.pathname.replace(/^\/([A-Za-z]:)/, '$1'), file),
        'utf8',
      );
      assert.equal(/\bclass\s+\w+/.test(content), false, `Unexpected class declaration in ${file}`);
    }
  });
});
