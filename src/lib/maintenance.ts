import type { MaintenanceStatus } from '../types';

/** Human labels for the job lifecycle, shared by the admin page and portals. */
export const STATUS_LABEL: Record<MaintenanceStatus, string> = {
  submitted: 'Submitted',
  available: 'Available',
  assigned: 'Assigned',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  completed: 'Completed',
  approved_for_invoicing: 'Awaiting invoice',
  invoice_submitted: 'Invoice submitted',
  invoice_approved: 'Invoice approved',
  paid: 'Paid',
  cancelled: 'Cancelled',
  resolved_no_cost: 'Resolved (no cost)',
};

type BadgeVariant = 'warning' | 'default' | 'success' | 'secondary' | 'destructive';

export const STATUS_BADGE: Record<MaintenanceStatus, BadgeVariant> = {
  submitted: 'warning',
  available: 'default',
  assigned: 'default',
  scheduled: 'default',
  in_progress: 'default',
  completed: 'success',
  approved_for_invoicing: 'warning',
  invoice_submitted: 'default',
  invoice_approved: 'success',
  paid: 'success',
  cancelled: 'secondary',
  resolved_no_cost: 'success',
};

/** Trade slug to label. HVAC stays upper; the rest are simple title case. */
export const TRADE_LABEL: Record<string, string> = {
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  hvac: 'HVAC',
  appliance: 'Appliance',
  carpentry: 'Carpentry',
  pest_control: 'Pest Control',
  painting: 'Painting',
  landscaping: 'Landscaping',
  roofing: 'Roofing',
  flooring: 'Flooring',
  cleaning: 'Cleaning',
  locksmith: 'Locksmith',
  general: 'General',
  other: 'Other',
};

export function tradeLabel(slug?: string): string {
  if (!slug) return 'General';
  return TRADE_LABEL[slug] ?? slug.charAt(0).toUpperCase() + slug.slice(1);
}

/** Statuses that are still open work (not paid, invoice_approved, or cancelled). */
export function isActiveStatus(status: MaintenanceStatus): boolean {
  return status !== 'paid' && status !== 'invoice_approved' && status !== 'cancelled' && status !== 'resolved_no_cost';
}

/**
 * True when the physical work on a request is finished, regardless of where it
 * sits in the billing/payment flow. 'Paid' means the handyman was paid, but the
 * job behind it was completed first; the invoice stages likewise sit after the
 * work is done.
 */
export function isWorkComplete(status: MaintenanceStatus): boolean {
  return status === 'completed'
    || status === 'approved_for_invoicing'
    || status === 'invoice_submitted'
    || status === 'invoice_approved'
    || status === 'paid';
}

/**
 * Status label for summary views (the tenant profile list, reports): a job whose
 * work is finished reads as "Completed" rather than its payment stage, so the
 * office can see at a glance what is actually done. The full operational status
 * (Paid, Awaiting invoice, etc.) still shows on the Maintenance page.
 */
export function summaryStatusLabel(status: MaintenanceStatus): string {
  return isWorkComplete(status) ? 'Completed' : STATUS_LABEL[status];
}

/**
 * The approval-oriented badge for a job that is in the report → approve → pay
 * flow: Pending approval, Approved, or Paid. Returns null for jobs outside that
 * flow, where the normal STATUS badge should be shown instead.
 */
export function approvalBadge(
  m: { needsApproval?: boolean; approvedAt?: string; status: MaintenanceStatus }
): { label: string; variant: BadgeVariant } | null {
  if (m.status === 'paid') return { label: 'Paid', variant: 'success' };
  if (m.status === 'invoice_approved') return { label: 'Invoice approved', variant: 'success' };
  if (m.status === 'invoice_submitted') return { label: 'Invoice submitted', variant: 'default' };
  if (m.status === 'approved_for_invoicing') return { label: 'Awaiting invoice', variant: 'warning' };
  if (m.needsApproval) return { label: 'Pending approval', variant: 'warning' };
  if (m.approvedAt) return { label: 'Approved', variant: 'default' };
  return null;
}
