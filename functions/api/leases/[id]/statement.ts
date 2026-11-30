import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { getSetting } from '../../../lib/google';
import { sendEmail, rentStatementEmail } from '../../../lib/email';
import { SITE_URL } from '../../../lib/site';
import { logActivityStmt } from '../../../lib/activity';
import { buildLeaseStatement } from '../../../lib/statement';

const PAYMENT_LINK_PHONE = '(773) 234-6422';
const money = (n: number) => '$' + Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** Today's date in the property timezone (America/Chicago). */
function chicagoNow(): { day: number; monthNum: number; yearNum: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  return { day: get('day'), monthNum: get('month'), yearNum: get('year') };
}

/**
 * POST /api/leases/:id/statement — email the tenant an itemized rent statement:
 * every still-unpaid month (with carry-forward, matching the Tenant Profile)
 * plus any outstanding late fees, the total due, the due date, and how to pay.
 * Amounts are computed server-side.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'rents_view');
  if (auth instanceof Response) return auth;

  try {
    const leaseId = params.id as string;
    const stmt = await buildLeaseStatement(env, leaseId, chicagoNow());
    if (!stmt) return jsonError('Active lease not found.', 404);

    const primary = stmt.tenants.find(t => t.email && t.email.trim());
    if (!primary) return jsonError('This tenant has no email on file.', 400);
    if (stmt.total <= 0) return jsonError('This tenant is paid up, so there is nothing to invoice.', 400);

    let paymentInstructions = '';
    try {
      const raw = await getSetting(env, 'rent');
      if (raw) {
        const r = JSON.parse(raw) as { paymentInstructions?: unknown };
        if (typeof r.paymentInstructions === 'string') paymentInstructions = r.paymentInstructions;
      }
    } catch { /* no instructions */ }

    const mail = rentStatementEmail({
      name: (primary.firstName || '').trim() || undefined,
      propertyLabel: stmt.propertyLabel,
      monthLabel: stmt.monthLabel,
      dueDateLabel: stmt.dueDateLabel,
      lineItems: stmt.lineItems,
      total: stmt.total,
      paymentInstructions,
      portalUrl: `${SITE_URL}/portal`,
      phone: PAYMENT_LINK_PHONE,
    });

    const ok = await sendEmail(env, { to: primary.email as string, ...mail });
    if (!ok) return jsonError('The statement could not be emailed. Please try again.', 502);

    context.waitUntil(
      logActivityStmt(env.DB, auth, {
        module: 'finances',
        action: 'Sent a rent statement',
        targetType: 'lease',
        targetId: leaseId,
        description: `${money(stmt.total)} due, emailed to ${primary.firstName || primary.email}`,
      }).run().then(() => undefined).catch(() => undefined)
    );

    return jsonOk({ success: true, data: { sent: true, total: stmt.total, to: primary.email } });
  } catch (err) {
    console.error('rent statement error:', err);
    return serverError();
  }
};
