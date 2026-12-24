import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, getSessionUser, jsonOk, jsonError, serverError, constantTimeStrEqual } from '../../lib/session';
import { getSetting, putSetting } from '../../lib/google';
import { sendPushToUser } from '../../lib/push';
import { sendEmail, rentStatementEmail } from '../../lib/email';
import { SITE_URL } from '../../lib/site';
import { lateFeeDescription } from '../../lib/late-fee-calc';
import { buildLeaseStatement } from '../../lib/statement';

const DEFAULT_PAYMENT_INSTRUCTIONS = 'Pay rent via Zelle to 773-991-7112, payable to Marlene Dunn.';
const PAYMENT_LINK_PHONE = '(773) 234-6422';
const STATE_KEY = 'rentReminderState';

const money = (n: number) => '$' + Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

interface RentSettings {
  rentDueDay: number;
  paymentInstructions: string;
}

/** Read the rent due day and payment instructions from app_settings. */
async function rentSettings(env: Env): Promise<RentSettings> {
  const raw = await getSetting(env, 'rent');
  let rentDueDay = 1;
  let paymentInstructions = DEFAULT_PAYMENT_INSTRUCTIONS;
  if (raw) {
    try {
      const r = JSON.parse(raw) as { rentDueDay?: unknown; paymentInstructions?: unknown };
      if (typeof r.rentDueDay === 'number' && r.rentDueDay >= 1 && r.rentDueDay <= 31) {
        rentDueDay = Math.floor(r.rentDueDay);
      }
      if (typeof r.paymentInstructions === 'string' && r.paymentInstructions.trim()) {
        paymentInstructions = r.paymentInstructions;
      }
    } catch {
      /* fall through to defaults */
    }
  }
  return { rentDueDay, paymentInstructions };
}

/** Today's calendar date in the property's timezone (America/Chicago). */
function chicagoToday(): { day: number; monthNum: number; yearNum: number; monthKey: string; monthLabel: string } {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const year = get('year');
  const month = get('month');
  const day = Number(get('day'));
  const monthLabel = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    month: 'long',
    year: 'numeric',
  }).format(now);
  return { day, monthNum: Number(month), yearNum: Number(year), monthKey: `${year}-${month}`, monthLabel };
}

interface DueLeaseRow {
  lease_id: string;
  lease_due_day: number | null;
  late_fee_enabled: number;
  late_fee_amount: number | null;
  late_fee_type: string | null;
  late_fee_grace_days: number | null;
  late_fee_jurisdiction: string | null;
  late_fee_effective_date: string | null;
  monthly_rent: number;
}

