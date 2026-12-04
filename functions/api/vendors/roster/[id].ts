import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requireSuperAdmin, jsonOk, jsonError, serverError } from '../../../lib/session';
import { logActivityStmt } from '../../../lib/activity';

/**
 * DELETE /api/vendors/roster/:id — remove a vendor from the roster (e.g. a name
 * added by mistake via "Other"). This only takes the name out of the dropdown;
 * expenses already recorded against that name keep it, since expenses store the
 * vendor as a string, not a reference.
 *
 * Reserved to the workspace owner (super admin): it deletes data, so it is not
 * delegated to other roles even when they can otherwise manage expenses.
 */
export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requireSuperAdmin(env, request);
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
  } catch {
    return serverError();
  }
};
