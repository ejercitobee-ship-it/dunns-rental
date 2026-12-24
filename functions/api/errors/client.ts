import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, getSessionUser, jsonOk, jsonError, serverError } from '../../lib/session';
import { logError } from '../../lib/error-log';

/**
 * POST /api/errors/client: a page crashed in the browser. Signed-in users only.
 * Body { feature, message, stack?, path? }. Capped at 10 reports per user per
 * minute so a crash loop cannot flood the log.
 */
export const onRequestPost: PagesFunction<Env> = async ({ env, request }) => {
  const user = await getSessionUser(env, request);
  if (!user) return jsonError('Authentication required', 401);
  try {
    const body = await request.json().catch(() => ({})) as {
      feature?: unknown; message?: unknown; stack?: unknown; path?: unknown;
    };
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    const feature = str(body.feature, 80) || 'App page';
    const message = str(body.message, 500);
    if (!message) return jsonError('Missing message', 400);

    const recent = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM error_log WHERE user_id = ? AND source = 'page' AND created_at > ?`
    ).bind(user.id, Math.floor(Date.now() / 1000) - 60).first<{ n: number }>();
    if ((recent?.n ?? 0) >= 10) return jsonOk({ success: true });

    await logError(env, {
      source: 'page', feature, method: null, path: str(body.path, 300) || null, status: null,
      message, stack: str(body.stack, 2000) || null, userId: user.id, userRole: user.role,
    });
    return jsonOk({ success: true });
  } catch (err) {
    return serverError(err);
  }
};
