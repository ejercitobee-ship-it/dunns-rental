import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { serializeMaintenance } from '../../../lib/serializers';
import { logStatusChange } from '../../../lib/maintenance';
import { logActivityStmt, ACTIVITY_LOGGED_HEADER } from '../../../lib/activity';
import { JOB_COLUMNS, JOB_JOINS, buildNotice, tenantEmail, type JobRow } from '../../../lib/handyman-jobs';
import { availabilityText, notifyTenant, notifyHandyman } from '../../../lib/maintenance-notify';
import { SITE_URL } from '../../../lib/site';
import { sendPushToTenant } from '../../../lib/push';
import { getManagementUserIds, notifyMultiple } from '../../../lib/notify';

/**
 * POST /api/maintenance/:id/assign — the admin assigns a job to a handyman (or
 * clears the assignment with handymanId: null). Assigning moves a submitted or
 * available job to assigned, emails the handyman, and tells the tenant who is coming.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'properties_edit');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const body = (await request.json()) as Record<string, unknown>;
    const handymanId = typeof body.handymanId === 'string' && body.handymanId ? body.handymanId : null;

    const existing = await env.DB.prepare('SELECT status, unit_id, tenant_id, property_id, title FROM maintenance_requests WHERE id = ?')
      .bind(id)
      .first<{ status: string; unit_id: string | null; tenant_id: string | null; property_id: string | null; title: string }>();
    if (!existing) return jsonError('Request not found', 404);

    let handyman: { id: string; name: string; email: string | null; is_active: number } | null = null;
    if (handymanId) {
      handyman = await env.DB.prepare('SELECT id, name, email, is_active FROM handymen WHERE id = ?')
        .bind(handymanId)
        .first();
      if (!handyman) return jsonError('Handyman not found', 404);
      if (!handyman.is_active) return jsonError('That handyman is inactive', 400);
    }

    // Clearing the assignment sends the job back to submitted (office review);
    // assigning a submitted or available job advances it to assigned. A job
    // already in progress keeps its status so a reassignment does not rewind work.
    let newStatus = existing.status;
    if (!handymanId) newStatus = 'submitted';
    else if (existing.status === 'submitted' || existing.status === 'available') newStatus = 'assigned';

    const stmts = [
      env.DB.prepare(
        `UPDATE maintenance_requests SET assigned_handyman_id = ?, status = ?, updated_at = unixepoch() WHERE id = ?`
      ).bind(handymanId, newStatus, id),
    ];
    if (newStatus !== existing.status) {
      const note = handyman ? `Assigned to ${handyman.name}` : 'Unassigned';
      stmts.push(logStatusChange(env.DB, id, existing.status, newStatus, auth.id, auth.name, note));
    }
    // Rich activity row (tagged to the unit/tenant) so the assignment shows with
    // detail on the tenant/property timelines; replaces the generic middleware
    // row (suppressed via the ACTIVITY_LOGGED_HEADER on the response).
    stmts.push(logActivityStmt(env.DB, auth, {
      module: 'maintenance',
      action: handyman ? 'Assigned a maintenance request' : 'Unassigned a maintenance request',
      targetType: 'maintenance',
      targetId: id,
      targetName: existing.title,
      propertyId: existing.property_id,
      unitId: existing.unit_id,
      tenantId: existing.tenant_id,
      description: handyman ? `Assigned to ${handyman.name}` : 'Unassigned',
      previousValues: { status: existing.status },
      newValues: { status: newStatus, assignedTo: handyman?.name ?? null },
    }));
    await env.DB.batch(stmts);

    const row = await env.DB.prepare(`SELECT ${JOB_COLUMNS} ${JOB_JOINS} WHERE m.id = ?`).bind(id).first<JobRow>();
    if (!row) return serverError();

    if (handyman) {
      const notice = buildNotice(row);
      const hId = handyman.id;
      const hName = handyman.name;
      context.waitUntil(
        Promise.all([
          (async () => {
            // Full job detail plus a one-tap link to the portal. Uses the shared
            // branded shell so the handyman sees what the job is, where, and when
            // the tenant is available, not just "a job was assigned".
            const jobRows: [string, string][] = [
              ['Issue', notice.title],
              ['Category', notice.category || 'General'],
              ['Location', notice.locationLabel || 'Not set'],
            ];
            if (notice.tenantName) jobRows.push(['Tenant', notice.tenantName]);
            if (notice.tenantPhone) jobRows.push(['Phone', notice.tenantPhone]);
            jobRows.push(['Availability', availabilityText(notice.availability)]);
            if (notice.description) jobRows.push(['Details', notice.description]);
            await notifyHandyman(
              env,
              hId,
              `You have been assigned a job: ${notice.title}`,
              jobRows,
              { url: `${SITE_URL}/portal`, label: 'Open your portal to confirm a time' }
            );
            await notifyTenant(env, tenantEmail(row), 'Your maintenance request is being handled', [
              ['Issue', notice.title],
              ['Handyman', hName],
              ['Next', 'They will confirm a time from your availability.'],
            ]);
            await sendPushToTenant(env, (row.tenant_id as string) || null, {
              title: 'Your maintenance request is being handled',
              body: `${notice.title}: ${hName} will confirm a time.`,
              url: '/portal/maintenance',
            });
          })().catch((e) => console.error('assign notify failed', e)),
          getManagementUserIds(env, auth.id).then(userIds =>
            notifyMultiple(env, userIds.map(uid => ({
              userId: uid,
              type: 'maintenance',
              category: 'vendor_assigned',
              title: `Handyman assigned: ${hName}`,
              message: notice.title,
              entityType: 'maintenance_requests',
              entityId: id,
              route: '/maintenance',
            })))
          ).catch(() => {}),
        ])
      );
    }

    return jsonOk({ success: true, data: serializeMaintenance(row) }, 200, { [ACTIVITY_LOGGED_HEADER]: '1' });
  } catch (err) {
    return serverError(err);
  }
};
