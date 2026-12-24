import type { PagesFunction } from '@cloudflare/workers-types';
import { type Env, requirePermission, jsonOk, jsonError, serverError } from '../../lib/session';
import { serializeExpense } from '../../lib/serializers';
import { logActivityStmt } from '../../lib/activity';
import { getManagementUserIds, notifyMultiple } from '../../lib/notify';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'finances_view');
  if (auth instanceof Response) return auth;

  try {
    const { results } = await env.DB.prepare(
      'SELECT * FROM expenses ORDER BY created_at DESC'
    ).all();
    return jsonOk({ success: true, data: (results || []).map(serializeExpense) });
  } catch (err) {
    return serverError(err);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requirePermission(env, request, 'finances_expenses');
  if (auth instanceof Response) return auth;

  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (!body.category || body.amount === undefined || !body.date || !body.description) {
      return jsonError('Category, amount, date and description are required', 400);
    }
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return jsonError('Amount must be a positive number', 400);
    }

    const id = crypto.randomUUID();
    const capitalProjectId = body.capitalProjectId ?? null;
    const expenseType = capitalProjectId ? 'capital' : (body.expenseType ?? null);
    const recoveryYears = body.recoveryYears != null ? Number(body.recoveryYears) : null;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO expenses (id, property_id, unit_id, category, amount, date, description, vendor, is_recurring, recurring_frequency, interest_amount, tier, payment_account, expense_type, classification_status, capital_project_id, recovery_years, user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
        .bind(
          id,
          body.propertyId ?? null,
          body.unitId ?? null,
          body.category,
          body.amount,
          body.date,
          body.description,
          body.vendor ?? null,
          body.isRecurring ? 1 : 0,
          body.recurringFrequency ?? null,
          body.interestAmount ?? null,
          body.tier ?? null,
          body.paymentAccount ?? null,
          expenseType,
          body.classificationStatus ?? 'confirmed',
          capitalProjectId,
          recoveryYears,
          auth.id
        ),
      logActivityStmt(env.DB, auth, {
        module: 'finances',
        action: 'Created an expense',
        targetType: 'expenses',
        targetId: id,
        targetName: String(body.description),
        propertyId: (body.propertyId as string) || undefined,
        unitId: (body.unitId as string) || undefined,
        newValues: { category: body.category, amount: body.amount, date: body.date, description: body.description, vendor: body.vendor },
      }),
    ]);

    const row = await env.DB.prepare('SELECT * FROM expenses WHERE id = ?').bind(id).first();
    if (amount >= 500) {
      context.waitUntil(
        getManagementUserIds(env, auth.id).then(userIds =>
          notifyMultiple(env, userIds.map(uid => ({
            userId: uid,
            type: 'expense',
            category: 'expense_created',
            priority: amount >= 2500 ? 'important' as const : 'normal' as const,
            title: 'Expense recorded',
            message: `$${amount} ${body.category}: ${body.description}`,
            entityType: 'expenses',
            entityId: id,
            route: '/finances',
          })))
        ).catch(() => {})
      );
    }
    return jsonOk({ success: true, data: serializeExpense(row as Record<string, unknown>) }, 201);
  } catch (err) {
    return serverError(err);
  }
};
