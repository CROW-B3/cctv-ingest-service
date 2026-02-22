/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { Environment } from '../types';
import * as schema from '../db/schema';

const GEMINI_WEBSOCKET_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const GEMINI_MODEL = 'gemini-2.5-flash-native-audio-preview-12-2025';

const ANALYSIS_TRIGGER_PROMPT =
  'Analyze what you see in this CCTV footage. Describe the customer behavior, movement patterns, and any notable observations.';

const SYSTEM_PROMPT = `You are a CCTV customer behavior analyst. Analyze the video feed and audio from a retail/commercial environment. Focus on:
- Customer movement patterns and foot traffic
- Customer engagement with products or displays
- Queue lengths and wait times
- Unusual or notable behavior
- Overall crowd density and flow

Provide concise, actionable observations as they happen. Each response should be a brief insight about what you observe.`;

const FRAMES_BEFORE_ANALYSIS_TRIGGER = 3;

function buildGeminiHttpUrl(apiKey: string): string {
  return GEMINI_WEBSOCKET_URL.replace('wss://', 'https://') + `?key=${apiKey}`;
}

function buildSetupMessage(): object {
  return {
    setup: {
      model: `models/${GEMINI_MODEL}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Kore' },
          },
        },
      },
      systemInstruction: {
        parts: [{ text: SYSTEM_PROMPT }],
      },
    },
  };
}

function buildMediaChunkMessage(mimeType: string, base64Data: string): object {
  return {
    realtimeInput: {
      mediaChunks: [{ mimeType, data: base64Data }],
    },
  };
}

function buildAnalysisTriggerMessage(): object {
  return {
    clientContent: {
      turns: [{ role: 'user', parts: [{ text: ANALYSIS_TRIGGER_PROMPT }] }],
      turnComplete: true,
    },
  };
}

function extractWebSocketTextData(eventData: unknown): string | null {
  if (typeof eventData === 'string') return eventData;
  if (eventData instanceof ArrayBuffer) return new TextDecoder().decode(eventData);
  return null;
}

function extractTextPartsFromResponse(response: Record<string, unknown>): string[] {
  const serverContent = response.serverContent as Record<string, unknown> | undefined;
  if (!serverContent) return [];

  const textParts: string[] = [];

  const modelTurn = serverContent.modelTurn as Record<string, unknown> | undefined;
  const parts = modelTurn?.parts as Array<Record<string, string>> | undefined;
  if (parts) {
    for (const part of parts) {
      if (part.text) textParts.push(part.text);
    }
  }

  const outputTranscript = serverContent.outputTranscript as Record<string, string> | undefined;
  if (outputTranscript?.text) textParts.push(outputTranscript.text);

  return textParts;
}

export class IngestSession extends DurableObject<Environment> {
  private clientWebSocket: WebSocket | null = null;
  private geminiWebSocket: WebSocket | null = null;
  private sessionId: string = '';
  private database: ReturnType<typeof drizzle>;
  private receivedFrameCount: number = 0;
  private hasTriggeredAnalysis: boolean = false;

  constructor(ctx: DurableObjectState, env: Environment) {
    super(ctx, env);
    this.database = drizzle(env.DB, { schema });
  }

  async fetch(request: Request): Promise<Response> {
    const requestUrl = new URL(request.url);
    const sourceType = requestUrl.searchParams.get('sourceType') || 'camera';
    const sourceName = requestUrl.searchParams.get('sourceName') || 'unknown';

    const { 0: clientSocket, 1: serverSocket } = new WebSocketPair();

    this.sessionId = crypto.randomUUID();
    this.clientWebSocket = serverSocket;
    serverSocket.accept();

    await this.createSession(sourceType, sourceName);
    await this.connectToGemini();

    serverSocket.addEventListener('message', (event) => {
      this.handleClientMessage(event.data as string);
    });
    serverSocket.addEventListener('close', () => this.handleSessionClose());

    return new Response(null, { status: 101, webSocket: clientSocket });
  }

  private async createSession(sourceType: string, sourceName: string): Promise<void> {
    await this.database.insert(schema.sessions).values({
      id: this.sessionId,
      sourceType,
      sourceName,
      startedAt: new Date(),
    });
  }

  private async connectToGemini(): Promise<void> {
    const geminiUrl = buildGeminiHttpUrl(this.env.GEMINI_API_KEY);

    try {
      const response = await fetch(geminiUrl, { headers: { Upgrade: 'websocket' } });
      const websocket = response.webSocket;

      if (!websocket) {
        this.sendClientMessage({ type: 'error', message: 'Failed to establish Gemini WebSocket' });
        return;
      }

      websocket.accept();
      this.geminiWebSocket = websocket;
      websocket.send(JSON.stringify(buildSetupMessage()));

      this.attachGeminiEventListeners(websocket);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.sendClientMessage({ type: 'error', message: `Gemini connect failed: ${errorMessage}` });
    }
  }

  private attachGeminiEventListeners(websocket: WebSocket): void {
    websocket.addEventListener('message', (event: MessageEvent) => {
      const textData = extractWebSocketTextData(event.data);
      if (textData) this.handleGeminiResponse(textData);
    });

    websocket.addEventListener('close', () => {
      this.sendClientMessage({ type: 'status', message: 'Gemini connection closed' });
    });

    websocket.addEventListener('error', () => {
      this.sendClientMessage({ type: 'error', message: 'Gemini connection error' });
    });
  }

  private handleClientMessage(rawMessage: string): void {
    const parsed = JSON.parse(rawMessage);

    if (parsed.type === 'video') return this.forwardVideoFrame(parsed.data);
    if (parsed.type === 'audio') return this.forwardAudioChunk(parsed.data);
  }

  private forwardVideoFrame(base64Data: string): void {
    this.sendToGemini(buildMediaChunkMessage('image/jpeg', base64Data));
    this.receivedFrameCount++;

    if (this.receivedFrameCount < FRAMES_BEFORE_ANALYSIS_TRIGGER || this.hasTriggeredAnalysis) return;

    this.hasTriggeredAnalysis = true;
    this.sendToGemini(buildAnalysisTriggerMessage());
  }

  private forwardAudioChunk(base64Data: string): void {
    this.sendToGemini(buildMediaChunkMessage('audio/pcm;rate=16000', base64Data));
  }

  private async handleGeminiResponse(rawResponse: string): Promise<void> {
    const response = JSON.parse(rawResponse);
    const textParts = extractTextPartsFromResponse(response);

    for (const text of textParts) {
      await this.persistAndForwardAnalysis(text);
    }
  }

  private async persistAndForwardAnalysis(analysisText: string): Promise<void> {
    await this.database.insert(schema.analysisResults).values({
      id: crypto.randomUUID(),
      sessionId: this.sessionId,
      timestamp: new Date(),
      responseText: analysisText,
      model: GEMINI_MODEL,
    });

    this.sendClientMessage({ type: 'analysis', text: analysisText });
  }

  private async handleSessionClose(): Promise<void> {
    this.geminiWebSocket?.close();

    await this.database
      .update(schema.sessions)
      .set({ endedAt: new Date() })
      .where(eq(schema.sessions.id, this.sessionId))
      .catch(() => {});
  }

  private sendToGemini(message: object): void {
    this.geminiWebSocket?.send(JSON.stringify(message));
  }

  private sendClientMessage(message: object): void {
    this.clientWebSocket?.send(JSON.stringify(message));
  }
}
