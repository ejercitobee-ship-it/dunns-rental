import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../lib/session';
import { serializePayment, serializeAllocation } from '../../lib/serializers';
import { syncRentSheet } from '../../lib/sheets';
import { deleteDriveFile } from '../../lib/google';
import { logActivityStmt, ACTIVITY_LOGGED_HEADER } from '../../lib/activity';
import { recomputeLateFeeStatus } from '../../lib/late-fees';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'rents_view');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const [row, allocRows] = await Promise.all([
      env.DB.prepare('SELECT * FROM rent_payments WHERE id = ?').bind(id).first(),
      env.DB.prepare('SELECT * FROM payment_allocations WHERE payment_id = ? ORDER BY year, month').bind(id).all(),
    ]);
    if (!row) return jsonError('Payment not found', 404);
    const allocs = (allocRows?.results || []).map(serializeAllocation);
    return jsonOk({ success: true, data: { ...serializePayment(row as Record<string, unknown>), allocations: allocs } });
  } catch (err) {
    return serverError(err);
  }
};

export const onRequestPut: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'rents_edit');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;
    const before = await env.DB.prepare('SELECT * FROM rent_payments WHERE id = ?').bind(id).first<Record<string, unknown>>();
    if (!before) return jsonError('Payment not found', 404);

    const body = (await request.json()) as Record<string, unknown>;
    // lease_id is NOT NULL: reject a payment with no lease here rather than
    // letting D1 raise a raw constraint error.
    if (!body.leaseId) return jsonError('A lease is required', 400);
    if (body.amount === undefined || body.amount === null) {
      return jsonError('Amount is required', 400);
    }
    // month and year are nullable columns, so without this check a payment
    // could be updated to have neither. serializePayment then returns
    // month: null typed as number, paymentsForMonth never matches it on any
    // month, and the payment sits in the database invisible on every screen.
    if (body.month === undefined || body.month === null) {
      return jsonError('Month is required', 400);
    }
    if (body.year === undefined || body.year === null) {
      return jsonError('Year is required', 400);
    }

    const stmts = [
      env.DB.prepare(
        `UPDATE rent_payments SET
          lease_id = ?, paid_by_tenant_id = ?, amount = ?, due_date = ?, paid_date = ?,
          received_date = ?, status = ?, month = ?, year = ?, payment_method = ?,
          uploaded_by = ?, uploaded_at = ?, notes = ?, updated_at = unixepoch()
         WHERE id = ?`
      )
        .bind(
          body.leaseId,
          body.paidByTenantId ?? null,
          body.amount,
          body.dueDate ?? null,
          body.paidDate ?? null,
          body.receivedDate ?? null,
          body.status ?? 'pending',
          body.month,
          body.year,
          body.paymentMethod ?? null,
          body.uploadedBy ?? null,
          body.uploadedAt ?? null,
          body.notes ?? null,
          id
        ),
      logActivityStmt(env.DB, auth, {
        module: 'finances',
        action: 'Updated a rent payment',
        targetType: 'payments',
        targetId: id,
        description: `$${body.amount} for ${body.month}/${body.year}`,
        previousValues: { amount: before.amount, status: before.status, month: before.month, year: before.year },
        newValues: { amount: body.amount, status: body.status ?? 'pending', month: body.month, year: body.year },
      }),
    ];

    // Replace allocations if provided.
    const allocations = body.allocations as Array<{ month: number; year: number; amount: number; type?: string }> | undefined;
    if (Array.isArray(allocations)) {
      // Delete existing allocations, then insert new ones.
      stmts.push(
        env.DB.prepare('DELETE FROM payment_allocations WHERE payment_id = ?').bind(id)
      );
      const paymentAmount = Number(body.amount);
      let allocTotal = 0;
      for (const alloc of allocations) {
        if (!Number.isFinite(alloc.amount) || alloc.amount <= 0) continue;
        allocTotal += alloc.amount;
        stmts.push(
          env.DB.prepare(
            `INSERT INTO payment_allocations (id, payment_id, lease_id, month, year, amount, type)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            crypto.randomUUID(),
            id,
            body.leaseId,
            alloc.month,
            alloc.year,
            alloc.amount,
            alloc.type === 'late_fee' ? 'late_fee' : 'rent'
          )
        );
      }
      if (Math.round(allocTotal * 100) > Math.round(paymentAmount * 100)) {
        return jsonError('Allocation total cannot exceed payment amount', 400);
      }
    }

    // Late fees this payment covered BEFORE the edit. If the edit removes or
    // moves a late_fee allocation, or flips the payment between pending and
    // paid, that fee's status has to be re-derived too.
    const { results: oldLateFeeAllocs } = await env.DB.prepare(
      "SELECT DISTINCT lease_id, month, year FROM payment_allocations WHERE payment_id = ? AND type = 'late_fee'"
    ).bind(id).all<{ lease_id: string; month: number; year: number }>();

    await env.DB.batch(stmts);

    // Re-derive every touched late fee from what is actually collected now. This
    // sums ALL paid late_fee allocations for the fee, so several partial
    // payments add up to Paid instead of each being judged on its own.
    const { results: newLateFeeAllocs } = await env.DB.prepare(
      "SELECT DISTINCT lease_id, month, year FROM payment_allocations WHERE payment_id = ? AND type = 'late_fee'"
    ).bind(id).all<{ lease_id: string; month: number; year: number }>();
    const touched = new Map<string, { lease_id: string; month: number; year: number }>();
    for (const a of [...(oldLateFeeAllocs || []), ...(newLateFeeAllocs || [])]) {
      touched.set(`${a.lease_id}|${a.month}|${a.year}`, a);
    }
    for (const a of touched.values()) {
      await recomputeLateFeeStatus(env, a.lease_id, a.month, a.year);
    }

    const [row, allocRows] = await Promise.all([
      env.DB.prepare('SELECT * FROM rent_payments WHERE id = ?').bind(id).first(),
      env.DB.prepare('SELECT * FROM payment_allocations WHERE payment_id = ? ORDER BY year, month').bind(id).all(),
    ]);
    if (!row) return jsonError('Payment not found', 404);
    syncRentSheet(context);
    const serializedAllocations = (allocRows?.results || []).map(serializeAllocation);
    return jsonOk({ success: true, data: { ...serializePayment(row as Record<string, unknown>), allocations: serializedAllocations } }, 200, { [ACTIVITY_LOGGED_HEADER]: '1' });
  } catch (err) {
    return serverError(err);
  }
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'rents_edit');
  if (auth instanceof Response) return auth;

  try {
    const id = params.id as string;

    // If this payment had an auto-generated receipt, clean it up too: remove the
    // PDF from Drive and the documents row, so a deleted payment leaves no
    // orphaned receipt behind. Best-effort on the Drive side.
    const payment = await env.DB.prepare('SELECT receipt_document_id FROM rent_payments WHERE id = ?')
      .bind(id)
      .first<{ receipt_document_id: string | null }>();
    if (payment?.receipt_document_id) {
      const doc = await env.DB.prepare('SELECT drive_file_id FROM documents WHERE id = ?')
        .bind(payment.receipt_document_id)
        .first<{ drive_file_id: string | null }>();
      if (doc?.drive_file_id) {
        try { await deleteDriveFile(env, doc.drive_file_id); } catch { /* already gone or Drive down */ }
      }
      await env.DB.prepare('DELETE FROM documents WHERE id = ?').bind(payment.receipt_document_id).run();
    }

    const paymentInfo = await env.DB.prepare('SELECT amount, month, year, status FROM rent_payments WHERE id = ?')
      .bind(id).first<{ amount: number; month: number; year: number; status: string }>();

    // Capture which late fees this payment had helped pay BEFORE we delete it,
    // so we can put each back to its true status afterwards. Deleting the
    // payment cascades its allocations away, so this must be read first.
    const { results: lateFeeAllocs } = await env.DB.prepare(
      "SELECT DISTINCT lease_id, month, year FROM payment_allocations WHERE payment_id = ? AND type = 'late_fee'"
    ).bind(id).all<{ lease_id: string; month: number; year: number }>();

    await env.DB.batch([
      env.DB.prepare('DELETE FROM rent_payments WHERE id = ?').bind(id),
      logActivityStmt(env.DB, auth, {
        module: 'finances',
        action: 'Deleted a rent payment',
        targetType: 'payments',
        targetId: id,
        description: paymentInfo ? `$${paymentInfo.amount} for ${paymentInfo.month}/${paymentInfo.year}` : undefined,
      }),
    ]);

    // The payment is gone, so any late fee it had marked paid is no longer
    // backed by collected money. Recompute each from what actually remains.
    for (const a of lateFeeAllocs || []) {
      await recomputeLateFeeStatus(env, a.lease_id, a.month, a.year);
    }

    syncRentSheet(context);
    return jsonOk({ success: true }, 200, { [ACTIVITY_LOGGED_HEADER]: '1' });
  } catch (err) {
    return serverError(err);
  }
};
