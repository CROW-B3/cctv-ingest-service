import { DurableObject } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type {
  CctvBatchQueueMessage,
  Environment,
  FrameAnalysisResult,
} from '../types';
import * as schema from '../db/schema';

const SESSION_FRAME_LIMIT = 100;

const GEMMA_VISION_MODEL = '@cf/google/gemma-3-12b-it';

const FRAME_ANALYSIS_PROMPT = [
  'Analyze this CCTV frame from a retail/commercial environment. Focus on:',
  '1. Customer behavior: browsing, purchasing, waiting, entering, exiting.',
  '2. People count: exact number of visible individuals.',
  '3. Product interactions: which displays or shelves customers engage with.',
  '4. Contact patterns: group conversations, staff-customer interactions.',
  '5. Movement patterns: direction of foot traffic, dwell zones.',
  'Respond with a concise structured summary of observations.',
].join(' ');

function decodeBase64ToByteArray(base64Data: string): number[] {
  return Array.from(
    Uint8Array.from(atob(base64Data), char => char.charCodeAt(0)),
  );
}

async function analyzeFrameWithWorkersAi(
  ai: Ai,
  base64Data: string,
): Promise<string> {
  try {
    const imageBytes = decodeBase64ToByteArray(base64Data);
    const result = await ai.run(GEMMA_VISION_MODEL as any, {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: FRAME_ANALYSIS_PROMPT },
            { type: 'image', image: imageBytes },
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

function buildBatchQueueMessage(
  organizationId: string,
  sessionId: string,
  cameraId: string,
  batchIndex: number,
  frameAnalyses: FrameAnalysisResult[],
): CctvBatchQueueMessage {
  const timestamps = frameAnalyses.map(f => f.timestamp);
  return {
    organizationId,
    sourceType: 'cctv',
    sessionId,
    cameraId,
    batchIndex,
    frameAnalyses,
    batchStartTimestamp: Math.min(...timestamps),
    batchEndTimestamp: Math.max(...timestamps),
  };
}

export class IngestSession extends DurableObject<Environment> {
  private clientWebSocket: WebSocket | null = null;
  private sessionId: string = '';
  private organizationId: string = '';
  private cameraId: string = '';
  private database: ReturnType<typeof drizzle>;
  private frameCount: number = 0;
  private batchIndex: number = 0;
  private accumulatedAnalyses: FrameAnalysisResult[] = [];

  constructor(ctx: DurableObjectState, env: Environment) {
    super(ctx, env);
    this.database = drizzle(env.DB, { schema });
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const requestUrl = new URL(request.url);
    const sourceType = requestUrl.searchParams.get('sourceType') || 'camera';
    const sourceName = requestUrl.searchParams.get('sourceName') || 'unknown';

    const { 0: clientSocket, 1: serverSocket } = new WebSocketPair();

    this.sessionId = crypto.randomUUID();
    this.cameraId = sourceName;
    this.clientWebSocket = serverSocket;
    serverSocket.accept();

    this.organizationId =
      request.headers.get('X-Resolved-Organization-Id') || '';

    if (!this.organizationId) {
      serverSocket.close(4001, 'Unauthorized: missing or invalid API key');
      return new Response('Unauthorized', { status: 401 });
    }

    await this.createSessionRecord(sourceType, sourceName, this.organizationId);

    this.sendClientMessage({
      type: 'status',
      message: 'Session started',
      sessionId: this.sessionId,
    });

    serverSocket.addEventListener('message', (event) => {
      this.handleClientMessage(event.data as string);
    });
    serverSocket.addEventListener('close', () => this.handleSessionClose());

    return new Response(null, { status: 101, webSocket: clientSocket });
  }

  private async createSessionRecord(
    sourceType: string,
    sourceName: string,
    organizationId: string,
  ): Promise<void> {
    await this.database.insert(schema.sessions).values({
      id: this.sessionId,
      sourceType,
      sourceName,
      startedAt: new Date(),
      organizationId,
    });
  }

  private handleClientMessage(rawMessage: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawMessage);
    } catch {
      this.sendClientMessage({
        type: 'error',
        message: 'Invalid message format',
      });
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const msg = parsed as Record<string, unknown>;
    if (msg.type !== 'video' || typeof msg.data !== 'string') return;
    this.processVideoFrame(msg.data);
  }

  private static readonly MAX_FRAME_BYTES = 2 * 1024 * 1024;

  private processVideoFrame(base64Data: string): void {
    if (base64Data.length > IngestSession.MAX_FRAME_BYTES) {
      this.sendClientMessage({
        type: 'error',
        message: 'Frame data exceeds maximum size',
      });
      return;
    }
    this.ctx.blockConcurrencyWhile(() =>
      this.analyzeAndAccumulateFrame(base64Data),
    );
  }

  private async analyzeAndAccumulateFrame(base64Data: string): Promise<void> {
    const description = await analyzeFrameWithWorkersAi(this.env.AI, base64Data);
    const frameTimestamp = Date.now();

    this.frameCount++;
    this.accumulatedAnalyses.push({
      frameIndex: this.frameCount,
      timestamp: frameTimestamp,
      description,
    });

    await this.persistAnalysisResult(description);

    this.sendClientMessage({
      type: 'analysis',
      text: description,
      frameCount: this.frameCount,
    });

    if (this.frameCount < SESSION_FRAME_LIMIT) return;
    await this.finalizeCurrentSessionBatch();
  }

  private async persistAnalysisResult(analysisText: string): Promise<void> {
    await this.database.insert(schema.analysisResults).values({
      id: crypto.randomUUID(),
      sessionId: this.sessionId,
      timestamp: new Date(),
      responseText: analysisText,
      model: GEMMA_VISION_MODEL,
    });
  }

  private async finalizeCurrentSessionBatch(): Promise<void> {
    const batchMessage = buildBatchQueueMessage(
      this.organizationId,
      this.sessionId,
      this.cameraId,
      this.batchIndex,
      this.accumulatedAnalyses,
    );

    await this.sendToCctvBatchQueue(batchMessage);
    await this.closeCurrentSession();

    this.batchIndex++;
    this.frameCount = 0;
    this.accumulatedAnalyses = [];

    this.sessionId = crypto.randomUUID();
    await this.createSessionRecord('camera', this.cameraId, this.organizationId);

    this.sendClientMessage({
      type: 'session_rotated',
      message: `Batch ${this.batchIndex - 1} finalized, new session started`,
      newSessionId: this.sessionId,
      batchIndex: this.batchIndex,
    });
  }

  private async sendToCctvBatchQueue(
    message: CctvBatchQueueMessage,
  ): Promise<void> {
    if (!this.env.CCTV_QUEUE) return;
    try {
      await this.env.CCTV_QUEUE.send(message);
    } catch (err) {
      console.warn('Failed to send batch to CCTV queue:', err);
    }
  }

  private async closeCurrentSession(): Promise<void> {
    await this.database
      .update(schema.sessions)
      .set({ endedAt: new Date() })
      .where(eq(schema.sessions.id, this.sessionId))
      .catch(() => {});
  }

  private async handleSessionClose(): Promise<void> {
    if (this.accumulatedAnalyses.length > 0) {
      const batchMessage = buildBatchQueueMessage(
        this.organizationId,
        this.sessionId,
        this.cameraId,
        this.batchIndex,
        this.accumulatedAnalyses,
      );
      await this.sendToCctvBatchQueue(batchMessage);
    }
    await this.closeCurrentSession();
  }

  private sendClientMessage(message: object): void {
    this.clientWebSocket?.send(JSON.stringify(message));
  }
}
