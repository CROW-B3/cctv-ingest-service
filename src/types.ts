export interface Environment {
  DB: D1Database;
  INGEST_SESSION: DurableObjectNamespace;
  GEMINI_API_KEY: string;
  ENVIRONMENT: 'local' | 'dev' | 'prod';
  INTERACTION_QUEUE: Queue;
  API_GATEWAY_URL: string;
}
