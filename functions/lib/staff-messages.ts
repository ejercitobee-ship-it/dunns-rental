import { type Env } from './session';
import { sendPushToUser } from './push';
import { sendEmail } from './email';
import { companySettings } from './receipts';
import { SITE_URL } from './site';

// ---------------------------------------------------------------------------
// Internal staff communicator. Shared between the record-thread endpoints and
// the Team channel. Fully isolated from the tenant-facing `messages` table:
// nothing here ever reaches a tenant, realtor, or handyman.
// ---------------------------------------------------------------------------

export const STAFF_SCOPES = ['tenant', 'property', 'maintenance', 'task', 'team'] as const;
export type StaffScope = (typeof STAFF_SCOPES)[number];

/** Roles that belong to a portal login, never to an internal team member. The
 * @mention picker and every staff thread exclude these. */
export const PORTAL_ROLES = ['tenant', 'realtor', 'handyman'] as const;

export const MAX_STAFF_BODY = 4000;

/** Attachment limits. 15 MB matches the tenant note attachment cap. The type
 * list is PDF plus the common image formats a browser can preview inline. */
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const ALLOWED_ATTACHMENT_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
] as const;

export interface AttachmentValidation {
  ok: boolean;
  /** A ready to show message when ok is false. */
  error?: string;
}

/**
 * Validate one upload by its content type and size. The server is the real
 * gate, so this runs before anything touches Drive. Pure, so it is unit tested.
 */
export function validateAttachment(contentType: string, size: number): AttachmentValidation {
  if (!(ALLOWED_ATTACHMENT_TYPES as readonly string[]).includes(contentType)) {
    return { ok: false, error: 'That file type is not allowed. Attach a PDF or an image (PNG, JPG, GIF, or WebP).' };
  }
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: 'That file looks empty.' };
  }
  if (size > MAX_ATTACHMENT_BYTES) {
    return { ok: false, error: 'That file is too large. The limit is 15 MB.' };
  }
  return { ok: true };
}

/** True when a content type is an image we can show inline as a thumbnail. */
export function isImageAttachment(contentType: string | null | undefined): boolean {
  return typeof contentType === 'string' && contentType.startsWith('image/');
}

export interface SerializedAttachment {
  id: string;
  name: string;
  /** Served through the existing Drive route, staff gated. */
  url: string;
  contentType: string | null;
  size: number;
  isImage: boolean;
  uploadedByName: string | null;
}

/** Shape one attachment row for the app. Pure, so it is unit tested. */
export function serializeAttachment(r: Record<string, unknown>): SerializedAttachment {
  const contentType = (r.content_type as string | null) ?? null;
  return {
    id: r.id as string,
    name: (r.name as string) || 'Attachment',
    url: `/api/drive/${r.drive_file_id as string}`,
    contentType,
    size: (r.size as number) ?? 0,
    isImage: isImageAttachment(contentType),
    uploadedByName: (r.uploaded_by_name as string | null) ?? null,
  };
}

/** The small, fixed set of reactions a staff message can carry, in the order
 * they render. One toggle per user per emoji. */
export const STAFF_REACTION_EMOJI = ['👍', '❤️', '🎉', '👀', '✅'] as const;
export type StaffReactionEmoji = (typeof STAFF_REACTION_EMOJI)[number];

/** True when `emoji` is one of the allowed reaction emoji. */
export function isReactionEmoji(emoji: unknown): emoji is StaffReactionEmoji {
  return typeof emoji === 'string' && (STAFF_REACTION_EMOJI as readonly string[]).includes(emoji);
}

/** True when `scope` is one of the known staff surfaces. */
export function isStaffScope(scope: unknown): scope is StaffScope {
  return typeof scope === 'string' && (STAFF_SCOPES as readonly string[]).includes(scope);
}

export interface ReactionGroup {
  emoji: string;
  count: number;
  /** Whether the viewer is one of the people who reacted with this emoji. */
  mine: boolean;
}

/**
 * Group raw reaction rows into one entry per emoji, in the canonical emoji
 * order, dropping emoji nobody used. `mine` marks the viewer's own toggles.
 * Pure, so it is unit tested.
 */
