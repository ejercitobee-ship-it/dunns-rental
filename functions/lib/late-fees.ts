import type { Env } from './session';

/** Money is compared to the cent; closer than half a cent is equal. */
const EPSILON = 0.005;

/**
 * Recompute a late fee's status from the late_fee allocations that currently
 * sit on PAID payments for this lease + month + year, and persist it if it
 * changed.
 *
 * Call this after anything that changes whether a payment counts as collected:
 * deleting a payment, marking a check declined, or flipping a check between
 * pending and paid. Without it, a late fee stays marked "paid" after its
 * backing payment is gone, so the late fee ledger shows money that never came
 * in.
 *
 * A waived fee is never touched. Otherwise: paid when the collected late-fee
 * allocations cover the fee, partial when they cover part of it, outstanding
 * when nothing paid backs it.
 */
export async function recomputeLateFeeStatus(
  env: Env,
  leaseId: string,
  month: number,
  year: number,
): Promise<void> {
  const fee = await env.DB.prepare(
    'SELECT id, amount, status FROM late_fees WHERE lease_id = ? AND month = ? AND year = ?'
  )
    .bind(leaseId, month, year)
    .first<{ id: string; amount: number; status: string }>();
  if (!fee) return;
  if (fee.status === 'waived') return;

  const row = await env.DB.prepare(
    `SELECT COALESCE(SUM(pa.amount), 0) AS paid
       FROM payment_allocations pa
       JOIN rent_payments rp ON rp.id = pa.payment_id
      WHERE pa.type = 'late_fee'
        AND pa.lease_id = ? AND pa.month = ? AND pa.year = ?
        AND rp.status = 'paid'`
  )
    .bind(leaseId, month, year)
    .first<{ paid: number }>();
  const paid = row?.paid ?? 0;

  let status: string;
  if (paid >= fee.amount - EPSILON) status = 'paid';
  else if (paid > EPSILON) status = 'partial';
  else status = 'outstanding';

  if (status !== fee.status) {
    await env.DB.prepare('UPDATE late_fees SET status = ? WHERE id = ?')
      .bind(status, fee.id)
      .run();
  }
}
