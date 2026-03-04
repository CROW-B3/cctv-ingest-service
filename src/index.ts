import type { Env } from './types';
import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { frame } from './routes/frame';
import { latest } from './routes/latest';

const app = new Hono<{ Bindings: Env }>();

app.use(logger());

app.get('/health', (c) =>
  c.json({ status: 'ok', service: 'cctv-ingest-service' }),
);

app.route('/frame', frame);
app.route('/latest', latest);

export default app;
