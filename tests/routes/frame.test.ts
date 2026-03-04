import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { rm } from 'node:fs/promises';
import app from '../../src/index';

const INGEST_DIR = './ingested';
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

describe('POST /frame', () => {
  beforeEach(async () => {
    await rm(INGEST_DIR, { recursive: true, force: true });
  });

  afterEach(async () => {
    await rm(INGEST_DIR, { recursive: true, force: true });
  });

  it('returns 200 for valid upload', async () => {
    const fd = buildFormData(validMeta, fakeJpeg);
    const res = await app.fetch(
      new Request(`${BASE}/frame`, {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true });
  });

  it('returns 401 without auth header', async () => {
    const fd = buildFormData(validMeta, fakeJpeg);
    const res = await app.fetch(
      new Request(`${BASE}/frame`, {
        method: 'POST',
        body: fd,
      }),
    );

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('Unauthorized');
  });

  it('returns 401 with wrong token', async () => {
    const fd = buildFormData(validMeta, fakeJpeg);
    const res = await app.fetch(
      new Request(`${BASE}/frame`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrongtoken' },
        body: fd,
      }),
    );

    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid meta', async () => {
    const fd = buildFormData({ store_id: '' }, fakeJpeg);
    const res = await app.fetch(
      new Request(`${BASE}/frame`, {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.ok).toBe(false);
  });

  it('returns 400 when missing file part', async () => {
    const fd = new FormData();
    fd.append(
      'meta',
      new Blob([JSON.stringify(validMeta)], { type: 'application/json' }),
    );
    const res = await app.fetch(
      new Request(`${BASE}/frame`, {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Missing "file" part');
  });

  it('returns 400 when missing meta part', async () => {
    const fd = new FormData();
    fd.append(
      'file',
      new File([fakeJpeg], 'frame.jpg', { type: 'image/jpeg' }),
    );
    const res = await app.fetch(
      new Request(`${BASE}/frame`, {
        method: 'POST',
        headers: { Authorization: 'Bearer devtoken' },
        body: fd,
      }),
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Missing "meta" part');
  });
});
