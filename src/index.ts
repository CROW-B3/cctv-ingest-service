import type {
  CctvIngestBody,
  Environment,
  InteractionQueueMessage,
  PatternQueueMessage,
} from './types';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import * as schema from './db/schema';

export { IngestSession } from './durable-objects/ingest-session';

const app = new Hono<{ Bindings: Environment }>();

app.use(logger());

function extractApiKey(request: Request): string | null {
  const authHeader = request.headers.get('Authorization');
  if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7).trim();
  return request.headers.get('X-API-Key')?.trim() ?? null;
}

async function verifyApiKeyAndExtractOrganization(
  request: Request,
  apiGatewayUrl: string,
): Promise<{ organizationId: string } | null> {
  const apiKey = extractApiKey(request);
  if (!apiKey) return null;

  const response = await fetch(`${apiGatewayUrl}/api/v1/auth/api-key/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: apiKey }),
  });

  if (!response.ok) return null;

  const data = (await response.json()) as {
    key?: { metadata?: { organizationId?: string } };
  };
  const organizationId = data.key?.metadata?.organizationId;

  return organizationId ? { organizationId } : null;
}

async function runVisionAnalysis(ai: Ai, frameData: string): Promise<string> {
  try {
    const result = await ai.run('@cf/uform/uform-gen2-qwen-500m' as any, {
      image: [...atob(frameData)].map(char => char.charCodeAt(0)),
      prompt: 'Describe what you see. Count people. Note any unusual activity.',
      max_tokens: 128,
    });
    const output = result as { description?: string } | string;
    if (typeof output === 'string') return output;
    return output?.description ?? 'Frame analyzed';
  } catch {
    // Fallback: return placeholder so queue message is still sent
    return 'CCTV frame received (vision analysis unavailable)';
  }
}

function buildInteractionMessage(
  organizationId: string,
  cameraId: string,
  timestamp: number,
  aiDescription: string,
  metadata: Record<string, unknown>,
): InteractionQueueMessage {
  return {
    organizationId,
    sourceType: 'cctv',
    sessionId: cameraId,
    data: JSON.stringify({ cameraId, aiDescription, metadata }),
    summary: aiDescription.slice(0, 200) || undefined,
    timestamp,
  };
}

function buildPatternMessage(
  organizationId: string,
  cameraId: string,
  timestamp: number,
  aiDescription: string,
  metadata: Record<string, unknown>,
): PatternQueueMessage {
  return {
    organizationId,
    sourceType: 'cctv',
    cameraId,
    timestamp,
    aiDescription,
    metadata,
  };
}

type DrizzleDatabase = ReturnType<typeof drizzle<typeof schema>>;

async function upsertCameraRecord(
  database: DrizzleDatabase,
  organizationId: string,
  cameraId: string,
  timestamp: number,
): Promise<void> {
  const existing = await database
    .select()
    .from(schema.cameras)
    .where(
      and(
        eq(schema.cameras.organizationId, organizationId),
        eq(schema.cameras.cameraId, cameraId),
      ),
    )
    .get();

  if (existing) {
    await database
      .update(schema.cameras)
      .set({ lastSeenAt: new Date(timestamp) })
      .where(eq(schema.cameras.id, existing.id));
    return;
  }

  await database.insert(schema.cameras).values({
    id: crypto.randomUUID(),
    organizationId,
    cameraId,
    lastSeenAt: new Date(timestamp),
  });
}

async function processFrame(
  ai: Ai,
  interactionQueue: Queue,
  patternQueue: Queue | undefined,
  database: DrizzleDatabase,
  organizationId: string,
  cameraId: string,
  frameData: string,
  timestamp: number,
): Promise<string> {
  const description = await runVisionAnalysis(ai, frameData);

  const interactionMsg: InteractionQueueMessage = {
    organizationId,
    sourceType: 'cctv',
    sessionId: cameraId,
    data: JSON.stringify({ cameraId, description, timestamp }),
    timestamp: Date.now(),
  };

  await interactionQueue.send(interactionMsg);

  if (patternQueue) {
    const patternMsg: PatternQueueMessage = {
      organizationId,
      sourceType: 'cctv',
      cameraId,
      timestamp,
      aiDescription: description,
      metadata: {},
    };
    await patternQueue.send(patternMsg);
  }

  await upsertCameraRecord(database, organizationId, cameraId, timestamp);

  return description;
}

app.get('/health', c =>
  c.json({ status: 'ok', service: 'cctv-ingest-service' }),
);

// Gateway-routed health: /api/v1/cctv/health → forwarded as /api/v1/cctv/health
app.get('/api/v1/cctv/health', c =>
  c.json({ status: 'ok', service: 'cctv-ingest-service' }),
);

app.post('/api/v1/cctv/ingest/frame', async c => {
  try {
    const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.API_GATEWAY_URL);
    if (!auth) return c.json({ error: 'Unauthorized' }, 401);

    const body = await c.req.json<{ cameraId: string; frameData: string; timestamp?: number }>();
    if (!body.cameraId || !body.frameData) {
      return c.json({ error: 'Missing required fields: cameraId, frameData' }, 400);
    }

    const { organizationId } = auth;
    const timestamp = body.timestamp ?? Date.now();
    const database = drizzle(c.env.DB, { schema });

    const description = await processFrame(
      c.env.AI,
      c.env.INTERACTION_QUEUE,
      c.env.PATTERN_QUEUE,
      database,
      organizationId,
      body.cameraId,
      body.frameData,
      timestamp,
    );

    return c.json({ success: true, description });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[ingest/frame] error:', msg);
    return c.json({ error: msg }, 500);
  }
});

app.post('/api/v1/cctv/ingest/batch', async c => {
  const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.API_GATEWAY_URL);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const body = await c.req.json<{
    frames: Array<{ cameraId: string; frameData: string; timestamp?: number }>;
  }>();
  if (!Array.isArray(body.frames) || body.frames.length === 0) {
    return c.json({ error: 'Missing required field: frames (non-empty array)' }, 400);
  }

  const { organizationId } = auth;
  const database = drizzle(c.env.DB, { schema });
  const results: Array<{ cameraId: string; description: string }> = [];

  for (const frame of body.frames) {
    if (!frame.cameraId || !frame.frameData) continue;
    const timestamp = frame.timestamp ?? Date.now();
    const description = await processFrame(
      c.env.AI,
      c.env.INTERACTION_QUEUE,
      c.env.PATTERN_QUEUE,
      database,
      organizationId,
      frame.cameraId,
      frame.frameData,
      timestamp,
    );
    results.push({ cameraId: frame.cameraId, description });
  }

  return c.json({ success: true, processed: results.length, results });
});

app.post('/api/v1/cctv/ingest', async c => {
  const auth = await verifyApiKeyAndExtractOrganization(
    c.req.raw,
    c.env.API_GATEWAY_URL,
  );
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const body = await c.req.json<CctvIngestBody>();
  if (!body.cameraId || !body.timestamp || !body.metadata) {
    return c.json(
      { error: 'Missing required fields: cameraId, timestamp, metadata' },
      400,
    );
  }

  const { organizationId } = auth;
  let aiDescription = '';

  if (body.frameData) {
    aiDescription = await runVisionAnalysis(c.env.AI, body.frameData);
  }

  const interactionMessage = buildInteractionMessage(
    organizationId,
    body.cameraId,
    body.timestamp,
    aiDescription,
    body.metadata,
  );

  const patternMessage = buildPatternMessage(
    organizationId,
    body.cameraId,
    body.timestamp,
    aiDescription,
    body.metadata,
  );

  await c.env.INTERACTION_QUEUE.send(interactionMessage);
  await c.env.PATTERN_QUEUE.send(patternMessage);

  const database = drizzle(c.env.DB, { schema });
  await upsertCameraRecord(database, organizationId, body.cameraId, body.timestamp);

  return c.json({
    success: true,
    organizationId,
    cameraId: body.cameraId,
    aiDescription,
  });
});

app.get('/api/v1/cctv/cameras/:organizationId', async c => {
  const auth = await verifyApiKeyAndExtractOrganization(
    c.req.raw,
    c.env.API_GATEWAY_URL,
  );
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const organizationId = c.req.param('organizationId');
  if (auth.organizationId !== organizationId) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const database = drizzle(c.env.DB, { schema });
  const cameraRows = await database
    .select()
    .from(schema.cameras)
    .where(eq(schema.cameras.organizationId, organizationId))
    .all();

  const cameras = cameraRows.map(row => ({
    cameraId: row.cameraId,
    lastSeenAt: row.lastSeenAt instanceof Date
      ? row.lastSeenAt.getTime()
      : Number(row.lastSeenAt),
  }));

  return c.json({ organizationId, cameras });
});

app.get('/ws', async c => {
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

app.get('/sessions', async c => {
  const database = drizzle(c.env.DB, { schema });
  const allSessions = await database.select().from(schema.sessions).all();
  return c.json(allSessions);
});

app.get('/sessions/:id/results', async c => {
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
