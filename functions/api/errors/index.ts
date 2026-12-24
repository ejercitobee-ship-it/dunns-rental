import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requireSuperAdmin, jsonOk, jsonError, serverError } from '../../lib/session';

/**
 * GET /api/errors: the error log, newest first. Owner only.
 *   ?status=open|resolved|all (default open)  ?feature=...  ?limit=  ?offset=
 * Also returns a per-feature summary of open problems for the last 7 days.
 *
 * PUT /api/errors: mark errors resolved. Body { ids: string[] } or { all: true }.
 */
export const onRequestGet: PagesFunction<Env> = async ({ env, request }) => {
  const auth = await requireSuperAdmin(env, request);
  if (auth instanceof Response) return auth;
  try {
    const url = new URL(request.url);
    const status = url.searchParams.get('status') || 'open';
    const feature = url.searchParams.get('feature');
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 200);
    const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);

    const where: string[] = [];
    const binds: unknown[] = [];
    if (status === 'open') where.push('resolved_at IS NULL');
    else if (status === 'resolved') where.push('resolved_at IS NOT NULL');
    if (feature) { where.push('feature = ?'); binds.push(feature); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const rows = await env.DB.prepare(
      `SELECT id, created_at AS createdAt, source, feature, method, path, status, message, stack,
              user_id AS userId, user_role AS userRole, resolved_at AS resolvedAt
       FROM error_log ${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`
    ).bind(...binds, limit, offset).all();
    const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM error_log ${clause}`)
      .bind(...binds).first<{ n: number }>();

    const since = Math.floor(Date.now() / 1000) - 7 * 86400;
    const summary = await env.DB.prepare(
      `SELECT feature, COUNT(*) AS count, MAX(created_at) AS lastAt
       FROM error_log WHERE resolved_at IS NULL AND created_at > ?
       GROUP BY feature ORDER BY count DESC`
    ).bind(since).all();

    return jsonOk({
      success: true,
      data: { entries: rows.results || [], total: total?.n ?? 0, summary: summary.results || [] },
    });
  } catch (err) {
    return serverError(err);
  }
};

export const onRequestPut: PagesFunction<Env> = async ({ env, request }) => {
  const auth = await requireSuperAdmin(env, request);
  if (auth instanceof Response) return auth;
  try {
    const body = await request.json().catch(() => ({})) as { ids?: unknown; all?: unknown };
    const now = Math.floor(Date.now() / 1000);
    if (body.all === true) {
      await env.DB.prepare('UPDATE error_log SET resolved_at = ? WHERE resolved_at IS NULL').bind(now).run();
      return jsonOk({ success: true });
    }
    const ids = Array.isArray(body.ids) ? body.ids.filter((i): i is string => typeof i === 'string').slice(0, 200) : [];
    if (ids.length === 0) return jsonError('Nothing to resolve', 400);
    const stmts = ids.map((id) => env.DB.prepare('UPDATE error_log SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL').bind(now, id));
    await env.DB.batch(stmts);
    return jsonOk({ success: true });
  } catch (err) {
    return serverError(err);
  }
};
