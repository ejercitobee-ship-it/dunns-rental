import { describe, it, expect } from 'vitest';
import { onRequest } from './_middleware';
import { serverError } from './lib/session';

// Minimal fake D1: every query returns nothing, and inserts into error_log are
// captured so the tests can see what got recorded.
function fakeEnv(logged: unknown[][]) {
  const stmt = (sql: string) => ({
    bind: (...args: unknown[]) => ({
      first: async () => null,
      all: async () => ({ results: [] }),
      run: async () => { if (sql.includes('INTO error_log')) logged.push(args); return {}; },
    }),
    first: async () => ({ ok: 1 }),
    all: async () => ({ results: [] }),
    run: async () => ({}),
  });
  return { DB: { prepare: (sql: string) => stmt(sql) } } as never;
}

function run(path: string, next: () => Promise<Response>, logged: unknown[][]) {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    request: new Request(`https://example.com${path}`),
    env: fakeEnv(logged),
    next,
    waitUntil: (p: Promise<unknown>) => { pending.push(p); },
  } as never;
  return (onRequest as unknown as (c: unknown) => Promise<Response>)(ctx).then(async (res) => {
    await Promise.all(pending);
    return res;
  });
}

describe('middleware error isolation', () => {
  it('turns a crashing endpoint into a clean 500 and logs the feature', async () => {
    const logged: unknown[][] = [];
    const res = await run('/api/payment-plans/1', async () => { throw new Error('boom'); }, logged);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, error: 'Internal server error' });
    expect(logged.length).toBe(1);
    expect(logged[0]).toContain('Payment plans');
    expect(String(logged[0].join(' '))).toContain('boom');
  });

  it('logs a handled 500 with its real cause and never leaks the internal header', async () => {
    const logged: unknown[][] = [];
    const res = await run('/api/tasks', async () => serverError(new Error('db exploded')), logged);
    expect(res.status).toBe(500);
    expect(res.headers.get('x-internal-error')).toBeNull();
    expect(logged.length).toBe(1);
    expect(String(logged[0].join(' '))).toContain('db exploded');
  });

  it('leaves healthy responses alone and logs nothing', async () => {
    const logged: unknown[][] = [];
    const res = await run('/api/tasks', async () => new Response('{"ok":true}', { status: 200 }), logged);
    expect(res.status).toBe(200);
    expect(logged.length).toBe(0);
  });

  it('rethrows for non-API requests so pages are unaffected', async () => {
    await expect(run('/some-page', async () => { throw new Error('x'); }, [])).rejects.toThrow('x');
  });
});