/**
 * POST /api/cron/rent-due — on the rent due day, email each tenant their
 * itemized rent statement (this month's rent, any past-due months, and any
 * outstanding late fees) with payment options, and send a matching push.
 * Triggered by the scheduled worker (bearer CRON_SECRET) or an admin.
 *
 * Who is sent to: every active lease whose current month is not yet paid and
 * whose rent due day is today (per-lease due day, else the global default) —
 * the same trigger as the old plain reminder, now carrying the full invoice.
 * Guards against sending twice in a day. `?dryRun=1` reports counts only.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request } = context;

  const auth = request.headers.get('Authorization') || '';
  const presented = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const cronOk = !!env.CRON_SECRET && constantTimeStrEqual(presented, env.CRON_SECRET);
  if (!cronOk) {
    const user = await getSessionUser(env, request);
    if (!user) return jsonError('Not authorized', 401);
    const canTrigger = user.role === 'super_admin' ||
      (user.permissions ? user.permissions.includes('settings_edit') : false);
    if (!canTrigger) return jsonError('Not authorized', 401);
  }

  try {
    const url = new URL(request.url);
    const dryRun = url.searchParams.get('dryRun') === '1';

    const { rentDueDay: globalDueDay, paymentInstructions } = await rentSettings(env);
    const today = chicagoToday();
    const { day, monthNum, yearNum, monthKey, monthLabel } = today;

    // Active leases whose current month is not fully covered by a paid payment.
    const { results: allRows } = await env.DB.prepare(
      `SELECT l.id AS lease_id, l.rent_due_day AS lease_due_day,
              l.late_fee_enabled, l.monthly_rent,
              p.late_fee_amount, p.late_fee_type, p.late_fee_grace_days,
              p.late_fee_jurisdiction, p.late_fee_effective_date
         FROM leases l
         LEFT JOIN properties p ON p.id = l.property_id
        WHERE l.status = 'active'
          AND NOT EXISTS (
            SELECT 1 FROM rent_payments rp
             WHERE rp.lease_id = l.id AND rp.month = ?1 AND rp.year = ?2 AND rp.status = 'paid'
          )`
    ).bind(monthNum, yearNum).all<DueLeaseRow>();

    const dueLeases = (allRows || []).filter(r => (r.lease_due_day ?? globalDueDay) === day);

    if (dryRun) {
      return jsonOk({
        success: true,
        dryRun: true,
        globalDueDay,
        today: day,
        month: monthKey,
        totalActiveUnpaid: (allRows || []).length,
        leasesDueToday: dueLeases.length,
      });
    }

    if (dueLeases.length === 0) {
      return jsonOk({ success: true, skipped: 'no leases due today', globalDueDay, today: day });
    }

    // Never send the same day twice.
    const dayKey = `${monthKey}-${String(day).padStart(2, '0')}`;
    const stateRaw = await getSetting(env, STATE_KEY);
    let lastSentDay = '';
    if (stateRaw) {
      try {
        const st = JSON.parse(stateRaw) as { lastSentDay?: string; lastSentMonth?: string };
        lastSentDay = st.lastSentDay || st.lastSentMonth || '';
      } catch { /* ignore */ }
    }
    if (lastSentDay === dayKey) {
      return jsonOk({ success: true, skipped: 'already sent today', day: dayKey });
    }

    const portalUrl = `${SITE_URL}/portal`;
    let pushed = 0;
    let emailed = 0;
    let skippedPaidUp = 0;

    for (const r of dueLeases) {
      // Forward-looking late-fee warning for this lease (shown on the invoice).
      // Only once late fees actually apply: a property's late_fee_effective_date
      // gates auto-assessment (fees begin Dec 2026), so a statement for a month
      // before that date must not threaten a fee that will not be charged.
      let effectiveOk = true;
      if (r.late_fee_effective_date) {
        const [ey, em] = r.late_fee_effective_date.split('-').map(Number);
        effectiveOk = yearNum > ey || (yearNum === ey && monthNum >= em);
      }
      let lateFeeWarning: string | undefined;
      if (r.late_fee_enabled && effectiveOk) {
        const feeStr = lateFeeDescription({
          monthlyRent: r.monthly_rent,
          jurisdiction: r.late_fee_jurisdiction,
          configuredAmount: r.late_fee_amount,
          feeType: r.late_fee_type || 'flat',
        });
        if (feeStr) {
          const grace = r.late_fee_grace_days ?? 5;
          lateFeeWarning = `A late fee of ${feeStr} will be applied if payment is not received within ${grace} days of the due date.`;
        }
      }

      let stmt;
      try {
        stmt = await buildLeaseStatement(env, r.lease_id, { day, monthNum, yearNum });
      } catch (err) {
        console.error(`rent-due: statement build failed for lease ${r.lease_id}: ${(err as Error).message}`);
        continue;
      }
      // Nothing to bill (e.g. carry-forward credit covers the month): skip.
      if (!stmt || stmt.total <= 0) { skippedPaidUp++; continue; }

      const name = (stmt.tenants.find(t => t.firstName)?.firstName) || undefined;
      const mail = rentStatementEmail({
        name,
        propertyLabel: stmt.propertyLabel,
        monthLabel: stmt.monthLabel,
        dueDateLabel: stmt.dueDateLabel,
        lineItems: stmt.lineItems,
        total: stmt.total,
        paymentInstructions,
        portalUrl,
        phone: PAYMENT_LINK_PHONE,
        note: lateFeeWarning,
      });

      // Best-effort per tenant: one failure must not stop the rest.
      for (const t of stmt.tenants) {
        if (t.userId) {
          try {
            const pushBody = `Your rent for ${monthLabel} is due. Total due: ${money(stmt.total)}.`;
            await sendPushToUser(env, t.userId, { title: 'Rent is due', body: pushBody, url: '/portal/payments' });
            pushed++;
          } catch (err) {
            console.error(`rent-due: push failed for tenant ${t.id}: ${(err as Error).message}`);
          }
        }
        if (t.email) {
          try {
            const ok = await sendEmail(env, { to: t.email, ...mail });
            if (ok) emailed++;
          } catch (err) {
            console.error(`rent-due: email failed for tenant ${t.id}: ${(err as Error).message}`);
          }
        }
      }
    }

    await putSetting(env, STATE_KEY, JSON.stringify({ lastSentDay: dayKey }));

    return jsonOk({
      success: true,
      month: monthKey,
      leasesDue: dueLeases.length,
      pushed,
      emailed,
      skippedPaidUp,
    });
  } catch (err) {
    return serverError(err);
  }
};