export function groupReactions(
  rows: { emoji: string; userId: string }[],
  viewerId: string
): ReactionGroup[] {
  const tally = new Map<string, { count: number; mine: boolean }>();
  for (const r of rows) {
    const g = tally.get(r.emoji) || { count: 0, mine: false };
    g.count += 1;
    if (r.userId === viewerId) g.mine = true;
    tally.set(r.emoji, g);
  }
  return STAFF_REACTION_EMOJI.filter((e) => tally.has(e)).map((e) => {
    const g = tally.get(e)!;
    return { emoji: e, count: g.count, mine: g.mine };
  });
}

export interface SeenBy {
  seen: { id: string; name: string }[];
  notYet: { id: string; name: string }[];
  seenCount: number;
  total: number;
}

/**
 * Split the current team into who has acknowledged an announcement and who has
 * not. The author always counts as having seen it. `internalUsers` is the
 * current team (Y in "Seen by X of Y"); acks from people no longer on the team
 * are ignored, so the count never exceeds Y. Pure, so it is unit tested.
 */
export function computeSeenBy(
  internalUsers: { id: string; name: string }[],
  ackUserIds: Iterable<string>,
  authorId: string
): SeenBy {
  const acked = new Set<string>(ackUserIds);
  acked.add(authorId);
  const seen: { id: string; name: string }[] = [];
  const notYet: { id: string; name: string }[] = [];
  for (const u of internalUsers) {
    if (acked.has(u.id)) seen.push(u);
    else notYet.push(u);
  }
  return { seen, notYet, seenCount: seen.length, total: internalUsers.length };
}

/**
 * The Team badge combines two independent sources: unread @mentions and
 * announcements the viewer has not acknowledged. Kept as one function so the
 * two counts are never silently merged inside a single query. Pure, so it is
 * unit tested.
 */
export function unreadTotal(mentionCount: number, announcementCount: number): number {
  return Math.max(0, mentionCount) + Math.max(0, announcementCount);
}

/**
 * Where a mention notification should send the reader. Record threads deep-link
 * to the record's own page; the Team channel and anything without a usable id
 * land on the Team page. Pure, so it is unit tested.
 */
export function mentionDeepLink(scope: StaffScope, recordId?: string | null): string {
  if (scope === 'tenant' && recordId) return `/tenants/${recordId}`;
  if (scope === 'property' && recordId) return `/properties/${recordId}`;
  if (scope === 'maintenance') return '/maintenance';
  if (scope === 'task') return '/tasks';
  return '/team';
}

/** A short human label for the surface, used in the notification subject. */
export function scopeLabel(scope: StaffScope): string {
  switch (scope) {
    case 'tenant': return 'tenant';
    case 'property': return 'property';
    case 'maintenance': return 'maintenance request';
    case 'task': return 'task';
    case 'team': return 'Team channel';
  }
}

type Row = Record<string, unknown>;

/** Acknowledgment summary carried on an announcement. */
export interface AckInfo {
  acknowledgedByMe: boolean;
  seenCount: number;
  total: number;
}

/**
 * One staff message, camelCased for the app. `viewerId` decides `mine`. The
 * `extra` bag carries the Team board additions: an announcement's pin state is
 * read off the row, while reactions and acknowledgment are passed in by the
 * loader (null ack for a plain message that is not an announcement).
 */
export function serializeStaffMessage(
  r: Row,
  viewerId: string,
  mentions: { id: string; name: string }[],
  extra?: { reactions?: ReactionGroup[]; ack?: AckInfo | null; attachments?: SerializedAttachment[] }
) {
  return {
    id: r.id as string,
    scope: r.scope as string,
    recordId: (r.record_id as string | null) ?? null,
    authorId: r.author_id as string,
    authorName: (r.author_name as string | null) ?? 'Removed user',
    authorImage: r.author_image ? `/api/photo/${r.author_image}` : null,
    body: r.body as string,
    createdAt: r.created_at as number,
    updatedAt: (r.updated_at as number | null) ?? null,
    edited: r.updated_at != null,
    mine: r.author_id === viewerId,
    mentions,
    isAnnouncement: Boolean(r.is_announcement),
    pinned: Boolean(r.pinned),
    reactions: extra?.reactions ?? [],
    ack: extra?.ack ?? null,
    attachments: extra?.attachments ?? [],
  };
}

/**
 * Load one staff message fully: mentions, reactions, and (for an announcement)
 * its acknowledgment summary. Shared by the single-message, ack, pin, and
 * reaction endpoints so they all return the same enriched shape as the thread.
 */
