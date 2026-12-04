import type { Tenant } from '../types';

/**
 * How a tenant should be addressed in the UI: their preferred name when they've
 * set one, otherwise their legal first + last name. The legal name still shows
 * on leases, receipts, and official documents, which read firstName/lastName
 * directly rather than through this helper.
 */
export function tenantDisplayName(
  t: Pick<Tenant, 'firstName' | 'lastName' | 'preferredName'>
): string {
  return t.preferredName?.trim() || `${t.firstName} ${t.lastName}`.trim();
}
