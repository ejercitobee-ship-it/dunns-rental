import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, forbidden, serverError } from '../../../lib/session';
import {
  serializeStaffMessage,
  internalUserIds,
  notifyStaffMentions,
  recordLabel,
  MAX_STAFF_BODY,
  type StaffScope,
} from '../../../lib/staff-messages';

interface MsgRow {
  id: string;
  scope: string;
  record_id: string | null;
  author_id: string;
}

async function loadOne(env: Env, id: string, viewerId: string) {
  const m = await env.DB.prepare(
    `SELECT m.id, m.scope, m.record_id, m.author_id, m.body, m.created_at, m.updated_at,
            u.name AS author_name, u.image AS author_image
       FROM staff_messages m LEFT JOIN user u ON u.id = m.author_id
      WHERE m.id = ?`
  ).bind(id).first<Record<string, unknown>>();
  if (!m) return null;
  const { results } = await env.DB.prepare(
    `SELECT sm.mentioned_user_id AS userId, u.name AS name
       FROM staff_mentions sm LEFT JOIN user u ON u.id = sm.mentioned_user_id
      WHERE sm.message_id = ?`
  ).bind(id).all<{ userId: string; name: string | null }>();
  const mentions = (results || []).map((r) => ({ id: r.userId, name: r.name || 'Unnamed' }));
  return serializeStaffMessage(m, viewerId, mentions);
}

/** PATCH /api/staff/messages/:id — edit your own message (body + mentions). */
export const onRequestPatch: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const existing = await env.DB.prepare(
      'SELECT id, scope, record_id, author_id FROM staff_messages WHERE id = ?'
    ).bind(id).first<MsgRow>();
    if (!existing) return jsonError('Message not found.', 404);
    if (existing.author_id !== auth.id) return forbidden();

    const raw = (await request.json().catch(() => ({}))) as { body?: string; mentions?: unknown };
    const body = (raw.body || '').trim();
    if (!body) return jsonError('Please type a message.', 400);
    if (body.length > MAX_STAFF_BODY) return jsonError('That message is too long.', 400);

    await env.DB.prepare('UPDATE staff_messages SET body = ?, updated_at = unixepoch() WHERE id = ?')
      .bind(body, id).run();

    // Resync mentions: keep existing rows (and their read state), add new ones,
    // drop removed ones. Only newly added users are notified.
    const requested = Array.isArray(raw.mentions)
      ? [...new Set(raw.mentions.filter((m): m is string => typeof m === 'string'))]
      : [];
    const valid = requested.length > 0 ? await internalUserIds(env) : new Set<string>();
    const target = requested.filter((uid) => valid.has(uid) && uid !== auth.id);

    const { results: currentRows } = await env.DB.prepare(
      'SELECT mentioned_user_id AS uid FROM staff_mentions WHERE message_id = ?'
    ).bind(id).all<{ uid: string }>();
    const current = new Set((currentRows || []).map((r) => r.uid));
    const targetSet = new Set(target);

    for (const uid of current) {
      if (!targetSet.has(uid)) {
        await env.DB.prepare('DELETE FROM staff_mentions WHERE message_id = ? AND mentioned_user_id = ?')
          .bind(id, uid).run();
      }
    }
    const added: string[] = [];
    for (const uid of targetSet) {
      if (!current.has(uid)) {
        await env.DB.prepare('INSERT INTO staff_mentions (id, message_id, mentioned_user_id) VALUES (?, ?, ?)')
          .bind(crypto.randomUUID(), id, uid).run();
        added.push(uid);
      }
    }

    if (added.length > 0) {
      const scope = existing.scope as StaffScope;
      const label = await recordLabel(env, scope, existing.record_id);
      context.waitUntil(
        notifyStaffMentions(env, {
          recipients: added,
          authorName: auth.name,
          scope,
          recordId: existing.record_id,
          recordLabel: label,
          body,
        }).catch((e) => console.error('notifyStaffMentions (edit) failed', e))
      );
    }

    return jsonOk({ success: true, data: await loadOne(env, id, auth.id) });
  } catch {
    return serverError();
  }
};

/** DELETE /api/staff/messages/:id — delete your own message. */
export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const existing = await env.DB.prepare(
      'SELECT author_id FROM staff_messages WHERE id = ?'
    ).bind(id).first<{ author_id: string }>();
    if (!existing) return jsonError('Message not found.', 404);
    if (existing.author_id !== auth.id) return forbidden();

    // Delete mentions first: D1 does not always enforce ON DELETE CASCADE.
    await env.DB.prepare('DELETE FROM staff_mentions WHERE message_id = ?').bind(id).run();
    await env.DB.prepare('DELETE FROM staff_messages WHERE id = ?').bind(id).run();
    return jsonOk({ success: true });
  } catch {
    return serverError();
  }
};
