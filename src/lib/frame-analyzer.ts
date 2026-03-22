import type { Env } from '../types';

export interface FrameAnalysis {
  frameIndex: number;
  timestamp: number;
  description: string;
}

const VISION_MODEL = '@cf/llava-hf/llava-1.5-7b-hf';
const MAX_FRAMES_PER_SESSION = 20;

const FRAME_PROMPT =
  'Describe the customer behavior visible in this retail CCTV frame. Focus on: number of people, what they are doing, what products they are interacting with, queue lengths, and any notable patterns. Be concise (2-3 sentences).';

/**
 * Analyze frames from a session stored in R2.
 * Samples up to MAX_FRAMES_PER_SESSION frames evenly across the session,
 * runs each through a vision model, and returns text descriptions.
 */
export async function analyzeSessionFrames(
  env: Env,
  storeId: string,
  sessionStart: number,
  sessionEnd: number,
): Promise<FrameAnalysis[]> {
  // Query frames in the session window
  const rows = await env.DB
    .prepare(
      'SELECT id, store_id, camera_id, bucket_sec, quality, r2_key FROM frames WHERE store_id = ? AND bucket_sec >= ? AND bucket_sec < ? ORDER BY bucket_sec ASC',
    )
    .bind(storeId, sessionStart, sessionEnd)
    .all<{ id: string; store_id: string; camera_id: string; bucket_sec: number; quality: string; r2_key: string }>();

  const frames = rows.results;
  if (frames.length === 0) {
    console.warn(`[frame-analyzer] No frames found for store=${storeId} session=${sessionStart}-${sessionEnd}`);
    return [];
  }

  // Sample frames evenly if there are too many
  const sampled = sampleFrames(frames, MAX_FRAMES_PER_SESSION);
  console.log(`[frame-analyzer] Analyzing ${sampled.length}/${frames.length} frames for store=${storeId}`);

  const analyses: FrameAnalysis[] = [];

  for (let i = 0; i < sampled.length; i++) {
    const frame = sampled[i];
    try {
      const description = await analyzeFrame(env, frame.r2_key);
      analyses.push({
        frameIndex: i,
        timestamp: frame.bucket_sec,
        description,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[frame-analyzer] Failed to analyze frame ${frame.r2_key}: ${msg}`);
      analyses.push({
        frameIndex: i,
        timestamp: frame.bucket_sec,
        description: 'Frame analysis failed — no description available.',
      });
    }
  }

  return analyses;
}

async function analyzeFrame(env: Env, r2Key: string): Promise<string> {
  const object = await env.FRAMES.get(r2Key);
  if (!object) {
    throw new Error(`Frame not found in R2: ${r2Key}`);
  }

  const imageBytes = await object.arrayBuffer();
  const imageArray = [...new Uint8Array(imageBytes)];

  const response = await env.AI.run(VISION_MODEL, {
    image: imageArray,
    prompt: FRAME_PROMPT,
    max_tokens: 256,
  }, {
    gateway: { id: env.AI_GATEWAY_ID, skipCache: false },
  }) as { description?: string; response?: string };

  return response?.description || response?.response || 'No description generated.';
}

function sampleFrames<T>(frames: T[], maxCount: number): T[] {
  if (frames.length <= maxCount) return frames;

  const step = frames.length / maxCount;
  const sampled: T[] = [];
  for (let i = 0; i < maxCount; i++) {
    sampled.push(frames[Math.floor(i * step)]);
  }
  return sampled;
}
