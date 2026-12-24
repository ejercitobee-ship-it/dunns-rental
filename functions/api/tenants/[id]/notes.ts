import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../lib/session';
import { logActivityStmt } from '../../../lib/activity';

interface NoteRow {
  id: string;
  tenant_id: string;
  body: string;
  created_by: string;
  created_at: number;
  updated_at: number | null;
  author_name: string | null;
}

interface AttachmentRow {
  id: string;
  note_id: string;
  name: string;
  drive_file_id: string;
  content_type: string | null;
  size: number;
  uploaded_by: string | null;
  uploaded_by_name: string | null;
  uploaded_at: number;
}

function serialize(r: NoteRow, attachments: AttachmentRow[] = []) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    body: r.body,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    authorName: r.author_name,
    attachments: attachments.map(a => ({
      id: a.id,
      name: a.name,
      driveFileId: a.drive_file_id,
      contentType: a.content_type,
      size: a.size,
      uploadedBy: a.uploaded_by,
      uploadedByName: a.uploaded_by_name,
      uploadedAt: a.uploaded_at,
    })),
  };
}

/** GET /api/tenants/:id/notes */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tenants_view');
  if (auth instanceof Response) return auth;

  try {
    const tenantId = params.id as string;
    const { results } = await env.DB.prepare(
      `SELECT n.*, u.name AS author_name
         FROM tenant_notes n
         LEFT JOIN user u ON u.id = n.created_by
        WHERE n.tenant_id = ?
        ORDER BY n.created_at DESC`
    ).bind(tenantId).all<NoteRow>();

    // Fetch attachments for all returned notes in one query, then group by note.
    let attachments: AttachmentRow[] = [];
    if (results?.length) {
      const noteIds = results.map(n => n.id);
      const placeholders = noteIds.map(() => '?').join(', ');
      const { results: attRows } = await env.DB.prepare(
        `SELECT * FROM tenant_note_attachments WHERE note_id IN (${placeholders}) ORDER BY uploaded_at`
      ).bind(...noteIds).all<AttachmentRow>();
      attachments = attRows || [];
    }
    const byNote = new Map<string, AttachmentRow[]>();
    for (const a of attachments) {
      const list = byNote.get(a.note_id) || [];
      list.push(a);
      byNote.set(a.note_id, list);
    }

    return jsonOk(results?.map(n => serialize(n, byNote.get(n.id) || [])) || []);
  } catch (err) {
    return serverError(err);
  }
};

/** POST /api/tenants/:id/notes */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tenants_edit');
  if (auth instanceof Response) return auth;

  try {
    const tenantId = params.id as string;
    const data = (await request.json()) as Record<string, unknown>;
    const body = typeof data.body === 'string' ? data.body.trim() : '';
    if (!body) return jsonError('Note body is required', 400);

    const id = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);

    const tenant = await env.DB.prepare(
      `SELECT first_name, last_name FROM tenants WHERE id = ?`
    ).bind(tenantId).first<{ first_name: string; last_name: string }>();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO tenant_notes (id, tenant_id, body, created_by, created_at) VALUES (?, ?, ?, ?, ?)`
      ).bind(id, tenantId, body, auth.id, now),
      logActivityStmt(env.DB, auth, {
        module: 'tenants',
        action: 'Added note',
        description: `Note added to ${tenant?.first_name ?? ''} ${tenant?.last_name ?? ''}`.trim(),
        targetType: 'tenant',
        targetId: tenantId,
        targetName: tenant ? `${tenant.first_name} ${tenant.last_name}` : undefined,
        tenantId,
        newValues: { body },
      }),
    ]);

    return jsonOk({
      id,
      tenantId,
      body,
      createdBy: auth.id,
      createdAt: now,
      updatedAt: null,
      authorName: auth.name || null,
      attachments: [],
    }, 201);
  } catch (err) {
    return serverError(err);
  }
};

/** PUT /api/tenants/:id/notes — body: { noteId, body } */
export const onRequestPut: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tenants_edit');
  if (auth instanceof Response) return auth;

  try {
    const tenantId = params.id as string;
    const data = (await request.json()) as Record<string, unknown>;
    const noteId = typeof data.noteId === 'string' ? data.noteId : '';
    const body = typeof data.body === 'string' ? data.body.trim() : '';
    if (!noteId || !body) return jsonError('noteId and body are required', 400);

    const existing = await env.DB.prepare(
      `SELECT body FROM tenant_notes WHERE id = ? AND tenant_id = ?`
    ).bind(noteId, tenantId).first<{ body: string }>();
    if (!existing) return jsonError('Note not found', 404);

    const now = Math.floor(Date.now() / 1000);
    const tenant = await env.DB.prepare(
      `SELECT first_name, last_name FROM tenants WHERE id = ?`
    ).bind(tenantId).first<{ first_name: string; last_name: string }>();

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE tenant_notes SET body = ?, updated_at = ? WHERE id = ?`
      ).bind(body, now, noteId),
      logActivityStmt(env.DB, auth, {
        module: 'tenants',
        action: 'Edited note',
        description: `Note edited on ${tenant?.first_name ?? ''} ${tenant?.last_name ?? ''}`.trim(),
        targetType: 'tenant',
        targetId: tenantId,
        targetName: tenant ? `${tenant.first_name} ${tenant.last_name}` : undefined,
        tenantId,
        previousValues: { body: existing.body },
        newValues: { body },
      }),
    ]);

    return jsonOk({ success: true });
  } catch (err) {
    return serverError(err);
  }
};

/** DELETE /api/tenants/:id/notes — body: { noteId } */
export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'tenants_edit');
  if (auth instanceof Response) return auth;

  try {
    const tenantId = params.id as string;
    const data = (await request.json()) as Record<string, unknown>;
    const noteId = typeof data.noteId === 'string' ? data.noteId : '';
    if (!noteId) return jsonError('noteId is required', 400);

    const existing = await env.DB.prepare(
      `SELECT body FROM tenant_notes WHERE id = ? AND tenant_id = ?`
    ).bind(noteId, tenantId).first<{ body: string }>();
    if (!existing) return jsonError('Note not found', 404);

    const tenant = await env.DB.prepare(
      `SELECT first_name, last_name FROM tenants WHERE id = ?`
    ).bind(tenantId).first<{ first_name: string; last_name: string }>();

    await env.DB.batch([
      env.DB.prepare(`DELETE FROM tenant_note_attachments WHERE note_id = ?`).bind(noteId),
      env.DB.prepare(`DELETE FROM tenant_notes WHERE id = ?`).bind(noteId),
      logActivityStmt(env.DB, auth, {
        module: 'tenants',
        action: 'Deleted note',
        description: `Note deleted from ${tenant?.first_name ?? ''} ${tenant?.last_name ?? ''}`.trim(),
        targetType: 'tenant',
        targetId: tenantId,
        targetName: tenant ? `${tenant.first_name} ${tenant.last_name}` : undefined,
        tenantId,
        previousValues: { body: existing.body },
      }),
    ]);

    return jsonOk({ success: true });
  } catch (err) {
    return serverError(err);
  }
};
