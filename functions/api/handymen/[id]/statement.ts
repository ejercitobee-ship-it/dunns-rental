import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { loadVendorStatement, resolveStatementRange } from '../../../lib/vendor-statement';

/**
 * GET /api/handymen/:id/statement?from=&to=
 * Staff view of one vendor's payment statement, for when a vendor asks for a
 * copy or for year-end paperwork. Same data the vendor sees in their portal.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'properties_view');
  if (auth instanceof Response) return auth;

  try {
    const url = new URL(request.url);
    const { from, to } = resolveStatementRange(
      url.searchParams.get('from'),
      url.searchParams.get('to'),
      new Date().toISOString().slice(0, 10),
    );
    const statement = await loadVendorStatement(env, params.id as string, from, to);
    if (!statement) return jsonError('Vendor not found', 404);
    return jsonOk({ success: true, data: statement });
  } catch (err) {
    return serverError(err);
  }
};
