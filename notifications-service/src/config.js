/**
 * Builds the service configuration from environment variables with safe defaults.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function loadConfig(env = process.env) {
  const port = Number(env.PORT ?? 3004);
  const budgetsServiceUrl =
    typeof env.BUDGETS_SERVICE_URL === 'string' && env.BUDGETS_SERVICE_URL.trim()
      ? env.BUDGETS_SERVICE_URL.trim().replace(/\/+$/, '')
      : 'http://127.0.0.1:3003';

  return {
    port: Number.isFinite(port) && port > 0 ? port : 3004,
    budgetsServiceUrl,
  };
}
