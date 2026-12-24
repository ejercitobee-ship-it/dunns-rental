import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requireUser, jsonOk, jsonError, serverError } from '../../../lib/session';
import { handymanForUser } from '../../../lib/portal';
import { loadVendorStatement, resolveStatementRange } from '../../../lib/vendor-statement';

/**
 * GET /api/portal/handyman/statement?from=YYYY-MM-DD&to=YYYY-MM-DD
 * The signed-in handyman's own payment statement. The vendor is resolved from
 * the session, never from the request, so nobody can read another vendor's.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requireUser(env, request);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'handyman') return jsonError('Not a handyman account', 403);

  try {
    const handyman = await handymanForUser(env, auth.id);
    if (!handyman) return jsonError('No active handyman record is linked to this login', 404);

    const url = new URL(request.url);
    const { from, to } = resolveStatementRange(
      url.searchParams.get('from'),
      url.searchParams.get('to'),
      new Date().toISOString().slice(0, 10),
    );
    const statement = await loadVendorStatement(env, handyman.id, from, to);
    if (!statement) return jsonError('Profile not found', 404);
    return jsonOk({ success: true, data: statement });
  } catch (err) {
    return serverError(err);
  }
};
