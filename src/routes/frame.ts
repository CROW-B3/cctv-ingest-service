import type { Env } from '../types';
import { Hono } from 'hono';
import { closeExpiredSessions, trackSession } from '../lib/session';
import { persistFrame } from '../lib/storage';
import { triggerAnalysis } from '../lib/trigger';
import { frameMetaSchema } from '../lib/types';

const frame = new Hono<{ Bindings: Env }>();

frame.post('/', async (c) => {
  const authHeader = c.req.header('Authorization');
  if (authHeader !== `Bearer ${c.env.AUTH_TOKEN}`) {
    return c.json({ ok: false, error: 'Unauthorized' }, 401);
  }

  let formData: FormData;
  try {
    formData = await c.req.formData();
  } catch {
    return c.json({ ok: false, error: 'Invalid multipart body' }, 400);
  }

  const metaPart = formData.get('meta');
  if (!metaPart) {
    return c.json({ ok: false, error: 'Missing "meta" part' }, 400);
  }

  let metaRaw: unknown;
  try {
    const metaText =
      metaPart instanceof File ? await metaPart.text() : String(metaPart);
    metaRaw = JSON.parse(metaText);
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON in "meta" part' }, 400);
  }

  const parsed = frameMetaSchema.safeParse(metaRaw);
  if (!parsed.success) {
    return c.json(
      { ok: false, error: `Validation failed: ${parsed.error.message}` },
      400,
    );
  }

  const filePart = formData.get('file');
  if (!filePart || !(filePart instanceof File)) {
    return c.json({ ok: false, error: 'Missing "file" part' }, 400);
  }

  const fileBytes = new Uint8Array(await filePart.arrayBuffer());
  await persistFrame(c.env, parsed.data, fileBytes);

  try {
    const { store_id, bucket_sec } = parsed.data;
    await trackSession(c.env.DB, store_id, bucket_sec);
    const jobs = await closeExpiredSessions(c.env.DB, store_id, bucket_sec);
    for (const job of jobs) {
      await triggerAnalysis(c.env.CORE_SERVICE_URL, job);
    }
  } catch (err) {
    console.error('[frame] Session tracking error:', err);
  }

  return c.json({ ok: true });
});

export { frame };
