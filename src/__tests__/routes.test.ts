import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/session', () => ({
  trackSession: vi.fn(),
  closeExpiredSessions: vi.fn(() => []),
  listSessions: vi.fn(() => []),
}));

vi.mock('../lib/storage', () => ({
  persistFrame: vi.fn(),
}));

vi.mock('../lib/trigger', () => ({
  triggerAnalysis: vi.fn(),
}));

import app from '../index';

const mockD1 = {
  prepare: vi.fn(() => ({
    bind: vi.fn((..._args: unknown[]) => ({
      all: vi.fn(() => ({ results: [] })),
      first: vi.fn(() => null),
      run: vi.fn(() => ({ success: true })),
    })),
  })),
  batch: vi.fn(() => []),
};

const mockR2 = {
  put: vi.fn(),
  get: vi.fn(),
  head: vi.fn(),
  list: vi.fn(() => ({ objects: [] })),
  delete: vi.fn(),
};

const mockEnv = {
  FRAMES: mockR2,
  DB: mockD1,
  AUTH_TOKEN: 'test-auth-token',
  CORE_SERVICE_URL: 'http://localhost:8000',
  AI: { run: vi.fn() },
  AI_GATEWAY_ID: 'test-gateway',
  CCTV_QUEUE: { send: vi.fn(), sendBatch: vi.fn() },
};

describe('cctv-ingest-service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('GET / (health check)', () => {
    it('should return 200 with service info', async () => {
      const res = await app.request('/', {}, mockEnv);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe('ok');
      expect(body.service).toBe('cctv-ingest-service');
    });
  });

  describe('GET /health', () => {
    it('should return 200', async () => {
      const res = await app.request('/health', {}, mockEnv);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe('ok');
    });
  });

  describe('GET /api/v1/cctv/health', () => {
    it('should return 200', async () => {
      const res = await app.request('/api/v1/cctv/health', {}, mockEnv);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe('ok');
    });
  });

  describe('POST /api/v1/cctv/ingest (frame route)', () => {
    it('should return 401 without auth token', async () => {
      const formData = new FormData();
      formData.append('meta', JSON.stringify({ store_id: 's1', camera_id: 'c1', bucket_sec: 100, quality: 'low' }));
      formData.append('file', new Blob(['fake-image'], { type: 'image/jpeg' }), 'frame.jpg');

      const res = await app.request(
        '/api/v1/cctv/ingest',
        {
          method: 'POST',
          body: formData,
        },
        mockEnv
      );
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(body.error).toBe('Unauthorized');
    });

    it('should return 400 without meta part', async () => {
      const formData = new FormData();
      formData.append('file', new Blob(['fake-image'], { type: 'image/jpeg' }), 'frame.jpg');

      const res = await app.request(
        '/api/v1/cctv/ingest',
        {
          method: 'POST',
          headers: { Authorization: 'Bearer test-auth-token' },
          body: formData,
        },
        mockEnv
      );
      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/v1/cctv/sessions', () => {
    it('should return 401 without auth token', async () => {
      const res = await app.request(
        '/api/v1/cctv/sessions?store_id=s1',
        {},
        mockEnv
      );
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe('Unauthorized');
    });

    it('should return 400 without store_id', async () => {
      const res = await app.request(
        '/api/v1/cctv/sessions',
        {
          headers: { Authorization: 'Bearer test-auth-token' },
        },
        mockEnv
      );
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toContain('store_id');
    });

    it('should return sessions when authenticated', async () => {
      const { listSessions } = await import('../lib/session');
      (listSessions as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 'sess-1', store_id: 's1', status: 'active' },
      ]);

      const res = await app.request(
        '/api/v1/cctv/sessions?store_id=s1',
        {
          headers: { Authorization: 'Bearer test-auth-token' },
        },
        mockEnv
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.sessions).toBeDefined();
    });
  });

  describe('GET /api/v1/cctv/latest', () => {
    it('should return 401 without auth token', async () => {
      const res = await app.request(
        '/api/v1/cctv/latest?store_id=s1&camera_id=c1',
        {},
        mockEnv
      );
      expect(res.status).toBe(401);
    });

    it('should return 400 without required query params', async () => {
      const res = await app.request(
        '/api/v1/cctv/latest',
        {
          headers: { Authorization: 'Bearer test-auth-token' },
        },
        mockEnv
      );
      expect(res.status).toBe(400);
    });

    it('should return 404 when no frames found', async () => {
      mockD1.prepare.mockReturnValue({
        bind: vi.fn(() => ({
          first: vi.fn(() => null),
        })),
      });

      const res = await app.request(
        '/api/v1/cctv/latest?store_id=s1&camera_id=c1',
        {
          headers: { Authorization: 'Bearer test-auth-token' },
        },
        mockEnv
      );
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe('No frames found');
    });

    it('should return frame when found', async () => {
      const mockFrame = {
        id: 'f1',
        store_id: 's1',
        camera_id: 'c1',
        bucket_sec: 1000,
        quality: 'low',
        r2_key: 'frames/s1/c1/1000.jpg',
        created_at: '2025-01-01T00:00:00Z',
      };
      mockD1.prepare.mockReturnValue({
        bind: vi.fn(() => ({
          first: vi.fn(() => mockFrame),
        })),
      });

      const res = await app.request(
        '/api/v1/cctv/latest?store_id=s1&camera_id=c1',
        {
          headers: { Authorization: 'Bearer test-auth-token' },
        },
        mockEnv
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.frame).toBeDefined();
      expect(body.frame.store_id).toBe('s1');
    });
  });

  describe('POST /api/v1/cctv/ingest/batch', () => {
    it('should return 401 without auth token', async () => {
      const res = await app.request(
        '/api/v1/cctv/ingest/batch',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ frames: [] }),
        },
        mockEnv
      );
      expect(res.status).toBe(401);
    });

    it('should return 400 for empty frames array', async () => {
      const res = await app.request(
        '/api/v1/cctv/ingest/batch',
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer test-auth-token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ frames: [] }),
        },
        mockEnv
      );
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toContain('empty');
    });
  });
});
