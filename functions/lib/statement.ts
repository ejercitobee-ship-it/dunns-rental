import type { Env } from './session';
import {
  unsettledMonths,
  type OwedLease,
  type OwedPayment,
  type OwedAllocation,
} from './rent-owed';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface StatementTenant {
  id: string;
  userId: string | null;
  firstName: string | null;
  email: string | null;
}

export interface LeaseStatement {
  leaseId: string;
  propertyLabel: string;
  /** The billing month being brought due now, e.g. "Nov 2026". */
  monthLabel: string;
  dueDateLabel: string;
  lineItems: { label: string; amount: number }[];
  total: number;
  /** Every tenant on the lease (for sending email/push). First one is primary. */
  tenants: StatementTenant[];
}

interface LeaseRow {
  id: string;
  monthly_rent: number;
  start_date: string | null;
  end_date: string | null;
  status: string;
  needs_review: number | null;
  renewal_status: string | null;
  renewed_from_lease_id: string | null;
  rent_due_day: number | null;
  prop_name: string | null;
  prop_addr: string | null;
  unit_number: string | null;
}

interface SiblingRow {
  id: string;
  monthly_rent: number;
  start_date: string | null;
  end_date: string | null;
  status: string;
  needs_review: number | null;
  renewal_status: string | null;
  renewed_from_lease_id: string | null;
  rent_due_day: number | null;
}

function mapLease(row: SiblingRow | LeaseRow, pauses: OwedLease['pauses']): OwedLease {
  return {
    id: row.id,
    monthlyRent: row.monthly_rent || 0,
    startDate: row.start_date,
    endDate: row.end_date,
    status: row.status,
    needsReview: !!row.needs_review,
    renewalStatus: row.renewal_status,
    renewedFromLeaseId: row.renewed_from_lease_id,
    rentDueDay: row.rent_due_day,
    pauses,
  };
}

const money2 = (n: number) => Math.round((n || 0) * 100) / 100;

/**
 * Build a tenant's rent statement for one active lease: every still-unpaid
 * month (with carry-forward, so it matches the Tenant Profile's "Owes X" block
 * exactly) plus any outstanding late fees, a total due, and the due date.
 *
 * Returns null when the lease is not active / not found. The line items can be
 * empty (total 0) when the tenant is actually paid up — callers decide whether
 * that is a "nothing to invoice" case.
 *
 * `now` is the billing date in the property timezone; the caller passes its
 * already-computed Chicago date so the cron and the endpoint agree.
 */
