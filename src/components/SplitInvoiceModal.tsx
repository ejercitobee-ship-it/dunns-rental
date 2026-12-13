import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { TextInput, SelectInput } from './ui/FormField';
import { maintenanceApi, expensesApi } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatCurrency } from '../lib/utils';
import type { MaintenanceRequest, Property, Unit } from '../types';

interface Line {
  requestId: string;
  amount: string;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  requests: MaintenanceRequest[];
  properties: Property[];
  units: Unit[];
  /** Called after the run so the page can refresh from the server. */
  onDone: () => void | Promise<void>;
}

/**
 * Split one handyman invoice that covers several jobs (often at different
 * properties) into the correct per-property expenses. For each job line it
 * reuses the existing "mark paid" flow (which creates the per-property expense)
 * and, when a file is attached, the existing receipt upload (which files the
 * same invoice in each property's Drive folder and onto the work order). Books
 * stay correct per property; the one invoice reconciles to the sum of the lines.
 */
export function SplitInvoiceModal({ isOpen, onClose, requests, properties, units, onDone }: Props) {
  const { showToast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [lines, setLines] = useState<Line[]>([{ requestId: '', amount: '' }, { requestId: '', amount: '' }]);
  const [submitting, setSubmitting] = useState(false);

  // Jobs that can take an invoice line: still open (not cancelled, not already
  // paid), newest first. A paid job already has its expense, so we leave it out.
  const jobOptions = useMemo(() => {
    const open = requests.filter(r => r.status !== 'cancelled' && r.status !== 'paid');
    const label = (r: MaintenanceRequest) => {
      const prop = r.propertyId ? properties.find(p => p.id === r.propertyId) : null;
      const unit = r.unitId ? units.find(u => u.id === r.unitId) : null;
      const where = [prop?.address || prop?.name, unit ? `Unit ${unit.unitNumber}` : null]
        .filter(Boolean).join(' · ');
      return where ? `${r.title} — ${where}` : r.title;
    };
    return open
      .map(r => ({ id: r.id, label: label(r) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [requests, properties, units]);

  const chosen = lines.map(l => l.requestId).filter(Boolean);
  const total = lines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0);

  const setLine = (i: number, patch: Partial<Line>) =>
    setLines(prev => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const addLine = () => setLines(prev => [...prev, { requestId: '', amount: '' }]);
  const removeLine = (i: number) =>
    setLines(prev => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev));

  const reset = () => {
    setFile(null);
    setLines([{ requestId: '', amount: '' }, { requestId: '', amount: '' }]);
  };

  const close = () => {
    if (submitting) return;
    reset();
    onClose();
  };

  const submit = async () => {
    const valid = lines.filter(l => l.requestId && Number(l.amount) > 0);
    if (valid.length === 0) {
      showToast('Add at least one job with an amount.', 'error');
      return;
    }
    const ids = valid.map(l => l.requestId);
    if (new Set(ids).size !== ids.length) {
      showToast('Each job can appear only once.', 'error');
      return;
    }

    setSubmitting(true);
    const failures: string[] = [];
    let fileWarned = false;
    for (const l of valid) {
      const job = requests.find(r => r.id === l.requestId);
      try {
        await maintenanceApi.pay(l.requestId, Number(l.amount));
        if (file) {
          try {
            await expensesApi.uploadReceipt(`maint-${l.requestId}`, file);
          } catch {
            if (!fileWarned) {
              showToast('A job was marked paid, but attaching the invoice file failed. You can add it from the work order.', 'error');
              fileWarned = true;
            }
          }
        }
      } catch (err) {
        failures.push(`${job?.title || 'A job'}: ${(err as Error).message || 'could not record'}`);
      }
    }

    await onDone();
    setSubmitting(false);

    const okCount = valid.length - failures.length;
    if (failures.length === 0) {
      showToast(`Invoice split across ${okCount} ${okCount === 1 ? 'job' : 'jobs'} and recorded in Finances.`, 'success');
      reset();
      onClose();
    } else {
      showToast(`Recorded ${okCount} of ${valid.length}. Still to do: ${failures.join('; ')}`, 'error');
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={close} title="Split an invoice across jobs" size="lg">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Use this when one handyman invoice covers several jobs, even at different properties. Give each job its
          share of the invoice. Each job is marked paid and recorded as an expense on its own property, so the books
          stay right. The amounts should add up to the invoice total.
        </p>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium text-ink">Jobs on this invoice</label>
            <span className="text-sm text-muted">Total: <span className="font-medium text-ink">{formatCurrency(total)}</span></span>
          </div>

          {lines.map((line, i) => {
            const options = jobOptions.filter(
              o => o.id === line.requestId || !chosen.includes(o.id)
            );
            return (
              <div key={i} className="flex items-start gap-2">
                <div className="flex-1">
                  <SelectInput
                    value={line.requestId}
                    onChange={e => setLine(i, { requestId: e.target.value })}
                  >
                    <option value="">Choose a job…</option>
                    {options.map(o => (
                      <option key={o.id} value={o.id}>{o.label}</option>
                    ))}
                  </SelectInput>
                </div>
                <div className="w-32">
                  <TextInput
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={line.amount}
                    onChange={e => setLine(i, { amount: e.target.value })}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => removeLine(i)}
                  disabled={lines.length <= 1}
                  className="mt-2 text-muted hover:text-danger disabled:opacity-30 disabled:hover:text-muted"
                  aria-label="Remove job"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            );
          })}

          <Button variant="secondary" size="sm" onClick={addLine} type="button">
            <Plus className="h-4 w-4 mr-1" /> Add another job
          </Button>
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium text-ink">Invoice file (optional)</label>
          <input
            type="file"
            accept="image/*,.pdf"
            onChange={e => setFile(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-muted file:mr-3 file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-ink hover:file:border-primary/50"
          />
          <p className="text-xs text-muted">
            {file
              ? `Selected: ${file.name}. The same file is attached to each job and each property's folder.`
              : 'Attach the handyman invoice. It is filed in each property\'s Drive folder and shown on every work order on it.'}
          </p>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={close} disabled={submitting}>Cancel</Button>
          <Button onClick={submit} disabled={submitting}>
            {submitting ? 'Recording…' : 'Record split invoice'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
