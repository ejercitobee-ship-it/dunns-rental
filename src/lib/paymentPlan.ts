// Shared payment-plan schedule math, used by the admin Payment Plans page and
// the Payment Plans section on a tenant profile so both build identical
// schedules. Installments divide the total evenly with any rounding remainder
// landing on the last payment, spaced monthly, weekly, or daily.

export type PlanFrequency = 'monthly' | 'weekly' | 'daily';

/** Human word for a cadence, e.g. "weekly". */
export function frequencyWord(frequency: PlanFrequency): string {
  return frequency === 'weekly' ? 'weekly' : frequency === 'daily' ? 'daily' : 'monthly';
}

/** Singular period for a cadence, e.g. "week" (used in "one payment per week"). */
export function frequencyPeriod(frequency: PlanFrequency): string {
  return frequency === 'weekly' ? 'week' : frequency === 'daily' ? 'day' : 'month';
}

/** Whole days between two "YYYY-MM-DD" days, timezone free. */
function dayGap(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

/** Infer the cadence of an existing schedule from the gap between its first two
 *  due dates, so an edit form can preselect the right frequency. */
export function inferFrequency(installments: { due_date: string }[]): PlanFrequency {
  if (installments.length < 2) return 'monthly';
  const gap = dayGap(installments[0].due_date, installments[1].due_date);
  if (gap <= 2) return 'daily';
  if (gap <= 10) return 'weekly';
  return 'monthly';
}

/**
 * Build the installment schedule for a plan.
 * @param totalAmount total owed across the plan
 * @param count number of installments (1..24)
 * @param startDate first due date, "YYYY-MM-DD" (a local calendar day)
 * @param frequency how far apart the installments fall
 */
export function buildInstallments(
  totalAmount: number,
  count: number,
  startDate: string,
  frequency: PlanFrequency,
): { dueDate: string; amount: number }[] {
  const perInst = Math.floor((totalAmount * 100) / count) / 100;
  const remainder = Math.round((totalAmount - perInst * count) * 100) / 100;

  const [y0, m0, d0] = startDate.split('-').map(Number);
  const installments: { dueDate: string; amount: number }[] = [];

  for (let i = 0; i < count; i++) {
    let dueDate: string;
    if (frequency === 'monthly') {
      // Walk forward by whole months, clamping the day to the month's length
      // so e.g. a 31st start lands on the 28th/30th where needed.
      const m = (m0 - 1) + i;
      const y = y0 + Math.floor(m / 12);
      const mo = (m % 12) + 1;
      const day = Math.min(d0, new Date(y, mo, 0).getDate());
      dueDate = `${y}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    } else {
      // Weekly or daily: step by whole days off a fresh local-midnight date,
      // which keeps the calendar day exact across DST.
      const step = frequency === 'weekly' ? 7 : 1;
      const d = new Date(y0, m0 - 1, d0);
      d.setDate(d.getDate() + step * i);
      dueDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    installments.push({ dueDate, amount: i === count - 1 ? perInst + remainder : perInst });
  }

  return installments;
}

// ---------------------------------------------------------------------------
// Tracker display math. A payment plan is a TRACKER only; none of this creates
// income. These mirror functions/lib/payment-plan-math.ts (server side).
// ---------------------------------------------------------------------------

interface InstallmentMoney {
  status: string;
  amount: number;
  paid_amount?: number | null;
}

/** What has been collected toward one installment so far. */
export function installmentCollected(i: InstallmentMoney): number {
  if (i.status === 'paid') return i.paid_amount ?? i.amount;
  return i.paid_amount ?? 0;
}

/** What is still due on one installment (zero once paid). */
export function installmentBalance(i: InstallmentMoney): number {
  if (i.status === 'paid') return 0;
  return Math.max(0, Math.round((i.amount - (i.paid_amount ?? 0)) * 100) / 100);
}

/** Part of an installment has been paid but not all of it. */
export function isPartialInstallment(i: InstallmentMoney): boolean {
  return i.status !== 'paid' && (i.paid_amount ?? 0) > 0;
}

/** Total collected across a plan, part payments included. */
export function planCollected(installments: InstallmentMoney[]): number {
  return Math.round(installments.reduce((s, i) => s + installmentCollected(i), 0) * 100) / 100;
}
