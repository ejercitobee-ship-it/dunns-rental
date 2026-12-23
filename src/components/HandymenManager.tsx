import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Wrench, Mail, Phone, Edit2, UserX, RotateCcw, Trash2, FileText } from 'lucide-react';
import { Card, CardContent } from './ui/Card';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Modal } from './ui/Modal';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { useToast } from '../context/ToastContext';
import { useAuth } from '../context/AuthContext';
import { handymenApi, type HandymanInput } from '../lib/api';
import { MAINTENANCE_TRADES, type Handyman } from '../types';
import { TextInput } from './ui/FormField';
import { formatPhone } from '../lib/utils';
import { EmailInput } from './ui/EmailInput';
import { tradeLabel } from '../lib/maintenance';

const inputClass =
  'w-full px-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10';

const emptyForm: HandymanInput = { name: '', companyName: '', phone: '', email: '', trades: [], isActive: true };

/** The admin contractor roster: handymen, vendors, and any contractor who works
 * on your properties. Portal access is optional (leave email blank for record keeping).
 * onCountChange lets a host (the Vendors tab) keep its count in sync. */
export function HandymenManager({ onCountChange }: { onCountChange?: (n: number) => void } = {}) {
  const { showToast } = useToast();
  const { hasPermission } = useAuth();
  const [handymen, setHandymen] = useState<Handyman[]>([]);
  const [loading, setLoading] = useState(true);
  const [isModalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<HandymanInput>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [confirmAction, setConfirmAction] = useState<{ handyman: Handyman; action: 'deactivate' | 'delete' } | null>(null);

  const load = () => {
    handymenApi
      .getAll()
      .then((list) => {
        setHandymen(list);
        onCountChange?.(list.length);
      })
      .catch(() => showToast('Could not load contractor roster', 'error'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openNew = () => {
    setForm(emptyForm);
    setEditingId(null);
    setModalOpen(true);
  };

  const openEdit = (h: Handyman) => {
    setForm({ name: h.name, companyName: h.companyName || '', phone: h.phone || '', email: h.email || '', trades: h.trades, isActive: h.isActive });
    setEditingId(h.id);
    setModalOpen(true);
  };

  const toggleTrade = (trade: string) =>
    setForm((f) => ({
      ...f,
      trades: f.trades.includes(trade) ? f.trades.filter((t) => t !== trade) : [...f.trades, trade],
    }));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || saving) return;
    setSaving(true);
    const done = () => setSaving(false);
    if (editingId) {
      handymenApi
        .update(editingId, form)
        .then(() => {
          showToast('Contractor updated', 'success');
          setModalOpen(false);
          load();
        })
        .catch((err) => showToast((err as Error).message || 'Could not save', 'error'))
        .finally(done);
    } else {
      handymenApi
        .create(form)
        .then((res) => {
          if (form.email && res.emailSent) showToast('Contractor added, invite emailed', 'success');
          else if (form.email && res.inviteUrl) showToast('Contractor added. Mail is off, copy the invite link from the row.', 'info');
          else showToast('Contractor added', 'success');
          setModalOpen(false);
          load();
        })
        .catch((err) => showToast((err as Error).message || 'Could not add contractor', 'error'))
        .finally(done);
    }
  };

  const handleInvite = (h: Handyman) => {
    handymenApi
      .invite(h.id)
      .then((res) => {
        if (res.emailSent) showToast(h.hasLogin ? 'Invite resent' : 'Invite emailed', 'success');
        else if (res.inviteUrl) showToast('Mail is off. Invite link: ' + res.inviteUrl, 'info');
        else showToast('Invite sent', 'success');
        load();
      })
      .catch((err) => showToast((err as Error).message || 'Could not send invite', 'error'));
  };

  const handleDeactivate = (h: Handyman) => {
    if (h.isActive) { setConfirmAction({ handyman: h, action: 'deactivate' }); return; }
    handymenApi
      .update(h.id, { name: h.name, companyName: h.companyName, phone: h.phone, email: h.email, trades: h.trades, isActive: !h.isActive })
      .then(() => {
        showToast('Contractor reactivated', 'success');
        load();
      })
      .catch((err) => showToast((err as Error).message || 'Could not update', 'error'));
  };

  const handleDelete = (h: Handyman) => {
    setConfirmAction({ handyman: h, action: 'delete' });
  };

  const executeConfirmAction = () => {
    if (!confirmAction) return;
    const { handyman: h, action } = confirmAction;
    setConfirmAction(null);
    if (action === 'deactivate') {
      handymenApi
        .update(h.id, { name: h.name, companyName: h.companyName, phone: h.phone, email: h.email, trades: h.trades, isActive: false })
        .then(() => { showToast('Contractor deactivated', 'success'); load(); })
        .catch((err) => showToast((err as Error).message || 'Could not update', 'error'));
    } else {
      handymenApi
        .remove(h.id)
        .then(() => { showToast('Contractor removed', 'success'); load(); })
        .catch((err) => showToast((err as Error).message || 'Could not remove', 'error'));
    }
  };

  return (
    <Card>
      <CardContent className="p-5 sm:p-6">
        <div className="flex items-center justify-between gap-4 mb-4">
          <div className="flex items-center gap-2">
            <Wrench className="h-4 w-4 text-faint" />
            <h2 className="font-medium text-ink">Contractor Roster</h2>
            <span className="text-xs text-muted">handymen and vendors who work on your properties</span>
          </div>
          <Button variant="secondary" onClick={openNew}>
            <Plus className="h-4 w-4 mr-1.5" />
            Add contractor
          </Button>
        </div>

        {loading ? (
          <p className="text-sm text-muted py-4">Loading.</p>
        ) : handymen.length === 0 ? (
          <p className="text-sm text-muted py-4">No contractors yet. Add your handymen and vendors so jobs can be assigned to them.</p>
        ) : (
          <div className="divide-y divide-line">
            {handymen.map((h) => (
              <div key={h.id} className="py-3 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`font-medium ${h.isActive ? 'text-ink' : 'text-faint line-through'}`}>{h.name}</span>
                    {h.companyName && <span className="text-xs text-muted">({h.companyName})</span>}
                    {!h.isActive && <Badge variant="secondary">Inactive</Badge>}
                    {h.hasLogin ? (
                      <Badge variant="success">Has login</Badge>
                    ) : (
                      <Badge variant="warning">No login</Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-muted flex-wrap">
                    {h.phone && (
                      <span className="inline-flex items-center gap-1"><Phone className="h-3 w-3" />{formatPhone(h.phone)}</span>
                    )}
                    {h.email && (
                      <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3" />{h.email}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                    {h.trades.length === 0 ? (
                      <span className="text-xs text-faint">No trades set</span>
                    ) : (
                      h.trades.map((t) => (
                        <span key={t} className="text-[11px] px-1.5 py-0.5 rounded bg-primary-soft text-primary">
                          {tradeLabel(t)}
                        </span>
                      ))
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  {h.email && (
                    <button
                      onClick={() => handleInvite(h)}
                      className="text-xs font-medium text-primary hover:text-primary-hover px-2 py-1 rounded-md hover:bg-primary-soft transition-colors"
                      title={h.hasLogin ? 'Resend invite' : 'Send invite'}
                    >
                      {h.hasLogin ? 'Resend invite' : 'Invite'}
                    </button>
                  )}
                  {hasPermission('properties_view') && (
                    <Link
                      to={`/vendors/${h.id}/statement`}
                      className="p-1.5 text-faint hover:text-ink hover:bg-black/[0.05] rounded-md transition-colors"
                      title="Payment statement"
                    >
                      <FileText className="h-4 w-4" />
                    </Link>
                  )}
                  <button
                    onClick={() => openEdit(h)}
                    className="p-1.5 text-faint hover:text-ink hover:bg-black/[0.05] rounded-md transition-colors"
                    title="Edit"
                  >
                    <Edit2 className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => handleDeactivate(h)}
                    className="p-1.5 text-faint hover:text-ink hover:bg-black/[0.05] rounded-md transition-colors"
                    title={h.isActive ? 'Deactivate' : 'Reactivate'}
                  >
                    {h.isActive ? <UserX className="h-4 w-4" /> : <RotateCcw className="h-4 w-4" />}
                  </button>
                  {hasPermission('users_delete') && (
                    <button
                      onClick={() => handleDelete(h)}
                      className="p-1.5 text-faint hover:text-danger hover:bg-danger-soft rounded-md transition-colors"
                      title="Remove permanently"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Modal
        isOpen={isModalOpen}
        onClose={() => setModalOpen(false)}
        title={editingId ? 'Edit contractor' : 'Add contractor'}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <TextInput label="Name" name="contractorName" required
              value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g. Mike Reyes" />
            <TextInput label="Company Name" name="contractorCompany"
              value={form.companyName || ''} onChange={(e) => setForm({ ...form, companyName: e.target.value })}
              placeholder="e.g. Reyes Plumbing LLC" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <TextInput label="Phone" name="contractorPhone" type="tel"
              value={formatPhone(form.phone || '')} onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })} />
            <div>
              <label className="block text-sm font-medium text-ink mb-1.5">Email</label>
              <EmailInput
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="Optional. Enables portal login"
                className={inputClass}
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Trades</label>
            <p className="text-xs text-muted mb-2">For job matching. Leave blank if adding for records only. General covers all categories.</p>
            <div className="flex flex-wrap gap-2">
              {MAINTENANCE_TRADES.map((t) => {
                const on = form.trades.includes(t);
                return (
                  <button
                    type="button"
                    key={t}
                    onClick={() => toggleTrade(t)}
                    className={`text-sm px-3 py-1.5 rounded-lg border transition-colors ${
                      on ? 'border-primary bg-primary-soft text-primary' : 'border-line text-muted hover:text-ink'
                    }`}
                  >
                    {tradeLabel(t)}
                  </button>
                );
              })}
            </div>
          </div>
          {editingId && (
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={form.isActive !== false}
                onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
              />
              Active (receives jobs)
            </label>
          )}
          {!editingId && form.email && (
            <p className="text-xs text-muted">An invite to set their password will be emailed when you save. Leave email blank to add for record keeping only.</p>
          )}
          {!editingId && !form.email && (
            <p className="text-xs text-muted">No email means no portal access. You can add one later if they need to log in.</p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving.' : editingId ? 'Save' : 'Add contractor'}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={!!confirmAction}
        onClose={() => setConfirmAction(null)}
        onConfirm={executeConfirmAction}
        title={confirmAction?.action === 'delete' ? 'Remove Contractor' : 'Deactivate Contractor'}
        message={confirmAction?.action === 'delete'
          ? `Permanently remove ${confirmAction?.handyman.name}? This deletes their record and login. Past jobs stay but will no longer show this contractor. This cannot be undone.`
          : `Deactivate ${confirmAction?.handyman.name}? They stop receiving new jobs but their record stays.`}
        confirmText={confirmAction?.action === 'delete' ? 'Remove' : 'Deactivate'}
        variant="danger"
      />
    </Card>
  );
}
