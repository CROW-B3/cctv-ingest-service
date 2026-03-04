import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { triggerAnalysis } from '../../src/lib/trigger';

describe('triggerAnalysis', () => {
  const job = { store_id: 'store1', session_start: 0, session_end: 3600 };

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('ok')));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('POSTs job to URL when URL is set', async () => {
    await triggerAnalysis('https://core.example.com/analyze', job);

    expect(fetch).toHaveBeenCalledWith('https://core.example.com/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(job),
    });
  });

  it('logs and skips when URL is undefined', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await triggerAnalysis(undefined, job);

    expect(fetch).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalled();
    logSpy.mockRestore();
  });

  it('does not throw on fetch failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      triggerAnalysis('https://core.example.com/analyze', job),
    ).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
