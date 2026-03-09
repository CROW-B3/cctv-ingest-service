export interface Environment {
  DB: D1Database;
  INGEST_SESSION: DurableObjectNamespace;
  ENVIRONMENT: 'local' | 'dev' | 'prod';
  INTERACTION_QUEUE: Queue;
  PATTERN_QUEUE: Queue;
  CCTV_QUEUE: Queue;
  API_GATEWAY_URL: string;
  AUTH_SERVICE_URL: string;
  USER_SERVICE_URL: string;
  INTERNAL_GATEWAY_KEY: string;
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

export interface FrameAnalysisResult {
  frameIndex: number;
  timestamp: number;
  description: string;
}

export interface CctvBatchQueueMessage {
  organizationId: string;
  sourceType: 'cctv';
  sessionId: string;
  cameraId: string;
  batchIndex: number;
  frameAnalyses: FrameAnalysisResult[];
  batchStartTimestamp: number;
  batchEndTimestamp: number;
}
