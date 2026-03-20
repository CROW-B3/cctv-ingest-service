import type { SessionJob } from './session';

export async function triggerAnalysis(
  url: string | undefined,
  job: SessionJob,
): Promise<void> {
  if (!url) {
    console.warn(
      `[trigger] CORE_SERVICE_URL not set, skipping analysis trigger:`,
      JSON.stringify(job),
    );
    return;
  }

  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(job),
    });
  } catch (err) {
    console.error(`[trigger] Failed to trigger analysis:`, err);
  }
}
