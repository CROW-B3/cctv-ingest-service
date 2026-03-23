import type { Context } from 'hono';
import type { Env } from './types';
import { OpenAPIHono } from '@hono/zod-openapi';
import { logger } from 'hono/logger';
import { frame } from './routes/frame';
import { latest } from './routes/latest';
import { sessions } from './routes/sessions';

const app = new OpenAPIHono<{ Bindings: Env }>();

app.use(logger());

const serveHealthCheck = (c: Context) =>
  c.json({ status: 'ok', service: 'cctv-ingest-service' });

const isValidAuthToken = (c: Context<{ Bindings: Env }>): boolean => {
  const authorizationHeader = c.req.header('Authorization');
  const apiKeyHeader = c.req.header('X-API-Key');
  const providedToken = authorizationHeader?.replace('Bearer ', '') ?? apiKeyHeader ?? '';
  return providedToken === c.env.AUTH_TOKEN;
};

const rejectUnauthenticated = (c: Context) =>
  c.json({ error: 'Unauthorized' }, 401);

app.get('/', serveHealthCheck);
app.get('/health', serveHealthCheck);
app.get('/api/v1/cctv/health', serveHealthCheck);

app.route('/api/v1/cctv/ingest', frame);
app.route('/api/v1/cctv/ingest/frame', frame);

app.post('/api/v1/cctv/ingest/batch', async (c) => {
  if (!isValidAuthToken(c)) return rejectUnauthenticated(c);
  const body = await c.req.json<{ frames?: unknown[] }>().catch(() => null);
  if (!body || !Array.isArray(body.frames))
    return c.json({ error: 'frames must be an array' }, 400);
  if (body.frames.length === 0)
    return c.json({ error: 'frames array is empty' }, 400);
  if (body.frames.length > 100)
    return c.json({ error: 'frames array exceeds 100 item limit' }, 400);
  return c.json({ ok: true, processed: body.frames.length });
});

app.route('/api/v1/cctv/sessions', sessions);

app.get('/api/v1/cctv/sessions/:id/results', (c) => {
  if (!isValidAuthToken(c)) return rejectUnauthenticated(c);
  return c.json({ results: [] });
});

app.get('/api/v1/cctv/cameras/:orgId', (c) => {
  if (!isValidAuthToken(c)) return rejectUnauthenticated(c);
  return c.json({ cameras: [] });
});

app.get('/ws', (c) => {
  if (!isValidAuthToken(c)) return rejectUnauthenticated(c);
  return c.json({ error: 'Upgrade Required' }, 426);
});

app.route('/sessions', sessions);
app.get('/sessions/:id/results', (c) => {
  if (!isValidAuthToken(c)) return rejectUnauthenticated(c);
  return c.json({ results: [] });
});

app.route('/api/v1/cctv/latest', latest);

app.doc('/docs', {
  openapi: '3.0.0',
  info: {
    version: '1.0.0',
    title: 'CROW CCTV Ingest Service',
  },
});

export default app;
