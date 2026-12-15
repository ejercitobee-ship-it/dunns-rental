import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requireUser, jsonOk, jsonError, serverError } from '../../lib/session';
import { tenantIdForUser } from '../../lib/portal';
import {
  statementYears,
  buildAnnualStatementData,
  buildAnnualStatementPdf,
  statementFileName,
} from '../../lib/annual-statement';

/**
 * GET /api/portal/tax-statement
 *   (no query)      -> { years: number[] } the tenant can request a statement for
 *   ?year=2026      -> the year-end rent-paid statement PDF for this tenant
 *
 * Tenant-only, scoped to the caller's own tenant record. Built fresh each time
 * from the ledger, streamed straight back (never filed in Drive), so it always
 * matches what the tenant sees on the Payments screen.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requireUser(env, request);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'tenant') return jsonError('Not a tenant account', 403);

  try {
    const tenantId = await tenantIdForUser(env, auth.id);
    if (!tenantId) return jsonError('No tenant record is linked to this login', 404);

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
    if (!data) return jsonError('No tenant record found', 404);

    const pdfBytes = await buildAnnualStatementPdf(data);
    return new Response(pdfBytes, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${statementFileName(data)}"`,
      },
    });
  } catch (err) {
    console.error('[portal/tax-statement]', err instanceof Error ? err.stack || err.message : err);
    return serverError();
  }
};
