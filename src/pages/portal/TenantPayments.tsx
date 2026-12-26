import { useEffect, useMemo, useState } from 'react';
import { DollarSign, CheckCircle, Clock, AlertCircle, AlertTriangle, ArrowDownCircle, FileText, Download } from 'lucide-react';
import { Card, CardContent } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { portalApi, type PortalLease, type PortalMoveInFee, type PortalLateFeeDue } from '../../lib/api';
import { useToast } from '../../context/ToastContext';
import { formatCurrency, getMonthName, formatDate, formatMonthYear } from '../../lib/utils';
import { settleMonthWithCredit, rentMonthsToShow } from '../../lib/rent';
import { TenantPaymentPlans } from './TenantPaymentPlans';
import type { Lease, RentPayment, PaymentAllocation, PortalPayment } from '../../types';

// This app has had a React #310 white screen from a useMemo called after an
// early return, so every hook below runs unconditionally before the
// loading/error/empty branches at the bottom of the component.

const statusConfig = {
  paid: { label: 'Paid', variant: 'success', icon: CheckCircle },
  partial: { label: 'Partial', variant: 'warning', icon: Clock },
  unpaid: { label: 'Unpaid', variant: 'destructive', icon: AlertCircle },
  credit: { label: 'Credit', variant: 'secondary', icon: ArrowDownCircle },
  // A payment in flight: a Stripe card/bank payment settling, or a check/money
  // order the office has not yet confirmed cleared the bank.
  pending: { label: 'Pending', variant: 'warning', icon: Clock },
  // A payment that did not go through: a card declined, or a check that bounced.
  declined: { label: 'Declined', variant: 'destructive', icon: AlertCircle },
} as const;

// The rent-math functions expect a full Lease. The portal serializer carries
// pauses (so paused months read correctly) but not tenantIds, which the math
// does not use, so an empty default is safe.
function toLease(pl: PortalLease): Lease {
  return { ...pl, tenantIds: [] };
}

// The payments endpoint returns raw rows with no id and no leaseId (a tenant
// never sees who paid, and there is exactly one lease in play here), so both
// are filled in locally: settleMonth's paymentsForMonth filters by leaseId,
// and RentPayment requires an id even though nothing here reads it.
function toRentPayments(leaseId: string, payments: PortalPayment[]): RentPayment[] {
  return payments.map((p, i) => ({
    id: p.id || `${leaseId}-${i}`,
    leaseId,
    amount: p.amount,
    dueDate: p.dueDate,
    paidDate: p.paidDate,
    status: p.status,
    month: p.month,
    year: p.year,
    paymentMethod: p.paymentMethod,
    type: p.type,
  }));
}

const creditReasonLabels: Record<string, string> = {
  proration: 'Proration adjustment',
  maintenance: 'Repair reimbursement',
  balance: 'Balance adjustment',
  other: 'Credit applied',
};

function prettyCreditReason(reason?: string): string {
  return (reason && creditReasonLabels[reason]) || 'Credit applied';
}

