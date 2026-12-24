import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../lib/session';
import { serializeMessage, notifyTenantOfReply, tenantContact, readMessageInput, MAX_ATTACHMENT_BYTES } from '../../lib/messages';
import { ensureTenantFolder, uploadToDrive, DriveNotConnected } from '../../lib/google';

const MAX_BODY = 4000;

/**
 * GET /api/messages/:tenantId — the full thread with one tenant. Opening it
 * marks that tenant's messages as read by the office.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tenants_view');
  if (auth instanceof Response) return auth;

  try {
    const tenantId = params.tenantId as string;
    const who = await tenantContact(env, tenantId);
    if (!who) return jsonError('Tenant not found', 404);

    // Where the tenant lives, for the conversation header.
    const place = await env.DB.prepare(
      `SELECT p.name AS propertyName, p.address AS propertyAddress, u.unit_number AS unitNumber
         FROM leases l
         JOIN lease_tenants lt ON lt.lease_id = l.id
         LEFT JOIN units u ON u.id = l.unit_id
         LEFT JOIN properties p ON p.id = l.property_id
        WHERE lt.tenant_id = ? AND l.status != 'ended'
        ORDER BY l.start_date DESC LIMIT 1`
    ).bind(tenantId).first<{ propertyName: string | null; propertyAddress: string | null; unitNumber: string | null }>();

    const { results } = await env.DB.prepare(
      `SELECT m.*, u.name AS sender_name
         FROM messages m
         LEFT JOIN user u ON u.id = m.sender_user_id
        WHERE m.tenant_id = ?
        ORDER BY m.created_at ASC`
    ).bind(tenantId).all();

    await env.DB.prepare(
      `UPDATE messages SET read_by_office = 1
        WHERE tenant_id = ? AND sender_role = 'tenant' AND read_by_office = 0`
    ).bind(tenantId).run();

    return jsonOk({
      success: true,
      data: {
        tenantId,
        tenantName: who.name,
        propertyName: place?.propertyName ?? null,
        propertyAddress: place?.propertyAddress ?? null,
        unitNumber: place?.unitNumber ?? null,
        messages: (results || []).map(serializeMessage),
      },
    });
  } catch (err) {
    return serverError(err);
  }
};

/** POST /api/messages/:tenantId — the office replies to a tenant. */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tenants_edit');
  if (auth instanceof Response) return auth;

  try {
    const tenantId = params.tenantId as string;
    const who = await tenantContact(env, tenantId);
    if (!who) return jsonError('Tenant not found', 404);

    const { body, file } = await readMessageInput(request);
    if (!body && !file) return jsonError('Please type a message or attach a file.', 400);
    if (body.length > MAX_BODY) return jsonError('That message is too long.', 400);
    if (file && file.size > MAX_ATTACHMENT_BYTES) return jsonError('That file is too large (max 15 MB).', 413);

    // Office attachments to a tenant go into that tenant's Drive folder too.
    let driveId: string | null = null;
    if (file) {
      const folderId = await ensureTenantFolder(env, tenantId);
      const uploaded = await uploadToDrive(env, folderId, file.name, file.type || 'application/octet-stream', file);
      driveId = uploaded.id;
    }

    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO messages (id, tenant_id, sender_role, sender_user_id, body, attachment_drive_id, attachment_name, attachment_type, read_by_office, read_by_tenant)
       VALUES (?, ?, 'office', ?, ?, ?, ?, ?, 1, 0)`
    ).bind(id, tenantId, auth.id, body, driveId, file?.name ?? null, file?.type ?? null).run();

    context.waitUntil(
      notifyTenantOfReply(env, tenantId, body || '(sent an attachment)').catch((e) => console.error('notifyTenantOfReply failed', e))
    );

    const row = await env.DB.prepare(
      `SELECT m.*, u.name AS sender_name FROM messages m LEFT JOIN user u ON u.id = m.sender_user_id WHERE m.id = ?`
    ).bind(id).first();
    return jsonOk({ success: true, data: serializeMessage(row as Record<string, unknown>) }, 201);
  } catch (err) {
    if (err instanceof DriveNotConnected) return jsonError('Attachments are unavailable right now. Please try again without the file.', 503);
    return serverError();
  }
};
