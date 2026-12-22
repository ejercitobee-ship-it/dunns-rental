import { describe, it, expect } from 'vitest';
import { resolveStatementRange, sumAmounts, loadVendorStatement } from './vendor-statement';
import type { Env } from './session';

describe('resolveStatementRange', () => {
  it('defaults to the current calendar year', () => {
    expect(resolveStatementRange(null, null, '2026-12-22')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });
  it('uses valid dates as given', () => {
    expect(resolveStatementRange('2025-03-01', '2025-06-30', '2026-12-22')).toEqual({ from: '2025-03-01', to: '2025-06-30' });
  });
  it('falls back for malformed values instead of erroring', () => {
    expect(resolveStatementRange('nope', "2025-12-31'; DROP", '2026-12-22')).toEqual({ from: '2026-01-01', to: '2026-12-31' });
  });
  it('swaps a reversed range', () => {
    expect(resolveStatementRange('2025-12-31', '2025-01-01', '2026-12-22')).toEqual({ from: '2025-01-01', to: '2025-12-31' });
  });
});

describe('sumAmounts', () => {
  it('adds in whole cents so floating point drift cannot creep in', () => {
    expect(sumAmounts([0.1, 0.2])).toBe(0.3);
    expect(sumAmounts([1866.67, 133.33])).toBe(2000);
  });
  it('treats empty and junk as zero', () => {
    expect(sumAmounts([])).toBe(0);
    expect(sumAmounts([Number.NaN, 5])).toBe(5);
  });
});

describe('loadVendorStatement', () => {
  function mockEnv(vendor: unknown, jobs: unknown[]) {
    const seen: { sql: string; args: unknown[] }[] = [];
    const db = {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            seen.push({ sql, args });
            return {
              async first() {
                if (/FROM handymen/i.test(sql)) return vendor;
                return null; // company settings: fall back to defaults
              },
              async all() {
                return { results: jobs };
              },
            };
          },
        };
      },
    };
    return { env: { DB: db } as unknown as Env, seen };
  }

  it('returns null for a vendor that does not exist', async () => {
    const { env } = mockEnv(null, []);
    expect(await loadVendorStatement(env, 'nope', '2026-01-01', '2026-12-31')).toBeNull();
  });

  it('lists paid jobs with an exact total and scopes the query to the vendor and range', async () => {
    const { env, seen } = mockEnv(
      { name: 'Edgar C', company_name: 'EC Roofing', email: null, phone: null },
      [
        { id: 'a', title: 'Fix roof', cost: 1000.1, paid_at: '2026-03-02', prop_address: '3113 N Hoyne', prop_name: null, unit_number: '1st FL' },
        { id: 'b', title: 'Gutters', cost: 200.2, paid_at: '2026-05-10', prop_address: null, prop_name: 'Oakwood', unit_number: null },
      ],
    );
    const s = await loadVendorStatement(env, 'h1', '2026-01-01', '2026-12-31');
    expect(s?.count).toBe(2);
    expect(s?.total).toBe(1200.3);
    expect(s?.rows[0].location).toBe('3113 N Hoyne, Unit 1st FL');
    expect(s?.rows[1].location).toBe('Oakwood');
    const jobsQuery = seen.find((q) => /FROM maintenance_requests/i.test(q.sql));
    expect(jobsQuery?.sql).toMatch(/assigned_handyman_id = \?/);
    expect(jobsQuery?.sql).toMatch(/status = 'paid'/);
    expect(jobsQuery?.args).toEqual(['h1', '2026-01-01', '2026-12-31']);
  });
});
