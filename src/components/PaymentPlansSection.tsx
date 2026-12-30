import { useEffect, useMemo, useState } from 'react';
import { FileText, Download, CheckCircle, XCircle, Clock, AlertCircle, DollarSign, Plus, Pencil } from 'lucide-react';
import { Card, CardContent } from './ui/Card';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Modal } from './ui/Modal';
import { TextInput } from './ui/FormField';
import { paymentPlansApi, type PaymentPlan, type PaymentPlanInstallment } from '../lib/api';
import { buildInstallments, inferFrequency, installmentBalance, isPartialInstallment, planCollected, type PlanFrequency } from '../lib/paymentPlan';
import { InstallmentScheduleEditor, type ScheduleRow } from './InstallmentScheduleEditor';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatCurrency, formatDate, todayLocalDate } from '../lib/utils';

const statusConfig: Record<string, { label: string; color: 'success' | 'warning' | 'destructive' | 'default'; icon: typeof CheckCircle }> = {
  active: { label: 'Active', color: 'default', icon: Clock },
  completed: { label: 'Completed', color: 'success', icon: CheckCircle },
  defaulted: { label: 'Defaulted', color: 'destructive', icon: XCircle },
  cancelled: { label: 'Cancelled', color: 'warning', icon: AlertCircle },
};

const instStatusBadge: Record<string, { label: string; color: 'success' | 'warning' | 'destructive' }> = {
  paid: { label: 'Paid', color: 'success' },
  pending: { label: 'Pending', color: 'warning' },
  missed: { label: 'Missed', color: 'destructive' },
};

interface Props {
  tenantId: string;
}

