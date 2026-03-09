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
  authServiceUrl: string,
  internalGatewayKey: string,
  userServiceUrl?: string,
): Promise<{ organizationId: string } | null> {
  const apiKey = extractApiKey(request);
  if (!apiKey) return null;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (internalGatewayKey) headers['X-Internal-Key'] = internalGatewayKey;

  const response = await fetch(`${authServiceUrl}/api/v1/auth/api-key/verify`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ key: apiKey }),
  });

  if (!response.ok) return null;

  const data = (await response.json()) as {
    key?: { userId?: string; metadata?: { organizationId?: string } };
  };

  const metadataOrgId = data.key?.metadata?.organizationId;
  if (metadataOrgId) return { organizationId: metadataOrgId };

  // Resolve org from user record when metadata is missing
  const userId = data.key?.userId;
  if (userId && userServiceUrl) {
    try {
      const userResp = await fetch(`${userServiceUrl}/api/v1/users/by-auth-id/${userId}`, {
        headers: { 'X-Internal-Key': internalGatewayKey },
      });
      if (userResp.ok) {
        const userData = (await userResp.json()) as { organizationId?: string };
        if (userData.organizationId) return { organizationId: userData.organizationId };
      }
    } catch { /* fall through */ }
  }

  return null;
}

const VISION_ANALYSIS_PROMPT = [
  'Analyze this CCTV frame from a retail/commercial environment. Focus on:',
  '1. Customer behavior: browsing, purchasing, waiting, entering, exiting',
  '2. People count: exact number of visible individuals',
  '3. Product interactions: which displays or shelves customers are engaging with',
  '4. Contact patterns: group conversations, staff-customer interactions',
  '5. Movement patterns: direction of foot traffic, dwell zones',
  'Respond with a concise JSON-like summary of observations.',
].join(' ');

async function runVisionAnalysis(ai: Ai, frameData: string): Promise<string> {
  try {
    const imageBytes = Uint8Array.from(atob(frameData), char => char.charCodeAt(0));
    const result = await ai.run('@cf/google/gemma-3-12b-it' as any, {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: VISION_ANALYSIS_PROMPT },
            { type: 'image', image: [...imageBytes] },
          ],
        },
      ],
      max_tokens: 512,
    });
    const output = result as { response?: string } | string;
    if (typeof output === 'string') return output;
    return output?.response ?? 'Frame analyzed';
  } catch {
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

app.get('/', c => c.json({ status: 'ok', service: 'cctv-ingest-service' }));

app.get('/health', c =>
  c.json({ status: 'ok', service: 'cctv-ingest-service' }),
);

app.get('/api/v1/cctv/health', c =>
  c.json({ status: 'ok', service: 'cctv-ingest-service' }),
);

app.post('/api/v1/cctv/ingest/frame', async c => {
  try {
    const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.AUTH_SERVICE_URL, c.env.INTERNAL_GATEWAY_KEY, c.env.USER_SERVICE_URL);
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
    console.error('[ingest/frame] error:', err instanceof Error ? err.message : String(err));
    return c.json({ error: 'Internal server error' }, 500);
  }
});

app.post('/api/v1/cctv/ingest/batch', async c => {
  const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.AUTH_SERVICE_URL, c.env.INTERNAL_GATEWAY_KEY, c.env.USER_SERVICE_URL);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const body = await c.req.json<{
    frames: Array<{ cameraId: string; frameData: string; timestamp?: number }>;
  }>();
  if (!Array.isArray(body.frames) || body.frames.length === 0) {
    return c.json({ error: 'Missing required field: frames (non-empty array)' }, 400);
  }

  if (body.frames.length > 100) {
    return c.json({ error: 'Batch size exceeds maximum of 100 frames' }, 400);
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
  const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.AUTH_SERVICE_URL, c.env.INTERNAL_GATEWAY_KEY, c.env.USER_SERVICE_URL);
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
  const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.AUTH_SERVICE_URL, c.env.INTERNAL_GATEWAY_KEY, c.env.USER_SERVICE_URL);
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

  const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.AUTH_SERVICE_URL, c.env.INTERNAL_GATEWAY_KEY, c.env.USER_SERVICE_URL);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const durableObjectId = c.env.INGEST_SESSION.newUniqueId();
  const durableObjectStub = c.env.INGEST_SESSION.get(durableObjectId);

  const requestUrl = new URL(c.req.url);
  requestUrl.searchParams.delete('apiKey');
  const forwardHeaders = new Headers(c.req.raw.headers);
  forwardHeaders.set('X-Resolved-Organization-Id', auth.organizationId);

  const forwardedRequest = new Request(requestUrl.toString(), {
    headers: forwardHeaders,
  });

  return durableObjectStub.fetch(forwardedRequest);
});

app.get('/sessions', async c => {
  const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.AUTH_SERVICE_URL, c.env.INTERNAL_GATEWAY_KEY, c.env.USER_SERVICE_URL);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const database = drizzle(c.env.DB, { schema });
  const allSessions = await database
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.organizationId, auth.organizationId))
    .all();
  return c.json(allSessions);
});

app.get('/api/v1/cctv/sessions', async c => {
  const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.AUTH_SERVICE_URL, c.env.INTERNAL_GATEWAY_KEY, c.env.USER_SERVICE_URL);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const database = drizzle(c.env.DB, { schema });
  const allSessions = await database
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.organizationId, auth.organizationId))
    .all();
  return c.json(allSessions);
});

app.get('/sessions/:id/results', async c => {
  const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.AUTH_SERVICE_URL, c.env.INTERNAL_GATEWAY_KEY, c.env.USER_SERVICE_URL);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const sessionId = c.req.param('id');
  const database = drizzle(c.env.DB, { schema });

  const session = await database.select().from(schema.sessions).where(eq(schema.sessions.id, sessionId)).get();
  if (!session || session.organizationId !== auth.organizationId) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const sessionResults = await database
    .select()
    .from(schema.analysisResults)
    .where(eq(schema.analysisResults.sessionId, sessionId))
    .all();
  return c.json(sessionResults);
});

app.get('/api/v1/cctv/sessions/:id/results', async c => {
  const auth = await verifyApiKeyAndExtractOrganization(c.req.raw, c.env.AUTH_SERVICE_URL, c.env.INTERNAL_GATEWAY_KEY, c.env.USER_SERVICE_URL);
  if (!auth) return c.json({ error: 'Unauthorized' }, 401);

  const sessionId = c.req.param('id');
  const database = drizzle(c.env.DB, { schema });

  const session = await database.select().from(schema.sessions).where(eq(schema.sessions.id, sessionId)).get();
  if (!session || session.organizationId !== auth.organizationId) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const sessionResults = await database
    .select()
    .from(schema.analysisResults)
    .where(eq(schema.analysisResults.sessionId, sessionId))
    .all();
  return c.json(sessionResults);
});

export default app;
