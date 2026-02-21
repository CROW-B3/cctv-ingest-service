export interface Environment {
  DB: D1Database;
  INGEST_SESSION: DurableObjectNamespace;
  GEMINI_API_KEY: string;
  ENVIRONMENT: 'local' | 'dev' | 'prod';
  INTERACTION_QUEUE: Queue;
  PATTERN_QUEUE: Queue;
  API_GATEWAY_URL: string;
  AI: Ai;
}

export interface CctvIngestBody {
  cameraId: string;
  timestamp: number;
  frameData?: string;
  metadata: Record<string, unknown>;
}

export interface InteractionQueueMessage {
  organizationId: string;
  sourceType: 'cctv';
  sessionId?: string;
  data: string;
  summary?: string;
  timestamp: number;
}

export interface PatternQueueMessage {
  organizationId: string;
  sourceType: 'cctv';
  cameraId: string;
  timestamp: number;
  aiDescription?: string;
  metadata: Record<string, unknown>;
}
