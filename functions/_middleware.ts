import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, getSessionUser, renewSessionDb, parseCookies, sessionCookie, jsonError } from './lib/session';
import { describeAction, logActivity } from './lib/activity';
import { checkSchema } from './lib/schema-guard';
import { featureFromPath, logError } from './lib/error-log';

// Per-isolate cache of the HEALTHY state only. Once we confirm the DB schema
// matches the code we stop probing; while it is behind we keep re-probing so the
// app recovers the instant the migration is applied.
let schemaKnownGood = false;

// The SPA and the API are served from the same Pages domain, so cross-origin
// requests are never expected. We only echo an Access-Control-Allow-Origin
// header when the request's Origin matches our own origin. This prevents any
// other website from making credentialed (cookie-bearing) requests on behalf
// of a logged-in user.
function allowedOrigin(request: Request, selfOrigin: string): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null; // same-origin / non-browser request: no CORS needed
  return origin === selfOrigin ? origin : null;
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const selfOrigin = new URL(request.url).origin;
  const origin = allowedOrigin(request, selfOrigin);

  if (request.method === 'OPTIONS') {
    const headers: Record<string, string> = {
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    if (origin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
    }
    return new Response(null, { status: 204, headers });
  }

  const pathname = new URL(request.url).pathname;

  // Schema guard: never serve data against a database that is behind the
  // deployed code (a deploy that landed before its migration was applied).
  // Checks the REAL schema, not wrangler's d1_migrations bookkeeping (which can
  // drift). Sign-in and the health endpoint are exempt so the operator can
  // always log in and read the status. Fails OPEN on any non-schema error so a
  // transient DB blip can never take the app down.
  if (
    pathname.startsWith('/api/') &&
    pathname !== '/api/health' &&
    !pathname.startsWith('/api/auth/') &&
    !schemaKnownGood
  ) {
    try {
      const schema = await checkSchema(env.DB);
      if (schema.ok) {
        schemaKnownGood = true;
      } else {
        return jsonError(
          `The app is being updated (database migration ${schema.expectedVersion} is pending). Please try again in a moment.`,
          503,
        );
      }
    } catch {
      /* can't determine schema state: fail open and let the request through */
    }
  }

  // Run the endpoint. A crash in one feature is caught here, recorded with the
  // feature name, and answered with a clean 500 so nothing else is affected.
  let response: Response;
  let alreadyLogged = false;
  try {
    response = await context.next();
  } catch (err) {
    if (!pathname.startsWith('/api/')) throw err;
    const e = err instanceof Error ? err : new Error(String(err));
    alreadyLogged = true;
    context.waitUntil(
      (async () => {
        const actor = await getSessionUser(env, request).catch(() => null);
        await logError(env, {
          source: 'server', feature: featureFromPath(pathname), method: request.method,
          path: pathname, status: 500, message: `${e.name}: ${e.message}`, stack: e.stack,
          userId: actor?.id, userRole: actor?.role,
        });
      })().catch(() => { /* never break a request */ })
    );
    response = jsonError('Internal server error', 500);
  }

  // Record handled failures too (endpoints that caught an error and answered
  // 500). The real cause rides on an internal header; strip it so it never
  // reaches the browser.
  if (!alreadyLogged && pathname.startsWith('/api/') && response.status >= 500 && response.status !== 503 && pathname !== '/api/errors/client') {
    const detail = response.headers.get('x-internal-error');
    context.waitUntil(
      (async () => {
        const actor = await getSessionUser(env, request).catch(() => null);
        await logError(env, {
          source: 'server', feature: featureFromPath(pathname), method: request.method,
          path: pathname, status: response.status,
          message: detail || 'The server reported an error (no further detail)',
          userId: actor?.id, userRole: actor?.role,
        });
      })().catch(() => { /* never break a request */ })
    );
  }
  if (response.headers.has('x-internal-error')) {
    response = new Response(response.body, response);
    response.headers.delete('x-internal-error');
  }

  if (origin) {
    response.headers.set('Access-Control-Allow-Origin', origin);
    response.headers.set('Access-Control-Allow-Credentials', 'true');
    response.headers.append('Vary', 'Origin');
  }

  // Sliding session: every authenticated API request pushes the idle expiry
  // forward by 15 minutes so active users never get logged out. The cookie is
  // set synchronously (before the response leaves); the DB update runs in the
  // background so it never slows the request.
  //
  // IMPORTANT: skip auth endpoints that set their own Set-Cookie (sign-in,
  // sign-out, sign-up, reset-password). If we append a second Set-Cookie with
  // the OLD token from the incoming request, the browser may store the old
  // (now-deleted) token instead of the fresh one, causing instant 401s.
  const isAuthRoute = pathname.startsWith('/api/auth/');
  if (pathname.startsWith('/api/') && response.ok && !isAuthRoute) {
    const sessionToken = parseCookies(request)['session'];
    if (sessionToken) {
      response.headers.append('Set-Cookie', sessionCookie(sessionToken, request.url));
      context.waitUntil(
        renewSessionDb(env, sessionToken).catch(() => { /* must never break a request */ })
      );
    }
  }

  // Footprint: log every successful create/update/delete, by whoever did it.
  // Best-effort and out of band (waitUntil), so it never slows or fails the
  // request. Reads and failed attempts are not recorded.
  if (MUTATING.has(request.method) && response.ok && !response.headers.get('x-activity-logged')) {
    const parsed = describeAction(request.method, pathname);
    if (parsed) {
      context.waitUntil(
        (async () => {
          const actor = await getSessionUser(env, request);
          if (actor) await logActivity(env, actor, request.method, pathname, parsed, response.status);
        })().catch(() => { /* logging must never break a request */ })
      );
    }
  }

  return response;
};