export async function loadStaffMessageById(env: Env, id: string, viewerId: string) {
  const m = await env.DB.prepare(
    `SELECT m.id, m.scope, m.record_id, m.author_id, m.body, m.created_at, m.updated_at,
            m.is_announcement, m.pinned,
            u.name AS author_name, u.image AS author_image
       FROM staff_messages m LEFT JOIN user u ON u.id = m.author_id
      WHERE m.id = ?`
  ).bind(id).first<Record<string, unknown>>();
  if (!m) return null;

  const { results: mentionRows } = await env.DB.prepare(
    `SELECT sm.mentioned_user_id AS userId, u.name AS name
       FROM staff_mentions sm LEFT JOIN user u ON u.id = sm.mentioned_user_id
      WHERE sm.message_id = ?`
  ).bind(id).all<{ userId: string; name: string | null }>();
  const mentions = (mentionRows || []).map((r) => ({ id: r.userId, name: r.name || 'Unnamed' }));

  const { results: reactionRows } = await env.DB.prepare(
    'SELECT emoji, user_id AS userId FROM staff_message_reactions WHERE message_id = ?'
  ).bind(id).all<{ emoji: string; userId: string }>();
  const reactions = groupReactions(reactionRows || [], viewerId);

  const { results: attachmentRows } = await env.DB.prepare(
    `SELECT id, name, drive_file_id, content_type, size, uploaded_by_name
       FROM staff_message_attachments WHERE message_id = ? ORDER BY created_at ASC`
  ).bind(id).all<Record<string, unknown>>();
  const attachments = (attachmentRows || []).map(serializeAttachment);

  let ack: AckInfo | null = null;
  if (m.is_announcement) {
    const { results: ackRows } = await env.DB.prepare(
      'SELECT user_id AS userId FROM staff_message_acks WHERE message_id = ?'
    ).bind(id).all<{ userId: string }>();
    const ackIds = new Set((ackRows || []).map((r) => r.userId));
    const team = await internalUsers(env);
    const seen = computeSeenBy(team, ackIds, m.author_id as string);
    ack = {
      acknowledgedByMe: ackIds.has(viewerId) || m.author_id === viewerId,
      seenCount: seen.seenCount,
      total: seen.total,
    };
  }

  return serializeStaffMessage(m, viewerId, mentions, { reactions, ack, attachments });
}

/** Every active internal (non-portal) user: the @mention candidate list. */
export async function internalUsers(env: Env): Promise<{ id: string; name: string }[]> {
  const placeholders = PORTAL_ROLES.map(() => '?').join(', ');
  const { results } = await env.DB.prepare(
    `SELECT u.id AS id, u.name AS name
       FROM user u
       JOIN user_roles r ON r.user_id = u.id
      WHERE u.is_active = 1 AND r.role NOT IN (${placeholders})
      ORDER BY u.name COLLATE NOCASE ASC`
  ).bind(...PORTAL_ROLES).all<{ id: string; name: string }>();
  return (results || []).map((r) => ({ id: r.id, name: r.name || 'Unnamed' }));
}

