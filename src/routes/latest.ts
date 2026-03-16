import type { Env } from '../types';
import { Hono } from 'hono';

const latest = new Hono<{ Bindings: Env }>();

latest.get('/', async (c) => {
  const authHeader = c.req.header('Authorization');
  if (authHeader !== `Bearer ${c.env.AUTH_TOKEN}`) {
    return c.json({ ok: false, error: 'Unauthorized' }, 401);
  }

  const storeId = c.req.query('store_id');
  const cameraId = c.req.query('camera_id');

  if (!storeId || !cameraId) {
    return c.json(
      { ok: false, error: 'Missing required query params: store_id, camera_id' },
      400,
    );
  }

  const row = await c.env.DB.prepare(
    'SELECT id, store_id, camera_id, bucket_sec, quality, r2_key, created_at FROM frames WHERE store_id = ? AND camera_id = ? ORDER BY bucket_sec DESC LIMIT 1',
  )
    .bind(storeId, cameraId)
    .first();

  if (!row) {
    return c.json({ ok: false, error: 'No frames found' }, 404);
  }

  return c.json({ ok: true, frame: row });
});

export { latest };
