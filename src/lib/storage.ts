import type { Env } from '../types';
import type { FrameMeta } from './types';

export interface PersistResult {
  r2Key: string;
  id: string;
}

export async function persistFrame(
  env: Env,
  meta: FrameMeta,
  fileBytes: Uint8Array,
): Promise<PersistResult> {
  const r2Key = `frames/${meta.store_id}/${meta.camera_id}/${meta.bucket_sec}_${meta.quality}.jpg`;

  await env.FRAMES.put(r2Key, fileBytes, {
    httpMetadata: { contentType: 'image/jpeg' },
  });

  const id = crypto.randomUUID();
  await env.DB.prepare(
    'INSERT INTO frames (id, store_id, camera_id, bucket_sec, quality, r2_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      id,
      meta.store_id,
      meta.camera_id,
      meta.bucket_sec,
      meta.quality,
      r2Key,
      new Date().toISOString(),
    )
    .run();

  return { r2Key, id };
}