/** The set of user ids that are valid internal mention targets. */
export async function internalUserIds(env: Env): Promise<Set<string>> {
  const users = await internalUsers(env);
  return new Set(users.map((u) => u.id));
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Notify each mentioned user of a new staff message, by push and email.
 * Best-effort: callers run this in waitUntil. The author is never notified of
 * their own mention. `recipients` is already validated to internal user ids.
 */
export async function notifyStaffMentions(
  env: Env,
  opts: {
    recipients: string[];
    authorName: string;
    scope: StaffScope;
    recordId: string | null;
    recordLabel: string | null;
    body: string;
  }
): Promise<void> {
  const recipients = [...new Set(opts.recipients)];
  if (recipients.length === 0) return;

  const where = opts.scope === 'team'
    ? 'the Team channel'
    : `the ${scopeLabel(opts.scope)} discussion${opts.recordLabel ? ` for ${opts.recordLabel}` : ''}`;
  const heading = `${opts.authorName} mentioned you in ${where}`;
  const url = `${SITE_URL}${mentionDeepLink(opts.scope, opts.recordId)}`;
  const c = await companySettings(env).catch(() => null);
  const companyName = c?.companyName || 'MH Dunn Property';

  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;">
    <div style="font-size:18px;font-weight:bold;color:#24503f;margin-bottom:4px;">${esc(companyName)}</div>
    <h2 style="font-size:17px;color:#1a1a1a;margin:12px 0 16px;">${esc(heading)}</h2>
    <p style="font-size:14px;color:#1a1a1a;white-space:pre-wrap;margin:0 0 16px;">${esc(opts.body)}</p>
    <p style="margin:20px 0 0;"><a href="${url}" style="background:#24503f;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;display:inline-block;font-weight:600;">Open the discussion</a></p>
  </div>`;
  const text = [companyName, '', heading, '', opts.body, '', url].join('\n');

  for (const uid of recipients) {
    await sendPushToUser(env, uid, { title: heading, body: opts.body, url });
    const row = await env.DB.prepare('SELECT email FROM user WHERE id = ? AND is_active = 1')
      .bind(uid)
      .first<{ email: string | null }>();
    if (row?.email) {
      await sendEmail(env, { to: row.email, subject: heading, html, text }).catch(() => {});
    }
  }
}

/**
 * Notify the whole internal team of a new Team announcement, by push and email.
 * This is deliberately separate from notifyStaffMentions: an announcement goes
 * to everyone, not only mentioned people. The author is never notified of their
 * own announcement. Best-effort: callers run this in waitUntil.
 */
export async function notifyAnnouncement(
  env: Env,
  opts: { authorId: string; authorName: string; body: string }
): Promise<void> {
  const everyone = await internalUsers(env);
  const recipients = everyone.filter((u) => u.id !== opts.authorId);
  if (recipients.length === 0) return;

  const heading = `${opts.authorName} posted a Team announcement`;
  const url = `${SITE_URL}/team`;
  const c = await companySettings(env).catch(() => null);
  const companyName = c?.companyName || 'MH Dunn Property';

  const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;">
    <div style="font-size:18px;font-weight:bold;color:#24503f;margin-bottom:4px;">${esc(companyName)}</div>
    <div style="display:inline-block;background:#f8f3ea;color:#97671c;font-size:12px;font-weight:600;padding:3px 10px;border-radius:999px;margin:8px 0 4px;">Announcement</div>
    <h2 style="font-size:17px;color:#1a1a1a;margin:8px 0 16px;">${esc(heading)}</h2>
    <p style="font-size:14px;color:#1a1a1a;white-space:pre-wrap;margin:0 0 16px;">${esc(opts.body)}</p>
    <p style="margin:20px 0 0;"><a href="${url}" style="background:#24503f;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;display:inline-block;font-weight:600;">Open the Team channel</a></p>
  </div>`;
  const text = [companyName, '', 'Announcement', heading, '', opts.body, '', url].join('\n');

  for (const u of recipients) {
    await sendPushToUser(env, u.id, { title: heading, body: opts.body, url });
    const row = await env.DB.prepare('SELECT email FROM user WHERE id = ? AND is_active = 1')
      .bind(u.id)
      .first<{ email: string | null }>();
    if (row?.email) {
      await sendEmail(env, { to: row.email, subject: heading, html, text }).catch(() => {});
    }
  }
}

/**
 * Resolve a short human label for a record, for the notification subject.
 * Returns null for the team channel or an unknown record.
 */
export async function recordLabel(env: Env, scope: StaffScope, recordId: string | null): Promise<string | null> {
  if (scope === 'team' || !recordId) return null;
  try {
    if (scope === 'tenant') {
      const t = await env.DB.prepare('SELECT first_name, last_name FROM tenants WHERE id = ?')
        .bind(recordId).first<{ first_name: string; last_name: string }>();
      return t ? `${t.first_name} ${t.last_name}`.trim() : null;
    }
    if (scope === 'property') {
      const p = await env.DB.prepare('SELECT name FROM properties WHERE id = ?')
        .bind(recordId).first<{ name: string }>();
      return p?.name ?? null;
    }
    if (scope === 'maintenance') {
      const m = await env.DB.prepare('SELECT title FROM maintenance_requests WHERE id = ?')
        .bind(recordId).first<{ title: string }>();
      return m?.title ?? null;
    }
    if (scope === 'task') {
      const t = await env.DB.prepare('SELECT title FROM tasks WHERE id = ?')
        .bind(recordId).first<{ title: string }>();
      return t?.title ?? null;
    }
  } catch {
    return null;
  }
  return null;
}
