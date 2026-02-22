/// <reference types="@cloudflare/workers-types" />
import type { Environment } from './types';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import * as schema from './db/schema';

export { IngestSession } from './durable-objects/ingest-session';

const app = new Hono<{ Bindings: Environment }>();

app.use(logger());

app.get('/health', c =>
  c.json({ status: 'ok', service: 'cctv-ingest-service' }),
);

app.get('/ws', async (c) => {
  const isWebSocketUpgrade = c.req.header('Upgrade') === 'websocket';
  if (!isWebSocketUpgrade) return c.text('Expected WebSocket upgrade', 426);

  const durableObjectId = c.env.INGEST_SESSION.newUniqueId();
  const durableObjectStub = c.env.INGEST_SESSION.get(durableObjectId);

  const requestUrl = new URL(c.req.url);
  const forwardedRequest = new Request(requestUrl.toString(), {
    headers: c.req.raw.headers,
  });

  return durableObjectStub.fetch(forwardedRequest);
});

app.get('/sessions', async (c) => {
  const database = drizzle(c.env.DB, { schema });
  const allSessions = await database.select().from(schema.sessions).all();
  return c.json(allSessions);
});

app.get('/sessions/:id/results', async (c) => {
  const sessionId = c.req.param('id');
  const database = drizzle(c.env.DB, { schema });
  const sessionResults = await database
    .select()
    .from(schema.analysisResults)
    .where(eq(schema.analysisResults.sessionId, sessionId))
    .all();
  return c.json(sessionResults);
});

export default app;
