import { useEffect, useState } from 'react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { TextInput, SelectInput } from './ui/FormField';
import { useApp } from '../context/AppContext';
import { useToast } from '../context/ToastContext';
import { todayLocalDate, formatMonthYear } from '../lib/utils';
import type { LateFee, PaymentMethod } from '../types';

const METHOD_OPTIONS: { value: PaymentMethod; label: string }[] = [
  { value: 'zelle', label: 'Zelle' },
  { value: 'cash', label: 'Cash' },
  { value: 'check', label: 'Check' },
  { value: 'money_order', label: 'Money Order' },
  { value: 'venmo', label: 'Venmo' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'card', label: 'Card' },
  { value: 'other', label: 'Other' },
];

interface Props {
  fee: LateFee | null;
  onClose: () => void;
}

/**
 * Record that an assessed late fee was collected. Creates a paid payment with a
 * `late_fee` allocation for the fee's period, which the server uses to flip the
 * late fee to Paid (or Partial) and which counts as Late Fee income on reports.
 * Shared by the tenant profile and the Rent Management Late Fees tab.
 */
export function MarkLateFeePaidModal({ fee, onClose }: Props) {
  const { addRentPayment, refreshData } = useApp();
  const { showToast } = useToast();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('zelle');
  const [date, setDate] = useState(todayLocalDate());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (fee) {
      setAmount(String(fee.amount));
      setMethod('zelle');
      setDate(todayLocalDate());
    }
  }, [fee]);

  const submit = async () => {
    if (!fee || busy) return;
    const amt = Number(amount);
    if (!(amt > 0)) {
      showToast('Enter an amount greater than zero.', 'error');
      return;
    }
    setBusy(true);
    try {
      const dueDate = `${fee.year}-${String(fee.month).padStart(2, '0')}-01`;
      await addRentPayment({
        leaseId: fee.leaseId,
        paidByTenantId: fee.tenantId,
        amount: amt,
        month: fee.month,
        year: fee.year,
        status: 'paid',
        receivedDate: date,
        paidDate: date,
        paymentMethod: method,
        dueDate,
        notes: `Late fee payment (${formatMonthYear(fee.month, fee.year)})`,
        allocations: [{ month: fee.month, year: fee.year, amount: amt, type: 'late_fee' }],
        // A late fee payment must never auto-tick a rent payment-plan installment.
        skipPlanLink: true,
      });
      await refreshData();
      showToast('Late fee marked paid.', 'success');
      onClose();
    } catch (err) {
      showToast((err as Error).message || 'Could not record the late fee payment.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={!!fee} onClose={() => !busy && onClose()} title="Mark Late Fee Paid" size="sm">
      {fee && (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Record the collected late fee for {formatMonthYear(fee.month, fee.year)}. It is counted as Late Fee
            income. Lower the amount for a partial payment.
          </p>
          <TextInput
            label="Amount collected"
            name="lfAmount"
            type="number"
            step="0.01"
            value={amount}
            onChange={e => setAmount(e.target.value)}
          />
          <div className="grid grid-cols-2 gap-4">
            <SelectInput
              label="Method"
              name="lfMethod"
              value={method}
              onChange={e => setMethod(e.target.value as PaymentMethod)}
            >
              {METHOD_OPTIONS.map(o => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </SelectInput>
            <TextInput
              label="Date received"
              name="lfDate"
              type="date"
              value={date}
              onChange={e => setDate(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => onClose()} disabled={busy}>Cancel</Button>
            <Button onClick={submit} disabled={busy || !(Number(amount) > 0)}>
              {busy ? 'Saving...' : 'Mark Paid'}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
