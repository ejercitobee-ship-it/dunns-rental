import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { ensureRootFolder, uploadToDrive } from '../../../lib/google';
import { SITE_URL } from '../../../lib/site';

const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'];
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * POST /api/email/images — upload an image for use in an email campaign.
 * Gated by announcements_send. Stores the file in Google Drive and registers it
 * in campaign_images so the public serve endpoint can stream it. Returns the
 * public URL to embed in the campaign HTML.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'announcements_send');
  if (auth instanceof Response) return auth;

  try {
    const form = await request.formData();
    const entry = form.get('file') as unknown;
    // The Workers types model FormData values as strings; at runtime an uploaded
    // file is a File. Treat it structurally (duck-typed) so it type-checks.
    const file =
      entry && typeof entry === 'object' && 'arrayBuffer' in entry
        ? (entry as { type?: string; size?: number; name?: string; arrayBuffer: () => Promise<ArrayBuffer> })
        : null;
    if (!file || typeof file.arrayBuffer !== 'function') {
      return jsonError('No image file was provided.', 400);
    }

    const contentType = (file.type || '').toLowerCase();
    if (!ALLOWED_TYPES.includes(contentType)) {
      return jsonError('Only PNG, JPEG, GIF, or WebP images are allowed.', 400);
    }
    if ((file.size ?? 0) > MAX_BYTES) {
      return jsonError('Image must be under 5 MB.', 400);
    }

    const folderId = await ensureRootFolder(env);
    const safeName = `campaign-${Date.now()}-${(file.name || 'image').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const blob = new Blob([await file.arrayBuffer()], { type: contentType });
    const { id: driveFileId } = await uploadToDrive(env, folderId, safeName, contentType, blob);

    const id = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO campaign_images (id, drive_file_id, content_type, created_by) VALUES (?, ?, ?, ?)'
    ).bind(id, driveFileId, contentType, auth.id).run();

    return jsonOk({ success: true, data: { url: `${SITE_URL}/api/email/img/${id}` } });
  } catch (err) {
    console.error('campaign image upload failed:', err);
    return serverError();
  }
};
