import { describe, it, expect } from 'vitest';
import { recomputeLateFeeStatus } from './late-fees';
import type { Env } from './session';

/**
 * A tiny D1 stand-in for recomputeLateFeeStatus. It answers the fee lookup and
 * the paid-sum query, and records every UPDATE so a test can assert whether the
 * status was rewritten and to what. SQL is matched by a distinctive fragment.
 */
function mockDb(opts: {
  fee: { id: string; amount: number; status: string } | null;
  paid: number;
}) {
  const updates: { status: string; id: string }[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          return {
            async first<T>() {
              if (/FROM late_fees/i.test(sql)) return opts.fee as T | null;
              if (/SUM\(pa\.amount\)/i.test(sql)) return { paid: opts.paid } as T;
              return null as unknown as T;
            },
            async run() {
              // UPDATE late_fees SET status = ? WHERE id = ?
              updates.push({ status: String(args[0]), id: String(args[1]) });
              return { meta: {} };
            },
          };
        },
      };
    },
  };
  return { env: { DB: db } as unknown as Env, updates };
}

describe('recomputeLateFeeStatus', () => {
  it('reverts a paid fee to outstanding when no paid payment backs it (the delete/decline fix)', async () => {
    const { env, updates } = mockDb({ fee: { id: 'lf1', amount: 50, status: 'paid' }, paid: 0 });
    await recomputeLateFeeStatus(env, 'lease1', 12, 2026);
    expect(updates).toEqual([{ status: 'outstanding', id: 'lf1' }]);
  });

  it('marks a fee paid when the collected allocations cover it', async () => {
    const { env, updates } = mockDb({ fee: { id: 'lf1', amount: 50, status: 'outstanding' }, paid: 50 });
    await recomputeLateFeeStatus(env, 'lease1', 12, 2026);
    expect(updates).toEqual([{ status: 'paid', id: 'lf1' }]);
  });

  it('counts a fee covered within half a cent as paid', async () => {
    const { env, updates } = mockDb({ fee: { id: 'lf1', amount: 50, status: 'outstanding' }, paid: 49.999 });
    await recomputeLateFeeStatus(env, 'lease1', 12, 2026);
    expect(updates).toEqual([{ status: 'paid', id: 'lf1' }]);
  });

  it('marks a fee partial when only part of it is collected', async () => {
    const { env, updates } = mockDb({ fee: { id: 'lf1', amount: 50, status: 'paid' }, paid: 20 });
    await recomputeLateFeeStatus(env, 'lease1', 12, 2026);
    expect(updates).toEqual([{ status: 'partial', id: 'lf1' }]);
  });

  it('never touches a waived fee', async () => {
    const { env, updates } = mockDb({ fee: { id: 'lf1', amount: 50, status: 'waived' }, paid: 0 });
    await recomputeLateFeeStatus(env, 'lease1', 12, 2026);
    expect(updates).toEqual([]);
  });

  it('does nothing when there is no fee for the period', async () => {
    const { env, updates } = mockDb({ fee: null, paid: 0 });
    await recomputeLateFeeStatus(env, 'lease1', 12, 2026);
    expect(updates).toEqual([]);
  });

  it('is idempotent: no write when the status already matches', async () => {
    const { env, updates } = mockDb({ fee: { id: 'lf1', amount: 50, status: 'paid' }, paid: 50 });
    await recomputeLateFeeStatus(env, 'lease1', 12, 2026);
    expect(updates).toEqual([]);
  });

  it('several partial payments add up: $10 then $15 of a $25 fee becomes paid', async () => {
    // After the first $10 the fee is partial. The second payment of $15 is less
    // than the $25 fee on its own, but the collected total is $25, so it is paid.
    const first = mockDb({ fee: { id: 'lf1', amount: 25, status: 'outstanding' }, paid: 10 });
    await recomputeLateFeeStatus(first.env, 'lease1', 12, 2026);
    expect(first.updates).toEqual([{ status: 'partial', id: 'lf1' }]);

    const second = mockDb({ fee: { id: 'lf1', amount: 25, status: 'partial' }, paid: 25 });
    await recomputeLateFeeStatus(second.env, 'lease1', 12, 2026);
    expect(second.updates).toEqual([{ status: 'paid', id: 'lf1' }]);
  });

  it('only counts allocations on PAID payments, so a pending check does not count', async () => {
    const sqls: string[] = [];
    const db = {
      prepare(sql: string) {
        sqls.push(sql);
        return {
          bind() {
            return {
              async first<T>() {
                if (/FROM late_fees/i.test(sql)) return { id: 'lf1', amount: 25, status: 'outstanding' } as T;
                return { paid: 0 } as T;
              },
              async run() { return { meta: {} }; },
            };
          },
        };
      },
    };
    await recomputeLateFeeStatus({ DB: db } as unknown as Env, 'lease1', 12, 2026);
    const sumSql = sqls.find(s => /SUM\(pa\.amount\)/i.test(s)) ?? '';
    expect(sumSql).toMatch(/rp\.status\s*=\s*'paid'/);
    expect(sumSql).toMatch(/pa\.type\s*=\s*'late_fee'/);
  });
});
