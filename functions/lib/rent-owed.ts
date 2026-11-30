// Backend port of the rent owed-month math from src/lib/rent.ts.
//
// The tenant-facing invoice (manual "Send statement" and the automatic due-day
// statement) must show EXACTLY the past-due months and balances the app shows
// on the Tenant Profile ("Owes X across N months"). That figure comes from
// `unsettledMonths` in src/lib/rent.ts, which runs in the browser. The cron and
// the statement endpoint run on the server with no access to that module, so
// the pure computation is mirrored here, field-for-field.
//
// To stop the two copies from silently drifting, rent-owed.test.ts feeds the
// same scenarios to BOTH this file and src/lib/rent.ts and asserts identical
// output. If you change the owed math in one place, change it in the other or
// the test fails. Keep these functions verbatim copies of their rent.ts twins.

/** Money is compared to the cent; anything closer than half a cent is equal. */
const EPSILON = 0.005;

/** Nothing is owed for a month before January 2026 (see rent.ts). */
export const RENT_TRACKING_START = 2026 * 12 + 1;

/** Leases that started before July 2026 are never prorated for their start month. */
const PRORATION_CUTOFF = 2026 * 12 + 7;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface OwedPause {
  pausedAt: string;
  resumedAt?: string | null;
}

export interface OwedLease {
  id: string;
  monthlyRent: number;
  startDate?: string | null;
  endDate?: string | null;
  status: string;
  needsReview?: boolean;
  renewalStatus?: string | null;
  renewedFromLeaseId?: string | null;
  rentDueDay?: number | null;
  pauses: OwedPause[];
}

export interface OwedPayment {
  id: string;
  leaseId: string;
  month: number;
  year: number;
  amount: number;
  status: string;
  type?: string | null;
}

export interface OwedAllocation {
  paymentId: string;
  leaseId: string;
  month: number;
  year: number;
  amount: number;
  type?: string | null;
}

export interface MonthSettlement {
  due: number;
  paid: number;
  balance: number;
  status: 'paid' | 'partial' | 'unpaid';
  creditApplied: number;
  creditRemaining: number;
}

function yearMonthOf(dateStr: string): number {
  const [year, month] = dateStr.split('-').map(Number);
  return year * 12 + month;
}

function parseDateParts(d: string): [number, number, number] {
  const [y, m, day] = d.split('-').map(Number);
  return [y, m, day];
}

function daysInMonth(month: number, year: number): number {
  return new Date(year, month, 0).getDate();
}

function leaseCoversMonth(lease: OwedLease, month: number, year: number): boolean {
  if (lease.needsReview) return false;
  if (lease.renewalStatus === 'pending' || lease.renewalStatus === 'rejected' || lease.renewalStatus === 'draft' || lease.renewalStatus === 'cancelled') return false;
  const target = year * 12 + month;
  if (target < RENT_TRACKING_START) return false;
  if (lease.startDate && target < yearMonthOf(lease.startDate)) return false;
  if (lease.endDate && target > yearMonthOf(lease.endDate)) return false;
  return true;
}

function monthIsPaused(pause: OwedPause, target: number): boolean {
  const pausedMonth = yearMonthOf(pause.pausedAt);
  if (target <= pausedMonth) return false;
  if (!pause.resumedAt) return true;
  return target < yearMonthOf(pause.resumedAt);
}

export function leasesOwingMonth(leases: OwedLease[], month: number, year: number): OwedLease[] {
  const target = year * 12 + month;

  const owing = leases.filter(lease => {
    if (!leaseCoversMonth(lease, month, year)) return false;
    if (lease.status === 'ended' && !lease.endDate) return false;
    if (lease.status === 'paused' && lease.pauses.length === 0) return false;
    if (lease.pauses.some(p => monthIsPaused(p, target))) return false;
    return true;
  });

  if (owing.length > 1) {
    return owing.filter(renewal => {
      if (!renewal.renewedFromLeaseId) return true;
      return !owing.some(old => old.id === renewal.renewedFromLeaseId);
    });
  }

  return owing;
}

function paymentsForMonth(leaseId: string, payments: OwedPayment[], month: number, year: number): OwedPayment[] {
  return payments.filter(
    p => p.leaseId === leaseId && p.month === month && p.year === year && p.status === 'paid'
  );
}

function allocatedRentForMonth(
  leaseId: string,
  payments: OwedPayment[],
  allocations: OwedAllocation[] | undefined,
  month: number,
  year: number
): number {
  if (allocations && allocations.length > 0) {
    const paidIds = new Set(
      payments.filter(p => p.leaseId === leaseId && p.status === 'paid').map(p => p.id)
    );
    const fromAllocations = allocations
      .filter(a =>
        a.leaseId === leaseId &&
        a.month === month &&
        a.year === year &&
        a.type === 'rent' &&
        paidIds.has(a.paymentId)
      )
      .reduce((sum, a) => sum + a.amount, 0);

    const allocatedPaymentIds = new Set(allocations.map(a => a.paymentId));
    const legacyPaid = payments
      .filter(p =>
        p.leaseId === leaseId &&
        p.month === month &&
        p.year === year &&
        p.status === 'paid' &&
        !allocatedPaymentIds.has(p.id)
      )
      .reduce((sum, p) => sum + (p.amount || 0), 0);

    return round2(fromAllocations + legacyPaid);
  }

  return round2(
    paymentsForMonth(leaseId, payments, month, year).reduce((sum, p) => sum + (p.amount || 0), 0)
  );
}

