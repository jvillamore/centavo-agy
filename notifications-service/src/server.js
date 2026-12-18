import { createServer as createHttpServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createNotificationStore } from './notificationStore.js';
import { createBudgetsClient } from './budgetsClient.js';
import { createNotificationHandlers } from './notificationHandlers.js';

const MAX_BODY_BYTES = 16 * 1024;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }

      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });

    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Creates the notifications-service HTTP server with functional dependencies.
 * @param {{
 *   config?: ReturnType<typeof loadConfig>,
 *   notificationStore?: ReturnType<typeof createNotificationStore>,
 *   budgetsClient?: ReturnType<typeof createBudgetsClient>
 * }} [deps]
 */
export function createNotificationsServer(deps = {}) {
  const config = deps.config ?? loadConfig();
  const notificationStore = deps.notificationStore ?? createNotificationStore();
  const budgetsClient =
    deps.budgetsClient ?? createBudgetsClient({ baseUrl: config.budgetsServiceUrl });
  const handlers = createNotificationHandlers({ notificationStore, budgetsClient });

  const server = createHttpServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = url.pathname;

    try {
      if (method === 'GET' && pathname === '/health') {
        const result = handlers.handleHealth();
        sendJson(res, result.status, result.body);
        return;
      }

      if (method === 'POST' && pathname === '/events/transactions') {
        const body = await readJsonBody(req);
        const result = await handlers.handleTransactionEvent({ body });
        sendJson(res, result.status, result.body);
        return;
      }

      if (method === 'GET' && pathname === '/notifications') {
        const query = Object.fromEntries(url.searchParams.entries());
        const result = handlers.handleListNotifications({ query });
        sendJson(res, result.status, result.body);
        return;
      }

      sendJson(res, 404, { error: 'Not found.' });
    } catch (error) {
      const status = error?.statusCode ?? 500;
      const message = status >= 500 ? 'Internal server error.' : error.message;
      sendJson(res, status, { error: message });
    }
  });

  return {
    server,
    config,
    notificationStore,
    budgetsClient,
  };
}

/**
 * Starts the HTTP server on the configured port.
 */
export function startNotificationsServer(deps = {}) {
  const { server, config, notificationStore, budgetsClient } = createNotificationsServer(deps);

  return new Promise((resolve) => {
    server.listen(config.port, () => {
      resolve({ server, config, notificationStore, budgetsClient });
    });
  });
}

const isMainModule = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isMainModule) {
  startNotificationsServer().then(({ config }) => {
    console.log(`notifications-service listening on port ${config.port}`);
  });
}
