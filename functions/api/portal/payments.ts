import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requireUser, jsonOk, jsonError, serverError } from '../../lib/session';
import { tenantIdForUser, leasePauses } from '../../lib/portal';
import { serializePortalLease, serializeAllocation } from '../../lib/serializers';

/**
 * GET /api/portal/payments — the payment history of the caller's own lease.
 *
 * Belle's decision: on a shared rent a tenant sees the lease totals and never
 * who paid what. So paid_by_tenant_id is not selected at all. It cannot leak
 * through a serializer if it never leaves the database.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requireUser(env, request);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'tenant') return jsonError('Not a tenant account', 403);

  try {
    const tenantId = await tenantIdForUser(env, auth.id);
    if (!tenantId) return jsonError('No tenant record is linked to this login', 404);

    const lease = await env.DB.prepare(
      `SELECT l.* FROM leases l
         JOIN lease_tenants lt ON lt.lease_id = l.id
        WHERE lt.tenant_id = ? AND l.status != 'ended' AND (l.needs_review IS NULL OR l.needs_review = 0)
        ORDER BY l.start_date DESC LIMIT 1`
    ).bind(tenantId).first();

    if (!lease) return jsonOk({ success: true, data: { lease: null, payments: [] } });

    // The lease's pauses, so the tenant's rows agree with the owner's Rent
    // Management about which months were owed (a paused month is not owed).
    (lease as Record<string, unknown>).pauses = await leasePauses(env, lease.id as string);

    // Only the columns a tenant may see. payment_method is the method only
    // (cash, check, zelle): still no payer, no uploaded_by, no notes. The id and
    // receipt_document_id ARE exposed: they are the tenant's OWN rent on their
    // OWN lease, and are what let them download or generate their receipt. The
    // sensitive field (paid_by_tenant_id) is still never selected.
    const { results } = await env.DB.prepare(
      `SELECT id, amount, due_date, paid_date, received_date, status, month, year, payment_method, receipt_document_id, type, credit_reason
         FROM rent_payments
        WHERE lease_id = ?
        ORDER BY year DESC, month DESC`
    ).bind(lease.id).all();

    // Allocations for this lease's payments, so the portal settlement math
    // correctly handles multi-month payments and carry-forward credit.
    const { results: allocResults } = await env.DB.prepare(
      'SELECT * FROM payment_allocations WHERE lease_id = ? ORDER BY year, month'
    ).bind(lease.id).all();

    // Late fees this tenant still owes on the lease, shown separately from rent.
    // Only what a tenant should see: the period and the amount left to pay.
    // Waived and fully paid fees are left out, and so are notes and reasons.
    const { results: feeResults } = await env.DB.prepare(
      `SELECT lf.id, lf.month, lf.year, lf.amount,
              COALESCE((
                SELECT SUM(pa.amount) FROM payment_allocations pa
                  JOIN rent_payments rp ON rp.id = pa.payment_id
                 WHERE pa.type = 'late_fee' AND pa.lease_id = lf.lease_id
                   AND pa.month = lf.month AND pa.year = lf.year AND rp.status = 'paid'
              ), 0) AS paid
         FROM late_fees lf
        WHERE lf.lease_id = ? AND lf.status IN ('outstanding', 'partial')
        ORDER BY lf.year, lf.month`
    ).bind(lease.id).all<{ id: string; month: number; year: number; amount: number; paid: number }>();
    const lateFees = (feeResults || [])
      .map(f => ({
        id: f.id, month: f.month, year: f.year, amount: f.amount,
        due: Math.round((f.amount - (f.paid || 0)) * 100) / 100,
      }))
      .filter(f => f.due > 0.005);

    // The move-in fee, when paid, shows in the tenant's payment history too,
    // with its receipt. Derived from the lease, not a rent_payment.
    const l = lease as Record<string, unknown>;
    const moveInFee = l.move_in_fee_paid && Number(l.security_deposit || 0) > 0
      ? {
          amount: Number(l.security_deposit || 0),
          paidDate: (l.move_in_fee_paid_date as string) ?? undefined,
          method: (l.move_in_fee_method as string) ?? undefined,
          receiptDocumentId: (l.move_in_fee_receipt_document_id as string) ?? undefined,
        }
      : null;

    // The tenant's usable credit balance from admin-added credits.
    const creditRow = await env.DB.prepare(
      `SELECT COALESCE(SUM(amount), 0) AS balance FROM tenant_credits WHERE tenant_id = ?`
    ).bind(tenantId).first<{ balance: number }>();
    const creditBalance = Math.round((creditRow?.balance ?? 0) * 100) / 100;

    return jsonOk({
      success: true,
      data: {
        lease: serializePortalLease(lease as Record<string, unknown>),
        moveInFee,
        creditBalance,
        lateFees,
        payments: (results || []).map(r => ({
          id: r.id,
          amount: r.amount,
          dueDate: r.due_date ?? undefined,
          paidDate: r.paid_date ?? undefined,
          receivedDate: r.received_date ?? undefined,
          status: r.status,
          month: r.month,
          year: r.year,
          paymentMethod: r.payment_method ?? undefined,
          receiptDocumentId: r.receipt_document_id ?? undefined,
          type: r.type ?? undefined,
          creditReason: r.credit_reason ?? undefined,
        })),
        allocations: (allocResults || []).map(serializeAllocation),
      },
    });
  } catch (err) {
    return serverError(err);
  }
};
