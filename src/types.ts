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

export interface Env {
  FRAMES: R2Bucket;
  DB: D1Database;
  AUTH_TOKEN: string;
  CORE_SERVICE_URL?: string;
  AI: Ai;
  AI_GATEWAY_ID: string;
  CCTV_QUEUE: Queue<CctvBatchQueueMessage>;
}
