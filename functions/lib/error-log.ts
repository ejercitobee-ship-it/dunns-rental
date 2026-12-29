import type { Env } from './session';

/**
 * Error log: one row per server failure or reported page crash, tagged with the
 * feature it came from so a problem can be found without guessing. Everything
 * here is best-effort: logging must never break (or slow) a real request.
 */

// First path segment under /api (or /api/portal) -> the name shown in the log.
const FEATURE_NAMES: Record<string, string> = {
  payments: 'Rent payments',
  rent: 'Rent',
  leases: 'Leases',
  tenants: 'Tenants',
  properties: 'Properties',
  units: 'Units',
  tasks: 'Tasks',
  maintenance: 'Maintenance',
  handymen: 'Vendors',
  'payment-plans': 'Payment plans',
  'late-fees': 'Late fees',
  expenses: 'Expenses',
  incomes: 'Income',
  finances: 'Finances',
  reports: 'Reports',
  documents: 'Documents',
  messages: 'Messages',
  announcements: 'Announcements',
  notifications: 'Notifications',
  notices: 'Notices',
  prospects: 'Prospective tenants',
  stripe: 'Online payments',
  cron: 'Scheduled jobs',
  auth: 'Sign in',
  users: 'Users and permissions',
  settings: 'Settings',
  activity: 'Activity log',
  ai: 'AI assistant',
  calendar: 'Calendar',
  vendors: 'Vendors',
  push: 'Push notifications',
  drive: 'Google Drive',
  health: 'Health check',
};

export function featureFromPath(path: string): string {
  const parts = path.replace(/^\/api\/?/, '').split('/').filter(Boolean);
  if (parts.length === 0) return 'App';
  const portal = parts[0] === 'portal';
  const seg = (portal ? parts[1] : parts[0]) || 'portal';
  const base = FEATURE_NAMES[seg] ?? (seg.charAt(0).toUpperCase() + seg.slice(1).replace(/-/g, ' '));
  return portal ? `Portal: ${base}` : base;
}

/** Strip anything that looks like a secret, and cap length. */
export function scrub(text: string | null | undefined, max = 1500): string | null {
  if (!text) return null;
  return text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[hidden]')
    .replace(/(session=|token=|key=|secret=|password=)[^\s;&"']+/gi, '$1[hidden]')
    .slice(0, max);
}

export interface ErrorEntry {
  source: 'server' | 'page';
  feature: string;
  method?: string | null;
  path?: string | null;
  status?: number | null;
  message?: string | null;
  stack?: string | null;
  userId?: string | null;
  userRole?: string | null;
}

const ALERT_WINDOW_SECONDS = 3600;

/**
 * Record an error and, if this feature has not already raised an alert in the
 * last hour, drop one bell notification on each owner. Never throws.
 */
export async function logError(env: Env, e: ErrorEntry): Promise<void> {
  try {
    const now = Math.floor(Date.now() / 1000);
    const recent = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM error_log WHERE feature = ? AND created_at > ?'
    ).bind(e.feature, now - ALERT_WINDOW_SECONDS).first<{ n: number }>();
    const firstInWindow = (recent?.n ?? 0) === 0;

    await env.DB.prepare(
      `INSERT INTO error_log (id, created_at, source, feature, method, path, status, message, stack, user_id, user_role)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(), now, e.source, e.feature,
      e.method ?? null, scrub(e.path, 300), e.status ?? null,
      scrub(e.message, 500), scrub(e.stack, 2000),
      e.userId ?? null, e.userRole ?? null,
    ).run();

    if (firstInWindow) {
      const owners = await env.DB.prepare(`SELECT DISTINCT u.id FROM user u JOIN user_roles r ON r.user_id = u.id WHERE r.role = 'super_admin'`)
        .all<{ id: string }>();
      for (const o of owners.results || []) {
        await env.DB.prepare(
          `INSERT INTO mgmt_notifications (id, user_id, type, category, priority, title, message, route, created_at)
           VALUES (?, ?, 'system_error', 'system', 'important', ?, ?, '/errors', ?)`
        ).bind(
          crypto.randomUUID(), o.id,
          `Problem in ${e.feature}`,
          'Something failed. Open the Error log to see what and where. Other features are not affected.',
          now,
        ).run();
      }
    }
  } catch {
    /* the error log must never cause an error */
  }
}
