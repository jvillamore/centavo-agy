import { randomUUID } from 'node:crypto';

/**
 * Normalizes a category name for consistent storage and filtering.
 * @param {string} category
 * @returns {string}
 */
export function normalizeCategory(category) {
  return String(category).trim().toLowerCase();
}

/**
 * Normalizes a budget period for consistent storage and filtering.
 * @param {string} period
 * @returns {string}
 */
export function normalizePeriod(period) {
  return String(period).trim().toLowerCase();
}

function makeBudgetKey(category, period) {
  return `${normalizeCategory(category)}::${normalizePeriod(period)}`;
}

function roundCurrency(value) {
  return Number(value.toFixed(2));
}

/**
 * Creates a functional in-memory store for overspending alerts and accumulated spend.
 */
export function createNotificationStore() {
  const alertsById = new Map();
  const spentByBudgetKey = new Map();

  function getSpent({ category, period }) {
    return spentByBudgetKey.get(makeBudgetKey(category, period)) ?? 0;
  }

  function recordSpend({ category, period, amount }) {
    const key = makeBudgetKey(category, period);
    const nextTotal = roundCurrency((spentByBudgetKey.get(key) ?? 0) + amount);
    spentByBudgetKey.set(key, nextTotal);
    return nextTotal;
  }

  function createAlert({
    category,
    period,
    budgetId = null,
    budgetLimit,
    transactionId = null,
    transactionAmount,
    totalSpent,
    exceededBy,
    message,
  }) {
    const alert = {
      id: randomUUID(),
      type: 'OVERSPENDING',
      category: normalizeCategory(category),
      period: normalizePeriod(period),
      budgetId,
      budgetLimit,
      transactionId,
      transactionAmount,
      totalSpent,
      exceededBy,
      message,
      createdAt: new Date().toISOString(),
    };

    alertsById.set(alert.id, alert);
    return alert;
  }

  function listAlerts(filters = {}) {
    const categoryFilter =
      typeof filters.category === 'string' && filters.category.trim()
        ? normalizeCategory(filters.category)
        : null;
    const periodFilter =
      typeof filters.period === 'string' && filters.period.trim()
        ? normalizePeriod(filters.period)
        : null;

    const results = [];
    for (const alert of alertsById.values()) {
      if (categoryFilter && alert.category !== categoryFilter) {
        continue;
      }
      if (periodFilter && alert.period !== periodFilter) {
        continue;
      }
      results.push(alert);
    }

    return results.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  return {
    getSpent,
    recordSpend,
    createAlert,
    listAlerts,
  };
}
