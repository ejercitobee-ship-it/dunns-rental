import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { serializeVendor } from '../../../lib/serializers';
import { logActivityStmt } from '../../../lib/activity';

/**
 * GET /api/vendors/roster — the managed vendor list that backs the expense
 * "Vendor" dropdown. Active vendors only, alphabetical.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'finances_view');
  if (auth instanceof Response) return auth;

  try {
    const { results } = await env.DB.prepare(
      `SELECT * FROM vendors WHERE is_active = 1 ORDER BY name COLLATE NOCASE`
    ).all();
    return jsonOk({ success: true, data: (results || []).map(serializeVendor) });
  } catch {
    return serverError();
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
  } catch {
    return serverError();
  }
};
