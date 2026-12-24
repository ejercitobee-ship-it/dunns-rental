import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../../lib/session';
import { loadStaffMessageById } from '../../../../lib/staff-messages';

/**
 * POST /api/staff/messages/:id/pin — pin or unpin an announcement. Body:
 * { pinned: boolean }. Any staff member with staff_messaging may unpin (there
 * is no separate permission), which drops the announcement out of the pinned
 * area into the normal feed while keeping its badge. Returns the refreshed
 * message.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const msg = await env.DB.prepare(
      'SELECT id, is_announcement FROM staff_messages WHERE id = ?'
    ).bind(id).first<{ id: string; is_announcement: number }>();
    if (!msg) return jsonError('Message not found.', 404);
    if (!msg.is_announcement) return jsonError('Only announcements can be pinned.', 400);

    const raw = (await request.json().catch(() => ({}))) as { pinned?: unknown };
    const pinned = raw.pinned === true;

    await env.DB.prepare('UPDATE staff_messages SET pinned = ? WHERE id = ?')
      .bind(pinned ? 1 : 0, id).run();

    return jsonOk({ success: true, data: await loadStaffMessageById(env, id, auth.id) });
  } catch (err) {
    return serverError(err);
  }
};
