import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { getSetting } from '../../../lib/google';
import { sendEmail, rentStatementEmail } from '../../../lib/email';
import { SITE_URL } from '../../../lib/site';
import { logActivityStmt } from '../../../lib/activity';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PAYMENT_LINK_PHONE = '(773) 234-6422';

const money = (n: number) => '$' + Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** Today's month/year in the property timezone (America/Chicago). */
function chicagoYM(): { month: number; year: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit' })
    .formatToParts(new Date());
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  return { month: get('month'), year: get('year') };
}

/**
 * POST /api/leases/:id/statement — email an itemized rent statement/invoice to
 * the tenant: this month's rent balance plus any outstanding late fees, the
 * total due, the due date, and how to pay. Amounts are computed server-side.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'rents_view');
  if (auth instanceof Response) return auth;

  try {
    const leaseId = params.id as string;

    const lease = await env.DB.prepare(
      `SELECT l.id, l.monthly_rent, l.rent_due_day,
              p.name AS prop_name, p.address AS prop_addr, u.unit_number
         FROM leases l
         LEFT JOIN properties p ON p.id = l.property_id
         LEFT JOIN units u ON u.id = l.unit_id
        WHERE l.id = ? AND l.status = 'active'`
    ).bind(leaseId).first<{ id: string; monthly_rent: number; rent_due_day: number | null; prop_name: string | null; prop_addr: string | null; unit_number: string | null }>();
    if (!lease) return jsonError('Active lease not found.', 404);

    const tenant = await env.DB.prepare(
      `SELECT t.first_name, t.last_name, t.email
         FROM lease_tenants lt JOIN tenants t ON t.id = lt.tenant_id
        WHERE lt.lease_id = ? ORDER BY t.first_name LIMIT 1`
    ).bind(leaseId).first<{ first_name: string | null; last_name: string | null; email: string | null }>();
    if (!tenant?.email || !tenant.email.trim()) return jsonError('This tenant has no email on file.', 400);

    const { month, year } = chicagoYM();

    // Rent paid toward this month: allocations when present, else legacy payments.
    const paidRow = await env.DB.prepare(
      `SELECT
         COALESCE((SELECT SUM(pa.amount) FROM payment_allocations pa
                     JOIN rent_payments rp ON rp.id = pa.payment_id
                    WHERE pa.lease_id = ? AND pa.month = ? AND pa.year = ?
                      AND pa.type = 'rent' AND rp.status = 'paid'), 0)
       + COALESCE((SELECT SUM(rp.amount) FROM rent_payments rp
                    WHERE rp.lease_id = ? AND rp.month = ? AND rp.year = ?
                      AND rp.status = 'paid'
                      AND NOT EXISTS (SELECT 1 FROM payment_allocations pa2 WHERE pa2.payment_id = rp.id)), 0)
       AS total`
    ).bind(leaseId, month, year, leaseId, month, year).first<{ total: number }>();
    const rentBalance = Math.max(0, Math.round(((lease.monthly_rent || 0) - (paidRow?.total || 0)) * 100) / 100);

    const { results: fees } = await env.DB.prepare(
      `SELECT month, year, amount FROM late_fees
        WHERE lease_id = ? AND status = 'outstanding' ORDER BY year, month`
    ).bind(leaseId).all<{ month: number; year: number; amount: number }>();

    const lineItems: { label: string; amount: number }[] = [];
    if (rentBalance > 0) lineItems.push({ label: `Rent for ${MONTHS[month - 1]} ${year}`, amount: rentBalance });
    for (const f of fees || []) lineItems.push({ label: `Late fee for ${MONTHS[f.month - 1]} ${f.year}`, amount: Math.round((f.amount || 0) * 100) / 100 });

    const total = Math.round(lineItems.reduce((s, li) => s + li.amount, 0) * 100) / 100;
    if (total <= 0) return jsonError('This tenant is paid up — there is nothing to invoice.', 400);

    // Settings: payment instructions and the global rent due day.
    let paymentInstructions = '';
    let globalDueDay = 1;
    try {
      const raw = await getSetting(env, 'rent');
      if (raw) {
        const r = JSON.parse(raw) as { paymentInstructions?: unknown; rentDueDay?: unknown };
        if (typeof r.paymentInstructions === 'string') paymentInstructions = r.paymentInstructions;
        if (typeof r.rentDueDay === 'number' && r.rentDueDay >= 1 && r.rentDueDay <= 31) globalDueDay = Math.floor(r.rentDueDay);
      }
    } catch { /* defaults */ }

    const dueDay = lease.rent_due_day ?? globalDueDay;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const dueDateLabel = new Date(year, month - 1, Math.min(dueDay, daysInMonth))
      .toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    const propertyLabel = [lease.prop_addr || lease.prop_name, lease.unit_number ? `Unit ${lease.unit_number}` : null]
      .filter(Boolean).join(', ');
    const name = (tenant.first_name || '').trim() || undefined;

    const mail = rentStatementEmail({
      name,
      propertyLabel: propertyLabel || 'your unit',
      monthLabel: `${MONTHS[month - 1]} ${year}`,
      dueDateLabel,
      lineItems,
      total,
      paymentInstructions,
      portalUrl: `${SITE_URL}/portal`,
      phone: PAYMENT_LINK_PHONE,
    });

    const ok = await sendEmail(env, { to: tenant.email, ...mail });
    if (!ok) return jsonError('The statement could not be emailed. Please try again.', 502);

    context.waitUntil(
      logActivityStmt(env.DB, auth, {
        module: 'finances',
        action: 'Sent a rent statement',
        targetType: 'lease',
        targetId: leaseId,
        description: `${money(total)} due, emailed to ${name || tenant.email}`,
      }).run().then(() => undefined).catch(() => undefined)
    );

    return jsonOk({ success: true, data: { sent: true, total, to: tenant.email } });
  } catch (err) {
    console.error('rent statement error:', err);
    return serverError();
  }
};
