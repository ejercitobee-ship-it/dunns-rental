import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { serializeMaintenance } from '../../../lib/serializers';
import { logStatusChange, maintenanceExpenseId } from '../../../lib/maintenance';
import { logActivityStmt, ACTIVITY_LOGGED_HEADER } from '../../../lib/activity';
import { JOB_COLUMNS, JOB_JOINS, tenantEmail, type JobRow } from '../../../lib/handyman-jobs';
import { notifyTenant } from '../../../lib/maintenance-notify';
import { sendPushToTenant } from '../../../lib/push';

/**
 * POST /api/maintenance/:id/resolve-no-cost — close a request as "Resolved (no
 * cost)" when the office reviews it and nothing needs fixing (duplicate, tenant
 * sorted it themselves, no real issue). It keeps the full record, writes NOTHING
 * to Finances, and tells the tenant their request was reviewed. This is the
 * clean alternative to deleting the request or routing it through the pay flow.
 *
 * Body: { reason?: string }  — an optional short note shown in the history and
 *   passed on to the tenant.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'properties_edit');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const body = (await request.json().catch(() => ({}))) as { reason?: unknown };
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

    const existing = await env.DB.prepare(
      'SELECT status, tenant_id, unit_id, property_id, title FROM maintenance_requests WHERE id = ?'
    ).bind(id).first<{
      status: string; tenant_id: string | null; unit_id: string | null; property_id: string | null; title: string;
    }>();
    if (!existing) return jsonError('Request not found', 404);

    const today = new Date().toISOString().slice(0, 10);
    const note = reason || 'Closed with no action needed';

    const stmts = [
      // Clear needs_approval too, so a request that was awaiting approval leaves
      // the pending-approval count when the office decides no work is needed.
      env.DB.prepare(
        `UPDATE maintenance_requests
            SET status = 'resolved_no_cost', needs_approval = 0, resolved_date = ?, updated_at = unixepoch()
          WHERE id = ?`
      ).bind(today, id),
    ];
    // Defensive: if it had somehow been marked paid, remove the maintenance
    // expense so no cost lingers in Finances for a job we are closing as no-cost.
    if (existing.status === 'paid') {
      stmts.push(env.DB.prepare('DELETE FROM expenses WHERE id = ?').bind(maintenanceExpenseId(id)));
    }
    if (existing.status !== 'resolved_no_cost') {
      stmts.push(logStatusChange(env.DB, id, existing.status, 'resolved_no_cost', auth.id, auth.name, note));
    }
    stmts.push(logActivityStmt(env.DB, auth, {
      module: 'maintenance',
      action: 'Resolved a maintenance request (no cost)',
      targetType: 'maintenance',
      targetId: id,
      targetName: existing.title,
      propertyId: existing.property_id,
      unitId: existing.unit_id,
      tenantId: existing.tenant_id,
      description: note,
      previousValues: { status: existing.status },
      newValues: { status: 'resolved_no_cost' },
    }));
    await env.DB.batch(stmts);

    const row = await env.DB.prepare(`SELECT ${JOB_COLUMNS} ${JOB_JOINS} WHERE m.id = ?`).bind(id).first<JobRow>();
    if (!row) return serverError();

    // Let the tenant know their request was looked at and needs no work, so they
    // are not left wondering. Best-effort: never blocks the response.
    if (existing.tenant_id) {
      const rows: [string, string][] = [['Request', existing.title]];
      if (reason) rows.push(['Note', reason]);
      rows.push(['Status', 'Reviewed. No action needed.']);
      const tenantId = existing.tenant_id;
      const title = existing.title;
      context.waitUntil(
        Promise.all([
          notifyTenant(env, tenantEmail(row), 'Your maintenance request has been reviewed', rows).catch(() => {}),
          sendPushToTenant(env, tenantId, {
            title: 'Maintenance request reviewed',
            body: reason ? `${title}: ${reason}` : `${title}: no action needed.`,
            url: '/portal/maintenance',
          }).catch(() => {}),
        ])
      );
    }

    return jsonOk({ success: true, data: serializeMaintenance(row) }, 200, { [ACTIVITY_LOGGED_HEADER]: '1' });
  } catch (err) {
    return serverError(err);
  }
};