export function PaymentPlansSection({ tenantId }: Props) {
  const { showToast } = useToast();
  const { hasPermission } = useAuth();
  const { leases, properties, units } = useApp();
  const canEdit = hasPermission('rents_edit');

  const [plans, setPlans] = useState<PaymentPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [payingInst, setPayingInst] = useState<{ planId: string; inst: PaymentPlanInstallment } | null>(null);
  const [payingAmount, setPayingAmount] = useState('');
  const [payingLoading, setPayingLoading] = useState(false);

  // Create / edit plan form
  const [showCreate, setShowCreate] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // When editing a plan that already has a paid installment, the amount and
  // schedule are locked; only the reason and notes can change.
  const [editingLocked, setEditingLocked] = useState(false);
  const [createLeaseId, setCreateLeaseId] = useState('');
  const [createAmount, setCreateAmount] = useState('');
  const [createReason, setCreateReason] = useState('');
  const [createNotes, setCreateNotes] = useState('');
  const [createInstCount, setCreateInstCount] = useState('3');
  const [createFrequency, setCreateFrequency] = useState<PlanFrequency>('monthly');
  const [createStartDate, setCreateStartDate] = useState(todayLocalDate());
  // The live schedule from the editor (generated dates, any edited by hand).
  const [schedule, setSchedule] = useState<ScheduleRow[]>([]);
  // When editing, seed the editor with the plan's saved due dates.
  const [editInitial, setEditInitial] = useState<ScheduleRow[] | undefined>(undefined);
  const [creating, setCreating] = useState(false);

  // This tenant's leases a plan can hang off (active or pending).
  const tenantLeases = useMemo(
    () =>
      (leases as any[]).filter(
        (l) => (l.status === 'active' || l.status === 'pending') && (l.tenantIds ?? []).includes(tenantId),
      ),
    [leases, tenantId],
  );

  const leaseLabel = (lease: any): string => {
    const prop = lease.propertyId ? (properties as any[]).find((p) => p.id === lease.propertyId) : null;
    const unit = lease.unitId ? (units as any[]).find((u) => u.id === lease.unitId) : null;
    const loc = [prop?.name || prop?.address, unit ? `Unit ${unit.unitNumber}` : ''].filter(Boolean).join(', ');
    return `${loc || 'Lease'} (${formatCurrency(lease.monthlyRent)}/mo)`;
  };

  const reload = () => {
    paymentPlansApi.list({ tenantId })
      .then(setPlans)
      .catch((err: any) => showToast(err.message || 'Failed to load payment plans', 'error'))
      .finally(() => setLoading(false));
  };

  useEffect(() => { reload(); }, [tenantId]);

  function openCreate() {
    setEditingId(null);
    setEditingLocked(false);
    setCreateLeaseId(tenantLeases.length === 1 ? tenantLeases[0].id : '');
    setCreateAmount('');
    setCreateReason('');
    setCreateNotes('');
    setCreateInstCount('3');
    setCreateFrequency('monthly');
    setCreateStartDate(todayLocalDate());
    setSchedule([]);
    setEditInitial(undefined);
    setShowCreate(true);
  }

  function openEdit(plan: PaymentPlan) {
    const insts = plan.installments || [];
    const locked = insts.some(i => i.status === 'paid');
    setEditingId(plan.id);
    setEditingLocked(locked);
    setCreateLeaseId(plan.lease_id || '');
    setCreateAmount(String(plan.total_amount));
    setCreateReason(plan.reason || '');
    setCreateNotes(plan.notes || '');
    setCreateInstCount(String(plan.num_installments));
    setCreateFrequency(inferFrequency(insts));
    setCreateStartDate(plan.start_date);
    const seed: ScheduleRow[] = insts.map(i => ({ dueDate: i.due_date, amount: i.amount }));
    setSchedule(seed);
    setEditInitial(seed.length ? seed : undefined);
    setShowCreate(true);
  }

  // Prefer the edited schedule when it matches the chosen count and every date
  // is filled; otherwise fall back to a freshly generated schedule.
  const pickSchedule = (total: number, count: number): ScheduleRow[] =>
    schedule.length === count && schedule.every(r => r.dueDate)
      ? schedule
      : buildInstallments(total, count, createStartDate, createFrequency);

  async function handleSave() {
    if (editingId) {
      // Editing an existing plan.
      setCreating(true);
      try {
        if (editingLocked) {
          // A payment exists: only reason/notes may change.
          await paymentPlansApi.update(editingId, {
            reason: createReason || '',
            notes: createNotes || '',
          });
        } else {
          const total = parseFloat(createAmount);
          const count = parseInt(createInstCount, 10);
          if (isNaN(total) || total <= 0 || isNaN(count) || count < 1 || count > 24) {
            showToast('Invalid amount or installment count', 'error');
            setCreating(false);
            return;
          }
          await paymentPlansApi.update(editingId, {
            reason: createReason || '',
            notes: createNotes || '',
            totalAmount: total,
            installments: pickSchedule(total, count),
          });
        }
        showToast('Payment plan updated', 'success');
        setShowCreate(false);
        reload();
      } catch (err: any) {
        showToast(err.message || 'Failed to update payment plan', 'error');
      } finally {
        setCreating(false);
      }
      return;
    }

    if (!createLeaseId || !createAmount || !createInstCount) {
      showToast('Please fill in the lease, amount, and number of installments', 'error');
      return;
    }
    const total = parseFloat(createAmount);
    const count = parseInt(createInstCount, 10);
    if (isNaN(total) || total <= 0 || isNaN(count) || count < 1 || count > 24) {
      showToast('Invalid amount or installment count', 'error');
      return;
    }

    const installments = pickSchedule(total, count);
    setCreating(true);
    try {
      await paymentPlansApi.create({
        leaseId: createLeaseId,
        tenantId,
        totalAmount: total,
        reason: createReason || undefined,
        notes: createNotes || undefined,
        frequency: createFrequency,
        installments,
      });
      showToast('Payment plan created', 'success');
      setShowCreate(false);
      reload();
    } catch (err: any) {
      showToast(err.message || 'Failed to create payment plan', 'error');
    } finally {
      setCreating(false);
    }
  }

  const handleRecordPayment = async () => {
    if (!payingInst) return;
    setPayingLoading(true);
    try {
      const today = new Date().toISOString().slice(0, 10);
      const amt = parseFloat(payingAmount);
      if (!Number.isFinite(amt) || amt <= 0) {
        showToast('Enter the amount received', 'error');
        setPayingLoading(false);
        return;
      }
      const result = await paymentPlansApi.updateInstallment(payingInst.planId, payingInst.inst.id, {
        status: 'paid',
        paidDate: today,
        paidAmount: amt,
      });
      showToast(
        result.status === 'paid'
          ? `Installment #${payingInst.inst.installment_number} marked as paid`
          : `Part payment recorded. ${formatCurrency(result.balance)} still due on installment #${payingInst.inst.installment_number}`,
        'success',
      );
      setPayingInst(null);
      reload();
    } catch (err: any) {
      showToast(err.message || 'Failed to record payment', 'error');
    } finally {
      setPayingLoading(false);
    }
  };

  // Undo a mistakenly marked installment. Reverts it to pending (clearing the
  // collected-on record); no income was created by marking it paid, so there is
  // nothing to reverse on the money side.
  const handleUndoInstallment = async (planId: string, inst: PaymentPlanInstallment) => {
    try {
      await paymentPlansApi.updateInstallment(planId, inst.id, { status: 'pending' });
      showToast(`Installment #${inst.installment_number} set back to unpaid`, 'success');
      reload();
    } catch (err: any) {
      showToast(err.message || 'Failed to undo', 'error');
    }
  };

  if (loading) return null;

  const canCreate = canEdit && tenantLeases.length > 0;

  return (
    <Card>
      <CardContent className="p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-ink flex items-center gap-2">
            <FileText className="h-4 w-4 text-faint" /> Payment Plans
          </h3>
          {canCreate && (
            <Button size="sm" onClick={openCreate}>
              <Plus className="h-3.5 w-3.5 mr-1" /> New plan
            </Button>
          )}
        </div>

        {plans.length === 0 ? (
          <p className="text-sm text-muted">
            {canEdit && tenantLeases.length === 0
              ? 'No active lease to attach a payment plan to.'
              : 'No payment plans for this tenant yet.'}
          </p>
        ) : (
          <div className="space-y-4">
            {plans.map(plan => {
              const cfg = statusConfig[plan.status] || statusConfig.active;
              const installments: PaymentPlanInstallment[] = plan.installments || [];
              const paidCount = installments.filter(i => i.status === 'paid').length;
              const remaining = Math.max(0, plan.total_amount - planCollected(installments));
              const progress = installments.length > 0 ? (paidCount / installments.length) * 100 : 0;

              return (
                <div key={plan.id} className="border border-line rounded-lg p-4">
                  <div className="flex items-start justify-between mb-3">
                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <span className="font-semibold">{formatCurrency(plan.total_amount)}</span>
                        <Badge variant={cfg.color}>{cfg.label}</Badge>
                      </div>
                      {plan.reason && (
                        <p className="text-sm text-muted">{plan.reason}</p>
                      )}
                      <p className="text-xs text-muted mt-1">
                        {plan.num_installments} installments starting {formatDate(plan.start_date)}
                        {plan.created_by_name && <> &middot; Created by {plan.created_by_name}</>}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {canEdit && plan.status === 'active' && (
                        <Button variant="outline" size="sm" onClick={() => openEdit(plan)}>
                          <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => window.open(paymentPlansApi.pdfUrl(plan.id), '_blank')}
                      >
                        <Download className="h-3.5 w-3.5 mr-1" /> PDF
                      </Button>
                    </div>
                  </div>

                  <div className="mb-3">
                    <div className="flex items-center justify-between text-xs text-muted mb-1">
                      <span>{paidCount} of {installments.length} paid</span>
                      <span>{formatCurrency(remaining)} remaining</span>
                    </div>
                    <div className="w-full bg-muted/20 rounded-full h-1.5">
                      <div
                        className="bg-primary rounded-full h-1.5 transition-all"
                        style={{ width: `${progress}%` }}
                      />
                    </div>
                  </div>

                  {installments.length > 0 && (
                    <div className="border-t border-line pt-2">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="text-xs text-muted">
                            <th className="text-left font-medium py-1">#</th>
                            <th className="text-left font-medium py-1">Due Date</th>
                            <th className="text-right font-medium py-1">Amount</th>
                            <th className="text-right font-medium py-1">Status</th>
                            {plan.status === 'active' && <th className="text-right font-medium py-1 w-24"></th>}
                          </tr>
                        </thead>
                        <tbody>
                          {installments.map(inst => {
                            const ic = instStatusBadge[inst.status] || instStatusBadge.pending;
                            return (
                              <tr key={inst.id} className="border-t border-line/50">
                                <td className="py-1.5 text-muted">{inst.installment_number}</td>
                                <td className="py-1.5">{formatDate(inst.due_date)}</td>
                                <td className="py-1.5 text-right">{formatCurrency(inst.amount)}</td>
                                <td className="py-1.5 text-right">
                                  {isPartialInstallment(inst) ? (
                                    <div className="flex flex-col items-end gap-0.5">
                                      <Badge variant="warning" className="text-xs">Partial</Badge>
                                      <span className="text-[11px] text-muted">{formatCurrency(inst.paid_amount ?? 0)} paid, {formatCurrency(installmentBalance(inst))} due</span>
                                    </div>
                                  ) : (
                                    <Badge variant={ic.color} className="text-xs">{ic.label}</Badge>
                                  )}
                                </td>
                                {plan.status === 'active' && (
                                  <td className="py-1.5 text-right">
                                    {inst.status === 'pending' && (
                                      <Button
                                        variant="outline"
                                        size="sm"
                                        className="text-xs h-6 px-2"
                                        onClick={() => { setPayingInst({ planId: plan.id, inst }); setPayingAmount(String(installmentBalance(inst))); }}
                                      >
                                        <DollarSign className="h-3 w-3 mr-0.5" /> Pay
                                      </Button>
                                    )}
                                    {(inst.status === 'paid' || isPartialInstallment(inst)) && canEdit && (
                                      <button
                                        type="button"
                                        className="text-xs font-medium text-muted hover:text-ink px-2 py-1"
                                        onClick={() => handleUndoInstallment(plan.id, inst)}
                                        title="Set this installment back to unpaid"
                                      >
                                        Undo
                                      </button>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>

      {/* Create / edit payment plan modal */}
      <Modal isOpen={showCreate} onClose={() => !creating && setShowCreate(false)} title={editingId ? 'Edit Payment Plan' : 'New Payment Plan'} size="lg">
        <div className="space-y-4">
          {!editingId && tenantLeases.length > 1 && (
            <div>
              <label className="block text-sm font-medium mb-1">Lease *</label>
              <select
                value={createLeaseId}
                onChange={e => setCreateLeaseId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border bg-background text-sm"
              >
                <option value="">Select a lease...</option>
                {tenantLeases.map((lease) => (
                  <option key={lease.id} value={lease.id}>{leaseLabel(lease)}</option>
                ))}
              </select>
            </div>
          )}
          {!editingId && tenantLeases.length === 1 && (
            <p className="text-sm text-muted">Lease: {leaseLabel(tenantLeases[0])}</p>
          )}

          {editingLocked && (
            <div className="bg-warning-soft border border-warning/30 rounded-lg p-3 text-sm text-ink">
              A payment has already been recorded, so the amount and schedule are locked. You can still update the reason and notes. To change the amount or schedule, cancel this plan and create a new one.
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <TextInput
              label="Total Amount *"
              name="ppTotal"
              type="number"
              step="0.01"
              min="0"
              value={createAmount}
              onChange={e => setCreateAmount(e.target.value)}
              placeholder="e.g. 3000.00"
              disabled={editingLocked}
            />
            <TextInput
              label="Number of Installments *"
              name="ppCount"
              type="number"
              min="1"
              max="24"
              value={createInstCount}
              onChange={e => setCreateInstCount(e.target.value)}
              disabled={editingLocked}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1">Frequency *</label>
              <select
                value={createFrequency}
                onChange={e => setCreateFrequency(e.target.value as PlanFrequency)}
                disabled={editingLocked}
                className="w-full px-3 py-2 rounded-lg border bg-background text-sm disabled:opacity-50"
              >
                <option value="monthly">Monthly</option>
                <option value="weekly">Weekly</option>
                <option value="daily">Daily</option>
              </select>
            </div>
            <TextInput
              label="Start Date *"
              name="ppStart"
              type="date"
              value={createStartDate}
              onChange={e => setCreateStartDate(e.target.value)}
              disabled={editingLocked}
            />
          </div>

          <TextInput
            label="Reason"
            name="ppReason"
            value={createReason}
            onChange={e => setCreateReason(e.target.value)}
            placeholder="e.g. Past due rent from Sept and Oct 2026"
          />

          <TextInput
            label="Notes"
            name="ppNotes"
            value={createNotes}
            onChange={e => setCreateNotes(e.target.value)}
            placeholder="Internal notes (not shown on PDF)"
          />

          {createAmount && createInstCount && parseInt(createInstCount, 10) > 0 && (
            <InstallmentScheduleEditor
              key={editingId ?? 'new'}
              totalAmount={parseFloat(createAmount || '0')}
              count={parseInt(createInstCount, 10)}
              startDate={createStartDate}
              frequency={createFrequency}
              initial={editInitial}
              disabled={editingLocked}
              onChange={setSchedule}
            />
          )}
        </div>

        <div className="flex justify-end gap-2 mt-6">
          <Button variant="outline" onClick={() => setShowCreate(false)} disabled={creating}>Cancel</Button>
          <Button onClick={handleSave} disabled={creating || (!editingId && !createLeaseId)}>
            {creating ? 'Saving...' : editingId ? 'Save Changes' : 'Create Plan'}
          </Button>
        </div>
      </Modal>

      <Modal isOpen={!!payingInst} onClose={() => setPayingInst(null)} title="Record Installment Payment" size="sm">
        {payingInst && (
          <div className="space-y-4">
            <p className="text-sm text-muted">
              Installment #{payingInst.inst.installment_number}: {formatCurrency(payingInst.inst.amount)} due {formatDate(payingInst.inst.due_date)}.
              {' '}{formatCurrency(installmentBalance(payingInst.inst))} still due.
            </p>
            <TextInput
              label="Amount received"
              type="number"
              step="0.01"
              min="0"
              value={payingAmount}
              onChange={e => setPayingAmount(e.target.value)}
            />
            <p className="text-xs text-muted">
              This updates the payment plan tracker only. It does not record income: record the actual payment in Record Payment. Less than what is due is saved as a part payment.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setPayingInst(null)}>Cancel</Button>
              <Button onClick={handleRecordPayment} disabled={payingLoading}>{payingLoading ? 'Saving...' : 'Save'}</Button>
            </div>
          </div>
        )}
      </Modal>
    </Card>
  );
}
