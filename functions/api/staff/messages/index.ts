import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import {
  isStaffScope,
  serializeStaffMessage,
  internalUserIds,
  notifyStaffMentions,
  recordLabel,
  MAX_STAFF_BODY,
  type StaffScope,
} from '../../../lib/staff-messages';

/** Load a thread's messages with their mentions, newest last. */
async function loadThread(env: Env, scope: StaffScope, recordId: string | null, viewerId: string) {
  const { results: msgs } = await env.DB.prepare(
    `SELECT m.id, m.scope, m.record_id, m.author_id, m.body, m.created_at, m.updated_at,
            u.name AS author_name, u.image AS author_image
       FROM staff_messages m
       LEFT JOIN user u ON u.id = m.author_id
      WHERE m.scope = ? AND m.record_id IS ?
      ORDER BY m.created_at ASC`
  ).bind(scope, recordId).all<Record<string, unknown>>();

  const { results: mentionRows } = await env.DB.prepare(
    `SELECT sm.message_id AS messageId, sm.mentioned_user_id AS userId, u.name AS name
       FROM staff_mentions sm
       JOIN staff_messages m ON m.id = sm.message_id
       LEFT JOIN user u ON u.id = sm.mentioned_user_id
      WHERE m.scope = ? AND m.record_id IS ?`
  ).bind(scope, recordId).all<{ messageId: string; userId: string; name: string | null }>();

  const byMessage = new Map<string, { id: string; name: string }[]>();
  for (const r of mentionRows || []) {
    const list = byMessage.get(r.messageId) || [];
    list.push({ id: r.userId, name: r.name || 'Unnamed' });
    byMessage.set(r.messageId, list);
  }

  return (msgs || []).map((m) => serializeStaffMessage(m, viewerId, byMessage.get(m.id as string) || []));
}

/**
 * GET /api/staff/messages?scope=…&recordId=…  — one thread (or the team
 * channel). Opening it marks the viewer's mentions in that thread as read.
 * GET /api/staff/messages?unread=1  — the viewer's total unread mention count
 * across every staff surface, for the nav badge.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    const url = new URL(request.url);

    if (url.searchParams.get('unread') === '1') {
      const row = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM staff_mentions WHERE mentioned_user_id = ? AND read_at IS NULL'
      ).bind(auth.id).first<{ n: number }>();
      return jsonOk({ success: true, data: { count: row?.n ?? 0 } });
    }

    const scope = url.searchParams.get('scope');
    if (!isStaffScope(scope)) return jsonError('Unknown thread.', 400);
    const recordId = scope === 'team' ? null : (url.searchParams.get('recordId') || '').trim();
    if (scope !== 'team' && !recordId) return jsonError('Missing record.', 400);

    const messages = await loadThread(env, scope, recordId || null, auth.id);

    // Opening the thread clears the viewer's unread mentions in it.
    await env.DB.prepare(
      `UPDATE staff_mentions SET read_at = unixepoch()
        WHERE mentioned_user_id = ? AND read_at IS NULL
          AND message_id IN (SELECT id FROM staff_messages WHERE scope = ? AND record_id IS ?)`
    ).bind(auth.id, scope, recordId || null).run();

    return jsonOk({ success: true, data: { scope, recordId: recordId || null, messages } });
  } catch {
    return serverError();
  }
};

/**
 * POST /api/staff/messages — post to a record thread or the team channel.
 * Body: { scope, recordId?, body, mentions?: string[] }. Mentions are
 * validated against the internal-user directory, so a tenant id can never be
 * mentioned. Each mentioned user is notified by push and email.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    const raw = (await request.json().catch(() => ({}))) as {
      scope?: string; recordId?: string; body?: string; mentions?: unknown;
    };

    if (!isStaffScope(raw.scope)) return jsonError('Unknown thread.', 400);
    const scope = raw.scope;
    const recordId = scope === 'team' ? null : (raw.recordId || '').trim();
    if (scope !== 'team' && !recordId) return jsonError('Missing record.', 400);

    const body = (raw.body || '').trim();
    if (!body) return jsonError('Please type a message.', 400);
    if (body.length > MAX_STAFF_BODY) return jsonError('That message is too long.', 400);

    // Keep only valid internal mention targets, and never the author themselves.
    const requested = Array.isArray(raw.mentions)
      ? [...new Set(raw.mentions.filter((m): m is string => typeof m === 'string'))]
      : [];
    let mentions: string[] = [];
    if (requested.length > 0) {
      const valid = await internalUserIds(env);
      mentions = requested.filter((id) => valid.has(id) && id !== auth.id);
    }

    const id = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO staff_messages (id, scope, record_id, author_id, body) VALUES (?, ?, ?, ?, ?)'
    ).bind(id, scope, recordId || null, auth.id, body).run();

    for (const uid of mentions) {
      await env.DB.prepare(
        'INSERT INTO staff_mentions (id, message_id, mentioned_user_id) VALUES (?, ?, ?)'
      ).bind(crypto.randomUUID(), id, uid).run();
    }

    if (mentions.length > 0) {
      const label = await recordLabel(env, scope, recordId || null);
      context.waitUntil(
        notifyStaffMentions(env, {
          recipients: mentions,
          authorName: auth.name,
          scope,
          recordId: recordId || null,
          recordLabel: label,
          body,
        }).catch((e) => console.error('notifyStaffMentions failed', e))
      );
    }

    const [message] = await loadThread(env, scope, recordId || null, auth.id).then((all) =>
      all.filter((m) => m.id === id)
    );
    return jsonOk({ success: true, data: message }, 201);
  } catch {
    return serverError();
  }
};
