import type { FrameMeta } from './types';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const INGEST_DIR = './ingested';
const METADATA_FILE = path.join(INGEST_DIR, 'metadata.jsonl');

export interface PersistResult {
  filePath: string;
  metadataPath: string;
}

export async function persistFrame(
  meta: FrameMeta,
  fileBytes: Uint8Array,
): Promise<PersistResult> {
  const dir = path.join(INGEST_DIR, meta.store_id, meta.camera_id);
  await mkdir(dir, { recursive: true });

  const fileName = `${meta.bucket_sec}_${meta.quality}.jpg`;
  const filePath = path.join(dir, fileName);
  await writeFile(filePath, fileBytes);

  const jsonlLine = JSON.stringify({
    ...meta,
    persisted_at: new Date().toISOString(),
  });
  await appendFile(METADATA_FILE, `${jsonlLine}\n`);

  return { filePath, metadataPath: METADATA_FILE };
}
