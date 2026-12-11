import { describe, it, expect } from 'vitest';
import { runBooksHealth, booksAllClear, type BooksHealthInput } from './booksHealth';
import type { RentPayment, PaymentAllocation, LateFee, Income } from '../types';

const Y = 2026;

const payment = (over: Partial<RentPayment> = {}): RentPayment => ({
  id: 'p1', leaseId: 'L1', amount: 1000, status: 'paid', month: 3, year: Y, ...over,
});
const alloc = (over: Partial<PaymentAllocation> = {}): PaymentAllocation => ({
  id: 'a1', paymentId: 'p1', leaseId: 'L1', month: 3, year: Y, amount: 1000, type: 'rent', ...over,
});
const lateFee = (over: Partial<LateFee> = {}): LateFee => ({
  id: 'lf1', leaseId: 'L1', month: 3, year: Y, amount: 25, assessedDate: `${Y}-03-05`,
  status: 'paid', createdBy: 'admin', ...over,
});
const income = (over: Partial<Income> = {}): Income => ({
  id: 'i1', propertyId: 'P1', source: 'other', amount: 100, date: `${Y}-03-10`, description: '', ...over,
});

const base = (over: Partial<BooksHealthInput> = {}): BooksHealthInput => ({
  rentPayments: [], paymentAllocations: [], lateFees: [], incomes: [], year: Y, ...over,
});

const byId = (checks: ReturnType<typeof runBooksHealth>, id: string) => checks.find((c) => c.id === id)!;

describe('runBooksHealth', () => {
  it('is all clear on a clean, tied-out year', () => {
    const checks = runBooksHealth(base({
      rentPayments: [payment()],
      paymentAllocations: [alloc()],
      incomes: [income({ source: 'parking_fee' })],
    }));
    expect(booksAllClear(checks)).toBe(true);
  });

  it('ties out late fees when a paid late_fee is backed by a late_fee allocation', () => {
    const checks = runBooksHealth(base({
      rentPayments: [payment({ id: 'plf', amount: 25 })],
      paymentAllocations: [alloc({ id: 'alf', paymentId: 'plf', amount: 25, type: 'late_fee' })],
      lateFees: [lateFee()],
    }));
    expect(byId(checks, 'late-fee-tie-out').ok).toBe(true);
  });

  it('flags a late-fee mismatch (paid late fee with no matching allocation)', () => {
    const checks = runBooksHealth(base({ lateFees: [lateFee()] }));
    const c = byId(checks, 'late-fee-tie-out');
    expect(c.ok).toBe(false);
    expect(c.summary).toMatch(/off by \$25\.00/);
  });

  it('ignores a late_fee allocation on a NON-paid payment (not collected)', () => {
    const checks = runBooksHealth(base({
      rentPayments: [payment({ id: 'pp', status: 'pending', amount: 25 })],
      paymentAllocations: [alloc({ paymentId: 'pp', amount: 25, type: 'late_fee' })],
      lateFees: [],
    }));
    // No paid late fees, no counted allocations -> ties out at 0.
    expect(byId(checks, 'late-fee-tie-out').ok).toBe(true);
  });

  it('flags a late fee recorded as free-text income', () => {
    const checks = runBooksHealth(base({ incomes: [income({ source: 'late_fee', amount: 25 })] }));
    const c = byId(checks, 'late-fee-income-orphan');
    expect(c.ok).toBe(false);
    expect(c.findings).toHaveLength(1);
  });

  it('flags rent recorded as manual income (double count)', () => {
    const checks = runBooksHealth(base({ incomes: [income({ source: 'rent', amount: 1325 })] }));
    const c = byId(checks, 'rent-double-count');
    expect(c.ok).toBe(false);
    expect(c.findings[0].amount).toBe(1325);
  });

  it('does not flag an ordinary non-deposit income row', () => {
    const checks = runBooksHealth(base({ incomes: [income({ source: 'application_fee' })] }));
    expect(byId(checks, 'rent-double-count').ok).toBe(true);
    expect(byId(checks, 'late-fee-income-orphan').ok).toBe(true);
  });

  it('flags an over-allocated payment', () => {
    const checks = runBooksHealth(base({
      rentPayments: [payment({ amount: 1000 })],
      paymentAllocations: [
        alloc({ id: 'a1', amount: 1000, type: 'rent' }),
        alloc({ id: 'a2', amount: 25, type: 'late_fee' }),
      ],
    }));
    const c = byId(checks, 'payment-over-allocated');
    expect(c.ok).toBe(false);
    expect(c.findings[0].amount).toBe(25);
  });

  it('allows a payment split that sums to exactly the amount', () => {
    const checks = runBooksHealth(base({
      rentPayments: [payment({ amount: 1025 })],
      paymentAllocations: [
        alloc({ id: 'a1', amount: 1000, type: 'rent' }),
        alloc({ id: 'a2', amount: 25, type: 'late_fee' }),
      ],
    }));
    expect(byId(checks, 'payment-over-allocated').ok).toBe(true);
  });

  it('scopes checks to the requested year', () => {
    const checks = runBooksHealth(base({
      incomes: [income({ source: 'rent', amount: 500, date: '2025-06-01' })],
      year: Y,
    }));
    expect(byId(checks, 'rent-double-count').ok).toBe(true); // prior-year row ignored
  });
});
