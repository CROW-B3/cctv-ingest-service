import type { Env, CctvBatchQueueMessage } from '../types';
import type { SessionJob } from './session';
import { analyzeSessionFrames } from './frame-analyzer';

/**
 * Trigger CCTV analysis for an expired session.
 *
 * Flow:
 * 1. Fetch session frames from D1
 * 2. Analyze sampled frames via vision AI
 * 3. Construct a CctvBatchQueueMessage
 * 4. Send to CCTV_QUEUE for the interaction service to consume
 *
 * Falls back to legacy HTTP trigger if queue is not configured.
 */
export async function triggerAnalysis(
  env: Env,
  job: SessionJob,
): Promise<void> {
  try {
    // Analyze frames using vision AI
    const frameAnalyses = await analyzeSessionFrames(
      env,
      job.store_id,
      job.session_start,
      job.session_end,
    );

    if (frameAnalyses.length === 0) {
      console.warn(`[trigger] No frames analyzed for session ${job.store_id}_${job.session_start}`);
      return;
    }

    const sessionId = `cctv_${job.store_id}_${job.session_start}`;

    // Get a camera_id from the first frame in the session
    const cameraRow = await env.DB
      .prepare('SELECT camera_id FROM frames WHERE store_id = ? AND bucket_sec >= ? AND bucket_sec < ? LIMIT 1')
      .bind(job.store_id, job.session_start, job.session_end)
      .first<{ camera_id: string }>();

    const message: CctvBatchQueueMessage = {
      organizationId: job.store_id,
      sourceType: 'cctv',
      sessionId,
      cameraId: cameraRow?.camera_id || 'unknown',
      batchIndex: 0,
      frameAnalyses,
      batchStartTimestamp: job.session_start * 1000,
      batchEndTimestamp: job.session_end * 1000,
    };

    if (env.CCTV_QUEUE) {
      await env.CCTV_QUEUE.send(message);
      console.log(`[trigger] Queued CCTV analysis for session ${sessionId} (${frameAnalyses.length} frames)`);
    } else if (env.CORE_SERVICE_URL) {
      // Legacy fallback: POST to core service URL
      await fetch(env.CORE_SERVICE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message),
      });
      console.log(`[trigger] POSTed CCTV analysis to ${env.CORE_SERVICE_URL}`);
    } else {
      console.warn(`[trigger] No CCTV_QUEUE or CORE_SERVICE_URL configured, skipping analysis`);
    }
  } catch (err) {
    console.error(`[trigger] Failed to trigger analysis for session ${job.store_id}_${job.session_start}:`, err);
  }
}
