import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../lib/session';
import { logActivityStmt } from '../../lib/activity';

/**
 * POST /api/vendors/merge — consolidate several spellings of one vendor into a
 * single canonical name. Rewrites the vendor name on every matching expense
 * (the 1099 tracker's source), and on matching maintenance requests too so the
 * old spelling doesn't reappear the next time one is paid out.
 *
 * Body: { from: string[], to: string }
 *   from — the vendor names to replace (exact, as stored)
 *   to   — the canonical name to keep
 *
 * The caller confirms the group first, so this just applies an explicit rename.
 *
 * Held behind the vendors_manage permission: it rewrites vendor names across
 * expenses and maintenance in bulk, so it is granted deliberately, not by role.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'vendors_manage');
  if (auth instanceof Response) return auth;

  try {
    const body = (await request.json()) as { from?: unknown; to?: unknown };
    const to = typeof body.to === 'string' ? body.to.trim() : '';
    const from = Array.isArray(body.from)
      ? [...new Set(body.from.filter((x): x is string => typeof x === 'string' && x.trim() !== ''))]
      : [];

    if (!to) return jsonError('A canonical vendor name is required', 400);
    if (from.length === 0) return jsonError('Select at least one vendor name to merge', 400);

    // The names that actually change: anything already equal to the canonical
    // name is a no-op, so drop it.
    const sources = from.filter(n => n !== to);
    if (sources.length === 0) {
      return jsonError('Nothing to merge: the selected names already match the canonical name', 400);
    }

    const placeholders = sources.map(() => '?').join(', ');
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE expenses SET vendor = ?, updated_at = unixepoch() WHERE vendor IN (${placeholders})`
      ).bind(to, ...sources),
      env.DB.prepare(
        `UPDATE maintenance_requests SET vendor = ?, updated_at = unixepoch() WHERE vendor IN (${placeholders})`
      ).bind(to, ...sources),
      logActivityStmt(env.DB, auth, {
        module: 'finances',
        action: 'Merged vendor names',
        targetType: 'expenses',
        targetName: to,
        description: `Merged ${sources.length} name${sources.length === 1 ? '' : 's'} into "${to}": ${sources.join(', ')}`,
        newValues: { to, from: sources },
      }),
    ]);

    const expensesUpdated = Number(results[0]?.meta?.changes ?? 0);
    const maintenanceUpdated = Number(results[1]?.meta?.changes ?? 0);
    return jsonOk({ success: true, data: { canonical: to, expensesUpdated, maintenanceUpdated } });
  } catch (err) {
    return serverError(err);
  }
};
