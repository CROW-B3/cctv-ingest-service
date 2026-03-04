CREATE TABLE IF NOT EXISTS frames (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  camera_id TEXT NOT NULL,
  bucket_sec INTEGER NOT NULL,
  quality TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_frames_lookup
  ON frames(store_id, camera_id, bucket_sec);
