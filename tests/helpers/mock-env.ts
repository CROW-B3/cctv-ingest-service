import type { Env } from '../../src/types';

export interface MockR2Bucket {
  put: ReturnType<typeof import('vitest').vi.fn>;
  get: ReturnType<typeof import('vitest').vi.fn>;
  stored: Map<string, { data: unknown; options: unknown }>;
}

export interface MockD1PreparedStatement {
  bind: ReturnType<typeof import('vitest').vi.fn>;
  run: ReturnType<typeof import('vitest').vi.fn>;
  first: ReturnType<typeof import('vitest').vi.fn>;
}

export function createMockR2(): MockR2Bucket {
  const stored = new Map<string, { data: unknown; options: unknown }>();
  return {
    stored,
    put: (async (key: string, data: unknown, options: unknown) => {
      stored.set(key, { data, options });
    }) as unknown as MockR2Bucket['put'],
    get: (async (key: string) => stored.get(key) ?? null) as unknown as MockR2Bucket['get'],
  };
}

export function createMockD1(firstResult: unknown = null): {
  db: { prepare: ReturnType<typeof import('vitest').vi.fn> };
  statement: MockD1PreparedStatement;
} {
  const statement: MockD1PreparedStatement = {
    bind: null as unknown as MockD1PreparedStatement['bind'],
    run: (async () => ({ success: true })) as unknown as MockD1PreparedStatement['run'],
    first: (async () => firstResult) as unknown as MockD1PreparedStatement['first'],
  };
  statement.bind = ((..._args: unknown[]) => statement) as unknown as MockD1PreparedStatement['bind'];

  const db = {
    prepare: ((_query: string) => statement) as unknown as ReturnType<typeof import('vitest').vi.fn>,
  };

  return { db, statement };
}

export function createMockEnv(overrides?: {
  r2?: MockR2Bucket;
  d1FirstResult?: unknown;
}): { env: Env; r2: MockR2Bucket; statement: MockD1PreparedStatement } {
  const r2 = overrides?.r2 ?? createMockR2();
  const { db, statement } = createMockD1(overrides?.d1FirstResult);

  const env = {
    FRAMES: r2 as unknown as R2Bucket,
    DB: db as unknown as D1Database,
    AUTH_TOKEN: 'devtoken',
  };

  return { env, r2, statement };
}
