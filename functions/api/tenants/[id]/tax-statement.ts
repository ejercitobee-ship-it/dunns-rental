import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import {
  statementYears,
  buildAnnualStatementData,
  buildAnnualStatementPdf,
  statementFileName,
} from '../../../lib/annual-statement';

/**
 * GET /api/tenants/:id/tax-statement — the office side of the tenant's
 * year-end rent statement, so a manager can produce one when a tenant asks.
 *   (no query)   -> { years: number[] } the tenant has paid rent in
 *   ?year=2026   -> the statement PDF for that tenant and year
 *
 * Requires rents_view. Same builder as the portal, so the office copy and the
 * tenant's self-serve copy are byte-for-byte the same document.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'rents_view');
  if (auth instanceof Response) return auth;

  try {
    const tenantId = params.id as string;
    const yearParam = new URL(request.url).searchParams.get('year');

    if (!yearParam) {
      const years = await statementYears(env, tenantId);
      return jsonOk({ success: true, data: { years } });
    }

    const year = Number(yearParam);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      return jsonError('Invalid year', 400);
    }

    const data = await buildAnnualStatementData(env, tenantId, year);
    if (!data) return jsonError('Tenant not found', 404);

    const pdfBytes = await buildAnnualStatementPdf(data);
    return new Response(pdfBytes, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${statementFileName(data)}"`,
      },
    });
  } catch (err) {
    console.error('[tenants/tax-statement]', err instanceof Error ? err.stack || err.message : err);
    return serverError();
  }
};
