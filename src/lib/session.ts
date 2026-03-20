export interface SessionJob {
  store_id: string;
  session_start: number;
  session_end: number;
}

export interface SessionRow {
  id: string;
  store_id: string;
  session_start: number;
  session_end: number;
  frame_count: number;
  triggered_at: string | null;
  created_at: string;
}

function sessionBoundaries(bucketSec: number): {
  start: number;
  end: number;
} {
  const start = Math.floor(bucketSec / 3600) * 3600;
  return { start, end: start + 3600 };
}

export async function trackSession(
  db: D1Database,
  storeId: string,
  bucketSec: number,
): Promise<void> {
  const { start, end } = sessionBoundaries(bucketSec);
  const id = `${storeId}_${start}`;

  await db.batch([
    db
      .prepare(
        'INSERT OR IGNORE INTO sessions (id, store_id, session_start, session_end, frame_count, created_at) VALUES (?, ?, ?, ?, 0, ?)',
      )
      .bind(id, storeId, start, end, new Date().toISOString()),
    db
      .prepare(
        'UPDATE sessions SET frame_count = frame_count + 1 WHERE id = ?',
      )
      .bind(id),
  ]);
}

export async function closeExpiredSessions(
  db: D1Database,
  storeId: string,
  currentBucketSec: number,
): Promise<SessionJob[]> {
  const rows = await db
    .prepare(
      'SELECT store_id, session_start, session_end FROM sessions WHERE store_id = ? AND session_end <= ? AND triggered_at IS NULL',
    )
    .bind(storeId, currentBucketSec)
    .all<SessionJob>();

  if (!rows.results.length) return [];

  const now = new Date().toISOString();
  const updates = rows.results.map((row: SessionJob) =>
    db
      .prepare('UPDATE sessions SET triggered_at = ? WHERE id = ?')
      .bind(now, `${row.store_id}_${row.session_start}`),
  );

  await db.batch(updates);

  return rows.results;
}

export async function listSessions(
  db: D1Database,
  storeId: string,
): Promise<SessionRow[]> {
  const rows = await db
    .prepare(
      'SELECT id, store_id, session_start, session_end, frame_count, triggered_at, created_at FROM sessions WHERE store_id = ? ORDER BY session_start DESC LIMIT 100',
    )
    .bind(storeId)
    .all<SessionRow>();

  return rows.results;
}
