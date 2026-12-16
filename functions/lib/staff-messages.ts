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

/** True when `scope` is one of the known staff surfaces. */
export function isStaffScope(scope: unknown): scope is StaffScope {
  return typeof scope === 'string' && (STAFF_SCOPES as readonly string[]).includes(scope);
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

/** One staff message, camelCased for the app. `viewerId` decides `mine`. */
export function serializeStaffMessage(r: Row, viewerId: string, mentions: { id: string; name: string }[]) {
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
  };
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
