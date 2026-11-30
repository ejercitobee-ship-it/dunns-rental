import { describe, it, expect } from 'vitest';
import { unsettledMonths as feUnsettled, leasesOwingMonth as feOwing } from '../../src/lib/rent';
import type { Lease, RentPayment, PaymentAllocation } from '../../src/lib/rent';
import { unsettledMonths as beUnsettled, leasesOwingMonth as beOwing } from './rent-owed';

// The backend owed math (functions/lib/rent-owed.ts) must produce EXACTLY what
// the frontend owed math (src/lib/rent.ts) produces, so a tenant's emailed
// statement always matches the "Owes X across N months" block on their profile.
// The two share field names, so we feed the SAME objects to both and compare.

const lease = (over: Partial<Lease> = {}): Lease => ({
  id: 'L1',
  unitId: 'U1',
  propertyId: 'P1',
  leaseType: 'fixed',
  startDate: '2026-01-01',
  endDate: '2027-01-01',
  monthlyRent: 1325,
  securityDeposit: 0,
  status: 'active',
  tenantIds: [],
  pauses: [],
  ...over,
});

const payment = (over: Partial<RentPayment> = {}): RentPayment => ({
  id: 'PMT1',
  leaseId: 'L1',
  amount: 1325,
  month: 1,
  year: 2026,
  status: 'paid',
  ...over,
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asBe = (x: unknown) => x as any;

function expectSame(
  l: Lease,
  payments: RentPayment[],
  tm: number,
  ty: number,
  siblings?: Lease[],
  allocs?: PaymentAllocation[],
) {
  const fe = feUnsettled(l, payments, tm, ty, siblings, allocs);
  const be = beUnsettled(asBe(l), asBe(payments), tm, ty, asBe(siblings), asBe(allocs));
  expect(be).toEqual(fe);
  return fe;
}

describe('rent-owed backend port matches src/lib/rent', () => {
  it('multiple fully-unpaid months', () => {
    const out = expectSame(lease({ startDate: '2026-01-01' }), [], 3, 2026);
    expect(out.map(r => `${r.year}-${r.month}`)).toEqual(['2026-1', '2026-2', '2026-3']);
  });

  it('partial payment leaves the remainder', () => {
    const payments = [
      payment({ id: 'a', month: 1, year: 2026, amount: 1325 }),
      payment({ id: 'b', month: 2, year: 2026, amount: 300 }),
    ];
    const out = expectSame(lease({ startDate: '2026-01-01' }), payments, 3, 2026);
    expect(out).toEqual([
      { month: 2, year: 2026, amount: 1025 },
      { month: 3, year: 2026, amount: 1325 },
    ]);
  });

  it('overpayment carries forward to a later month (the critical case)', () => {
    // Jan overpaid by a lump sum covering Jan + most of Feb.
    const payments = [payment({ id: 'a', month: 1, year: 2026, amount: 2000 })];
    const out = expectSame(lease({ startDate: '2026-01-01' }), payments, 3, 2026);
    // Jan settled; Feb reduced by the 675 credit; Mar full.
    expect(out).toEqual([
      { month: 2, year: 2026, amount: 650 },
      { month: 3, year: 2026, amount: 1325 },
    ]);
  });

  it('allocations split one payment across months', () => {
    const payments = [payment({ id: 'p', month: 1, year: 2026, amount: 2650 })];
    const allocations: PaymentAllocation[] = [
      { id: 'al1', paymentId: 'p', leaseId: 'L1', month: 1, year: 2026, amount: 1325, type: 'rent' },
      { id: 'al2', paymentId: 'p', leaseId: 'L1', month: 2, year: 2026, amount: 1325, type: 'rent' },
    ];
    const out = expectSame(lease({ startDate: '2026-01-01' }), payments, 3, 2026, undefined, allocations);
    expect(out).toEqual([{ month: 3, year: 2026, amount: 1325 }]);
  });

  it('paused months are excluded', () => {
    const l = lease({ startDate: '2026-01-01', pauses: [{ pausedAt: '2026-01-15', resumedAt: '2026-03-10' }] });
    // Feb is inside the pause; Jan (pause starts) and Mar (resume) are owed.
    expectSame(l, [], 3, 2026);
  });

  it('renewal overlap: old lease bills the overlap month, not the renewal', () => {
    const old = lease({ id: 'OLD', startDate: '2026-01-01', endDate: '2026-06-30', monthlyRent: 1000 });
    const renewal = lease({ id: 'NEW', startDate: '2026-06-30', endDate: '2027-06-30', monthlyRent: 1200, renewedFromLeaseId: 'OLD' });
    const siblings = [old, renewal];
    // Both the frontend and backend owing lists for June must agree.
    expect(beOwing(asBe(siblings), 6, 2026).map(l => l.id)).toEqual(feOwing(siblings, 6, 2026).map(l => l.id));
    // And the renewal's own unsettled months must exclude June.
    const out = expectSame(renewal, [], 8, 2026, siblings);
    expect(out.some(r => r.month === 6)).toBe(false);
  });

  it('prorated start month (post-cutoff mid-month move-in)', () => {
    const l = lease({ startDate: '2026-09-14', endDate: '2027-09-14', monthlyRent: 3000, rentDueDay: 1 });
    expectSame(l, [], 10, 2026);
  });

  it('never owes before the tracking floor', () => {
    const l = lease({ startDate: '2025-06-01', endDate: undefined });
    const out = expectSame(l, [], 2, 2026);
    expect(out.map(r => `${r.year}-${r.month}`)).toEqual(['2026-1', '2026-2']);
  });

  it('fully paid up returns nothing', () => {
    const payments = [
      payment({ id: 'a', month: 1, year: 2026, amount: 1325 }),
      payment({ id: 'b', month: 2, year: 2026, amount: 1325 }),
      payment({ id: 'c', month: 3, year: 2026, amount: 1325 }),
    ];
    expect(expectSame(lease({ startDate: '2026-01-01' }), payments, 3, 2026)).toEqual([]);
  });
});
