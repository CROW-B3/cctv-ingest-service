import { describe, it, expect } from 'vitest';
import { persistFrame } from '../../src/lib/storage';
import type { FrameMeta } from '../../src/lib/types';
import { createMockEnv } from '../helpers/mock-env';

const testMeta: FrameMeta = {
  store_id: 'store1',
  camera_id: 'cam1',
  bucket_sec: 1704067200,
  quality: 'low',
};

const testBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

describe('persistFrame', () => {
  it('stores frame in R2 with correct key', async () => {
    const { env, r2 } = createMockEnv();
    const result = await persistFrame(env, testMeta, testBytes);

    const expectedKey = 'frames/store1/cam1/1704067200_low.jpg';
    expect(result.r2Key).toBe(expectedKey);
    expect(r2.stored.has(expectedKey)).toBe(true);

    const stored = r2.stored.get(expectedKey)!;
    expect(stored.data).toEqual(testBytes);
    expect(stored.options).toEqual({
      httpMetadata: { contentType: 'image/jpeg' },
    });
  });

  it('inserts metadata row into D1', async () => {
    const { env } = createMockEnv();
    const result = await persistFrame(env, testMeta, testBytes);

    expect(result.id).toBeDefined();
    expect(typeof result.id).toBe('string');
    expect(result.id.length).toBeGreaterThan(0);
  });

  it('returns correct r2Key format for high quality', async () => {
    const { env } = createMockEnv();
    const highMeta: FrameMeta = { ...testMeta, quality: 'high' };
    const result = await persistFrame(env, highMeta, testBytes);

    expect(result.r2Key).toBe('frames/store1/cam1/1704067200_high.jpg');
  });

  it('generates unique IDs for each call', async () => {
    const { env } = createMockEnv();
    const result1 = await persistFrame(env, testMeta, testBytes);
    const result2 = await persistFrame(
      env,
      { ...testMeta, bucket_sec: 1704067201 },
      testBytes,
    );

    expect(result1.id).not.toBe(result2.id);
  });
});
