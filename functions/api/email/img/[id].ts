import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../lib/session';
import { getDriveFileStream } from '../../../lib/google';

const SERVABLE = ['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'];

/**
 * GET /api/email/img/:id — PUBLIC (no login) serve of a campaign image, so it
 * renders in tenants' inboxes. It only streams Drive files registered in
 * campaign_images (never arbitrary Drive files), only image content types, and
 * ids are unguessable UUIDs. Cached publicly so email-client image proxies can
 * fetch it once.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, params } = context;
  try {
    const id = params.id as string;
    const row = await env.DB.prepare(
      'SELECT drive_file_id, content_type FROM campaign_images WHERE id = ?'
    ).bind(id).first<{ drive_file_id: string; content_type: string }>();
    if (!row) return new Response('Not found', { status: 404 });

    const ct = (row.content_type || '').toLowerCase().split(';')[0].trim();
    if (!SERVABLE.includes(ct)) return new Response('Not found', { status: 404 });

    const driveRes = await getDriveFileStream(env, row.drive_file_id);
    if (!driveRes.ok) return new Response('Not found', { status: 404 });

    return new Response(driveRes.body, {
      status: 200,
      headers: {
        'Content-Type': row.content_type,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
};
