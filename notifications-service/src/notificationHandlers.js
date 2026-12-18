import { normalizeCategory, normalizePeriod } from './notificationStore.js';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return false;
  }
  return Number.isFinite(Date.parse(value.trim()));
}

function derivePeriodFromDate(dateString) {
  return new Date(dateString.trim()).toISOString().slice(0, 7);
}

function validateTransactionEventInput(body) {
  if (!isPlainObject(body)) {
    return 'Request body must be a JSON object.';
  }

  if (body.transaction !== undefined && !isPlainObject(body.transaction)) {
    return 'Transaction must be a JSON object.';
  }

  const tx = body.transaction ?? body;

  if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount) || tx.amount <= 0) {
    return 'Transaction amount must be a positive finite number.';
  }

  if (typeof tx.category !== 'string' || !tx.category.trim()) {
    return 'Transaction category is required.';
  }

  if (tx.date !== undefined && !isValidDateString(tx.date)) {
    return 'Transaction date must be a valid date string.';
  }

  if (body.period !== undefined && (typeof body.period !== 'string' || !body.period.trim())) {
    return 'Period must be a non-empty string.';
  }

  if (tx.date === undefined && body.period === undefined) {
    return 'Either transaction date or period is required.';
  }

  if (body.budget !== undefined) {
    if (
      !isPlainObject(body.budget) ||
      typeof body.budget.limit !== 'number' ||
      !Number.isFinite(body.budget.limit) ||
      body.budget.limit <= 0
    ) {
      return 'Budget must be an object with a positive finite limit.';
    }
  }

  if (
    body.accumulatedSpent !== undefined &&
    (typeof body.accumulatedSpent !== 'number' ||
      !Number.isFinite(body.accumulatedSpent) ||
      body.accumulatedSpent < 0)
  ) {
    return 'accumulatedSpent must be a non-negative finite number.';
  }

  return null;
}

function roundCurrency(value) {
  return Number(value.toFixed(2));
}

/**
 * Creates functional route handlers for notification and overspending alert endpoints.
 * @param {{
 *   notificationStore: ReturnType<import('./notificationStore.js').createNotificationStore>,
 *   budgetsClient: ReturnType<import('./budgetsClient.js').createBudgetsClient>
 * }} deps
 */
export function createNotificationHandlers({ notificationStore, budgetsClient }) {
  function handleHealth() {
    return {
      status: 200,
      body: { status: 'ok', service: 'notifications-service' },
    };
  }

  async function handleTransactionEvent({ body }) {
    const validationError = validateTransactionEventInput(body);
    if (validationError) {
      return { status: 400, body: { error: validationError } };
    }

    const tx = body.transaction ?? body;
    const category = normalizeCategory(tx.category);
    const period = body.period
      ? normalizePeriod(body.period)
      : derivePeriodFromDate(tx.date);
    const transactionId =
      typeof tx.id === 'string' && tx.id.trim()
        ? tx.id.trim()
        : typeof body.transactionId === 'string' && body.transactionId.trim()
          ? body.transactionId.trim()
          : null;

    const budget = body.budget ?? (await budgetsClient.findBudget({ category, period }));

    if (!budget) {
      return {
        status: 200,
        body: {
          alertGenerated: false,
          alert: null,
          evaluation: {
            category,
            period,
            budgetId: null,
            budgetLimit: null,
            totalSpent: null,
            reason: 'No budget found for category and period.',
          },
        },
      };
    }

    const totalSpent =
      body.accumulatedSpent !== undefined
        ? roundCurrency(body.accumulatedSpent)
        : notificationStore.recordSpend({ category, period, amount: tx.amount });

    if (totalSpent > budget.limit) {
      const exceededBy = roundCurrency(totalSpent - budget.limit);
      const alert = notificationStore.createAlert({
        category,
        period,
        budgetId: budget.id ?? null,
        budgetLimit: budget.limit,
        transactionId,
        transactionAmount: tx.amount,
        totalSpent,
        exceededBy,
        message: `Overspending alert for ${category} (${period}): spent ${totalSpent} of ${budget.limit} limit (exceeded by ${exceededBy}).`,
      });

      return {
        status: 201,
        body: {
          alertGenerated: true,
          alert,
          evaluation: {
            category,
            period,
            budgetId: budget.id ?? null,
            budgetLimit: budget.limit,
            totalSpent,
            exceededBy,
          },
        },
      };
    }

    return {
      status: 200,
      body: {
        alertGenerated: false,
        alert: null,
        evaluation: {
          category,
          period,
          budgetId: budget.id ?? null,
          budgetLimit: budget.limit,
          totalSpent,
          remaining: roundCurrency(budget.limit - totalSpent),
        },
      },
    };
  }

  function handleListNotifications({ query = {} }) {
    const notifications = notificationStore.listAlerts({
      category: query.category,
      period: query.period,
    });

    return {
      status: 200,
      body: { notifications },
    };
  }

  return {
    handleHealth,
    handleTransactionEvent,
    handleListNotifications,
  };
}
