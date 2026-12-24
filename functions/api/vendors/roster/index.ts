import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { serializeVendor } from '../../../lib/serializers';
import { logActivityStmt } from '../../../lib/activity';

/**
 * GET /api/vendors/roster — the managed vendor list that backs the expense
 * "Vendor" field. Active vendors only. For a vendor linked to a handyman, the
 * handyman is the source of truth for name + company, so edits made on the
 * Maintenance page show up here immediately (the vendor row's own copies are
 * only a fallback for unlinked vendors).
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'finances_view');
  if (auth instanceof Response) return auth;

  try {
    const { results } = await env.DB.prepare(
      `SELECT v.id,
              CASE WHEN v.handyman_id IS NOT NULL THEN h.name ELSE v.name END AS name,
              CASE WHEN v.handyman_id IS NOT NULL THEN h.company_name ELSE v.company_name END AS company_name,
              v.handyman_id,
              v.is_active
         FROM vendors v
         LEFT JOIN handymen h ON h.id = v.handyman_id
        WHERE v.is_active = 1
        ORDER BY COALESCE(
          CASE WHEN v.handyman_id IS NOT NULL THEN h.company_name ELSE v.company_name END,
          CASE WHEN v.handyman_id IS NOT NULL THEN h.name ELSE v.name END
        ) COLLATE NOCASE`
    ).all();
    return jsonOk({ success: true, data: (results || []).map(serializeVendor) });
  } catch (err) {
    return serverError(err);
  }
};

/**
 * POST /api/vendors/roster — add a vendor to the roster (the "Other" path in
 * the expense form). Idempotent: if a vendor by that name already exists
 * (case-insensitively), the existing one is returned rather than erroring, so
 * two people adding the same vendor at once never creates a duplicate. When the
 * name matches a handyman on the maintenance roster, the two are linked.
 *
 * Body: { name: string, companyName?: string }
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'finances_expenses');
  if (auth instanceof Response) return auth;

  try {
    const body = (await request.json()) as { name?: unknown; companyName?: unknown };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const companyName = typeof body.companyName === 'string' ? body.companyName.trim() : '';
    if (!name) return jsonError('A vendor name is required', 400);
    // A vendor name must contain letters. Numbers-only values are account
    // numbers (which belong on the property's utility accounts, not here), so
    // they never join the roster.
    if (!/[A-Za-z]/.test(name)) {
      return jsonError('A vendor name must include letters, not just an account number', 400);
    }

    // Already on the roster? Return it (case-insensitive match).
    const existing = await env.DB.prepare(
      `SELECT * FROM vendors WHERE name = ? COLLATE NOCASE`
    ).bind(name).first<Record<string, unknown>>();
    if (existing) {
      return jsonOk({ success: true, data: serializeVendor(existing) });
    }

    // Link to a handyman of the same name, if there is one.
    const handyman = await env.DB.prepare(
      `SELECT id FROM handymen WHERE name = ? COLLATE NOCASE LIMIT 1`
    ).bind(name).first<{ id: string }>();

    const id = crypto.randomUUID();
    try {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO vendors (id, name, company_name, handyman_id) VALUES (?, ?, ?, ?)`
        ).bind(id, name, companyName || null, handyman?.id ?? null),
        logActivityStmt(env.DB, auth, {
          module: 'finances',
          action: 'Added a vendor',
          targetType: 'vendors',
          targetId: id,
          targetName: name,
          newValues: { name, companyName: companyName || undefined },
        }),
      ]);
    } catch {
      // Lost a race on the unique index: return whoever won.
      const row = await env.DB.prepare(
        `SELECT * FROM vendors WHERE name = ? COLLATE NOCASE`
      ).bind(name).first<Record<string, unknown>>();
      if (row) return jsonOk({ success: true, data: serializeVendor(row) });
      throw new Error('vendor-insert-failed');
    }

    const created = await env.DB.prepare('SELECT * FROM vendors WHERE id = ?').bind(id).first();
    return jsonOk({ success: true, data: serializeVendor(created as Record<string, unknown>) }, 201);
  } catch (err) {
    return serverError(err);
  }
};
