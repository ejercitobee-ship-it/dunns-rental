import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { serializePayment } from '../../../lib/serializers';
import { syncRentSheet } from '../../../lib/sheets';
import { generateReceipt } from '../../../lib/receipts';
import { logActivityStmt, ACTIVITY_LOGGED_HEADER } from '../../../lib/activity';
import { getManagementUserIds, notifyMultiple } from '../../../lib/notify';
import { linkPaymentToInstallment } from '../../../lib/payment-plan-link';

/**
 * POST /api/payments/:id/status — move a check or money order between
 * Pending / Succeeded / Declined "according to the bank".
 *
 * Only `check` and `money_order` are hand-editable: a Zelle/cash record is
 * confirmed the moment it's entered, and a Stripe payment is governed by its
 * webhook. `paid` is the only value the rent math counts as collected, so a
 * Pending check reads as not-yet-collected and a Declined one re-flags the
 * month as owed — both correct, and consistent with how Stripe already behaves.
 */
const ALLOWED = new Set(['pending', 'paid', 'failed']);

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'rents_edit');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const body = (await request.json()) as { status?: string };
    const status = body.status;
    if (!status || !ALLOWED.has(status)) {
      return jsonError('Status must be pending, paid, or failed', 400);
    }

    const payment = await env.DB.prepare(
      `SELECT id, lease_id, month, year, amount, status, paid_date, received_date, payment_method
         FROM rent_payments WHERE id = ?`
    ).bind(id).first<{
      id: string; lease_id: string; month: number; year: number; amount: number;
      status: string; paid_date: string | null; received_date: string | null; payment_method: string | null;
    }>();
    if (!payment) return jsonError('Payment not found', 404);

    // Only a paper check or money order clears through a bank on its own
    // schedule, so only those may have their status set by hand.
    if (payment.payment_method !== 'check' && payment.payment_method !== 'money_order') {
      return jsonError('Only check and money order payments can have their status changed by hand', 400);
    }

    const prevStatus = payment.status;
    if (prevStatus === status) {
      return jsonOk({ success: true, data: serializePayment(payment as Record<string, unknown>) }, 200, { [ACTIVITY_LOGGED_HEADER]: '1' });
    }

    // When a check clears, stamp a paid date if it has none yet (fall back to the
    // received date, else today). Moving it back to Pending or to Declined leaves
    // every other field untouched — the amount, received date and method stay put.
    const today = new Date().toISOString().slice(0, 10);
    const paidDate = status === 'paid'
      ? (payment.paid_date || payment.received_date || today)
      : payment.paid_date;

    await env.DB.batch([
      env.DB.prepare('UPDATE rent_payments SET status = ?, paid_date = ?, updated_at = unixepoch() WHERE id = ?')
        .bind(status, paidDate, id),
      logActivityStmt(env.DB, auth, {
        module: 'finances',
        action: 'Changed a payment status',
        targetType: 'payments',
        targetId: id,
        description: `${payment.payment_method} payment for ${payment.month}/${payment.year}: ${prevStatus} to ${status}`,
        previousValues: { status: prevStatus },
        newValues: { status },
      }),
    ]);

    // Keep the master rent spreadsheet in step with the new collected/owed state.
    syncRentSheet(context);

    // When the check clears (-> paid), do what recording a paid payment does:
    // generate the receipt, link it to any payment-plan installment, and notify
    // the office. All best-effort, so a Drive/email hiccup never fails the change.
    if (status === 'paid') {
      context.waitUntil(generateReceipt(env, id, auth.id).catch(() => {}));
      context.waitUntil(
        linkPaymentToInstallment(env, payment.lease_id, payment.month, payment.year, paidDate || today)
          .catch(err => console.error('payment-plan link error (non-fatal):', err))
      );
      context.waitUntil(
        getManagementUserIds(env, auth.id).then(userIds =>
          notifyMultiple(env, userIds.map(uid => ({
            userId: uid,
            type: 'payment',
            category: 'payment_received',
            priority: 'informational' as const,
            title: 'Check cleared: rent payment confirmed',
            message: `$${payment.amount} for ${payment.month}/${payment.year}`,
            entityType: 'rent_payments',
            entityId: id,
            route: '/rents',
          })))
        ).catch(() => {})
      );
    }

    const row = await env.DB.prepare('SELECT * FROM rent_payments WHERE id = ?').bind(id).first();
    return jsonOk({ success: true, data: serializePayment(row as Record<string, unknown>) }, 200, { [ACTIVITY_LOGGED_HEADER]: '1' });
  } catch {
    return serverError();
  }
};
