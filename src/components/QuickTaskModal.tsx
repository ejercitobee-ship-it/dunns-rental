import { useEffect, useState } from 'react';
import { Loader2, Link2 } from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { TextInput, SelectInput, TextareaInput } from './ui/FormField';
import { useToast } from '../context/ToastContext';
import { tasksApi } from '../lib/api';
import type { Task, TaskCategory, TaskPriority } from '../types';

const CATEGORY_OPTIONS: { value: TaskCategory; label: string }[] = [
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'tenant', label: 'Tenant' },
  { value: 'leasing', label: 'Leasing' },
  { value: 'finance', label: 'Finance' },
  { value: 'vendor', label: 'Vendor' },
  { value: 'compliance', label: 'Compliance' },
  { value: 'management', label: 'Management' },
  { value: 'administrative', label: 'Administrative' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'technology', label: 'Technology' },
  { value: 'projects', label: 'Projects' },
  { value: 'other', label: 'Other' },
];

const PRIORITY_OPTIONS: { value: TaskPriority; label: string }[] = [
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
];

const INTERNAL_ROLES = new Set(['super_admin', 'admin', 'manager', 'accountant', 'viewer']);

export interface QuickTaskModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Called with the created task so the caller can toast / refresh if it wants. */
  onCreated?: (task: Task) => void;
  /** Prefill. */
  defaultTitle?: string;
  defaultDescription?: string;
  defaultCategory?: TaskCategory;
  defaultPriority?: TaskPriority;
  /** Link fields carried silently onto the task. */
  tenantId?: string;
  propertyId?: string;
  unitId?: string;
  leaseId?: string;
  maintenanceRequestId?: string;
  /** One short line shown at the top so the user knows what the task attaches to. */
  contextLabel?: string;
}

/**
 * A small "turn this into a task" modal. Opens prefilled from wherever it is
 * triggered (an internal note, a portal message, a maintenance request) and
 * carries the link fields so the new task points back at that tenant / request.
 * The task lands in the normal Tasks page like any other.
 */
export function QuickTaskModal({
  isOpen,
  onClose,
  onCreated,
  defaultTitle,
  defaultDescription,
  defaultCategory,
  defaultPriority,
  tenantId,
  propertyId,
  unitId,
  leaseId,
  maintenanceRequestId,
  contextLabel,
}: QuickTaskModalProps) {
  const { showToast } = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<TaskCategory>('other');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [dueDate, setDueDate] = useState('');
  const [assignedTo, setAssignedTo] = useState('');
  const [saving, setSaving] = useState(false);
  const [team, setTeam] = useState<{ id: string; name: string }[]>([]);

  // Reset the form from the current prefill each time the modal opens.
  useEffect(() => {
    if (!isOpen) return;
    setTitle(defaultTitle || '');
    setDescription(defaultDescription || '');
    setCategory(defaultCategory || 'other');
    setPriority(defaultPriority || 'medium');
    setDueDate('');
    setAssignedTo('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Load assignable internal users once the modal is first opened. Mirrors the
  // Tasks page; if the user cannot list users the task simply starts unassigned.
  useEffect(() => {
    if (!isOpen || team.length > 0) return;
    (async () => {
      try {
        const res = await fetch('/api/admin/users', {
          headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
        });
        if (res.ok) {
          const json = (await res.json()) as {
            data?: { id: string; firstName: string; lastName: string; roleId: string; isActive: boolean }[];
          };
          setTeam(
            (json.data || [])
              .filter(u => u.isActive && INTERNAL_ROLES.has(u.roleId))
              .map(u => ({ id: u.id, name: `${u.firstName} ${u.lastName}`.trim() }))
          );
        }
      } catch { /* leave empty: task can be assigned later */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handleCreate = async () => {
    if (!title.trim()) { showToast('A task title is required', 'error'); return; }
    setSaving(true);
    try {
      const created = await tasksApi.create({
        title: title.trim(),
        description: description.trim() || undefined,
        category,
        status: 'todo',
        priority,
        assignedTo: assignedTo || undefined,
        dueDate: dueDate || undefined,
        tenantId: tenantId || undefined,
        propertyId: propertyId || undefined,
        unitId: unitId || undefined,
        leaseId: leaseId || undefined,
        maintenanceRequestId: maintenanceRequestId || undefined,
      } as Partial<Task>);
      showToast('Task created', 'success');
      onCreated?.(created);
      onClose();
    } catch {
      showToast('Could not create the task', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Create task" size="md">
      <div className="space-y-4">
        {contextLabel && (
          <div className="flex items-center gap-2 rounded-lg bg-primary-soft/60 border border-line px-3 py-2 text-xs text-muted">
            <Link2 className="h-3.5 w-3.5 text-primary flex-shrink-0" />
            <span className="truncate">Linked to {contextLabel}</span>
          </div>
        )}

        <TextInput
          label="Title"
          required
          value={title}
          onChange={e => setTitle(e.target.value)}
          placeholder="What needs doing?"
          autoFocus
        />

        <TextareaInput
          label="Details"
          value={description}
          onChange={e => setDescription(e.target.value)}
          rows={4}
          placeholder="Context for whoever picks this up"
        />

        <div className="grid grid-cols-2 gap-3">
          <SelectInput label="Category" value={category} onChange={e => setCategory(e.target.value as TaskCategory)}>
            {CATEGORY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </SelectInput>
          <SelectInput label="Priority" value={priority} onChange={e => setPriority(e.target.value as TaskPriority)}>
            {PRIORITY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </SelectInput>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <TextInput label="Due date" type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
          <SelectInput label="Assign to" value={assignedTo} onChange={e => setAssignedTo(e.target.value)} disabled={team.length === 0}>
            <option value="">Unassigned</option>
            {team.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </SelectInput>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={handleCreate} disabled={saving}>
            {saving ? <><Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> Creating...</> : 'Create task'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
