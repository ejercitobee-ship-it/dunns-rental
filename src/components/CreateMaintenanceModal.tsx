import { useState } from 'react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { TextInput, SelectInput, TextareaInput } from './ui/FormField';
import { useApp } from '../context/AppContext';
import { useToast } from '../context/ToastContext';
import { todayLocalDate } from '../lib/utils';
import { MAINTENANCE_TRADES } from '../types';
import type { MaintenancePriority } from '../types';

const CATEGORIES = [...MAINTENANCE_TRADES];

interface Props {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  /** Prefilled from the tenant's current lease; the request is filed against these. */
  propertyId?: string;
  unitId?: string;
  tenantName?: string;
}

/**
 * Create a maintenance request from a tenant's profile. The property, unit, and
 * tenant are prefilled from the tenant's lease so the office can log a repair
 * without leaving for the Maintenance page. It files the same kind of request
 * the Maintenance page does (status 'submitted', no cost yet), so the full
 * workflow (assign, schedule, approve, pay) continues there.
 */
export function CreateMaintenanceModal({ open, onClose, tenantId, propertyId, unitId, tenantName }: Props) {
  const { addMaintenance } = useApp();
  const { showToast } = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('general');
  const [priority, setPriority] = useState<MaintenancePriority>('medium');
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setTitle(''); setDescription(''); setCategory('general'); setPriority('medium');
  };

  const handleClose = () => {
    if (busy) return;
    reset();
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      await addMaintenance({
        title: title.trim(),
        description: description.trim() || undefined,
        category,
        priority,
        status: 'submitted',
        cost: 0,
        propertyId: propertyId || undefined,
        unitId: unitId || undefined,
        tenantId,
        reportedDate: todayLocalDate(),
        createdBy: 'admin',
      });
      showToast('Maintenance request created', 'success');
      reset();
      onClose();
    } catch (err) {
      showToast((err as Error).message || 'Could not create the request', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={open} onClose={handleClose} title={tenantName ? `New request for ${tenantName}` : 'New maintenance request'} size="md">
      <form onSubmit={handleSubmit} className="space-y-4">
        <TextInput
          label="Title"
          required
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder="e.g. Leaking kitchen faucet"
        />
        <TextareaInput
          label="Description"
          rows={2}
          value={description}
          onChange={e => setDescription(e.target.value)}
          placeholder="What needs fixing?"
        />
        <div className="grid grid-cols-2 gap-4">
          <SelectInput
            label="Category"
            value={category}
            onChange={e => setCategory(e.target.value)}
            className="capitalize"
          >
            {CATEGORIES.map(c => <option key={c} value={c} className="capitalize">{c}</option>)}
          </SelectInput>
          <SelectInput
            label="Priority"
            value={priority}
            onChange={e => setPriority(e.target.value as MaintenancePriority)}
            className="capitalize"
          >
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
            <option value="urgent">Urgent</option>
          </SelectInput>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={handleClose} disabled={busy}>Cancel</Button>
          <Button type="submit" disabled={busy || !title.trim()}>{busy ? 'Creating…' : 'Create request'}</Button>
        </div>
      </form>
    </Modal>
  );
}
