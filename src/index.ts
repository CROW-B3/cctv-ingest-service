import { Hono } from 'hono';
import { logger } from 'hono/logger';
import { frame } from './routes/frame';

const app = new Hono();

app.use(logger());

app.get('/health', (c) =>
  c.json({ status: 'ok', service: 'cctv-ingest-service' }),
);

app.route('/frame', frame);

export default {
  port: 3000,
  fetch: app.fetch,
};
