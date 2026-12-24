import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { serializePayment } from '../../../lib/serializers';
import { syncRentSheet } from '../../../lib/sheets';
import { generateReceipt } from '../../../lib/receipts';
import { logActivityStmt, ACTIVITY_LOGGED_HEADER } from '../../../lib/activity';
import { getManagementUserIds, notifyMultiple } from '../../../lib/notify';
import { linkPaymentToInstallment } from '../../../lib/payment-plan-link';
import { sendPushToUser } from '../../../lib/push';
import { sendEmail, paymentDeclinedEmail } from '../../../lib/email';
import { SITE_URL } from '../../../lib/site';
import { recomputeLateFeeStatus } from '../../../lib/late-fees';

const OFFICE_PHONE = '(773) 234-6422';
const money = (n: number) => '$' + Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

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

    // A check that bounces (or moves back to pending) is no longer collected, so
    // any late fee it had marked paid must follow it back. Recompute each late
    // fee this payment touched from what is actually collected now.
    const { results: lateFeeAllocs } = await env.DB.prepare(
      "SELECT DISTINCT lease_id, month, year FROM payment_allocations WHERE payment_id = ? AND type = 'late_fee'"
    ).bind(id).all<{ lease_id: string; month: number; year: number }>();
    for (const a of lateFeeAllocs || []) {
      await recomputeLateFeeStatus(env, a.lease_id, a.month, a.year);
    }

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

    // When a check bounces (-> failed), tell the tenants on the lease so they
    // know the month is owed again. Best-effort email + push; a mail/push hiccup
    // never fails the status change. prevStatus !== status is guaranteed above.
    if (status === 'failed') {
      const monthLabel = new Date(payment.year, payment.month - 1, 1)
        .toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      const amountLabel = money(payment.amount);
      const portalUrl = `${SITE_URL}/portal/payments`;
      context.waitUntil((async () => {
        try {
          const { results: tenantRows } = await env.DB.prepare(
            `SELECT t.id, t.user_id, t.first_name, t.email
               FROM lease_tenants lt JOIN tenants t ON t.id = lt.tenant_id
              WHERE lt.lease_id = ?`
          ).bind(payment.lease_id).all<{ id: string; user_id: string | null; first_name: string | null; email: string | null }>();
          for (const t of (tenantRows || [])) {
            if (t.user_id) {
              try {
                await sendPushToUser(env, t.user_id, {
                  title: "Rent payment didn't clear",
                  body: `Your ${monthLabel} payment of ${amountLabel} didn't go through, so the balance is owed again.`,
                  url: '/portal/payments',
                });
              } catch (err) { console.error('decline push failed (non-fatal):', err); }
            }
            if (t.email) {
              try {
                const mail = paymentDeclinedEmail({
                  monthLabel,
                  amountLabel,
                  portalUrl,
                  phone: OFFICE_PHONE,
                  name: t.first_name || undefined,
                });
                await sendEmail(env, { to: t.email, ...mail });
              } catch (err) { console.error('decline email failed (non-fatal):', err); }
            }
          }
        } catch (err) { console.error('decline notify failed (non-fatal):', err); }
      })());
    }

    const row = await env.DB.prepare('SELECT * FROM rent_payments WHERE id = ?').bind(id).first();
    return jsonOk({ success: true, data: serializePayment(row as Record<string, unknown>) }, 200, { [ACTIVITY_LOGGED_HEADER]: '1' });
  } catch (err) {
    return serverError(err);
  }
};
