import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, serverError } from '../../lib/session';

/**
 * GET /api/vendors — distinct vendor names on expense records, with how many
 * expenses use each and the total spend. Feeds the vendor cleanup tool, which
 * groups look-alike names in the UI (see src/lib/vendors.ts). Names are grouped
 * exactly as stored (case- and whitespace-sensitive) so near-duplicates surface
 * as separate rows to be merged.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'finances_view');
  if (auth instanceof Response) return auth;

  try {
    const { results } = await env.DB.prepare(
      `SELECT vendor AS name, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
         FROM expenses
        WHERE vendor IS NOT NULL AND TRIM(vendor) != ''
        GROUP BY vendor
        ORDER BY total DESC`
    ).all<{ name: string; count: number; total: number }>();
    return jsonOk({ success: true, data: results || [] });
  } catch (err) {
    return serverError(err);
  }
};
