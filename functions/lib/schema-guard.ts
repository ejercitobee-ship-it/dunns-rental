// ---------------------------------------------------------------------------
// Schema-version guard
// ---------------------------------------------------------------------------
//
// Cloudflare Pages auto-deploys the code on merge to main, but it does NOT run
// D1 migrations. So there is a window where new code can be live against a
// database that has not been migrated yet, which otherwise shows tenants a
// cryptic 500 somewhere deep in a handler.
//
// This guard turns that silent failure into a clear, safe signal. It checks the
// REAL schema (does the newest expected column/table actually exist?) rather
// than wrangler's `d1_migrations` bookkeeping table, which can drift when
// migrations are applied by hand with `d1 execute`.
//
// MAINTENANCE: when you add a new migration NNNN_*.sql, bump
// EXPECTED_SCHEMA_VERSION to NNNN and point SENTINEL_SQL at a column or table
// that migration introduces. The schema-guard test fails the build if the
// version is not kept in step with the highest migration file.

/** Highest migration the deployed code expects to be applied. */
export const EXPECTED_SCHEMA_VERSION = 107;

// A probe that only succeeds when the newest expected migration is applied.
// Migrations run in order, so if the latest object exists, every earlier one
// does too. LIMIT 0 means we never actually read a row.
const SENTINEL_SQL = 'SELECT is_announcement FROM staff_messages LIMIT 0';

export interface SchemaStatus {
  ok: boolean;
  expectedVersion: number;
  /** The underlying DB error when the schema is behind (for logs, not clients). */
  detail?: string;
}

// Minimal structural type so this stays unit-testable with a plain fake.
interface Preparable {
  prepare(sql: string): { all(): Promise<unknown> };
}

/**
 * Probe the database for the newest expected schema object.
 *
 * - Resolves `{ ok: true }` when the sentinel exists (DB is at/after the
 *   expected version).
 * - Resolves `{ ok: false }` when the sentinel is missing (DB is behind the
 *   deployed code, i.e. a migration still needs applying).
 * - THROWS on any other error (connectivity, timeout, etc.) so the caller can
 *   fail OPEN: a transient DB blip must never be mistaken for "schema behind".
 */
export async function checkSchema(db: Preparable): Promise<SchemaStatus> {
  try {
    await db.prepare(SENTINEL_SQL).all();
    return { ok: true, expectedVersion: EXPECTED_SCHEMA_VERSION };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such (table|column)/i.test(msg)) {
      return { ok: false, expectedVersion: EXPECTED_SCHEMA_VERSION, detail: msg };
    }
    throw err;
  }
}
