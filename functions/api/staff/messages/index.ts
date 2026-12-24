import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import {
  isStaffScope,
  serializeStaffMessage,
  serializeAttachment,
  internalUsers,
  internalUserIds,
  notifyStaffMentions,
  notifyAnnouncement,
  groupReactions,
  computeSeenBy,
  unreadTotal,
  recordLabel,
  MAX_STAFF_BODY,
  type StaffScope,
  type SerializedAttachment,
} from '../../../lib/staff-messages';

/** Load a thread's messages with their mentions, reactions, and (for
 * announcements) acknowledgment summary. Oldest first. */
async function loadThread(env: Env, scope: StaffScope, recordId: string | null, viewerId: string) {
  const { results: msgs } = await env.DB.prepare(
    `SELECT m.id, m.scope, m.record_id, m.author_id, m.body, m.created_at, m.updated_at,
            m.is_announcement, m.pinned,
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

  const mentionsByMessage = new Map<string, { id: string; name: string }[]>();
  for (const r of mentionRows || []) {
    const list = mentionsByMessage.get(r.messageId) || [];
    list.push({ id: r.userId, name: r.name || 'Unnamed' });
    mentionsByMessage.set(r.messageId, list);
  }

  const { results: reactionRows } = await env.DB.prepare(
    `SELECT r.message_id AS messageId, r.emoji AS emoji, r.user_id AS userId
       FROM staff_message_reactions r
       JOIN staff_messages m ON m.id = r.message_id
      WHERE m.scope = ? AND m.record_id IS ?`
  ).bind(scope, recordId).all<{ messageId: string; emoji: string; userId: string }>();

  const reactionsByMessage = new Map<string, { emoji: string; userId: string }[]>();
  for (const r of reactionRows || []) {
    const list = reactionsByMessage.get(r.messageId) || [];
    list.push({ emoji: r.emoji, userId: r.userId });
    reactionsByMessage.set(r.messageId, list);
  }

  const { results: attachmentRows } = await env.DB.prepare(
    `SELECT at.id, at.message_id AS messageId, at.name, at.drive_file_id, at.content_type,
            at.size, at.uploaded_by_name
       FROM staff_message_attachments at
       JOIN staff_messages m ON m.id = at.message_id
      WHERE m.scope = ? AND m.record_id IS ?
      ORDER BY at.created_at ASC`
  ).bind(scope, recordId).all<Record<string, unknown>>();

  const attachmentsByMessage = new Map<string, SerializedAttachment[]>();
  for (const r of attachmentRows || []) {
    const mid = r.messageId as string;
    const list = attachmentsByMessage.get(mid) || [];
    list.push(serializeAttachment(r));
    attachmentsByMessage.set(mid, list);
  }

  // Acknowledgments only matter for announcements. Resolve the team (Y) once.
  const hasAnnouncement = (msgs || []).some((m) => m.is_announcement);
  const team = hasAnnouncement ? await internalUsers(env) : [];
  const acksByMessage = new Map<string, Set<string>>();
  if (hasAnnouncement) {
    const { results: ackRows } = await env.DB.prepare(
      `SELECT a.message_id AS messageId, a.user_id AS userId
         FROM staff_message_acks a
         JOIN staff_messages m ON m.id = a.message_id
        WHERE m.scope = ? AND m.record_id IS ?`
    ).bind(scope, recordId).all<{ messageId: string; userId: string }>();
    for (const r of ackRows || []) {
      const set = acksByMessage.get(r.messageId) || new Set<string>();
      set.add(r.userId);
      acksByMessage.set(r.messageId, set);
    }
  }

  return (msgs || []).map((m) => {
    const id = m.id as string;
    const reactions = groupReactions(reactionsByMessage.get(id) || [], viewerId);
    let ack = null;
    if (m.is_announcement) {
      const ackIds = acksByMessage.get(id) || new Set<string>();
      const seen = computeSeenBy(team, ackIds, m.author_id as string);
      ack = {
        acknowledgedByMe: ackIds.has(viewerId) || m.author_id === viewerId,
        seenCount: seen.seenCount,
        total: seen.total,
      };
    }
    return serializeStaffMessage(m, viewerId, mentionsByMessage.get(id) || [], {
      reactions,
      ack,
      attachments: attachmentsByMessage.get(id) || [],
    });
  });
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
      // Two independent sources, counted separately then combined: unread
      // @mentions anywhere, and Team announcements the viewer has neither
      // authored nor acknowledged.
      const mentionRow = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM staff_mentions WHERE mentioned_user_id = ? AND read_at IS NULL'
      ).bind(auth.id).first<{ n: number }>();
      const announcementRow = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM staff_messages m
          WHERE m.scope = 'team' AND m.is_announcement = 1 AND m.author_id != ?
            AND NOT EXISTS (
              SELECT 1 FROM staff_message_acks a
               WHERE a.message_id = m.id AND a.user_id = ?
            )`
      ).bind(auth.id, auth.id).first<{ n: number }>();
      const mentions = mentionRow?.n ?? 0;
      const announcements = announcementRow?.n ?? 0;
      return jsonOk({
        success: true,
        data: { count: unreadTotal(mentions, announcements), mentions, announcements },
      });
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
  } catch (err) {
    return serverError(err);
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
      scope?: string; recordId?: string; body?: string; mentions?: unknown; isAnnouncement?: unknown;
    };

    if (!isStaffScope(raw.scope)) return jsonError('Unknown thread.', 400);
    const scope = raw.scope;
    const recordId = scope === 'team' ? null : (raw.recordId || '').trim();
    if (scope !== 'team' && !recordId) return jsonError('Missing record.', 400);

    const body = (raw.body || '').trim();
    if (!body) return jsonError('Please type a message.', 400);
    if (body.length > MAX_STAFF_BODY) return jsonError('That message is too long.', 400);

    // Announcements live only on the Team channel. They post pinned by default
    // and notify the whole team, separately from the @mention path below.
    const isAnnouncement = scope === 'team' && raw.isAnnouncement === true;

    // Keep only valid internal mention targets, and never the author themselves.
    // Announcements carry no mentions: they already notify the whole team, so a
    // mention would double count in the unread badge.
    const requested = !isAnnouncement && Array.isArray(raw.mentions)
      ? [...new Set(raw.mentions.filter((m): m is string => typeof m === 'string'))]
      : [];
    let mentions: string[] = [];
    if (requested.length > 0) {
      const valid = await internalUserIds(env);
      mentions = requested.filter((id) => valid.has(id) && id !== auth.id);
    }

    const id = crypto.randomUUID();
    await env.DB.prepare(
      'INSERT INTO staff_messages (id, scope, record_id, author_id, body, is_announcement, pinned) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(id, scope, recordId || null, auth.id, body, isAnnouncement ? 1 : 0, isAnnouncement ? 1 : 0).run();

    for (const uid of mentions) {
      await env.DB.prepare(
        'INSERT INTO staff_mentions (id, message_id, mentioned_user_id) VALUES (?, ?, ?)'
      ).bind(crypto.randomUUID(), id, uid).run();
    }

    if (isAnnouncement) {
      // Announcements notify the whole team, not just mentioned people.
      context.waitUntil(
        notifyAnnouncement(env, { authorId: auth.id, authorName: auth.name, body })
          .catch((e) => console.error('notifyAnnouncement failed', e))
      );
    } else if (mentions.length > 0) {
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
  } catch (err) {
    return serverError(err);
  }
};
