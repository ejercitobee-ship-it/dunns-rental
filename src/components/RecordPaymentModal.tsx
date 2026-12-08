import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, AlertTriangle, CheckCircle, CreditCard, Banknote, Wallet, Smartphone, Receipt, CalendarClock,
} from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { formatCurrency, formatMonthYear, todayLocalDate } from '../lib/utils';
import { documentsApi, tenantsApi, paymentPlansApi, type PaymentPlan } from '../lib/api';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { settleMonthWithCredit, leasesOwingMonth, unsettledMonths, type MonthSettlement } from '../lib/rent';
import { defaultStatusForMethod, isManuallySettled } from '../lib/paymentStatus';
import type { Lease, PaymentMethod, Property, Unit, Tenant } from '../types';

/** One row of the payments table: a single lease, a single month, settled. */
export interface LeaseMonthRow {
  lease: Lease;
  unit?: Unit;
  property?: Property;
  occupants: Tenant[];
  month: number;
  year: number;
  settlement: MonthSettlement;
}

export const paymentMethodConfig: Record<PaymentMethod, { label: string; icon: typeof CreditCard }> = {
  check: { label: 'Check', icon: Banknote },
  money_order: { label: 'Money Order', icon: Receipt },
  zelle: { label: 'Zelle', icon: Smartphone },
  venmo: { label: 'Venmo', icon: Wallet },
  cash: { label: 'Cash', icon: Banknote },
  bank_transfer: { label: 'Bank Transfer', icon: CreditCard },
  card: { label: 'Card', icon: CreditCard },
  other: { label: 'Other', icon: CreditCard },
};

interface Props {
  /** The lease-month to record against; the modal is open while this is non-null. */
  row: LeaseMonthRow | null;
  onClose: () => void;
  /** Optional hook for the parent to refresh anything not held in app state. */
  onRecorded?: () => void;
}

/**
 * The full Record Payment flow (amount, who paid, date, method, multi-month
 * allocation, apply-credit, optional late fee, proof upload). Extracted from the
 * Rent Management page so the tenant profile can offer the exact same flow
 * without a second copy drifting out of sync.
 */
