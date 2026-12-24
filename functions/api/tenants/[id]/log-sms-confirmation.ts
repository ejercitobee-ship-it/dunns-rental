import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, serverError } from '../../../lib/session';
import { logActivityStmt, ACTIVITY_LOGGED_HEADER } from '../../../lib/activity';

const MONTHS = [
  '', 'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * POST /api/tenants/:id/log-sms-confirmation
 *
 * Records that the office texted a payment-confirmation SMS to this tenant
 * through Google Voice. Audit only: the message is sent by hand (Google Voice
 * is not integrated), so this writes one activity-log row and nothing else.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'rents_view');
  if (auth instanceof Response) return auth;

  try {
    const tenantId = params.id as string;
    const data = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const amount = Number(data.amount);
    const month = Number(data.month);
    const year = Number(data.year);

    const tenant = await env.DB.prepare(
      `SELECT first_name, last_name FROM tenants WHERE id = ?`
    ).bind(tenantId).first<{ first_name: string; last_name: string }>();
    const tenantName = tenant ? `${tenant.first_name} ${tenant.last_name}`.trim() : undefined;

    const period = month >= 1 && month <= 12 && year ? `${MONTHS[month]} ${year}` : '';
    const amountLabel = Number.isFinite(amount) && amount > 0
      ? `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : '';
    const description = [
      'Payment confirmation texted via Google Voice',
      amountLabel && period ? `(${amountLabel} toward ${period})` : amountLabel || period,
    ].filter(Boolean).join(' ');

    await logActivityStmt(env.DB, auth, {
      module: 'finances',
      action: 'Texted a payment confirmation',
      description,
      targetType: 'tenant',
      targetId: tenantId,
      targetName: tenantName,
      tenantId,
    }).run();

    return jsonOk({ success: true }, 200, { [ACTIVITY_LOGGED_HEADER]: '1' });
  } catch (err) {
    return serverError(err);
  }
};
