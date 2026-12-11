import type { RentPayment, PaymentAllocation, LateFee, Income } from '../types';

// ---------------------------------------------------------------------------
// Books Health — deterministic reconciliation checks
// ---------------------------------------------------------------------------
//
// Rent income is derived from four tables that can drift out of agreement:
//   - rent_payments        (paid ones count as collected rent)
//   - payment_allocations  (split a payment into rent vs late_fee)
//   - late_fees            (assessed charges; status 'paid' = collected)
//   - incomes              (manual/other income)
//
// Historically the office caught mismatches by eye (the Aug late fee recorded
// as free-text income; a payment-plan installment double-counted as rent).
// These checks surface those exact problems automatically for a given year.
// Every check is deterministic and conservative: it only flags what is
// genuinely wrong or a known double-count smell, never intentional patterns
// (legacy payments with no allocations, security deposits, deposit_retained).

export type CheckSeverity = 'error' | 'review';

export interface BooksFinding {
  tenantId?: string;
  propertyId?: string;
  leaseId?: string;
  month?: number;
  year?: number;
  amount?: number;
  /** Short, human description of the specific record. */
  note: string;
}

export interface BooksCheck {
  id: string;
  title: string;
  severity: CheckSeverity;
  /** true = ties out / nothing flagged. */
  ok: boolean;
  /** One-line result, shown whether ok or not. */
  summary: string;
  findings: BooksFinding[];
}

export interface BooksHealthInput {
  rentPayments: RentPayment[];
  paymentAllocations: PaymentAllocation[];
  lateFees: LateFee[];
  incomes: Income[];
  /** Calendar year to reconcile. */
  year: number;
}

/** Round to whole cents so float noise never trips a tie-out. */
const cents = (n: number) => Math.round(n * 100) / 100;
const money = (n: number) => `$${cents(n).toFixed(2)}`;
const incomeYear = (i: Income) => parseInt((i.date || '').slice(0, 4), 10);

export function runBooksHealth(input: BooksHealthInput): BooksCheck[] {
  const { rentPayments, paymentAllocations, lateFees, incomes, year } = input;

  const paidPaymentIds = new Set(
    rentPayments.filter((p) => p.status === 'paid').map((p) => p.id),
  );
  const paymentById = new Map(rentPayments.map((p) => [p.id, p]));

  // --- Check 1: late fees reconcile -------------------------------------
  // Paid late_fees should equal the late_fee allocations on paid payments.
  const paidLateFeeTotal = cents(
    lateFees
      .filter((f) => f.status === 'paid' && f.year === year)
      .reduce((s, f) => s + f.amount, 0),
  );
  const lateFeeAllocTotal = cents(
    paymentAllocations
      .filter((a) => a.type === 'late_fee' && a.year === year && paidPaymentIds.has(a.paymentId))
      .reduce((s, a) => s + a.amount, 0),
  );
  const lateFeesTie = paidLateFeeTotal === lateFeeAllocTotal;
  const check1: BooksCheck = {
    id: 'late-fee-tie-out',
    title: 'Late fees reconcile',
    severity: 'error',
    ok: lateFeesTie,
    summary: lateFeesTie
      ? `Late fees marked paid (${money(paidLateFeeTotal)}) match late-fee payments recorded (${money(lateFeeAllocTotal)}).`
      : `Mismatch: late fees marked paid = ${money(paidLateFeeTotal)}, but late-fee payments recorded = ${money(lateFeeAllocTotal)} (off by ${money(Math.abs(paidLateFeeTotal - lateFeeAllocTotal))}).`,
    findings: [],
  };

  // --- Check 2: no free-text late-fee income ----------------------------
  // A late fee recorded in the incomes table (instead of as a late_fees row +
  // allocation) makes the Tax Report and the Late Fees tab disagree.
  const orphanLateFeeIncome = incomes.filter((i) => i.source === 'late_fee' && incomeYear(i) === year);
  const check2: BooksCheck = {
    id: 'late-fee-income-orphan',
    title: 'Late fees recorded the right way',
    severity: 'error',
    ok: orphanLateFeeIncome.length === 0,
    summary:
      orphanLateFeeIncome.length === 0
        ? 'No late fees are recorded as free-text income.'
        : `${orphanLateFeeIncome.length} late fee(s) recorded as free-text income. Record these as a proper late fee so the Tax Report and Late Fees tab agree.`,
    findings: orphanLateFeeIncome.map((i) => ({
      tenantId: i.tenantId,
      propertyId: i.propertyId,
      amount: i.amount,
      note: `${money(i.amount)} on ${i.date} recorded as late-fee income`,
    })),
  };

  // --- Check 3: rent not double-counted as manual income ----------------
  // Rent is collected via rent_payments. A rent-source row in the incomes
  // table is counted again as "other income", double-counting the money.
  const rentAsIncome = incomes.filter((i) => i.source === 'rent' && incomeYear(i) === year);
  const check3: BooksCheck = {
    id: 'rent-double-count',
    title: 'Rent is not double-counted',
    severity: 'error',
    ok: rentAsIncome.length === 0,
    summary:
      rentAsIncome.length === 0
        ? 'No rent is recorded as manual income.'
        : `${rentAsIncome.length} rent entr(y/ies) recorded as manual income, which double-counts collected rent. Review and remove.`,
    findings: rentAsIncome.map((i) => ({
      tenantId: i.tenantId,
      propertyId: i.propertyId,
      amount: i.amount,
      note: `${money(i.amount)} on ${i.date} recorded as manual rent income`,
    })),
  };

  // --- Check 4: payments are not over-allocated -------------------------
  // The split of a paid payment (rent + late_fee allocations) must never
  // exceed the payment itself. More allocated than paid = a double-count.
  const allocByPayment = new Map<string, number>();
  for (const a of paymentAllocations) {
    if (!paidPaymentIds.has(a.paymentId)) continue;
    allocByPayment.set(a.paymentId, (allocByPayment.get(a.paymentId) || 0) + a.amount);
  }
  const overAllocated: BooksFinding[] = [];
  for (const [paymentId, allocated] of allocByPayment) {
    const p = paymentById.get(paymentId);
    if (!p || p.year !== year) continue;
    if (cents(allocated) > cents(p.amount)) {
      overAllocated.push({
        leaseId: p.leaseId,
        tenantId: p.paidByTenantId,
        month: p.month,
        year: p.year,
        amount: cents(allocated - p.amount),
        note: `payment of ${money(p.amount)} has ${money(allocated)} allocated (over by ${money(allocated - p.amount)})`,
      });
    }
  }
  const check4: BooksCheck = {
    id: 'payment-over-allocated',
    title: 'Payment splits add up',
    severity: 'error',
    ok: overAllocated.length === 0,
    summary:
      overAllocated.length === 0
        ? 'Every payment split adds up to no more than the payment.'
        : `${overAllocated.length} payment(s) have more allocated than was paid.`,
    findings: overAllocated,
  };

  return [check1, check2, check3, check4];
}

/** True when every check ties out. */
export function booksAllClear(checks: BooksCheck[]): boolean {
  return checks.every((c) => c.ok);
}
