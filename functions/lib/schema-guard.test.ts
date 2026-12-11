import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { checkSchema, EXPECTED_SCHEMA_VERSION } from './schema-guard';

const dbReturns = () => ({ prepare: () => ({ all: async () => ({ results: [] }) }) });
const dbThrows = (msg: string) => ({
  prepare: () => ({ all: async () => { throw new Error(msg); } }),
});

describe('checkSchema', () => {
  it('is ok when the sentinel query succeeds', async () => {
    const s = await checkSchema(dbReturns());
    expect(s.ok).toBe(true);
    expect(s.expectedVersion).toBe(EXPECTED_SCHEMA_VERSION);
  });

  it('reports behind when the sentinel COLUMN is missing', async () => {
    const s = await checkSchema(dbThrows('D1_ERROR: no such column: acknowledged_at'));
    expect(s.ok).toBe(false);
    expect(s.detail).toMatch(/no such column/i);
  });

  it('reports behind when the sentinel TABLE is missing', async () => {
    const s = await checkSchema(dbThrows('D1_ERROR: no such table: notices'));
    expect(s.ok).toBe(false);
  });

  it('rethrows unexpected errors so the caller can fail open', async () => {
    await expect(checkSchema(dbThrows('network timeout'))).rejects.toThrow('network timeout');
  });
});

describe('schema version is kept in step with the migrations folder', () => {
  it('EXPECTED_SCHEMA_VERSION equals the highest migration file number', () => {
    const nums = readdirSync('migrations')
      .map((f) => /^(\d+)_/.exec(f)?.[1])
      .filter((n): n is string => !!n)
      .map((n) => parseInt(n, 10));
    const highest = Math.max(...nums);
    expect(EXPECTED_SCHEMA_VERSION).toBe(highest);
    // If this fails after adding a migration: bump EXPECTED_SCHEMA_VERSION in
    // schema-guard.ts AND point SENTINEL_SQL at a column/table the new
    // migration introduces.
  });
});
