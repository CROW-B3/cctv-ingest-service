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

// --- Extended D1 mock with batch, all, and query tracking ---

export interface TrackedStatement {
  sql: string;
  bindings: unknown[];
  bind: (...args: unknown[]) => TrackedStatement;
  run: () => Promise<{ success: true }>;
  first: () => Promise<unknown>;
  all: () => Promise<{ results: unknown[] }>;
}

export interface MockD1WithBatch {
  prepare: (sql: string) => TrackedStatement;
  batch: (stmts: TrackedStatement[]) => Promise<unknown[]>;
  executedSql: string[];
  _rows: Map<string, unknown[]>;
  _firstResults: Map<string, unknown>;
  _setAllResults: (pattern: string, rows: unknown[]) => void;
  _setFirstResult: (pattern: string, result: unknown) => void;
}

export function createMockD1WithBatch(): MockD1WithBatch {
  const executedSql: string[] = [];
  const allResults = new Map<string, unknown[]>();
  const firstResults = new Map<string, unknown>();

  function makeStatement(sql: string): TrackedStatement {
    const stmt: TrackedStatement = {
      sql,
      bindings: [],
      bind(...args: unknown[]) {
        stmt.bindings = args;
        return stmt;
      },
      async run() {
        executedSql.push(sql);
        return { success: true };
      },
      async first() {
        executedSql.push(sql);
        for (const [pattern, result] of firstResults) {
          if (sql.includes(pattern)) return result;
        }
        return null;
      },
      async all() {
        executedSql.push(sql);
        for (const [pattern, rows] of allResults) {
          if (sql.includes(pattern)) return { results: rows };
        }
        return { results: [] };
      },
    };
    return stmt;
  }

  return {
    executedSql,
    _rows: allResults,
    _firstResults: firstResults,
    _setAllResults(pattern: string, rows: unknown[]) {
      allResults.set(pattern, rows);
    },
    _setFirstResult(pattern: string, result: unknown) {
      firstResults.set(pattern, result);
    },
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(stmts: TrackedStatement[]) {
      const results = [];
      for (const s of stmts) {
        executedSql.push(s.sql);
        results.push({ success: true });
      }
      return results;
    },
  };
}

export function createMockEnvWithBatch(overrides?: {
  r2?: MockR2Bucket;
  coreServiceUrl?: string;
}): {
  env: Env;
  r2: MockR2Bucket;
  db: MockD1WithBatch;
} {
  const r2 = overrides?.r2 ?? createMockR2();
  const db = createMockD1WithBatch();

  const env: Env = {
    FRAMES: r2 as unknown as R2Bucket,
    DB: db as unknown as D1Database,
    AUTH_TOKEN: 'devtoken',
    CORE_SERVICE_URL: overrides?.coreServiceUrl,
  };

  return { env, r2, db };
}
