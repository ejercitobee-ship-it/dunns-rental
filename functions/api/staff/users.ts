import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, serverError } from '../../lib/session';
import { internalUsers } from '../../lib/staff-messages';

/**
 * GET /api/staff/users — the internal team directory for the @mention picker.
 * Portal logins (tenants, realtors, handymen) are never included, so a tenant
 * can never be @mentioned in a staff thread.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'staff_messaging');
  if (auth instanceof Response) return auth;

  try {
    return jsonOk({ success: true, data: { users: await internalUsers(env) } });
  } catch (err) {
    return serverError(err);
  }
};