// Turn a stored method value (cash, bank_transfer) into a readable label.
function prettyMethod(method: string): string {
  return method
    .split('_')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function TenantPayments() {
  const { showToast } = useToast();
  const [lease, setLease] = useState<PortalLease | null>(null);
  const [payments, setPayments] = useState<RentPayment[]>([]);
  // The raw rows (with real id + receiptDocumentId) kept alongside, so a month
  // can offer its receipt; `payments` above stays the id-less shape settleMonth uses.
  const [rawPayments, setRawPayments] = useState<PortalPayment[]>([]);
  const [allocations, setAllocations] = useState<PaymentAllocation[]>([]);
  const [allLeases, setAllLeases] = useState<Lease[]>([]);
  const [moveInFee, setMoveInFee] = useState<PortalMoveInFee | null>(null);
  const [creditBalance, setCreditBalance] = useState(0);
  const [lateFees, setLateFees] = useState<PortalLateFeeDue[]>([]);
  const [receiptOverrides, setReceiptOverrides] = useState<Record<string, string>>({});
  const [generating, setGenerating] = useState<string | null>(null);
  const [taxYears, setTaxYears] = useState<number[]>([]);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([portalApi.payments(), portalApi.me()])
      .then(([res, meRes]) => {
        if (cancelled) return;
        setLease(res.lease);
        setPayments(res.lease ? toRentPayments(res.lease.id, res.payments) : []);
        setRawPayments(res.lease ? res.payments : []);
        setAllocations(res.allocations ?? []);
        setMoveInFee(res.moveInFee ?? null);
        setCreditBalance(res.creditBalance ?? 0);
        setLateFees(res.lateFees ?? []);
        if (meRes.siblingLeases?.length) {
          setAllLeases(meRes.siblingLeases.map(toLease));
        } else if (res.lease) {
          setAllLeases([toLease(res.lease)]);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError((err as Error).message || 'Could not load your payment history.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The years this tenant has paid rent in, for the tax-statement picker. The
  // newest year leads and is selected by default. Best-effort: a failure just
  // hides the tax card, it never blocks the payment history.
  useEffect(() => {
    let cancelled = false;
    portalApi.taxStatementYears()
      .then((r) => {
        if (cancelled) return;
        setTaxYears(r.years);
        setSelectedYear(r.years[0] ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // One row PER payment: a month paid in one go is a single line, but a month
  // paid in parts breaks out onto a line per payment (each with its own amount,
  // date and receipt) so it's clear, not confusing. A row for any remaining
  // balance follows, so the tenant still sees what's owed. Newest month first.
  interface Row {
    key: string;
    label: string;
    amount: number;
    method: string;
    paidOn?: string;
    status: 'paid' | 'partial' | 'unpaid' | 'credit' | 'pending' | 'declined';
    receiptDocId?: string;
    generatePaymentId?: string;
  }
  const rows = useMemo<Row[]>(() => {
    if (!lease) return [];
    const fullLease = toLease(lease);
    const now = new Date();
    const months = rentMonthsToShow(fullLease, payments, now.getFullYear(), now.getMonth() + 1);

    const out: Row[] = [];
    for (const { month, year } of months.reverse()) {
      const label = `${getMonthName(month)} ${year}`;
      const monthPayments = rawPayments
        .filter(p => p.status === 'paid' && p.month === month && p.year === year)
        .sort((a, b) => (a.paidDate || '').localeCompare(b.paidDate || ''));

      for (const p of monthPayments) {
        const isCredit = p.type === 'credit';
        const receiptDocId = (p.id && receiptOverrides[p.id]) || p.receiptDocumentId;
        out.push({
          key: `${year}-${month}-${p.id ?? out.length}`,
          label,
          amount: p.amount,
          method: isCredit
            ? prettyCreditReason(p.creditReason)
            : (p.paymentMethod ? prettyMethod(p.paymentMethod) : ''),
          paidOn: p.paidDate,
          status: isCredit ? 'credit' : 'paid',
          receiptDocId,
          generatePaymentId: !receiptDocId && !isCredit && p.id ? p.id : undefined,
        });
      }

      // A payment that isn't 'paid' yet: a check/money order awaiting the bank
      // (pending), a Stripe payment settling (processing), or one that failed /
      // was reversed (failed/disputed/refunded). Show these so the tenant sees
      // their payment is in flight or didn't go through, not just a silent owed.
      const inFlightPayments = rawPayments.filter(
        p => p.status !== 'paid' && p.type !== 'credit' && p.month === month && p.year === year
      );
      let monthHasPending = false;
      for (const p of inFlightPayments) {
        const isPending = p.status === 'pending' || p.status === 'processing';
        if (isPending) monthHasPending = true;
        out.push({
          key: `${year}-${month}-np-${p.id ?? out.length}`,
          label,
          amount: p.amount,
          method: p.paymentMethod ? prettyMethod(p.paymentMethod) : '',
          paidOn: p.paidDate,
          status: isPending ? 'pending' : 'declined',
        });
      }

      const settlement = settleMonthWithCredit(fullLease, payments, month, year, allLeases.length ? allLeases : undefined, allocations);
      if (settlement.creditApplied > 0) {
        out.push({ key: `${year}-${month}-credit`, label, amount: settlement.creditApplied, method: 'From overpayment', status: 'credit' });
      }
      // Don't also show an "Unpaid" line for a month whose balance is covered by
      // a payment that's still Pending — the pending line already accounts for it.
      if (settlement.balance > 0 && !monthHasPending) {
        out.push({ key: `${year}-${month}-due`, label, amount: settlement.balance, method: '', status: 'unpaid' });
      }
    }

    // The one-time move-in fee, shown at the end of the history with its receipt.
    if (moveInFee) {
      out.push({
        key: 'move-in-fee',
        label: 'Move-in fee',
        amount: moveInFee.amount,
        method: moveInFee.method ? prettyMethod(moveInFee.method) : '',
        paidOn: moveInFee.paidDate,
        status: 'paid',
        receiptDocId: moveInFee.receiptDocumentId,
      });
    }
    return out;
  }, [lease, payments, rawPayments, allocations, allLeases, receiptOverrides, moveInFee]);

  const handleGenerateReceipt = async (paymentId: string) => {
    if (generating) return;
    setGenerating(paymentId);
    try {
      const { receiptDocumentId } = await portalApi.generateReceipt(paymentId);
      setReceiptOverrides(prev => ({ ...prev, [paymentId]: receiptDocumentId }));
      showToast('Receipt ready.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not get the receipt', 'error');
    } finally {
      setGenerating(null);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-3 animate-in fade-in duration-200">
        <DollarSign className="h-8 w-8 text-faint animate-pulse" />
        <p className="text-sm text-muted">Loading your payment history</p>
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="p-6">
          <p className="text-sm text-danger">{error}</p>
        </CardContent>
      </Card>
    );
  }

  const now = new Date();
  const currentYear = now.getFullYear();
  const yearOfPayment = (p: PortalPayment) =>
    (p.receivedDate || p.paidDate || String(p.year)).slice(0, 4);
  const paidThisYear = rawPayments
    .filter(p => p.status === 'paid' && p.type !== 'credit' && yearOfPayment(p) === String(currentYear))
    .reduce((s, p) => s + p.amount, 0);
  const paidCount = rawPayments.filter(p => p.status === 'paid' && p.type !== 'credit').length;

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3">
        <span className="w-1 self-stretch rounded-full flex-shrink-0" style={{ background: 'linear-gradient(180deg,#e8cf9a,#c2a05e)' }} />
        <div>
          <p className="text-[11px] uppercase tracking-[0.1em] font-medium" style={{ color: '#97671c' }}>Rent</p>
          <h1 className="font-display text-[26px] text-ink leading-tight">Payments</h1>
          <p className="text-sm text-muted mt-1">Your rent history, receipts, and tax statements.</p>
        </div>
      </div>

      {/* Year summary strip */}
      {lease && (
        <div
          className="relative overflow-hidden rounded-2xl p-5 shadow-[0_18px_40px_-20px_rgba(16,51,42,0.7)]"
          style={{ background: 'radial-gradient(120% 160% at 100% 0%, rgba(201,169,110,0.18) 0%, transparent 46%), linear-gradient(160deg, #123026 0%, #0b1f19 100%)' }}
        >
          <div aria-hidden className="pointer-events-none absolute inset-0" style={{ background: 'radial-gradient(50% 40% at 100% 0%, rgba(142,230,176,0.22), transparent 60%)' }} />
          <div className="relative grid grid-cols-3 gap-4">
            <div>
              <p className="text-[10px] uppercase tracking-[0.1em] text-white/60">Paid in {currentYear}</p>
              <p className="font-display text-[22px] leading-none font-semibold tnum mt-1.5" style={{ color: '#8ee6b0' }}>{formatCurrency(paidThisYear)}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-[0.1em] text-white/60">Credit</p>
              <p className="font-display text-[22px] leading-none font-semibold tnum mt-1.5" style={{ color: creditBalance > 0 ? '#e8cf9a' : '#ffffff' }}>{formatCurrency(creditBalance)}</p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-[0.1em] text-white/60">Payments</p>
              <p className="font-display text-[22px] leading-none font-semibold tnum mt-1.5 text-white">{paidCount}</p>
            </div>
          </div>
        </div>
      )}

      {/* Tax statement */}
      {taxYears.length > 0 && selectedYear !== null && (
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center gap-2.5 mb-3">
              <span className="w-8 h-8 rounded-xl bg-gold-soft text-warning grid place-items-center flex-shrink-0">
                <FileText className="h-4 w-4" />
              </span>
              <h3 className="font-semibold text-ink">Tax statement</h3>
            </div>
            <p className="text-sm text-muted mb-3">
              A year-end summary of the rent you paid, ready to hand to your accountant.
            </p>
            {taxYears.length > 1 && (
              <div className="flex flex-wrap gap-2 mb-3">
                {taxYears.map((y) => (
                  <button
                    key={y}
                    type="button"
                    onClick={() => setSelectedYear(y)}
                    className={`text-sm font-medium rounded-lg px-3 py-1.5 border transition ${
                      y === selectedYear
                        ? 'bg-primary-soft text-primary border-primary/30'
                        : 'bg-canvas text-muted border-line hover:border-gold-line'
                    }`}
                  >
                    {y}
                  </button>
                ))}
              </div>
            )}
            <a
              href={portalApi.taxStatementUrl(selectedYear)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-primary text-white text-sm font-semibold py-3 transition hover:bg-primary-hover"
            >
              <Download className="h-4 w-4" /> Download {selectedYear} statement
            </a>
          </CardContent>
        </Card>
      )}

      {/* Late fees still owed, shown apart from the rent balance */}
      {lateFees.length > 0 && (
        <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-[#fff8e6] border border-[#e8cf9a]">
          <AlertTriangle className="h-5 w-5 text-[#8a6a1f] flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold text-[#6b4f12]">
              Late fee due: {formatCurrency(lateFees.reduce((n, f) => n + f.due, 0))}
            </p>
            <p className="text-xs text-[#8a6a1f]">
              {lateFees.map(f => `${formatMonthYear(f.month, f.year)} (${formatCurrency(f.due)})`).join(', ')}. This is separate from your rent balance. Contact the office if you have questions.
            </p>
          </div>
        </div>
      )}

      {/* Credit balance banner */}
      {creditBalance > 0 && (
        <div className="flex items-center gap-3 px-4 py-3 rounded-xl bg-[#e8f5e9] border border-[#a5d6a7]">
          <ArrowDownCircle className="h-5 w-5 text-[#2e7d32] flex-shrink-0" />
          <div>
            <p className="text-sm font-semibold text-[#1b5e20]">Credit Balance: {formatCurrency(creditBalance)}</p>
            <p className="text-xs text-[#388e3c]">This will be applied when recording your next rent payment.</p>
          </div>
        </div>
      )}

      {!lease ? (
        <Card>
          <CardContent className="p-6">
            <p className="text-sm text-muted">
              You do not have a current tenancy on file, so there is no rent history to show.
            </p>
          </CardContent>
        </Card>
      ) : rows.length === 0 ? (
        <Card>
          <CardContent className="p-10 text-center">
            <DollarSign className="h-8 w-8 mx-auto text-faint mb-2" />
            <p className="text-sm text-muted">No months on record yet.</p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-2 sm:p-3">
            <div className="divide-y divide-line">
              {rows.map((row) => {
                const status = statusConfig[row.status];
                const StatusIcon = status.icon;
                const sub = row.status === 'unpaid'
                  ? 'Not yet paid'
                  : row.status === 'credit'
                    ? row.method || 'Credit applied from prior overpayment'
                    : [row.method, row.paidOn ? formatDate(row.paidOn) : ''].filter(Boolean).join(' · ');
                return (
                  <div key={row.key} className="flex items-center gap-3 px-2.5 py-3.5">
                    <span className={`w-10 h-10 rounded-xl grid place-items-center flex-shrink-0 ${statusChip[row.status]}`}>
                      <StatusIcon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="font-semibold text-ink">{row.label}</p>
                        <Badge variant={status.variant}>{status.label}</Badge>
                      </div>
                      {sub && <p className="text-xs text-muted mt-0.5 truncate">{sub}</p>}
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className={`tnum font-semibold ${row.status === 'unpaid' ? 'text-danger' : row.status === 'credit' ? 'text-[#2e7d32]' : 'text-ink'}`}>
                        {row.status === 'credit' ? `−${formatCurrency(row.amount)}` : formatCurrency(row.amount)}
                      </p>
                      {row.receiptDocId ? (
                        <a
                          href={`/api/portal/documents/${row.receiptDocId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-medium text-primary hover:text-primary-hover"
                        >
                          Download
                        </a>
                      ) : row.generatePaymentId ? (
                        <button
                          type="button"
                          onClick={() => handleGenerateReceipt(row.generatePaymentId!)}
                          disabled={generating === row.generatePaymentId}
                          className="text-xs font-medium text-muted hover:text-ink disabled:opacity-50"
                        >
                          {generating === row.generatePaymentId ? 'Getting...' : 'Get receipt'}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Payment plans section */}
      <TenantPaymentPlans />
    </div>
  );
}

// Soft icon-chip background per payment status.
const statusChip: Record<string, string> = {
  paid: 'bg-primary-soft text-primary',
  partial: 'bg-warning-soft text-warning',
  unpaid: 'bg-danger-soft text-danger',
  credit: 'bg-[#e8f5e9] text-[#2e7d32]',
  pending: 'bg-warning-soft text-warning',
  declined: 'bg-danger-soft text-danger',
};
