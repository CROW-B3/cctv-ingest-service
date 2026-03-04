import { describe, it, expect, vi, afterEach } from 'vitest';
import app from '../../src/index';
import { createMockEnv, createMockEnvWithBatch } from '../helpers/mock-env';

const BASE = 'http://localhost:3000';

function buildFormData(
  meta: Record<string, unknown>,
  fileBytes?: Uint8Array,
): FormData {
  const fd = new FormData();
  fd.append(
    'meta',
    new Blob([JSON.stringify(meta)], { type: 'application/json' }),
  );
  if (fileBytes) {
    fd.append(
      'file',
      new File([fileBytes], 'frame.jpg', { type: 'image/jpeg' }),
    );
  }
  return fd;
}

const validMeta = {
  store_id: 'test',
  camera_id: 'cam1',
  bucket_sec: 123,
  quality: 'low',
};

const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

function makeRequest(
  path: string,
  opts: RequestInit = {},
): Request {
  return new Request(`${BASE}${path}`, opts);
}

describe('POST /frame', () => {
  it('returns 200 for valid upload', async () => {
    const { env } = createMockEnv();
    const fd = buildFormData(validMeta, fakeJpeg);
    const res = await app.fetch(
      makeRequest('/frame', {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
      env,
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });
  });

  it('persists frame to R2 with correct key', async () => {
    const { env, r2 } = createMockEnv();
    const fd = buildFormData(validMeta, fakeJpeg);
    await app.fetch(
      makeRequest('/frame', {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
      env,
    );

    const expectedKey = 'frames/test/cam1/123_low.jpg';
    expect(r2.stored.has(expectedKey)).toBe(true);
  });

  it('returns 401 without auth header', async () => {
    const { env } = createMockEnv();
    const fd = buildFormData(validMeta, fakeJpeg);
    const res = await app.fetch(
      makeRequest('/frame', {
        method: 'POST',
        body: fd,
      }),
      env,
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('Unauthorized');
  });

  it('returns 401 with wrong token', async () => {
    const { env } = createMockEnv();
    const fd = buildFormData(validMeta, fakeJpeg);
    const res = await app.fetch(
      makeRequest('/frame', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrongtoken' },
        body: fd,
      }),
      env,
    );

    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid meta', async () => {
    const { env } = createMockEnv();
    const fd = buildFormData({ store_id: '' }, fakeJpeg);
    const res = await app.fetch(
      makeRequest('/frame', {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
      env,
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.ok).toBe(false);
  });

  it('returns 400 when missing file part', async () => {
    const { env } = createMockEnv();
    const fd = new FormData();
    fd.append(
      'meta',
      new Blob([JSON.stringify(validMeta)], { type: 'application/json' }),
    );
    const res = await app.fetch(
      makeRequest('/frame', {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
      env,
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Missing "file" part');
  });

  it('returns 400 when missing meta part', async () => {
    const { env } = createMockEnv();
    const fd = new FormData();
    fd.append(
      'file',
      new File([fakeJpeg], 'frame.jpg', { type: 'image/jpeg' }),
    );
    const res = await app.fetch(
      makeRequest('/frame', {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
      env,
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Missing "meta" part');
  });

  it('tracks session on valid frame upload', async () => {
    const { env, db } = createMockEnvWithBatch();
    const fd = buildFormData(validMeta, fakeJpeg);
    const res = await app.fetch(
      makeRequest('/frame', {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(
      db.executedSql.some((s) => s.includes('INSERT OR IGNORE INTO sessions')),
    ).toBe(true);
  });

  it('triggers analysis when frame crosses hour boundary', async () => {
    afterEach(() => vi.restoreAllMocks());

    const fetchSpy = vi
      .stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('ok')));

    const { env, db } = createMockEnvWithBatch({
      coreServiceUrl: 'https://core.example.com/analyze',
    });
    // Simulate an expired session when closeExpiredSessions runs
    db._setAllResults('SELECT store_id, session_start, session_end', [
      { store_id: 'test', session_start: 0, session_end: 3600 },
    ]);

    // bucket_sec = 3600 → new hour, previous session (0–3600) should close
    const meta = { ...validMeta, bucket_sec: 3600 };
    const fd = buildFormData(meta, fakeJpeg);
    const res = await app.fetch(
      makeRequest('/frame', {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
      env,
    );

    expect(res.status).toBe(200);
    expect(fetch).toHaveBeenCalledWith(
      'https://core.example.com/analyze',
      expect.objectContaining({ method: 'POST' }),
    );

    vi.restoreAllMocks();
  });
});
