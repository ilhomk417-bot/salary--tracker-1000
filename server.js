import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FinanceDatabase } from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const STATIC_FILES = new Set(['/index.html', '/styles.css', '/script.js']);

function sendJSON(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readJSONBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Некорректный JSON'), { statusCode: 400 }));
      }
    });

    req.on('error', reject);
  });
}

async function serveStatic(reqPath, res) {
  const normalized = reqPath === '/' ? '/index.html' : reqPath;
  if (!STATIC_FILES.has(normalized)) {
    sendJSON(res, 404, { error: 'Not found' });
    return;
  }

  const filePath = path.join(__dirname, normalized.slice(1));
  try {
    const content = await fs.readFile(filePath);
    const ext = path.extname(filePath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': content.length
    });
    res.end(content);
  } catch {
    sendJSON(res, 404, { error: 'File not found' });
  }
}

export function createServer(db) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = req.method || 'GET';

    // CORS headers for local dev flexibility
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (!pathname.startsWith('/api/')) {
      if (method === 'GET' || method === 'HEAD') {
        await serveStatic(pathname, res);
      } else {
        sendJSON(res, 405, { error: 'Method not allowed' });
      }
      return;
    }

    try {
      // Health check
      if (method === 'GET' && pathname === '/api/health') {
        sendJSON(res, 200, { ok: true });
        return;
      }

      // Full initial state
      if (method === 'GET' && pathname === '/api/state') {
        sendJSON(res, 200, db.getState());
        return;
      }

      // --- Transactions ---
      if (method === 'GET' && pathname === '/api/transactions') {
        const filters = {
          type: url.searchParams.get('type') || undefined,
          categoryId: url.searchParams.get('categoryId') || undefined,
          startDate: url.searchParams.get('startDate') || undefined,
          endDate: url.searchParams.get('endDate') || undefined
        };
        sendJSON(res, 200, db.getTransactions(filters));
        return;
      }

      if (method === 'POST' && pathname === '/api/transactions') {
        const body = await readJSONBody(req);
        const created = db.addTransaction(body);
        sendJSON(res, 201, created);
        return;
      }

      const txMatch = pathname.match(/^\/api\/transactions\/([^/]+)$/);
      if (txMatch) {
        const id = decodeURIComponent(txMatch[1]);
        if (method === 'PUT') {
          const body = await readJSONBody(req);
          const updated = db.updateTransaction(id, body);
          if (!updated) {
            sendJSON(res, 404, { error: 'Транзакция не найдена' });
            return;
          }
          sendJSON(res, 200, updated);
          return;
        }
        if (method === 'DELETE') {
          const deleted = db.deleteTransaction(id);
          if (!deleted) {
            sendJSON(res, 404, { error: 'Транзакция не найдена' });
            return;
          }
          sendJSON(res, 200, { deleted: true });
          return;
        }
      }

      // --- Categories ---
      if (method === 'GET' && pathname === '/api/categories') {
        sendJSON(res, 200, db.getCategories());
        return;
      }

      if (method === 'POST' && pathname === '/api/categories') {
        const body = await readJSONBody(req);
        const created = db.addCategory(body.type, body);
        sendJSON(res, 201, created);
        return;
      }

      const catMatch = pathname.match(/^\/api\/categories\/(income|expense)\/([^/]+)$/);
      if (catMatch) {
        const type = catMatch[1];
        const id = decodeURIComponent(catMatch[2]);
        if (method === 'PUT') {
          const body = await readJSONBody(req);
          const updated = db.updateCategory(type, id, body);
          if (!updated) {
            sendJSON(res, 404, { error: 'Категория не найдена' });
            return;
          }
          sendJSON(res, 200, updated);
          return;
        }
        if (method === 'DELETE') {
          const deleted = db.deleteCategory(type, id);
          if (!deleted) {
            sendJSON(res, 404, { error: 'Категория не найдена' });
            return;
          }
          sendJSON(res, 200, { deleted: true });
          return;
        }
      }

      // --- Settings ---
      if (method === 'GET' && pathname === '/api/settings') {
        sendJSON(res, 200, db.getSettings());
        return;
      }

      if (method === 'PUT' && pathname === '/api/settings') {
        const body = await readJSONBody(req);
        const updated = db.updateSettings(body);
        sendJSON(res, 200, updated);
        return;
      }

      // --- Import / Reset ---
      if (method === 'POST' && pathname === '/api/import') {
        const body = await readJSONBody(req);
        const state = db.importAll(body);
        sendJSON(res, 200, state);
        return;
      }

      if (method === 'POST' && pathname === '/api/reset') {
        const state = db.resetAll();
        sendJSON(res, 200, state);
        return;
      }

      sendJSON(res, 404, { error: 'Маршрут не найден' });
    } catch (error) {
      const status = error.statusCode || 400;
      sendJSON(res, status, { error: error.message || 'Ошибка сервера' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 3000;
  const dbPath = process.env.DB_PATH || path.join(__dirname, 'data', 'finance.db');
  const db = new FinanceDatabase(dbPath);
  const server = createServer(db);

  server.listen(port, () => {
    console.log(`Salary Tracker server running at http://localhost:${port}`);
    console.log(`SQLite database: ${dbPath}`);
  });

  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
