import { describe, it, expect } from 'vitest';
import {
  trackSession,
  closeExpiredSessions,
  listSessions,
} from '../../src/lib/session';
import { createMockD1WithBatch } from '../helpers/mock-env';

describe('trackSession', () => {
  it('executes INSERT OR IGNORE and UPDATE via batch', async () => {
    const db = createMockD1WithBatch();
    await trackSession(db as unknown as D1Database, 'store1', 3600);

    expect(db.executedSql.length).toBe(2);
    expect(db.executedSql[0]).toContain('INSERT OR IGNORE INTO sessions');
    expect(db.executedSql[1]).toContain('UPDATE sessions SET frame_count');
  });

  it('computes correct session boundaries', async () => {
    const db = createMockD1WithBatch();
    // bucket_sec = 5400 → session_start = 3600, session_end = 7200
    const batchSpy = db.batch.bind(db);
    let capturedStmts: unknown[] = [];
    db.batch = async (stmts: unknown[]) => {
      capturedStmts = stmts;
      return batchSpy(stmts as never);
    };

    await trackSession(db as unknown as D1Database, 'store1', 5400);

    const insertStmt = capturedStmts[0] as { bindings: unknown[] };
    // bindings: id, store_id, session_start, session_end, created_at
    expect(insertStmt.bindings[0]).toBe('store1_3600');
    expect(insertStmt.bindings[1]).toBe('store1');
    expect(insertStmt.bindings[2]).toBe(3600);
    expect(insertStmt.bindings[3]).toBe(7200);
  });

  it('uses deterministic session ID', async () => {
    const db = createMockD1WithBatch();
    let capturedStmts: unknown[] = [];
    const batchSpy = db.batch.bind(db);
    db.batch = async (stmts: unknown[]) => {
      capturedStmts = stmts;
      return batchSpy(stmts as never);
    };

    await trackSession(db as unknown as D1Database, 'mystore', 7200);

    const insertStmt = capturedStmts[0] as { bindings: unknown[] };
    expect(insertStmt.bindings[0]).toBe('mystore_7200');
  });
});

describe('closeExpiredSessions', () => {
  it('returns jobs for expired un-triggered sessions', async () => {
    const db = createMockD1WithBatch();
    db._setAllResults('SELECT store_id, session_start, session_end', [
      { store_id: 'store1', session_start: 0, session_end: 3600 },
    ]);

    const jobs = await closeExpiredSessions(
      db as unknown as D1Database,
      'store1',
      3600,
    );

    expect(jobs).toEqual([
      { store_id: 'store1', session_start: 0, session_end: 3600 },
    ]);
    // Should have run the SELECT + batch UPDATE
    expect(
      db.executedSql.some((s) => s.includes('UPDATE sessions SET triggered_at')),
    ).toBe(true);
  });

  it('returns empty array when no expired sessions', async () => {
    const db = createMockD1WithBatch();
    // Default: all() returns empty results

    const jobs = await closeExpiredSessions(
      db as unknown as D1Database,
      'store1',
      3600,
    );

    expect(jobs).toEqual([]);
  });

  it('handles backfill — multiple expired sessions', async () => {
    const db = createMockD1WithBatch();
    db._setAllResults('SELECT store_id, session_start, session_end', [
      { store_id: 'store1', session_start: 0, session_end: 3600 },
      { store_id: 'store1', session_start: 3600, session_end: 7200 },
    ]);

    const jobs = await closeExpiredSessions(
      db as unknown as D1Database,
      'store1',
      7200,
    );

    expect(jobs).toHaveLength(2);
    expect(jobs[0].session_start).toBe(0);
    expect(jobs[1].session_start).toBe(3600);
  });

  it('stamps triggered_at via batch update', async () => {
    const db = createMockD1WithBatch();
    db._setAllResults('SELECT store_id, session_start, session_end', [
      { store_id: 'store1', session_start: 0, session_end: 3600 },
    ]);

    await closeExpiredSessions(
      db as unknown as D1Database,
      'store1',
      3600,
    );

    const updateCalls = db.executedSql.filter((s) =>
      s.includes('UPDATE sessions SET triggered_at'),
    );
    expect(updateCalls.length).toBeGreaterThanOrEqual(1);
  });
});

describe('listSessions', () => {
  it('returns sessions ordered by session_start DESC', async () => {
    const db = createMockD1WithBatch();
    const rows = [
      {
        id: 'store1_7200',
        store_id: 'store1',
        session_start: 7200,
        session_end: 10800,
        frame_count: 5,
        triggered_at: null,
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 'store1_3600',
        store_id: 'store1',
        session_start: 3600,
        session_end: 7200,
        frame_count: 10,
        triggered_at: '2026-01-01T01:00:00Z',
        created_at: '2026-01-01T00:00:00Z',
      },
    ];
    db._setAllResults('SELECT id, store_id', rows);

    const result = await listSessions(db as unknown as D1Database, 'store1');

    expect(result).toEqual(rows);
    expect(db.executedSql.some((s) => s.includes('ORDER BY session_start DESC'))).toBe(true);
  });

  it('returns empty array when no sessions exist', async () => {
    const db = createMockD1WithBatch();

    const result = await listSessions(db as unknown as D1Database, 'store1');

    expect(result).toEqual([]);
  });
});