export async function buildLeaseStatement(
  env: Env,
  leaseId: string,
  now: { day: number; monthNum: number; yearNum: number }
): Promise<LeaseStatement | null> {
  const lease = await env.DB.prepare(
    `SELECT l.id, l.monthly_rent, l.start_date, l.end_date, l.status,
            l.needs_review, l.renewal_status, l.renewed_from_lease_id, l.rent_due_day,
            p.name AS prop_name, p.address AS prop_addr, u.unit_number
       FROM leases l
       LEFT JOIN properties p ON p.id = l.property_id
       LEFT JOIN units u ON u.id = l.unit_id
      WHERE l.id = ? AND l.status = 'active'`
  ).bind(leaseId).first<LeaseRow>();
  if (!lease) return null;

  // Tenants on this lease (primary first), for addressing + renewal sibling set.
  const { results: tenantRows } = await env.DB.prepare(
    `SELECT t.id, t.user_id, t.first_name, t.email
       FROM lease_tenants lt JOIN tenants t ON t.id = lt.tenant_id
      WHERE lt.lease_id = ? ORDER BY t.first_name`
  ).bind(leaseId).all<{ id: string; user_id: string | null; first_name: string | null; email: string | null }>();
  const tenants: StatementTenant[] = (tenantRows || []).map(t => ({
    id: t.id, userId: t.user_id, firstName: t.first_name, email: t.email,
  }));

  // Sibling leases = every lease any tenant on this lease holds. The owed math
  // uses these only for renewal overlap de-duplication (same as the Tenant
  // Profile, which passes the tenant's leases).
  const tenantIds = tenants.map(t => t.id);
  let siblingRows: SiblingRow[] = [];
  if (tenantIds.length > 0) {
    const ph = tenantIds.map(() => '?').join(',');
    const res = await env.DB.prepare(
      `SELECT DISTINCT l.id, l.monthly_rent, l.start_date, l.end_date, l.status,
              l.needs_review, l.renewal_status, l.renewed_from_lease_id, l.rent_due_day
         FROM leases l JOIN lease_tenants lt ON lt.lease_id = l.id
        WHERE lt.tenant_id IN (${ph})`
    ).bind(...tenantIds).all<SiblingRow>();
    siblingRows = res.results || [];
  }
  if (!siblingRows.some(r => r.id === lease.id)) {
    siblingRows.push(lease as unknown as SiblingRow);
  }

  // Pause intervals for every sibling lease.
  const leaseIds = siblingRows.map(r => r.id);
  const pausesByLease = new Map<string, OwedLease['pauses']>();
  if (leaseIds.length > 0) {
    const ph = leaseIds.map(() => '?').join(',');
    const { results: pauseRows } = await env.DB.prepare(
      `SELECT lease_id, paused_at, resumed_at FROM lease_pauses WHERE lease_id IN (${ph})`
    ).bind(...leaseIds).all<{ lease_id: string; paused_at: string; resumed_at: string | null }>();
    for (const p of pauseRows || []) {
      if (!pausesByLease.has(p.lease_id)) pausesByLease.set(p.lease_id, []);
      pausesByLease.get(p.lease_id)!.push({ pausedAt: p.paused_at, resumedAt: p.resumed_at });
    }
  }

  const siblingLeases = siblingRows.map(r => mapLease(r, pausesByLease.get(r.id) || []));
  const thisLease = siblingLeases.find(l => l.id === lease.id)
    ?? mapLease(lease, pausesByLease.get(lease.id) || []);

  // Payments and allocations for THIS lease (the owed math filters by lease id).
  const { results: payRows } = await env.DB.prepare(
    `SELECT id, lease_id, month, year, amount, status, type FROM rent_payments WHERE lease_id = ?`
  ).bind(leaseId).all<{ id: string; lease_id: string; month: number; year: number; amount: number; status: string; type: string | null }>();
  const payments: OwedPayment[] = (payRows || []).map(p => ({
    id: p.id, leaseId: p.lease_id, month: p.month, year: p.year, amount: p.amount, status: p.status, type: p.type,
  }));

  const { results: allocRows } = await env.DB.prepare(
    `SELECT payment_id, lease_id, month, year, amount, type FROM payment_allocations WHERE lease_id = ?`
  ).bind(leaseId).all<{ payment_id: string; lease_id: string; month: number; year: number; amount: number; type: string | null }>();
  const allocations: OwedAllocation[] = (allocRows || []).map(a => ({
    paymentId: a.payment_id, leaseId: a.lease_id, month: a.month, year: a.year, amount: a.amount, type: a.type,
  }));

  // Through-month: current month, stepped back one if today is before the due
  // day (the current month is not yet due). Exactly the Tenant Profile rule.
  const dueDay = lease.rent_due_day ?? 1;
  let throughMonth = now.monthNum;
  let throughYear = now.yearNum;
  if (now.day < dueDay) {
    throughMonth -= 1;
    if (throughMonth <= 0) { throughMonth = 12; throughYear -= 1; }
  }

  const owedMonths = unsettledMonths(thisLease, payments, throughMonth, throughYear, siblingLeases, allocations);

  const { results: feeRows } = await env.DB.prepare(
    `SELECT month, year, amount FROM late_fees
      WHERE lease_id = ? AND status = 'outstanding' ORDER BY year, month`
  ).bind(leaseId).all<{ month: number; year: number; amount: number }>();

  const lineItems: { label: string; amount: number }[] = [];
  for (const m of owedMonths) lineItems.push({ label: `Rent for ${MONTHS[m.month - 1]} ${m.year}`, amount: money2(m.amount) });
  for (const f of feeRows || []) lineItems.push({ label: `Late fee for ${MONTHS[f.month - 1]} ${f.year}`, amount: money2(f.amount) });

  const total = money2(lineItems.reduce((s, li) => s + li.amount, 0));

  // Due date = the due day of the billing month (clamped to the month length).
  const daysInMonth = new Date(Date.UTC(throughYear, throughMonth, 0)).getUTCDate();
  const dueDateLabel = new Date(throughYear, throughMonth - 1, Math.min(dueDay, daysInMonth))
    .toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  const propertyLabel = [lease.prop_addr || lease.prop_name, lease.unit_number ? `Unit ${lease.unit_number}` : null]
    .filter(Boolean).join(', ') || 'your unit';

  return {
    leaseId,
    propertyLabel,
    monthLabel: `${MONTHS[throughMonth - 1]} ${throughYear}`,
    dueDateLabel,
    lineItems,
    total,
    tenants,
  };
}
