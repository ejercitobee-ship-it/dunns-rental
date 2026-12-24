import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../../../lib/session';
import { logActivityStmt } from '../../../../lib/activity';
import { settleInstallment, planIsSettled } from '../../../../lib/payment-plan-math';

/**
 * PUT /api/payment-plans/:id/installments/:instId — mark an installment paid/missed.
 *
 * This is the payment plan TRACKER: it never creates income or changes rent owed.
 * A paidAmount smaller than what is still due is a part payment: the installment
 * stays pending and remembers the running total collected, so the balance due
 * is visible and the rest can be recorded later. Leave paidAmount out to pay
 * the full balance.
 */
export const onRequestPut: PagesFunction<Env> = async (context) => {
  const { env, request, params } = context;
  const auth = await requirePermission(env, request, 'rents_edit');
  if (auth instanceof Response) return auth;

  try {
    const planId = params.id as string;
    const instId = params.instId as string;
    const body = await request.json() as {
      status: 'paid' | 'missed' | 'pending';
      paidDate?: string;
      paidAmount?: number;
      notes?: string;
    };

    if (!['paid', 'missed', 'pending'].includes(body.status)) {
      return jsonError('status must be paid, missed, or pending', 400);
    }

    const existing = await env.DB.prepare(
      'SELECT amount, status, paid_amount FROM payment_plan_installments WHERE id = ? AND plan_id = ?'
    ).bind(instId, planId).first<{ amount: number; status: string; paid_amount: number | null }>();
    if (!existing) return jsonError('Installment not found', 404);

    const sets: string[] = ['updated_at = unixepoch()'];
    const binds: unknown[] = [];
    let outcome: { status: string; paidAmount: number | null; balance: number } = {
      status: body.status, paidAmount: null, balance: 0,
    };

    if (body.status === 'paid') {
      // Money already collected toward this installment (only a pending one can
      // carry a running total from earlier part payments).
      const already = existing.status === 'pending' ? (existing.paid_amount ?? 0) : 0;
      const balance = Math.max(0, existing.amount - already);
      const adding = body.paidAmount === undefined || body.paidAmount === null ? balance : Number(body.paidAmount);
      if (!Number.isFinite(adding) || adding <= 0) return jsonError('Enter an amount greater than zero', 400);
      const settled = settleInstallment(existing.amount, already + adding);
      sets.push('status = ?', 'paid_amount = ?');
      binds.push(settled.status, settled.paidAmount);
      if (settled.status === 'paid') {
        sets.push('paid_date = ?');
        binds.push(body.paidDate || new Date().toISOString().slice(0, 10));
      } else {
        // Part payment: not fully paid, so there is no "paid on" date yet.
        sets.push('paid_date = NULL');
      }
      outcome = {
        status: settled.status,
        paidAmount: settled.paidAmount,
        balance: Math.max(0, Math.round((existing.amount - settled.paidAmount) * 100) / 100),
      };
    } else if (body.status === 'pending') {
      // Undo: back to unpaid, clearing the collected-so-far record.
      sets.push('status = ?', 'paid_date = NULL', 'paid_amount = NULL');
      binds.push('pending');
    } else {
      // Missed. A paid installment being marked missed starts over; a pending one
      // keeps any part payment already recorded.
      sets.push('status = ?');
      binds.push('missed');
      if (existing.status === 'paid') sets.push('paid_date = NULL', 'paid_amount = NULL');
    }
    if (body.notes !== undefined) { sets.push('notes = ?'); binds.push(body.notes); }

    binds.push(instId, planId);
    const { meta } = await env.DB.prepare(
      `UPDATE payment_plan_installments SET ${sets.join(', ')} WHERE id = ? AND plan_id = ?`
    ).bind(...binds).run();

    if (!meta?.changes) return jsonError('Installment not found', 404);

    const instInfo = await env.DB.prepare(
      `SELECT i.installment_number, i.amount, pp.tenant_id, t.first_name, t.last_name
         FROM payment_plan_installments i
         JOIN payment_plans pp ON pp.id = i.plan_id
         LEFT JOIN tenants t ON t.id = pp.tenant_id
        WHERE i.id = ?`
    ).bind(instId).first<{ installment_number: number; amount: number; tenant_id: string | null; first_name: string | null; last_name: string | null }>();

    await logActivityStmt(env.DB, auth, {
      module: 'finances',
      action: outcome.status === 'pending' && body.status === 'paid'
        ? `Recorded a part payment on installment #${instInfo?.installment_number || '?'}`
        : `Marked installment #${instInfo?.installment_number || '?'} as ${body.status}`,
      targetType: 'payment-plans',
      targetId: planId,
      tenantId: instInfo?.tenant_id || undefined,
      targetName: instInfo ? [instInfo.first_name, instInfo.last_name].filter(Boolean).join(' ') : undefined,
      description: instInfo ? `$${instInfo.amount.toFixed(2)} installment` : undefined,
      newValues: { status: body.status, paidDate: body.paidDate, paidAmount: body.paidAmount },
    }).run();

    // Auto-complete only when every installment is paid AND what was collected
    // covers the plan total. Anything less reopens a completed plan.
    const plan = await env.DB.prepare('SELECT total_amount FROM payment_plans WHERE id = ?')
      .bind(planId).first<{ total_amount: number }>();
    const { results: all } = await env.DB.prepare(
      'SELECT status, amount, paid_amount FROM payment_plan_installments WHERE plan_id = ?'
    ).bind(planId).all<{ status: string; amount: number; paid_amount: number | null }>();

    if (plan && planIsSettled(plan.total_amount, all || [])) {
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE payment_plans SET status = 'completed', updated_at = unixepoch() WHERE id = ? AND status = 'active'`
        ).bind(planId),
        logActivityStmt(env.DB, auth, {
          module: 'finances',
          action: 'Payment plan auto-completed (all installments paid)',
          targetType: 'payment-plans',
          targetId: planId,
          tenantId: instInfo?.tenant_id || undefined,
          targetName: instInfo ? [instInfo.first_name, instInfo.last_name].filter(Boolean).join(' ') : undefined,
        }),
      ]);
    } else {
      await env.DB.prepare(
        `UPDATE payment_plans SET status = 'active', updated_at = unixepoch() WHERE id = ? AND status = 'completed'`
      ).bind(planId).run();
    }

    return jsonOk({ success: true, data: outcome });
  } catch (err) {
    return serverError(err);
  }
};
