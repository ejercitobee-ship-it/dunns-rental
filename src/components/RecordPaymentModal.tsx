import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, AlertTriangle, CheckCircle, CreditCard, Banknote, Wallet, Smartphone, Receipt,
  MessageSquare, Copy, ExternalLink, Pencil,
} from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { formatCurrency, formatMonthYear, todayLocalDate } from '../lib/utils';
import { documentsApi, tenantsApi, paymentPlansApi, settingsApi, type PaymentPlan } from '../lib/api';
import { lateFeeFromPayment as splitLateFee } from '../lib/late-fee-split';
import { useApp } from '../context/AppContext';
import { useToast } from '../context/ToastContext';
import { settleMonthWithCredit, leasesOwingMonth, unsettledMonths, type MonthSettlement } from '../lib/rent';
import { buildConfirmationSms, type SmsAppliedMonth, type SmsRemainingMonth } from '../lib/confirmationSms';
import { defaultStatusForMethod, isManuallySettled } from '../lib/paymentStatus';
import type { Lease, PaymentMethod, Property, Unit, Tenant } from '../types';

// Whether the office wants the "text a confirmation" prompt after recording a
// payment. Fetched once per session from settings and cached; defaults on.
let cachedSmsPrompt: boolean | null = null;

const round2 = (n: number) => Math.round(n * 100) / 100;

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
  const { addRentPayment, addLateFee, refreshData, rentPayments, leases, paymentAllocations } = useApp();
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
  // When a late fee is assessed here, treat it as part of this payment's total
  // (rent first, then the fee) instead of letting the extra spill into next month.
  const [lateFeePaidNow, setLateFeePaidNow] = useState(true);
  const [allocMode, setAllocMode] = useState<'auto' | 'manual'>('auto');
  const [manualAllocations, setManualAllocations] = useState<Array<{ month: number; year: number; amount: string; due: number }>>([]);
  // Active payment plan for this lease, loaded when the modal opens. When set,
  // the office can collect a plan installment alongside the regular rent and
  // have it count as income.
  const [activePlan, setActivePlan] = useState<PaymentPlan | null>(null);

  // Post-save step: advise the office to text the tenant a confirmation through
  // Google Voice (which is not wired into the app, so this only drafts the
  // message for them to copy and send by hand).
  const [smsStep, setSmsStep] = useState(false);
  const [smsText, setSmsText] = useState('');
  const [smsPhone, setSmsPhone] = useState('');
  const [smsTenantId, setSmsTenantId] = useState('');
  const [smsMeta, setSmsMeta] = useState<{ amount: number; month: number; year: number } | null>(null);
  const [smsEditing, setSmsEditing] = useState(false);
  const [smsCopied, setSmsCopied] = useState(false);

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
    setLateFeePaidNow(true);
    setAllocMode('auto');
    setManualAllocations([]);
    setActivePlan(null);
    setSmsStep(false);
    setSmsEditing(false);
    setSmsCopied(false);

    // Learn once whether the office wants the confirmation-text prompt.
    if (cachedSmsPrompt === null) {
      settingsApi.get()
        .then(s => { cachedSmsPrompt = s.notifications?.smsPaymentPrompt !== false; })
        .catch(() => { cachedSmsPrompt = true; });
    }

    const tenantId = row.occupants[0]?.id;
    if (tenantId) {
      tenantsApi.getCredits(tenantId).then(res => {
        setCreditBalance(res.balance);
        if (res.balance > 0) {
          setCreditAmount(String(Math.min(res.balance, row.settlement.balance)));
        }
      }).catch(() => {});
    }

    // Load any active payment plan for this lease. We don't collect installments
    // here (the plan is tracked in the Payment Plans view, and recording rent is
    // the single source of income); this only sets skipPlanLink so recording rent
    // never auto-ticks a plan installment.
    paymentPlansApi.list({ leaseId: row.lease.id, status: 'active' })
      .then(plans => setActivePlan(plans[0] || null))
      .catch(() => {});
  }, [row]);

  const handleClose = () => {
    if (isRecording) return;
    setProofFile(null);
    if (proofInputRef.current) proofInputRef.current.value = '';
    setSmsStep(false);
    setSmsEditing(false);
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

  /**
   * How much of this payment pays the late fee being assessed. Rent for the
   * month comes first, then the fee, and only what is left spills forward. So
   * $1,250 against $1,225 rent plus a $25 fee records $1,225 rent + $25 late fee.
   * Zero in manual allocation mode, or when the person unticks "paid with this
   * payment" (the fee is then just assessed, unpaid).
   */
  const lateFeeFromPayment = useMemo(() => {
    if (!row || !includeLateFee || !lateFeePaidNow || allocMode === 'manual') return 0;
    const creditAmt = applyCredit ? Math.min(Number(creditAmount) || 0, creditBalance) : 0;
    return splitLateFee(Number(recordForm.amount) || 0, creditAmt, row.settlement.balance, Number(lateFeeAmount) || 0);
  }, [row, includeLateFee, lateFeePaidNow, allocMode, lateFeeAmount, recordForm.amount, applyCredit, creditAmount, creditBalance]);

  const autoAllocPreview = useMemo(() => {
    if (!row) return [];
    const cashAmount = (Number(recordForm.amount) || 0) - lateFeeFromPayment;
    const creditAmt = applyCredit ? Math.min(Number(creditAmount) || 0, creditBalance) : 0;
    if (cashAmount <= 0 && creditAmt <= 0) return [];
    return buildAutoAllocations(row, cashAmount, creditAmt);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row, recordForm.amount, lateFeeFromPayment, applyCredit, creditAmount, creditBalance, rentPayments, leases, paymentAllocations]);

  const isMultiMonth = autoAllocPreview.length > 1;

  /**
   * Compose the confirmation SMS from the payment just entered, using the
   * pre-save state captured in this render so the "remaining balance" reflects
   * what was owed minus what this payment covered. Returns null when there is
   * nothing to text (no cash received).
   */
  const buildSmsDraft = (
    cashAmount: number
  ): { text: string; phone: string; tenantId: string; meta: { amount: number; month: number; year: number } } | null => {
    if (!row || cashAmount <= 0) return null;

    const names = row.occupants
      .map(t => (t.preferredName?.trim() || t.firstName || '').trim())
      .filter(Boolean);

    const creditUsed = applyCredit
      ? Math.min(Number(creditAmount) || 0, creditBalance, row.settlement.balance)
      : 0;

    const allocList = allocMode === 'manual' && manualAllocations.length > 0
      ? manualAllocations.filter(a => Number(a.amount) > 0).map(a => ({ month: a.month, year: a.year, amount: Number(a.amount) }))
      : (isMultiMonth ? autoAllocPreview : [{ month: row.month, year: row.year, amount: cashAmount - lateFeeFromPayment }].filter(x => x.amount > 0));

    const applied: SmsAppliedMonth[] = [];
    const appliedByYm: Record<number, number> = {};
    for (const a of allocList) {
      const bal = settleMonthWithCredit(row.lease, rentPayments, a.month, a.year, leases, paymentAllocations).balance;
      const creditHere = a.month === row.month && a.year === row.year ? creditUsed : 0;
      applied.push({ month: a.month, year: a.year, amount: a.amount, clearedMonth: a.amount + creditHere + 0.005 >= bal });
      const key = a.year * 12 + a.month;
      appliedByYm[key] = (appliedByYm[key] || 0) + a.amount + creditHere;
    }

    const today = todayLocalDate();
    const owedBefore = unsettledMonths(row.lease, rentPayments, Number(today.slice(5, 7)), Number(today.slice(0, 4)), leases, paymentAllocations);
    const remaining: SmsRemainingMonth[] = owedBefore
      .map(o => ({ month: o.month, year: o.year, balance: round2(o.amount - (appliedByYm[o.year * 12 + o.month] || 0)) }))
      .filter(r => r.balance > 0.005);

    const text = buildConfirmationSms({ names, amount: cashAmount, method: recordForm.paymentMethod, applied, remaining, lateFeePaid: lateFeeFromPayment });
    const payer = row.occupants.find(t => t.id === recordForm.paidByTenantId);
    const withPhone = payer?.phone ? payer : row.occupants.find(t => t.phone);
    return {
      text,
      phone: withPhone?.phone || '',
      tenantId: recordForm.paidByTenantId || row.occupants[0]?.id || '',
      meta: { amount: cashAmount, month: row.month, year: row.year },
    };
  };

  const copySms = async () => {
    try {
      await navigator.clipboard.writeText(smsText);
      setSmsCopied(true);
      showToast('Message copied. Paste it into Google Voice.', 'success');
    } catch {
      showToast('Could not copy automatically. Select the text and copy it.', 'error');
    }
  };

  const finishSms = async (logIt: boolean) => {
    if (logIt && smsTenantId && smsMeta) {
      try {
        await tenantsApi.logSmsConfirmation(smsTenantId, { ...smsMeta, method: recordForm.paymentMethod });
      } catch { /* audit only, never block closing */ }
    }
    setSmsStep(false);
    onClose();
  };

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
        } else if (isMultiMonth || lateFeeFromPayment > 0) {
          allocs = autoAllocPreview;
        }
        // The late fee is created first so this payment can mark it paid.
        if (lateFeeFromPayment > 0) {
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
            // Already assessed for this period (409): fine, the payment still applies to it.
          }
          allocs = [
            ...(allocs ?? []),
            { month: row.month, year: row.year, amount: lateFeeFromPayment, type: 'late_fee' as const },
          ];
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

      if (includeLateFee && Number(lateFeeAmount) > 0 && lateFeeFromPayment <= 0) {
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
      if (lateFeeFromPayment > 0) await refreshData().catch(() => undefined);
      const lfNote = lateFeeFromPayment > 0
        ? ` Late fee of ${formatCurrency(lateFeeFromPayment)} recorded with this payment.`
        : includeLateFee && Number(lateFeeAmount) > 0 ? ` Late fee of ${formatCurrency(Number(lateFeeAmount))} added.` : '';
      const pendingNote = Number(recordForm.amount) > 0 && isManuallySettled(recordForm.paymentMethod)
        ? ' Marked Pending until the bank clears it — set it to Succeeded from Payment History once it does.'
        : '';
      showToast(`Payment recorded.${pendingNote}${lfNote}${proofNote}`, proofNote.includes('failed') ? 'error' : 'success');
      onRecorded?.();
      setProofFile(null);
      if (proofInputRef.current) proofInputRef.current.value = '';

      // Offer to text the tenant a confirmation (Google Voice, sent by hand).
      const cashForSms = Number(recordForm.amount) || 0;
      const draft = cachedSmsPrompt !== false ? buildSmsDraft(cashForSms) : null;
      if (draft) {
        setSmsText(draft.text);
        setSmsPhone(draft.phone);
        setSmsTenantId(draft.tenantId);
        setSmsMeta(draft.meta);
        setSmsEditing(false);
        setSmsCopied(false);
        setSmsStep(true);
        return; // keep the modal open on the SMS step; finishSms closes it
      }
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
      title={smsStep ? 'Text the tenant a confirmation' : 'Record Payment'}
      size="md"
    >
      {row && !smsStep && (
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
                {Number(lateFeeAmount) > 0 && (() => {
                  const fee = Number(lateFeeAmount) || 0;
                  const rentDue = Math.max(0, row?.settlement.balance ?? 0);
                  const cash = Number(recordForm.amount) || 0;
                  const totalDue = Math.round((rentDue + fee) * 100) / 100;
                  const short = Math.round((totalDue - cash) * 100) / 100;
                  return (
                    <div className="space-y-2">
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        Rent due {formatCurrency(rentDue)} + late fee {formatCurrency(fee)} = <b>{formatCurrency(totalDue)}</b> total.
                      </p>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={lateFeePaidNow}
                          onChange={(e) => setLateFeePaidNow(e.target.checked)}
                          className="h-4 w-4 rounded border-line text-primary focus:ring-primary/10"
                        />
                        <span className="text-xs text-ink">Tenant is paying the late fee with this payment</span>
                      </label>
                      {lateFeePaidNow && cash > 0 && allocMode !== 'manual' && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                          {lateFeeFromPayment > 0
                            ? `This payment records ${formatCurrency(cash - lateFeeFromPayment)} toward rent and ${formatCurrency(lateFeeFromPayment)} as the paid late fee.`
                            : 'This payment does not reach the late fee yet, so it stays assessed and unpaid.'}
                          {short > 0.005 && lateFeeFromPayment > 0 && lateFeeFromPayment < fee ? ` ${formatCurrency(short)} still owed in total.` : ''}
                        </p>
                      )}
                      {allocMode === 'manual' && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">In manual allocation the fee is assessed unpaid. Use Mark paid on the fee afterwards.</p>
                      )}
                    </div>
                  );
                })()}
                <p className="text-xs text-amber-700 dark:text-amber-400">Recorded as a separate late fee charge (Late Fee Income on reports).</p>
              </div>
            )}
          </div>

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

      {row && smsStep && (
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3 bg-primary-soft border border-primary-line rounded-lg">
            <CheckCircle className="h-5 w-5 text-primary flex-shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-primary">Payment recorded.</p>
              <p className="text-xs text-primary-hover mt-0.5">
                Now text the tenant a confirmation from the office line on Google Voice,{' '}
                <span className="font-semibold">(773) 234-6422</span>. The emailed receipt already went out automatically.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 text-sm">
            <div className="flex items-center gap-2 text-ink">
              <Smartphone className="h-4 w-4 text-muted" />
              {smsPhone
                ? <span>Send to <span className="font-semibold">{smsPhone}</span></span>
                : <span className="text-muted">No phone on file for this tenant</span>}
            </div>
            <button
              type="button"
              onClick={() => setSmsEditing(e => !e)}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              <Pencil className="h-3.5 w-3.5" /> {smsEditing ? 'Done editing' : 'Edit message'}
            </button>
          </div>

          <textarea
            readOnly={!smsEditing}
            value={smsText}
            onChange={(e) => setSmsText(e.target.value)}
            rows={11}
            className={`w-full px-3 py-2 border rounded-lg text-sm leading-relaxed resize-none focus:outline-none focus:ring-2 focus:ring-primary/10 ${smsEditing ? 'border-primary bg-surface' : 'border-line bg-wash text-ink'}`}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Button type="button" onClick={copySms}>
              <Copy className="h-4 w-4 mr-2" />
              {smsCopied ? 'Copied ✓' : 'Copy message'}
            </Button>
            <a
              href="https://voice.google.com/u/0/messages"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => { if (!smsCopied) copySms(); }}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:border-primary/50"
            >
              <ExternalLink className="h-4 w-4" />
              Open Google Voice
            </a>
          </div>

          {smsPhone && (
            <a
              href={`sms:${smsPhone.replace(/[^+\d]/g, '')}?&body=${encodeURIComponent(smsText)}`}
              className="flex items-center justify-center gap-2 text-xs text-muted hover:text-primary"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              On a phone? Open your texting app with this message ready.
            </a>
          )}

          <div className="flex gap-3 pt-1">
            <Button type="button" variant="outline" className="flex-1" onClick={() => finishSms(false)}>
              Skip
            </Button>
            <Button className="flex-1" onClick={() => finishSms(true)}>
              <CheckCircle className="h-4 w-4 mr-2" />
              Mark as sent &amp; close
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
