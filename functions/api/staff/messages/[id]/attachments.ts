import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, forbidden, serverError } from '../../../../lib/session';
import { validateAttachment, loadStaffMessageById } from '../../../../lib/staff-messages';
import { ensureRootFolder, findFolder, createFolder, uploadToDrive, DriveNotConnected } from '../../../../lib/google';

/** A moderator (super admin, or anyone granted staff_messaging_moderate) can
 * manage attachments on any announcement, matching the message delete rule. */
function canModerate(auth: { role: string; permissions?: string[] | null }): boolean {
  return auth.role === 'super_admin' || (auth.permissions?.includes('staff_messaging_moderate') ?? false);
}

/**
 * POST /api/staff/messages/:id/attachments — attach a file to an announcement.
 * Multipart form with a single `file`. Stored in Google Drive under a "Team
 * Announcements" folder, the same plumbing receipts and note attachments use.
 * Only the announcement's author or a moderator may attach. Returns the
 * refreshed message so the card shows the new attachment.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const msg = await env.DB.prepare(
      'SELECT id, author_id, is_announcement FROM staff_messages WHERE id = ?'
    ).bind(id).first<{ id: string; author_id: string; is_announcement: number }>();
    if (!msg) return jsonError('Message not found.', 404);
    if (!msg.is_announcement) return jsonError('Only announcements can carry attachments.', 400);
    if (msg.author_id !== auth.id && !canModerate(auth)) return forbidden();

    const form = await request.formData();
    const file = form.get('file') as unknown as File | null;
    if (!file || typeof file.arrayBuffer !== 'function') return jsonError('No file provided.', 400);

    const contentType = file.type || '';
    const check = validateAttachment(contentType, file.size);
    if (!check.ok) return jsonError(check.error || 'That file cannot be attached.', 400);

    // Drive: root > Team Announcements subfolder.
    const root = await ensureRootFolder(env);
    const folder = (await findFolder(env, 'Team Announcements', root)) ?? (await createFolder(env, 'Team Announcements', root));
    const uploaded = await uploadToDrive(env, folder, file.name, contentType || 'application/octet-stream', file);

    await env.DB.prepare(
      `INSERT INTO staff_message_attachments
         (id, message_id, name, drive_file_id, content_type, size, uploaded_by, uploaded_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(crypto.randomUUID(), id, file.name, uploaded.id, contentType || null, file.size, auth.id, auth.name).run();

    return jsonOk({ success: true, data: await loadStaffMessageById(env, id, auth.id) }, 201);
  } catch (err) {
    if (err instanceof DriveNotConnected) {
      return jsonError('Google Drive is not connected. Connect it in Settings.', 503);
    }
    console.error('staff attachment upload failed', err);
    return serverError();
  }
};

/**
 * DELETE /api/staff/messages/:id/attachments?attachmentId=xxx — remove one
 * attachment. The uploader or a moderator may remove it. The Drive file is left
 * in place, matching note attachments. Returns the refreshed message.
 */
export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const url = new URL(request.url);
    const attachmentId = url.searchParams.get('attachmentId');
    if (!attachmentId) return jsonError('attachmentId query parameter required.', 400);

    const att = await env.DB.prepare(
      'SELECT uploaded_by FROM staff_message_attachments WHERE id = ? AND message_id = ?'
    ).bind(attachmentId, id).first<{ uploaded_by: string | null }>();
    if (!att) return jsonError('Attachment not found.', 404);
    if (att.uploaded_by !== auth.id && !canModerate(auth)) return forbidden();

    await env.DB.prepare('DELETE FROM staff_message_attachments WHERE id = ?').bind(attachmentId).run();
    return jsonOk({ success: true, data: await loadStaffMessageById(env, id, auth.id) });
  } catch (err) {
    return serverError(err);
  }
};
