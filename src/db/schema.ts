import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const cameras = sqliteTable('cameras', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull(),
  cameraId: text('camera_id').notNull(),
  lastSeenAt: integer('last_seen_at', { mode: 'timestamp' }).notNull(),
});

export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id'),
  sourceType: text('source_type').notNull(),
  sourceName: text('source_name'),
  startedAt: integer('started_at', { mode: 'timestamp' }).notNull(),
  endedAt: integer('ended_at', { mode: 'timestamp' }),
});

export const analysisResults = sqliteTable('analysis_results', {
  id: text('id').primaryKey(),
  sessionId: text('session_id')
    .notNull()
    .references(() => sessions.id),
  timestamp: integer('timestamp', { mode: 'timestamp' }).notNull(),
  responseText: text('response_text').notNull(),
  model: text('model'),
});
