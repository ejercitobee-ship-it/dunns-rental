import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { serializeTaskChecklistItem } from '../../../lib/serializers';

type Row = Record<string, unknown>;

async function ensureTask(env: Env, taskId: string): Promise<boolean> {
  const t = await env.DB.prepare('SELECT id FROM tasks WHERE id = ?').bind(taskId).first();
  return !!t;
}

/** GET /api/tasks/:id/checklist — list items in order. */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tasks_view');
  if (auth instanceof Response) return auth;
  try {
    const taskId = params.id as string;
    const { results } = await env.DB.prepare(
      `SELECT * FROM task_checklist_items WHERE task_id = ? ORDER BY position ASC, created_at ASC`
    ).bind(taskId).all<Row>();
    return jsonOk((results || []).map(serializeTaskChecklistItem));
  } catch (err) {
    return serverError(err);
  }
};

/** POST /api/tasks/:id/checklist — add an item. Body: { text }. */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tasks_edit');
  if (auth instanceof Response) return auth;
  try {
    const taskId = params.id as string;
    if (!(await ensureTask(env, taskId))) return jsonError('Task not found', 404);

    const data = (await request.json()) as Record<string, unknown>;
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text) return jsonError('Item text is required', 400);

    const maxRow = await env.DB.prepare(
      `SELECT COALESCE(MAX(position), -1) AS max_pos FROM task_checklist_items WHERE task_id = ?`
    ).bind(taskId).first<{ max_pos: number }>();
    const position = (maxRow?.max_pos ?? -1) + 1;

    const id = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      `INSERT INTO task_checklist_items (id, task_id, text, is_done, position, created_by, created_at)
       VALUES (?, ?, ?, 0, ?, ?, ?)`
    ).bind(id, taskId, text, position, auth.id, now).run();

    const row = await env.DB.prepare('SELECT * FROM task_checklist_items WHERE id = ?').bind(id).first<Row>();
    return jsonOk(serializeTaskChecklistItem(row as Row), 201);
  } catch (err) {
    return serverError(err);
  }
};

/** PUT /api/tasks/:id/checklist — update an item. Body: { itemId, done?, text? }. */
export const onRequestPut: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tasks_edit');
  if (auth instanceof Response) return auth;
  try {
    const taskId = params.id as string;
    const data = (await request.json()) as Record<string, unknown>;
    const itemId = typeof data.itemId === 'string' ? data.itemId : '';
    if (!itemId) return jsonError('itemId is required', 400);

    const existing = await env.DB.prepare(
      'SELECT * FROM task_checklist_items WHERE id = ? AND task_id = ?'
    ).bind(itemId, taskId).first<Row>();
    if (!existing) return jsonError('Checklist item not found', 404);

    const now = Math.floor(Date.now() / 1000);
    const nextText = typeof data.text === 'string' && data.text.trim()
      ? data.text.trim()
      : (existing.text as string);
    const nextDone = typeof data.done === 'boolean' ? data.done : Number(existing.is_done) === 1;
    const completedAt = nextDone ? (Number(existing.is_done) === 1 ? existing.completed_at : now) : null;
    const completedBy = nextDone ? (Number(existing.is_done) === 1 ? existing.completed_by : auth.id) : null;

    await env.DB.prepare(
      `UPDATE task_checklist_items SET text = ?, is_done = ?, completed_at = ?, completed_by = ? WHERE id = ?`
    ).bind(nextText, nextDone ? 1 : 0, completedAt, completedBy, itemId).run();

    const row = await env.DB.prepare('SELECT * FROM task_checklist_items WHERE id = ?').bind(itemId).first<Row>();
    return jsonOk(serializeTaskChecklistItem(row as Row));
  } catch (err) {
    return serverError(err);
  }
};

/** DELETE /api/tasks/:id/checklist — remove an item. Body: { itemId }. */
export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tasks_edit');
  if (auth instanceof Response) return auth;
  try {
    const taskId = params.id as string;
    const data = (await request.json()) as Record<string, unknown>;
    const itemId = typeof data.itemId === 'string' ? data.itemId : '';
    if (!itemId) return jsonError('itemId is required', 400);

    const existing = await env.DB.prepare(
      'SELECT id FROM task_checklist_items WHERE id = ? AND task_id = ?'
    ).bind(itemId, taskId).first();
    if (!existing) return jsonError('Checklist item not found', 404);

    await env.DB.prepare('DELETE FROM task_checklist_items WHERE id = ?').bind(itemId).run();
    return jsonOk({ success: true });
  } catch (err) {
    return serverError(err);
  }
};
