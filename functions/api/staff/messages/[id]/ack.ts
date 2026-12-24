import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../../lib/session';
import { internalUsers, computeSeenBy, loadStaffMessageById } from '../../../../lib/staff-messages';

/**
 * POST /api/staff/messages/:id/ack — the viewer taps "Got it" on an
 * announcement. Idempotent: a repeat tap is a no-op thanks to the unique index.
 * Returns the refreshed message so its "Seen by X of Y" updates in place.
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
    if (!msg.is_announcement) return jsonError('Only announcements can be acknowledged.', 400);

    await env.DB.prepare(
      'INSERT OR IGNORE INTO staff_message_acks (id, message_id, user_id) VALUES (?, ?, ?)'
    ).bind(crypto.randomUUID(), id, auth.id).run();

    return jsonOk({ success: true, data: await loadStaffMessageById(env, id, auth.id) });
  } catch (err) {
    return serverError(err);
  }
};

/**
 * GET /api/staff/messages/:id/seen — who has acknowledged this announcement and
 * who has not. Y is the current internal team; the author always counts as seen.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const msg = await env.DB.prepare(
      'SELECT id, author_id, is_announcement FROM staff_messages WHERE id = ?'
    ).bind(id).first<{ id: string; author_id: string; is_announcement: number }>();
    if (!msg) return jsonError('Message not found.', 404);
    if (!msg.is_announcement) return jsonError('Only announcements can be acknowledged.', 400);

    const { results: ackRows } = await env.DB.prepare(
      'SELECT user_id AS userId FROM staff_message_acks WHERE message_id = ?'
    ).bind(id).all<{ userId: string }>();
    const ackIds = new Set((ackRows || []).map((r) => r.userId));

    const team = await internalUsers(env);
    const seen = computeSeenBy(team, ackIds, msg.author_id);
    return jsonOk({ success: true, data: seen });
  } catch (err) {
    return serverError(err);
  }
};
