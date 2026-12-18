import { normalizeCategory, normalizePeriod } from './notificationStore.js';

/**
 * Creates a functional HTTP client to query budgets-service.
 * @param {{ baseUrl: string, fetchImpl?: typeof fetch }} deps
 */
export function createBudgetsClient({ baseUrl, fetchImpl = fetch }) {
  const normalizedBaseUrl = String(baseUrl).replace(/\/+$/, '');

  async function findBudget({ category, period }) {
    const params = new URLSearchParams({
      category: normalizeCategory(category),
      period: normalizePeriod(period),
    });

    let response;
    try {
      response = await fetchImpl(`${normalizedBaseUrl}/budgets?${params.toString()}`);
    } catch {
      throw Object.assign(new Error('Unable to reach budgets-service.'), { statusCode: 502 });
    }

    if (!response.ok) {
      throw Object.assign(new Error('Failed to retrieve budget from budgets-service.'), {
        statusCode: 502,
      });
    }

    const data = await response.json();
    const budgets = Array.isArray(data?.budgets) ? data.budgets : [];
    return budgets[0] ?? null;
  }

  return {
    findBudget,
  };
}
