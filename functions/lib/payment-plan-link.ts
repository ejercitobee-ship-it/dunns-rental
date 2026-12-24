import type { Env } from './session';
import { settleInstallment, planIsSettled, PLAN_EPSILON } from './payment-plan-math';

/**
 * Rent actually collected for a lease month: paid rent allocations plus any
 * older paid payment that has no allocation rows. Late fee allocations and
 * credits are not rent, so they never count toward an installment.
 */
async function rentCollectedForMonth(env: Env, leaseId: string, month: number, year: number): Promise<number> {
  const alloc = await env.DB.prepare(
    `SELECT COALESCE(SUM(pa.amount), 0) AS total
       FROM payment_allocations pa
       JOIN rent_payments rp ON rp.id = pa.payment_id
      WHERE pa.lease_id = ? AND pa.month = ? AND pa.year = ?
        AND pa.type = 'rent' AND rp.status = 'paid'`
  ).bind(leaseId, month, year).first<{ total: number }>();
  const legacy = await env.DB.prepare(
    `SELECT COALESCE(SUM(rp.amount), 0) AS total
       FROM rent_payments rp
      WHERE rp.lease_id = ? AND rp.month = ? AND rp.year = ?
        AND rp.status = 'paid' AND COALESCE(rp.type, 'payment') != 'credit'
        AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.payment_id = rp.id)`
  ).bind(leaseId, month, year).first<{ total: number }>();
  return (alloc?.total ?? 0) + (legacy?.total ?? 0);
}

/**
 * When a rent payment is recorded (online or a check clearing), update the
 * tenant's active payment plan tracker for that month. The installment due that
 * month is credited with the rent collected for the month: if that covers it,
 * it is marked paid; if only part of it, it stays pending and shows the amount
 * collected so far, so the balance still due is visible.
 *
 * The collected total is read from the database rather than added up call by
 * call, so running this twice for the same payment can never double count.
 * The tracker only: no income is created and rent owed is not changed.
 *
 * Best-effort: failures here never block the payment itself.
 */
export async function linkPaymentToInstallment(
  env: Env,
  leaseId: string,
  paymentMonth: number,
  paymentYear: number,
  paidDate: string
): Promise<{ planId: string; installmentId: string } | null> {
  const plan = await env.DB.prepare(
    `SELECT pp.id, pp.total_amount FROM payment_plans pp
      WHERE pp.lease_id = ? AND pp.status = 'active'
      LIMIT 1`
  ).bind(leaseId).first<{ id: string; total_amount: number }>();

  if (!plan) return null;

  // Find the next unpaid installment whose due date falls in the payment month/year.
  const inst = await env.DB.prepare(
    `SELECT id, due_date, amount, paid_amount FROM payment_plan_installments
      WHERE plan_id = ? AND status = 'pending'
        AND CAST(substr(due_date, 6, 2) AS INTEGER) = ?
        AND CAST(substr(due_date, 1, 4) AS INTEGER) = ?
      ORDER BY installment_number ASC LIMIT 1`
  ).bind(plan.id, paymentMonth, paymentYear).first<{ id: string; due_date: string; amount: number; paid_amount: number | null }>();

  if (!inst) return null;

  const collected = await rentCollectedForMonth(env, leaseId, paymentMonth, paymentYear);
  // Never lower what staff already recorded by hand on this installment.
  const running = Math.max(collected, inst.paid_amount ?? 0);
  const settled = settleInstallment(inst.amount, running);

  if (settled.status === 'paid') {
    await env.DB.prepare(
      `UPDATE payment_plan_installments
          SET status = 'paid', paid_date = ?, paid_amount = ?, updated_at = unixepoch()
        WHERE id = ? AND status = 'pending'`
    ).bind(paidDate, Math.max(settled.paidAmount, inst.amount), inst.id).run();
  } else if (settled.paidAmount > (inst.paid_amount ?? 0) + PLAN_EPSILON) {
    // Part payment: stays pending, remembers how much has come in.
    await env.DB.prepare(
      `UPDATE payment_plan_installments
          SET paid_amount = ?, updated_at = unixepoch()
        WHERE id = ? AND status = 'pending'`
    ).bind(settled.paidAmount, inst.id).run();
  }

  // Auto-complete only when every installment is paid AND the total is covered.
  const { results } = await env.DB.prepare(
    `SELECT status, amount, paid_amount FROM payment_plan_installments WHERE plan_id = ?`
  ).bind(plan.id).all<{ status: string; amount: number; paid_amount: number | null }>();

  if (planIsSettled(plan.total_amount, results || [])) {
    await env.DB.prepare(
      `UPDATE payment_plans SET status = 'completed', updated_at = unixepoch()
        WHERE id = ? AND status = 'active'`
    ).bind(plan.id).run();
  }

  return { planId: plan.id, installmentId: inst.id };
}
