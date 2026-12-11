import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, jsonOk, jsonError } from '../lib/session';
import { checkSchema } from '../lib/schema-guard';

/**
 * GET /api/health
 *
 * Liveness + schema-version check. No auth, so an uptime monitor can hit it.
 * Returns:
 *   200  { success: true, status: 'ok', schemaVersion }  when DB matches code
 *   503  schema behind (a migration needs applying)
 *   500  unexpected DB error
 *
 * Hit this right after a deploy: if it is not 200, the database is behind the
 * code and the pending migration must be applied with `wrangler d1 migrations`.
 */
export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const status = await checkSchema(env.DB);
    if (status.ok) {
      return jsonOk({ success: true, status: 'ok', schemaVersion: status.expectedVersion });
    }
    return jsonError(
      `Database schema is behind the deployed code (expected migration ${status.expectedVersion}). Apply pending migrations.`,
      503,
    );
  } catch (err) {
    return jsonError(
      'Health check failed: ' + (err instanceof Error ? err.message : String(err)),
      500,
    );
  }
};