export function RecordPaymentModal({ row, onClose, onRecorded }: Props) {
  const { addRentPayment, addLateFee, addIncome, rentPayments, leases, paymentAllocations } = useApp();
  const { hasPermission } = useAuth();
  const { showToast } = useToast();

  const [recordForm, setRecordForm] = useState({
    amount: '',
    paidByTenantId: '',
    receivedDate: todayLocalDate(),
    paymentMethod: 'check' as PaymentMethod,
    notes: '',
  });
  const [proofFile, setProofFile] = useState<File | null>(null);
  const proofInputRef = useRef<HTMLInputElement>(null);
  const [isRecording, setIsRecording] = useState(false);
  const isRecordingRef = useRef(false);
  const [creditBalance, setCreditBalance] = useState(0);
  const [applyCredit, setApplyCredit] = useState(false);
  const [creditAmount, setCreditAmount] = useState('');
  const [includeLateFee, setIncludeLateFee] = useState(false);
  const [lateFeeAmount, setLateFeeAmount] = useState('');
  const [allocMode, setAllocMode] = useState<'auto' | 'manual'>('auto');
  const [manualAllocations, setManualAllocations] = useState<Array<{ month: number; year: number; amount: string; due: number }>>([]);
  // Active payment plan for this lease, loaded when the modal opens. When set,
  // the office can collect a plan installment alongside the regular rent and
  // have it count as income.
  const [activePlan, setActivePlan] = useState<PaymentPlan | null>(null);
  const [includePlanPayment, setIncludePlanPayment] = useState(false);
  const [planAmount, setPlanAmount] = useState('');
  const canRecordIncome = hasPermission('finances_income');

  // Initialize the form (and fetch the tenant's credit balance) each time the
  // modal opens on a new row. recordRow is stable per-open, so this runs once.
  useEffect(() => {
    if (!row) return;
    setProofFile(null);
    if (proofInputRef.current) proofInputRef.current.value = '';
    setRecordForm({
      amount: row.settlement.balance > 0 ? String(row.settlement.balance) : '',
      paidByTenantId: row.occupants[0]?.id || '',
      receivedDate: todayLocalDate(),
      paymentMethod: 'check',
      notes: '',
    });
    setCreditBalance(0);
    setApplyCredit(false);
    setCreditAmount('');
    setIncludeLateFee(false);
    setLateFeeAmount('');
    setAllocMode('auto');
    setManualAllocations([]);
    setActivePlan(null);
    setIncludePlanPayment(false);
    setPlanAmount('');

    const tenantId = row.occupants[0]?.id;
    if (tenantId) {
      tenantsApi.getCredits(tenantId).then(res => {
        setCreditBalance(res.balance);
        if (res.balance > 0) {
          setCreditAmount(String(Math.min(res.balance, row.settlement.balance)));
        }
      }).catch(() => {});
    }

    // Load an active payment plan for this lease so the office can collect the
    // next installment alongside rent.
    paymentPlansApi.list({ leaseId: row.lease.id, status: 'active' })
      .then(plans => setActivePlan(plans[0] || null))
      .catch(() => {});
  }, [row]);

  const handleClose = () => {
    if (isRecording) return;
    setProofFile(null);
    if (proofInputRef.current) proofInputRef.current.value = '';
    onClose();
  };

  /** Build auto-apply allocations: current month balance first, then past due,
   *  then future months from the lease schedule. Returns allocations that sum
   *  to exactly `totalAmount` (or less if the lease ends before it's used up). */
  const buildAutoAllocations = (
    r: LeaseMonthRow,
    totalAmount: number,
    creditAmt: number
  ): Array<{ month: number; year: number; amount: number }> => {
    const amount = totalAmount + creditAmt;
    if (amount <= 0) return [];
    const rent = r.lease.monthlyRent || 0;
    if (rent <= 0) return [{ month: r.month, year: r.year, amount }];

    const currentBalance = r.settlement.balance;
    const allocs: Array<{ month: number; year: number; amount: number }> = [];
    let remaining = amount;

    if (currentBalance > 0 && remaining > 0) {
      const apply = Math.min(remaining, currentBalance);
      allocs.push({ month: r.month, year: r.year, amount: Math.round(apply * 100) / 100 });
      remaining = Math.round((remaining - apply) * 100) / 100;
    }

    if (remaining <= 0.005) return allocs;

    const pastDue = unsettledMonths(r.lease, rentPayments, r.month, r.year, leases, paymentAllocations)
      .filter(u => !(u.month === r.month && u.year === r.year));
    for (const pd of pastDue) {
      if (remaining <= 0.005) break;
      const apply = Math.min(remaining, pd.amount);
      allocs.push({ month: pd.month, year: pd.year, amount: Math.round(apply * 100) / 100 });
      remaining = Math.round((remaining - apply) * 100) / 100;
    }

    if (remaining <= 0.005) return allocs;

    const startYM = r.year * 12 + r.month + 1;
    for (let ym = startYM; ym < startYM + 24 && remaining > 0.005; ym++) {
      const y = Math.floor((ym - 1) / 12);
      const m = ym - y * 12;
      if (!leasesOwingMonth(leases, m, y).some(l => l.id === r.lease.id)) continue;
      const existingSettlement = settleMonthWithCredit(r.lease, rentPayments, m, y, leases, paymentAllocations);
      if (existingSettlement.balance <= 0.005) continue;
      const apply = Math.min(remaining, existingSettlement.balance);
      allocs.push({ month: m, year: y, amount: Math.round(apply * 100) / 100 });
      remaining = Math.round((remaining - apply) * 100) / 100;
    }

    if (remaining > 0.005 && allocs.length > 0) {
      allocs[allocs.length - 1].amount = Math.round((allocs[allocs.length - 1].amount + remaining) * 100) / 100;
    } else if (remaining > 0.005) {
      allocs.push({ month: r.month, year: r.year, amount: Math.round(remaining * 100) / 100 });
    }

    return allocs;
  };

  const autoAllocPreview = useMemo(() => {
    if (!row) return [];
    const cashAmount = Number(recordForm.amount) || 0;
    const creditAmt = applyCredit ? Math.min(Number(creditAmount) || 0, creditBalance) : 0;
    if (cashAmount <= 0 && creditAmt <= 0) return [];
    return buildAutoAllocations(row, cashAmount, creditAmt);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row, recordForm.amount, applyCredit, creditAmount, creditBalance, rentPayments, leases, paymentAllocations]);

  const isMultiMonth = autoAllocPreview.length > 1;

  // The next unpaid installment on the active plan, if any. Earlier installments
  // are collected through the plan's own flow; this lets the office record the
  // next one here while taking the regular rent.
  const nextPendingInstallment = useMemo(() => {
    if (!activePlan) return null;
    return [...activePlan.installments]
      .filter(i => i.status === 'pending')
      .sort((a, b) => a.installment_number - b.installment_number)[0] || null;
  }, [activePlan]);

  // Whether to offer the plan-payment section at all.
  const showPlanSection = !!activePlan && !!nextPendingInstallment && canRecordIncome;

  const handleRecordPayment = async () => {
    if (isRecordingRef.current || !row) return;

    const amount = Number(recordForm.amount);
    const creditAmt = applyCredit ? Math.min(Number(creditAmount) || 0, creditBalance) : 0;
    if ((!recordForm.amount && !creditAmt) || (Number.isNaN(amount) && !creditAmt) || (amount <= 0 && creditAmt <= 0)) {
      showToast('Enter an amount greater than zero.', 'error');
      return;
    }
    if (!recordForm.receivedDate) {
      showToast('Enter the date received.', 'error');
      return;
    }

    isRecordingRef.current = true;
    setIsRecording(true);
    try {
      const dueDate = `${row.year}-${String(row.month).padStart(2, '0')}-01`;

      if (applyCredit && creditBalance > 0) {
        const useCredit = Math.min(Number(creditAmount) || 0, creditBalance, row.settlement.balance);
        if (useCredit > 0) {
          await addRentPayment({
            leaseId: row.lease.id,
            paidByTenantId: recordForm.paidByTenantId || undefined,
            amount: useCredit,
            month: row.month,
            year: row.year,
            status: 'paid',
            receivedDate: recordForm.receivedDate,
            paidDate: recordForm.receivedDate,
            dueDate,
            type: 'credit',
            creditReason: 'balance',
            notes: 'Applied from credit balance',
            debitCreditBalance: true,
            skipPlanLink: !!activePlan,
          });
        }
      }

      const cashAmount = Number(recordForm.amount);
      if (cashAmount > 0) {
        let allocs: Array<{ month: number; year: number; amount: number; type?: 'rent' | 'late_fee' }> | undefined;
        if (allocMode === 'manual' && manualAllocations.length > 0) {
          allocs = manualAllocations
            .filter(a => Number(a.amount) > 0)
            .map(a => ({ month: a.month, year: a.year, amount: Number(a.amount) }));
        } else if (isMultiMonth) {
          allocs = autoAllocPreview;
        }

        // A paper check or money order starts Pending (it has not cleared the
        // bank); Zelle/cash/bank transfer are confirmed on record.
        const recordStatus = defaultStatusForMethod(recordForm.paymentMethod);
        await addRentPayment({
          leaseId: row.lease.id,
          paidByTenantId: recordForm.paidByTenantId || undefined,
          amount: cashAmount,
          month: row.month,
          year: row.year,
          status: recordStatus,
          receivedDate: recordForm.receivedDate,
          paidDate: recordStatus === 'paid' ? recordForm.receivedDate : undefined,
          paymentMethod: recordForm.paymentMethod,
          dueDate,
          notes: recordForm.notes.trim() || undefined,
          allocations: allocs,
          skipPlanLink: !!activePlan,
        });
      }

      if (includeLateFee && Number(lateFeeAmount) > 0) {
        try {
          await addLateFee({
            leaseId: row.lease.id,
            month: row.month,
            year: row.year,
            amount: Number(lateFeeAmount),
            assessedDate: recordForm.receivedDate,
            tenantId: recordForm.paidByTenantId || row.occupants[0]?.id,
            notes: recordForm.notes.trim() || undefined,
          });
        } catch {
          // A duplicate late fee for this period is OK (409), just skip.
        }
      }

      // Payment plan installment: record it as income and mark the installment
      // paid. Income first so a failure here never leaves an installment ticked
      // without the money being counted.
      let planNote = '';
      if (includePlanPayment && activePlan && nextPendingInstallment && Number(planAmount) > 0) {
        const planAmt = Number(planAmount);
        await addIncome({
          propertyId: row.property?.id || row.lease.propertyId || '',
          unitId: row.unit?.id || row.lease.unitId || undefined,
          tenantId: recordForm.paidByTenantId || row.occupants[0]?.id,
          source: 'rent',
          amount: planAmt,
          date: recordForm.receivedDate,
          description: `Payment plan installment #${nextPendingInstallment.installment_number}${activePlan.reason ? ` (${activePlan.reason})` : ''}`,
          paymentMethod: recordForm.paymentMethod,
        });
        await paymentPlansApi.updateInstallment(activePlan.id, nextPendingInstallment.id, {
          status: 'paid',
          paidDate: recordForm.receivedDate,
          paidAmount: planAmt,
        });
        planNote = ` Plan payment of ${formatCurrency(planAmt)} recorded as income.`;
      }

      let proofNote = '';
      if (proofFile) {
        const tenantId = recordForm.paidByTenantId || row.occupants[0]?.id;
        if (tenantId) {
          try {
            const dot = proofFile.name.lastIndexOf('.');
            const ext = dot >= 0 ? proofFile.name.slice(dot) : '';
            const named = new File(
              [proofFile],
              `Proof of payment - ${formatMonthYear(row.month, row.year)}${ext}`,
              { type: proofFile.type || 'application/octet-stream' }
            );
            await documentsApi.upload(named, { tenantId, officeOnly: true });
            proofNote = ' Proof uploaded.';
          } catch {
            proofNote = ' The payment saved, but the proof upload failed (add it from the tenant\'s Documents).';
          }
        }
      }
      const lfNote = includeLateFee && Number(lateFeeAmount) > 0 ? ` Late fee of ${formatCurrency(Number(lateFeeAmount))} added.` : '';
      const pendingNote = Number(recordForm.amount) > 0 && isManuallySettled(recordForm.paymentMethod)
        ? ' Marked Pending until the bank clears it — set it to Succeeded from Payment History once it does.'
        : '';
      showToast(`Payment recorded.${pendingNote}${lfNote}${planNote}${proofNote}`, proofNote.includes('failed') ? 'error' : 'success');
      onRecorded?.();
      setProofFile(null);
      if (proofInputRef.current) proofInputRef.current.value = '';
      onClose();
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      isRecordingRef.current = false;
      setIsRecording(false);
    }
  };

  return (
    <Modal
      isOpen={!!row}
      onClose={isRecording ? () => {} : handleClose}
      title="Record Payment"
      size="md"
    >
      {row && (
        <div className="space-y-4">
          <div className="bg-primary-soft border border-primary-line rounded-lg p-4">
            <h4 className="font-semibold text-primary mb-1">
              {row.property?.name || 'Unit'}{row.unit ? `, Unit ${row.unit.unitNumber}` : ''}
            </h4>
            <div className="text-sm text-primary-hover space-y-1">
              <p><span className="font-medium">Period:</span> {formatMonthYear(row.month, row.year)}</p>
              <p><span className="font-medium">Due:</span> {formatCurrency(row.settlement.due)}</p>
              <p><span className="font-medium">Paid so far:</span> {formatCurrency(row.settlement.paid)}</p>
              <p><span className="font-medium">Balance:</span> {formatCurrency(row.settlement.balance)}</p>
            </div>
          </div>

          {row.settlement.balance <= 0 && (
            <div className="flex items-start gap-3 p-3 bg-warning-soft border border-warning/30 rounded-lg">
              <AlertCircle className="h-5 w-5 text-warning flex-shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-warning">This period is already fully paid.</p>
                <p className="text-xs text-warning/80 mt-0.5">Recording another payment will create a duplicate. Only continue if this is an intentional overpayment or correction.</p>
              </div>
            </div>
          )}

          {creditBalance > 0 && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg p-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-amber-800 dark:text-amber-200">{formatCurrency(creditBalance)} credit available</p>
                  <p className="text-xs text-amber-600 dark:text-amber-400 mt-0.5">Apply this credit to reduce the amount owed.</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setApplyCredit(!applyCredit);
                    if (!applyCredit) {
                      const maxCredit = Math.min(creditBalance, row.settlement.balance);
                      setCreditAmount(String(maxCredit));
                      const cashNeeded = Math.max(0, row.settlement.balance - maxCredit);
                      setRecordForm(f => ({ ...f, amount: cashNeeded > 0 ? String(cashNeeded) : '0' }));
                    } else {
                      setRecordForm(f => ({ ...f, amount: String(row.settlement.balance) }));
                    }
                  }}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                    applyCredit
                      ? 'bg-amber-600 text-white hover:bg-amber-700'
                      : 'bg-amber-100 dark:bg-amber-900 text-amber-700 dark:text-amber-300 hover:bg-amber-200 dark:hover:bg-amber-800'
                  }`}
                >
                  {applyCredit ? 'Applied ✓' : 'Apply'}
                </button>
              </div>
              {applyCredit && (
                <div className="mt-2 flex items-center gap-2">
                  <label className="text-xs font-medium text-amber-700 dark:text-amber-300 whitespace-nowrap">Credit to use:</label>
                  <div className="relative flex-1">
                    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-amber-500 text-sm">$</span>
                    <input
                      type="number"
                      min={0}
                      max={creditBalance}
                      step="0.01"
                      value={creditAmount}
                      onChange={(e) => {
                        const val = Math.min(Number(e.target.value) || 0, creditBalance, row.settlement.balance);
                        setCreditAmount(e.target.value);
                        const cashNeeded = Math.max(0, row.settlement.balance - val);
                        setRecordForm(f => ({ ...f, amount: cashNeeded > 0 ? String(cashNeeded) : '0' }));
                      }}
                      className="w-full pl-6 pr-2 py-1.5 border border-amber-300 dark:border-amber-700 rounded-lg bg-white dark:bg-amber-950/50 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400/25"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="space-y-2">
            <label className="text-sm font-medium text-ink">{applyCredit ? 'Cash Amount' : 'Amount *'}</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                value={recordForm.amount}
                onChange={(e) => setRecordForm({ ...recordForm, amount: e.target.value })}
                className="w-full pl-8 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                placeholder="0.00"
              />
            </div>
            {applyCredit && (
              <p className="text-xs text-muted">The remaining amount after credit. Enter 0 if credit covers the full rent.</p>
            )}
          </div>

          {isMultiMonth && (
            <div className="rounded-lg border border-primary-line bg-primary-soft p-3 space-y-3">
              <div className="flex items-center justify-between">
                <h5 className="text-sm font-semibold text-primary">Payment Allocation</h5>
                <div className="flex gap-1 text-xs">
                  <button
                    type="button"
                    onClick={() => { setAllocMode('auto'); setManualAllocations([]); }}
                    className={`px-2 py-1 rounded ${allocMode === 'auto' ? 'bg-primary text-white' : 'bg-surface text-muted hover:text-ink'}`}
                  >Auto Apply</button>
                  <button
                    type="button"
                    onClick={() => {
                      setAllocMode('manual');
                      setManualAllocations(autoAllocPreview.map(a => {
                        const s = settleMonthWithCredit(row.lease, rentPayments, a.month, a.year, leases, paymentAllocations);
                        return { month: a.month, year: a.year, amount: String(a.amount), due: s.due };
                      }));
                    }}
                    className={`px-2 py-1 rounded ${allocMode === 'manual' ? 'bg-primary text-white' : 'bg-surface text-muted hover:text-ink'}`}
                  >Manual</button>
                </div>
              </div>

              <p className="text-xs text-primary-hover">
                This payment covers {allocMode === 'auto' ? autoAllocPreview.length : manualAllocations.filter(a => Number(a.amount) > 0).length} months. One transaction, {allocMode === 'auto' ? autoAllocPreview.length : manualAllocations.filter(a => Number(a.amount) > 0).length} allocation records.
              </p>

              <div className="bg-surface rounded border border-line overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-wash text-xs text-muted">
                      <th className="text-left px-3 py-1.5 font-medium">Period</th>
                      <th className="text-right px-3 py-1.5 font-medium">Due</th>
                      <th className="text-right px-3 py-1.5 font-medium">Allocated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(allocMode === 'auto' ? autoAllocPreview : manualAllocations).map((alloc, i) => {
                      const m = alloc.month;
                      const y = alloc.year;
                      const s = settleMonthWithCredit(row.lease, rentPayments, m, y, leases, paymentAllocations);
                      return (
                        <tr key={`${m}-${y}`} className="border-t border-line">
                          <td className="px-3 py-1.5 text-ink">{formatMonthYear(m, y)}</td>
                          <td className="px-3 py-1.5 text-right text-muted">{formatCurrency(s.balance > 0 ? s.balance : s.due)}</td>
                          <td className="px-3 py-1.5 text-right">
                            {allocMode === 'manual' ? (
                              <input
                                type="number"
                                min={0}
                                step="0.01"
                                value={(alloc as typeof manualAllocations[number]).amount}
                                onChange={(e) => {
                                  const updated = [...manualAllocations];
                                  updated[i] = { ...updated[i], amount: e.target.value };
                                  setManualAllocations(updated);
                                }}
                                className="w-24 text-right px-2 py-1 border border-line rounded bg-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary/10"
                              />
                            ) : (
                              <span className="font-medium text-primary">{formatCurrency(Number(alloc.amount) || 0)}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-line bg-wash">
                      <td className="px-3 py-1.5 text-xs font-semibold text-ink" colSpan={2}>Total</td>
                      <td className="px-3 py-1.5 text-right font-semibold text-primary">
                        {formatCurrency((allocMode === 'auto' ? autoAllocPreview : manualAllocations).reduce((sum, a) => sum + (Number(a.amount) || 0), 0))}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {allocMode === 'manual' && (() => {
                const totalAlloc = manualAllocations.reduce((sum, a) => sum + (Number(a.amount) || 0), 0);
                const cashAmount = Number(recordForm.amount) || 0;
                const diff = Math.round((cashAmount - totalAlloc) * 100) / 100;
                if (Math.abs(diff) > 0.005) {
                  return (
                    <p className={`text-xs font-medium ${diff > 0 ? 'text-amber-600' : 'text-danger'}`}>
                      {diff > 0 ? `${formatCurrency(diff)} unallocated` : `Over-allocated by ${formatCurrency(Math.abs(diff))}`}
                    </p>
                  );
                }
                return null;
              })()}
            </div>
          )}

          <div className="space-y-2">
            <label className="text-sm font-medium text-ink">Who Paid</label>
            <select
              value={recordForm.paidByTenantId}
              onChange={(e) => setRecordForm({ ...recordForm, paidByTenantId: e.target.value })}
              className="w-full px-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
            >
              <option value="">Not specified</option>
              {row.occupants.map(t => (
                <option key={t.id} value={t.id}>{t.firstName} {t.lastName}</option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium text-ink">Date Received *</label>
            <input
              type="date"
              value={recordForm.receivedDate}
              onChange={(e) => setRecordForm({ ...recordForm, receivedDate: e.target.value })}
              className="w-full px-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
            />
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium text-ink">Payment Method *</label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {(Object.keys(paymentMethodConfig) as PaymentMethod[]).map((method) => {
                const config = paymentMethodConfig[method];
                const Icon = config.icon;
                return (
                  <button
                    key={method}
                    type="button"
                    onClick={() => setRecordForm({ ...recordForm, paymentMethod: method })}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm transition-colors ${
                      recordForm.paymentMethod === method
                        ? 'border-primary bg-primary/5 text-primary'
                        : 'border-line hover:border-primary/50'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {config.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-sm font-medium text-ink">Notes</label>
            <textarea
              rows={2}
              value={recordForm.notes}
              onChange={(e) => setRecordForm({ ...recordForm, notes: e.target.value })}
              placeholder="Optional note about this payment (e.g. partial, paid in cash to office)"
              className="w-full px-3 py-2 border border-line rounded-lg bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/10 resize-none"
            />
          </div>

          <div className={`rounded-lg border p-3 space-y-2 ${includeLateFee ? 'border-amber-300 bg-amber-50/60 dark:bg-amber-950/30' : 'border-line bg-surface'}`}>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeLateFee}
                onChange={(e) => setIncludeLateFee(e.target.checked)}
                className="h-4 w-4 rounded border-line text-primary focus:ring-primary/10"
              />
              <AlertTriangle className={`h-4 w-4 ${includeLateFee ? 'text-amber-600' : 'text-muted'}`} />
              <span className="text-sm font-medium text-ink">Assess late fee</span>
            </label>
            {includeLateFee && (
              <div className="pl-6 space-y-2">
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={lateFeeAmount}
                    onChange={(e) => setLateFeeAmount(e.target.value)}
                    placeholder="0.00"
                    className="w-full pl-8 pr-3 py-1.5 border border-line rounded-lg bg-white dark:bg-ink/10 text-sm focus:outline-none focus:ring-2 focus:ring-primary/10"
                  />
                </div>
                <p className="text-xs text-amber-700 dark:text-amber-400">Recorded as a separate late fee charge (Late Fee Income on reports).</p>
              </div>
            )}
          </div>

          {showPlanSection && nextPendingInstallment && (
            <div className={`rounded-lg border p-3 space-y-2 ${includePlanPayment ? 'border-primary bg-primary-soft' : 'border-line bg-surface'}`}>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includePlanPayment}
                  onChange={(e) => {
                    setIncludePlanPayment(e.target.checked);
                    if (e.target.checked && !planAmount) {
                      setPlanAmount(String(nextPendingInstallment.amount));
                    }
                  }}
                  className="h-4 w-4 rounded border-line text-primary focus:ring-primary/10"
                />
                <CalendarClock className={`h-4 w-4 ${includePlanPayment ? 'text-primary' : 'text-muted'}`} />
                <span className="text-sm font-medium text-ink">Add payment plan installment</span>
              </label>
              <p className="pl-6 text-xs text-muted">
                This tenant has an active payment plan. Next installment (#{nextPendingInstallment.installment_number} of {activePlan?.num_installments}): {formatCurrency(nextPendingInstallment.amount)} due {formatMonthYear(Number(nextPendingInstallment.due_date.slice(5, 7)), Number(nextPendingInstallment.due_date.slice(0, 4)))}.
              </p>
              {includePlanPayment && (
                <div className="pl-6 space-y-2">
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={planAmount}
                      onChange={(e) => setPlanAmount(e.target.value)}
                      placeholder="0.00"
                      className="w-full pl-8 pr-3 py-1.5 border border-line rounded-lg bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/10"
                    />
                  </div>
                  <p className="text-xs text-primary-hover">
                    Counts as income and marks this installment paid. Separate from the rent above. Combined received: {formatCurrency((Number(recordForm.amount) || 0) + (Number(planAmount) || 0))}.
                  </p>
                </div>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-sm font-medium text-ink">Proof of payment</label>
            <input
              ref={proofInputRef}
              type="file"
              accept="image/*,.pdf"
              onChange={(e) => setProofFile(e.target.files?.[0] ?? null)}
              className="block w-full text-sm text-muted file:mr-3 file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-ink hover:file:border-primary/50"
            />
            <p className="text-xs text-muted">
              {proofFile
                ? `Selected: ${proofFile.name}. Kept for your records only, not shown to the tenant.`
                : "Optional. A receipt or screenshot for your records. This stays private to the office and is not shown to the tenant."}
            </p>
          </div>

          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={handleClose} disabled={isRecording}>
              Cancel
            </Button>
            <Button className="flex-1" onClick={handleRecordPayment} disabled={isRecording}>
              <CheckCircle className="h-4 w-4 mr-2" />
              {isRecording ? 'Saving...' : 'Record Payment'}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
