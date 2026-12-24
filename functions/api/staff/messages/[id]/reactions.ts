import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../../lib/session';
import { isReactionEmoji, loadStaffMessageById } from '../../../../lib/staff-messages';

/**
 * POST /api/staff/messages/:id/reactions — toggle the viewer's reaction for one
 * emoji. Body: { emoji }. If the viewer already reacted with it, the reaction is
 * removed; otherwise it is added. Only the fixed emoji set is accepted. Returns
 * the refreshed message with its grouped reaction counts.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const msg = await env.DB.prepare('SELECT id FROM staff_messages WHERE id = ?')
      .bind(id).first<{ id: string }>();
    if (!msg) return jsonError('Message not found.', 404);

    const raw = (await request.json().catch(() => ({}))) as { emoji?: unknown };
    if (!isReactionEmoji(raw.emoji)) return jsonError('Unknown reaction.', 400);
    const emoji = raw.emoji;

    const existing = await env.DB.prepare(
      'SELECT id FROM staff_message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?'
    ).bind(id, auth.id, emoji).first<{ id: string }>();

    if (existing) {
      await env.DB.prepare('DELETE FROM staff_message_reactions WHERE id = ?').bind(existing.id).run();
    } else {
      await env.DB.prepare(
        'INSERT INTO staff_message_reactions (id, message_id, user_id, emoji) VALUES (?, ?, ?, ?)'
      ).bind(crypto.randomUUID(), id, auth.id, emoji).run();
    }

    return jsonOk({ success: true, data: await loadStaffMessageById(env, id, auth.id) });
  } catch (err) {
    return serverError(err);
  }
};
