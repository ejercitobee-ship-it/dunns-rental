import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { logActivityStmt } from '../../../lib/activity';

/**
 * DELETE /api/vendors/roster/:id — remove a vendor from the roster (e.g. a name
 * added by mistake via "Other"). This only takes the name out of the dropdown;
 * expenses already recorded against that name keep it, since expenses store the
 * vendor as a string, not a reference.
 *
 * Held behind the vendors_manage permission: it deletes data, so it is granted
 * deliberately, separate from being able to manage expenses.
 */
export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'vendors_manage');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const row = await env.DB.prepare('SELECT name FROM vendors WHERE id = ?')
      .bind(id).first<{ name: string }>();
    if (!row) return jsonError('Vendor not found', 404);

    await env.DB.batch([
      env.DB.prepare('DELETE FROM vendors WHERE id = ?').bind(id),
      logActivityStmt(env.DB, auth, {
        module: 'finances',
        action: 'Removed a vendor',
        targetType: 'vendors',
        targetId: id,
        targetName: row.name,
      }),
    ]);
    return jsonOk({ success: true });
  } catch (err) {
    return serverError(err);
  }
};
