/// <reference types="@cloudflare/workers-types" />

export interface Environment {
  DB: D1Database;
  INGEST_SESSION: DurableObjectNamespace;
  GEMINI_API_KEY: string;
  ENVIRONMENT: 'local' | 'dev' | 'prod';
}
