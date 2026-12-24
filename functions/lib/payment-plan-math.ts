/**
 * Payment plan tracker math. A payment plan is a TRACKER only: nothing here
 * creates income or changes rent owed. Income comes from recording the actual
 * rent payment.
 *
 * An installment is either fully paid (status 'paid') or not. If a tenant pays
 * only part of it, the installment stays 'pending' and paid_amount holds the
 * running total collected so far, so the balance still due is visible and the
 * rest can be paid later.
 *
 * src/lib/paymentPlan.ts has the browser-side twin of the display helpers.
 */

/** Money is compared to the cent; closer than half a cent is equal. */
export const PLAN_EPSILON = 0.005;

export interface InstallmentLike {
  status: string;
  amount: number;
  paid_amount?: number | null;
}

/** What has been collected toward one installment so far. */
export function installmentCollected(i: InstallmentLike): number {
  if (i.status === 'paid') return i.paid_amount ?? i.amount;
  return i.paid_amount ?? 0;
}

/** What is still due on one installment (zero once it is paid). */
export function installmentBalance(i: InstallmentLike): number {
  if (i.status === 'paid') return 0;
  return Math.max(0, Math.round((i.amount - (i.paid_amount ?? 0)) * 100) / 100);
}

/**
 * Apply collected money to an installment. `collected` is the new running total
 * for that installment. It is paid once the total covers the installment amount.
 */
export function settleInstallment(
  amount: number,
  collected: number,
): { status: 'paid' | 'pending'; paidAmount: number } {
  const paidAmount = Math.round(collected * 100) / 100;
  return paidAmount >= amount - PLAN_EPSILON
    ? { status: 'paid', paidAmount }
    : { status: 'pending', paidAmount };
}

/** Total collected across a whole plan, partial installments included. */
export function planCollected(installments: InstallmentLike[]): number {
  return Math.round(installments.reduce((s, i) => s + installmentCollected(i), 0) * 100) / 100;
}

/**
 * A plan is settled (and can auto-complete) only when every installment is paid
 * AND what was collected covers the plan total. A plan can no longer close with
 * money still owed just because every installment got ticked.
 */
export function planIsSettled(totalAmount: number, installments: InstallmentLike[]): boolean {
  if (installments.length === 0) return false;
  if (installments.some((i) => i.status !== 'paid')) return false;
  return planCollected(installments) >= totalAmount - PLAN_EPSILON;
}
