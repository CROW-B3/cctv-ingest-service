import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { rm, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { persistFrame } from '../../src/lib/storage';
import type { FrameMeta } from '../../src/lib/types';

const INGEST_DIR = './ingested';

const testMeta: FrameMeta = {
  store_id: 'store1',
  camera_id: 'cam1',
  bucket_sec: 1704067200,
  quality: 'low',
};

const testBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

describe('persistFrame', () => {
  beforeEach(async () => {
    await rm(INGEST_DIR, { recursive: true, force: true });
  });

  afterEach(async () => {
    await rm(INGEST_DIR, { recursive: true, force: true });
  });

  it('writes frame file to correct path', async () => {
    const result = await persistFrame(testMeta, testBytes);

    const expectedPath = path.join(
      INGEST_DIR,
      'store1',
      'cam1',
      '1704067200_low.jpg',
    );
    expect(result.filePath).toBe(expectedPath);

    const written = await readFile(expectedPath);
    expect(new Uint8Array(written)).toEqual(testBytes);
  });

  it('creates directories recursively', async () => {
    await persistFrame(testMeta, testBytes);

    const dirStat = await stat(path.join(INGEST_DIR, 'store1', 'cam1'));
    expect(dirStat.isDirectory()).toBe(true);
  });

  it('appends JSONL metadata line', async () => {
    await persistFrame(testMeta, testBytes);

    const metadataPath = path.join(INGEST_DIR, 'metadata.jsonl');
    const content = await readFile(metadataPath, 'utf-8');
    const lines = content.trim().split('\n');
    expect(lines).toHaveLength(1);

    const parsed = JSON.parse(lines[0]);
    expect(parsed.store_id).toBe('store1');
    expect(parsed.camera_id).toBe('cam1');
    expect(parsed.bucket_sec).toBe(1704067200);
    expect(parsed.quality).toBe('low');
    expect(parsed.persisted_at).toBeDefined();
  });

  it('appends multiple lines to JSONL', async () => {
    await persistFrame(testMeta, testBytes);
    await persistFrame({ ...testMeta, bucket_sec: 1704067201 }, testBytes);

    const metadataPath = path.join(INGEST_DIR, 'metadata.jsonl');
    const content = await readFile(metadataPath, 'utf-8');
    const lines = content.trim().split('\n');
    expect(lines).toHaveLength(2);
  });
});
