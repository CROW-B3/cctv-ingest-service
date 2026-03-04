import { describe, it, expect } from 'vitest';
import app from '../../src/index';
import { createMockEnv } from '../helpers/mock-env';

const BASE = 'http://localhost:3000';

const sampleFrame = {
  id: 'abc-123',
  store_id: 'store1',
  camera_id: 'cam1',
  bucket_sec: 1704067200,
  quality: 'low',
  r2_key: 'frames/store1/cam1/1704067200_low.jpg',
  created_at: '2024-01-01T00:00:00.000Z',
};

describe('GET /latest', () => {
  it('returns 200 with latest frame', async () => {
    const { env } = createMockEnv({ d1FirstResult: sampleFrame });
    const res = await app.fetch(
      new Request(
        `${BASE}/latest?store_id=store1&camera_id=cam1`,
        { headers: { Authorization: 'Bearer devtoken' } },
      ),
      env,
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.frame).toEqual(sampleFrame);
  });

  it('returns 401 without auth', async () => {
    const { env } = createMockEnv({ d1FirstResult: sampleFrame });
    const res = await app.fetch(
      new Request(`${BASE}/latest?store_id=store1&camera_id=cam1`),
      env,
    );

    expect(res.status).toBe(401);
  });

  it('returns 400 when missing store_id', async () => {
    const { env } = createMockEnv();
    const res = await app.fetch(
      new Request(
        `${BASE}/latest?camera_id=cam1`,
        { headers: { Authorization: 'Bearer devtoken' } },
      ),
      env,
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('Missing required query params');
  });

  it('returns 400 when missing camera_id', async () => {
    const { env } = createMockEnv();
    const res = await app.fetch(
      new Request(
        `${BASE}/latest?store_id=store1`,
        { headers: { Authorization: 'Bearer devtoken' } },
      ),
      env,
    );

    expect(res.status).toBe(400);
  });

  it('returns 404 when no frames found', async () => {
    const { env } = createMockEnv({ d1FirstResult: null });
    const res = await app.fetch(
      new Request(
        `${BASE}/latest?store_id=store1&camera_id=cam1`,
        { headers: { Authorization: 'Bearer devtoken' } },
      ),
      env,
    );

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe('No frames found');
  });
});
