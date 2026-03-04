import { describe, it, expect } from 'vitest';
import app from '../../src/index';
import { createMockEnvWithBatch } from '../helpers/mock-env';

const BASE = 'http://localhost:3000';

function makeRequest(path: string, opts: RequestInit = {}): Request {
  return new Request(`${BASE}${path}`, opts);
}

describe('GET /sessions', () => {
  it('returns 200 with session list', async () => {
    const { env, db } = createMockEnvWithBatch();
    const rows = [
      {
        id: 'store1_3600',
        store_id: 'store1',
        session_start: 3600,
        session_end: 7200,
        frame_count: 10,
        triggered_at: null,
        created_at: '2026-01-01T00:00:00Z',
      },
    ];
    db._setAllResults('SELECT id, store_id', rows);

    const res = await app.fetch(
      makeRequest('/sessions?store_id=store1', {
        headers: { Authorization: 'Bearer devtoken' },
      }),
      env,
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.sessions).toEqual(rows);
  });

  it('returns 401 without auth', async () => {
    const { env } = createMockEnvWithBatch();
    const res = await app.fetch(
      makeRequest('/sessions?store_id=store1'),
      env,
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.ok).toBe(false);
  });

  it('returns 400 without store_id', async () => {
    const { env } = createMockEnvWithBatch();
    const res = await app.fetch(
      makeRequest('/sessions', {
        headers: { Authorization: 'Bearer devtoken' },
      }),
      env,
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toContain('store_id');
  });

  it('returns empty sessions array when none exist', async () => {
    const { env } = createMockEnvWithBatch();
    const res = await app.fetch(
      makeRequest('/sessions?store_id=empty_store', {
        headers: { Authorization: 'Bearer devtoken' },
      }),
      env,
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.sessions).toEqual([]);
  });
});
