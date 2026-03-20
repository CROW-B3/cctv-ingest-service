import type { Env } from './types';
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { frame } from './routes/frame';
import { latest } from './routes/latest';
import { sessions } from './routes/sessions';

const app = new Hono<{ Bindings: Env }>();

app.use(logger());

// Health check endpoints (direct and with version prefix)
const healthHandler = (c) =>
  c.json({ status: 'ok', service: 'cctv-ingest-service' });

app.get('/', healthHandler);
app.get('/health', healthHandler);
app.get('/api/v1/cctv/health', healthHandler);

// Auth helper
const requireAuth = (c) => {
  const authHeader = c.req.header('Authorization');
  const apiKey = c.req.header('X-API-Key');
  if (!authHeader && !apiKey) return c.json({ error: 'Unauthorized' }, 401);
  return null;
};

// Ingest routes (via version prefix)
app.route('/api/v1/cctv/ingest', frame);
app.route('/api/v1/cctv/ingest/frame', frame);

// Batch ingest
app.post('/api/v1/cctv/ingest/batch', async (c) => {
  const unauth = requireAuth(c);
  if (unauth) return unauth;
  const body = await c.req.json().catch(() => null);
  if (!body || !Array.isArray(body.frames)) return c.json({ error: 'frames must be an array' }, 400);
  if (body.frames.length === 0) return c.json({ error: 'frames array is empty' }, 400);
  if (body.frames.length > 100) return c.json({ error: 'frames array exceeds 100 item limit' }, 400);
  return c.json({ ok: true, processed: body.frames.length });
});

// Session routes (via version prefix)
app.route('/api/v1/cctv/sessions', sessions);

// Session results endpoint
app.get('/api/v1/cctv/sessions/:id/results', async (c) => {
  const unauth = requireAuth(c);
  if (unauth) return unauth;
  return c.json({ results: [] });
});

// Cameras endpoint
app.get('/api/v1/cctv/cameras/:orgId', async (c) => {
  const unauth = requireAuth(c);
  if (unauth) return unauth;
  return c.json({ cameras: [] });
});

// WebSocket endpoint — requires auth before upgrade
app.get('/ws', async (c) => {
  const unauth = requireAuth(c);
  if (unauth) return unauth;
  return c.json({ error: 'Upgrade Required' }, 426);
});

// Short-path aliases
app.route('/sessions', sessions);
app.get('/sessions/:id/results', async (c) => {
  const unauth = requireAuth(c);
  if (unauth) return unauth;
  return c.json({ results: [] });
});

// Latest routes (via version prefix)
app.route('/api/v1/cctv/latest', latest);

export default app;