export function proratedDue(lease: OwedLease, month: number, year: number): number {
  const fullRent = round2(lease.monthlyRent || 0);
  if (fullRent <= 0) return 0;

  const target = year * 12 + month;
  const totalDays = daysInMonth(month, year);
  let startDay = 1;
  let endDay = totalDays;

  if (lease.startDate) {
    const startYM = yearMonthOf(lease.startDate);
    if (startYM === target) {
      const [, , d] = parseDateParts(lease.startDate);
      const dueDay = lease.rentDueDay ?? 1;
      startDay = (d === dueDay || startYM < PRORATION_CUTOFF) ? 1 : d;
    }
  }

  if (lease.endDate) {
    const endYM = yearMonthOf(lease.endDate);
    if (endYM === target) {
      const [, , d] = parseDateParts(lease.endDate);
      endDay = d;
    }
  }

  if (startDay === 1 && endDay === totalDays) return fullRent;

  const owedDays = Math.max(0, endDay - startDay + 1);
  return round2(fullRent * owedDays / totalDays);
}

function settleMonth(
  lease: OwedLease,
  payments: OwedPayment[],
  month: number,
  year: number,
  allocations?: OwedAllocation[]
): MonthSettlement {
  if (lease.needsReview) return { due: 0, paid: 0, balance: 0, status: 'paid', creditApplied: 0, creditRemaining: 0 };
  if (lease.renewalStatus === 'pending' || lease.renewalStatus === 'rejected' || lease.renewalStatus === 'draft' || lease.renewalStatus === 'cancelled')
    return { due: 0, paid: 0, balance: 0, status: 'paid', creditApplied: 0, creditRemaining: 0 };
  const due = proratedDue(lease, month, year);
  const paid = allocatedRentForMonth(lease.id, payments, allocations, month, year);

  if (due < EPSILON) return { due: 0, paid, balance: 0, status: 'paid', creditApplied: 0, creditRemaining: paid > EPSILON ? round2(paid) : 0 };
  if (paid <= 0) return { due, paid: 0, balance: due, status: 'unpaid', creditApplied: 0, creditRemaining: 0 };
  const surplus = paid > due + EPSILON ? round2(paid - due) : 0;
  if (paid + EPSILON >= due) return { due, paid, balance: 0, status: 'paid', creditApplied: 0, creditRemaining: surplus };
  return { due, paid, balance: round2(due - paid), status: 'partial', creditApplied: 0, creditRemaining: 0 };
}

function settleWithCarryForward(
  lease: OwedLease,
  payments: OwedPayment[],
  from: number,
  through: number,
  leaseSet: OwedLease[],
  allocations?: OwedAllocation[]
): Array<{ ym: number; settlement: MonthSettlement }> {
  const out: Array<{ ym: number; settlement: MonthSettlement }> = [];
  let credit = 0;

  for (let t = from; t <= through; t++) {
    const year = Math.floor((t - 1) / 12);
    const month = t - year * 12;
    const owing = leasesOwingMonth(leaseSet, month, year);
    if (!owing.some(l => l.id === lease.id)) continue;

    const base = settleMonth(lease, payments, month, year, allocations);

    if (credit > EPSILON && base.balance > EPSILON) {
      const applied = round2(Math.min(credit, base.balance));
      credit = round2(credit - applied);
      const effectivePaid = round2(base.paid + applied);
      const newBalance = round2(base.balance - applied);
      out.push({
        ym: t,
        settlement: {
          due: base.due,
          paid: effectivePaid,
          balance: Math.max(0, newBalance),
          status: newBalance <= EPSILON ? 'paid' : 'partial',
          creditApplied: applied,
          creditRemaining: credit,
        },
      });
    } else {
      if (base.paid > base.due + EPSILON) {
        credit = round2(credit + base.paid - base.due);
      }
      out.push({
        ym: t,
        settlement: { ...base, creditApplied: 0, creditRemaining: credit },
      });
    }
  }

  return out;
}

/**
 * Every owed-but-unpaid month for a lease from its start through a target
 * month, with the exact remaining balance for each (oldest first). Verbatim
 * twin of src/lib/rent.ts `unsettledMonths`.
 */
export function unsettledMonths(
  lease: OwedLease,
  payments: OwedPayment[],
  throughMonth: number,
  throughYear: number,
  siblingLeases?: OwedLease[],
  allocations?: OwedAllocation[]
): Array<{ month: number; year: number; amount: number }> {
  if (!lease.startDate || lease.needsReview) return [];
  if (lease.renewalStatus === 'pending' || lease.renewalStatus === 'rejected' || lease.renewalStatus === 'draft' || lease.renewalStatus === 'cancelled')
    return [];
  const leaseSet = siblingLeases || [lease];
  const from = yearMonthOf(lease.startDate);
  const through = throughYear * 12 + throughMonth;
  const settled = settleWithCarryForward(lease, payments, from, through, leaseSet, allocations);
  const out: Array<{ month: number; year: number; amount: number }> = [];
  for (const { ym, settlement } of settled) {
    if (settlement.balance > EPSILON) {
      const year = Math.floor((ym - 1) / 12);
      const month = ym - year * 12;
      out.push({ month, year, amount: round2(settlement.balance) });
    }
  }
  return out;
}
