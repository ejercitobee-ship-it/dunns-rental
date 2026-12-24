import { describe, it, expect } from 'vitest';
import {
  settleInstallment, installmentCollected, installmentBalance, planCollected, planIsSettled,
} from './payment-plan-math';
import { linkPaymentToInstallment } from './payment-plan-link';
import type { Env } from './session';

describe('settleInstallment', () => {
  it('a part payment stays pending and remembers the amount', () => {
    expect(settleInstallment(1000, 200)).toEqual({ status: 'pending', paidAmount: 200 });
  });
  it('paying the full amount marks it paid', () => {
    expect(settleInstallment(1000, 1000)).toEqual({ status: 'paid', paidAmount: 1000 });
  });
  it('part payments add up: $200 then $800 of $1,000', () => {
    const first = settleInstallment(1000, 200);
    expect(first.status).toBe('pending');
    expect(settleInstallment(1000, first.paidAmount + 800).status).toBe('paid');
  });
  it('half a cent short still counts as paid', () => {
    expect(settleInstallment(100, 99.999).status).toBe('paid');
  });
});

describe('installment and plan totals', () => {
  it('counts a part payment as collected and the rest as the balance', () => {
    const part = { status: 'pending', amount: 1000, paid_amount: 200 };
    expect(installmentCollected(part)).toBe(200);
    expect(installmentBalance(part)).toBe(800);
  });
  it('a paid installment owes nothing', () => {
    expect(installmentBalance({ status: 'paid', amount: 1000, paid_amount: 1000 })).toBe(0);
  });
  it('plan collected includes part payments', () => {
    expect(planCollected([
      { status: 'paid', amount: 500, paid_amount: 500 },
      { status: 'pending', amount: 500, paid_amount: 100 },
    ])).toBe(600);
  });
  it('a plan is not settled while any installment is unpaid', () => {
    expect(planIsSettled(1000, [
      { status: 'paid', amount: 500, paid_amount: 500 },
      { status: 'pending', amount: 500, paid_amount: 100 },
    ])).toBe(false);
  });
  it('a plan is not settled when every installment is ticked but money is short (legacy data)', () => {
    expect(planIsSettled(1000, [
      { status: 'paid', amount: 500, paid_amount: 500 },
      { status: 'paid', amount: 500, paid_amount: 200 },
    ])).toBe(false);
  });
  it('a plan is settled when all are paid and the total is covered', () => {
    expect(planIsSettled(1000, [
      { status: 'paid', amount: 500, paid_amount: 500 },
      { status: 'paid', amount: 500, paid_amount: 500 },
    ])).toBe(true);
  });
});

describe('linkPaymentToInstallment (auto tick from online / cleared payments)', () => {
  function mockEnv(opts: { rentCollected: number; instPaid?: number | null; amount?: number; total?: number; other?: { status: string; amount: number; paid_amount: number | null }[] }) {
    const updates: { sql: string; args: unknown[] }[] = [];
    const inst = { id: 'i1', due_date: '2026-12-05', amount: opts.amount ?? 1000, paid_amount: opts.instPaid ?? null };
    const db = {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async first() {
                if (/FROM payment_plans pp/i.test(sql)) return { id: 'p1', total_amount: opts.total ?? 1000 };
                if (/FROM payment_plan_installments/i.test(sql)) return inst;
                if (/payment_allocations pa/i.test(sql)) return { total: opts.rentCollected };
                if (/FROM rent_payments rp/i.test(sql)) return { total: 0 };
                return null;
              },
              async all() {
                const rows = opts.other ?? [{ status: 'pending', amount: inst.amount, paid_amount: inst.paid_amount }];
                return { results: rows };
              },
              async run() { updates.push({ sql, args }); return { meta: {} }; },
            };
          },
        };
      },
    };
    return { env: { DB: db } as unknown as Env, updates };
  }

  it('a $200 payment against a $1,000 installment is a part payment, not paid', async () => {
    const { env, updates } = mockEnv({ rentCollected: 200 });
    await linkPaymentToInstallment(env, 'lease1', 12, 2026, '2026-12-05');
    const upd = updates.find(u => /UPDATE payment_plan_installments/i.test(u.sql));
    expect(upd?.sql).not.toMatch(/status = 'paid'/);
    expect(upd?.args[0]).toBe(200);
    expect(updates.some(u => /UPDATE payment_plans/i.test(u.sql))).toBe(false);
  });

  it('a payment that covers the installment marks it paid', async () => {
    const { env, updates } = mockEnv({
      rentCollected: 1000,
      other: [{ status: 'paid', amount: 1000, paid_amount: 1000 }],
    });
    await linkPaymentToInstallment(env, 'lease1', 12, 2026, '2026-12-05');
    const upd = updates.find(u => /UPDATE payment_plan_installments/i.test(u.sql));
    expect(upd?.sql).toMatch(/status = 'paid'/);
    expect(updates.some(u => /UPDATE payment_plans/i.test(u.sql))).toBe(true);
  });

  it('does not complete the plan when installments are paid but the total is not covered', async () => {
    const { env, updates } = mockEnv({
      rentCollected: 500,
      amount: 500,
      total: 1000,
      other: [
        { status: 'paid', amount: 500, paid_amount: 500 },
        { status: 'paid', amount: 500, paid_amount: 200 },
      ],
    });
    await linkPaymentToInstallment(env, 'lease1', 12, 2026, '2026-12-05');
    expect(updates.some(u => /UPDATE payment_plans/i.test(u.sql))).toBe(false);
  });

  it('is safe to run twice for the same payment (collected is read, not added)', async () => {
    const { env, updates } = mockEnv({ rentCollected: 200, instPaid: 200 });
    await linkPaymentToInstallment(env, 'lease1', 12, 2026, '2026-12-05');
    expect(updates.some(u => /UPDATE payment_plan_installments/i.test(u.sql))).toBe(false);
  });
});
