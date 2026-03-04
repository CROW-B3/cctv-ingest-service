import type { Env } from '../types';
import { Hono } from 'hono';
import { listSessions } from '../lib/session';

const sessions = new Hono<{ Bindings: Env }>();

sessions.get('/', async (c) => {
  const authHeader = c.req.header('Authorization');
  if (authHeader !== `Bearer ${c.env.AUTH_TOKEN}`) {
    return c.json({ ok: false, error: 'Unauthorized' }, 401);
  }

  const storeId = c.req.query('store_id');
  if (!storeId) {
    return c.json(
      { ok: false, error: 'Missing required query param: store_id' },
      400,
    );
  }

  const rows = await listSessions(c.env.DB, storeId);
  return c.json({ ok: true, sessions: rows });
});

export { sessions };
