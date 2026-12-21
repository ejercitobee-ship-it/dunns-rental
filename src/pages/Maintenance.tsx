import { useState, useMemo, useEffect, useCallback } from 'react';
import { Plus, Wrench, Search, Edit2, Trash2, Clock, FileText, Download, User, MapPin, Calendar, ChevronRight, Image, Send, Copy, Check, MessageSquare, ClipboardList } from 'lucide-react';
import { StaffThread } from '../components/StaffThread';
import { Card, CardContent } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { PageHeader } from '../components/ui/PageHeader';
import { Badge } from '../components/ui/Badge';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { TextInput, SelectInput, TextareaInput } from '../components/ui/FormField';
import { formatCurrency, formatDate, todayLocalDate } from '../lib/utils';
import { EmailInput } from '../components/ui/EmailInput';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { MAINTENANCE_TRADES, type Handyman } from '../types';
import type { MaintenanceRequest, MaintenancePriority, MaintenanceStatus, MaintenanceStatusLog } from '../types';
import { STATUS_BADGE, STATUS_LABEL, approvalBadge, tradeLabel, summaryStatusLabel, isWorkComplete } from '../lib/maintenance';
import { handymenApi, maintenanceApi, expensesApi, vendorSubmissionsApi, type VendorSubmission } from '../lib/api';
import { SplitInvoiceModal } from '../components/SplitInvoiceModal';
import { QuickTaskModal } from '../components/QuickTaskModal';

/** Which active handymen may take a job in this category (general sees all). */
function eligibleHandymen(handymen: Handyman[], category?: string): Handyman[] {
  const cat = category && category.trim() ? category : 'general';
  return handymen.filter((h) => h.isActive && (h.trades.includes('general') || h.trades.includes(cat)));
}

const CATEGORIES = [...MAINTENANCE_TRADES];

const priorityBadge: Record<MaintenancePriority, 'secondary' | 'warning' | 'destructive'> = {
  low: 'secondary',
  medium: 'secondary',
  high: 'warning',
  urgent: 'destructive',
};

const emptyForm = {
  title: '',
  description: '',
  propertyId: '',
  unitId: '',
  tenantId: '',
  category: 'general',
  priority: 'medium' as MaintenancePriority,
  status: 'submitted' as MaintenanceStatus,
  cost: 0,
  vendor: '',
  reportedDate: todayLocalDate(),
  notes: '',
};

type FilterStatus = MaintenanceStatus | 'all' | 'pending_approval' | 'needs_invoice_review';

export function Maintenance() {
  const { maintenance, properties, units, tenants, addMaintenance, updateMaintenance, deleteMaintenance, dispatch, refreshData } = useApp();
  const { showToast } = useToast();
  const { hasPermission } = useAuth();
  // Maintenance create/edit map to properties_edit; delete to properties_delete.
  const canEditMaintenance = hasPermission('properties_edit');
  const canApproveMaintenance = hasPermission('maintenance_approve');
  const canCreateTask = hasPermission('tasks_create');
  const canDeleteMaintenance = hasPermission('properties_delete');
  // Splitting an invoice marks jobs paid (properties_edit) and attaches the
  // invoice file to the expenses (finances_expenses), so it needs both.
  const canSplitInvoice = canEditMaintenance && hasPermission('finances_expenses');
  const [splitOpen, setSplitOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<FilterStatus>('all');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [handymen, setHandymen] = useState<Handyman[]>([]);
  const [payTarget, setPayTarget] = useState<MaintenanceRequest | null>(null);
  const [payCost, setPayCost] = useState('');
  // Optional invoice image/PDF attached when marking a job paid. It uploads to
  // the same expense the pay step creates (id maint-<requestId>), which stores
  // it in the property's Drive folder and syncs it onto the work order.
  const [payInvoiceFile, setPayInvoiceFile] = useState<File | null>(null);
  const [resolveTarget, setResolveTarget] = useState<MaintenanceRequest | null>(null);
  const [resolveReason, setResolveReason] = useState('');
  const [approveTarget, setApproveTarget] = useState<MaintenanceRequest | null>(null);
  const [approveCost, setApproveCost] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Invoice review state.
  const [invoiceTarget, setInvoiceTarget] = useState<MaintenanceRequest | null>(null);
  const [invoiceAction, setInvoiceAction] = useState<'approve' | 'reject' | 'revision'>('approve');
  const [invoiceReason, setInvoiceReason] = useState('');

  // Vendor form link state.
  const [vendorLinkTarget, setVendorLinkTarget] = useState<MaintenanceRequest | null>(null);
  const [vendorLinkEmail, setVendorLinkEmail] = useState('');
  const [vendorLinkName, setVendorLinkName] = useState('');
  const [vendorLinkResult, setVendorLinkResult] = useState<{ url: string; emailed: boolean } | null>(null);
  const [vendorLinkSending, setVendorLinkSending] = useState(false);
  const [vendorLinkCopied, setVendorLinkCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<{ type: 'request' | 'vendor'; id: string } | null>(null);

  // Vendor submissions state.
  const [vendorSubmissions, setVendorSubmissions] = useState<VendorSubmission[]>([]);
  const [vendorSubBusy, setVendorSubBusy] = useState<string | null>(null);
  const [vendorSubRejectId, setVendorSubRejectId] = useState<string | null>(null);
  const [vendorSubRejectReason, setVendorSubRejectReason] = useState('');

  // Detail drawer state.
  const [detailTarget, setDetailTarget] = useState<MaintenanceRequest | null>(null);
  const [taskTarget, setTaskTarget] = useState<MaintenanceRequest | null>(null);
  const [detailHistory, setDetailHistory] = useState<MaintenanceStatusLog[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  useEffect(() => {
    handymenApi.getAll().then(setHandymen).catch(() => setHandymen([]));
    if (canApproveMaintenance) {
      vendorSubmissionsApi.list().then(setVendorSubmissions).catch(() => {});
    }
  }, [canApproveMaintenance]);

  const handymanName = (id?: string) => handymen.find(h => h.id === id)?.name;
  const handymanCompany = (id?: string) => handymen.find(h => h.id === id)?.companyName;
  // Prefer the name/company embedded on the work order by the server; fall back
  // to the roster lookup. This keeps the assignee visible even before the
  // handymen roster finishes loading (previously showed "Unknown").
  const assigneeName = (m: MaintenanceRequest) => m.assignedHandymanName || handymanName(m.assignedHandymanId);
  const assigneeCompany = (m: MaintenanceRequest) => m.assignedHandymanCompany || handymanCompany(m.assignedHandymanId);
  const tenantName = (id?: string) => {
    const t = tenants.find(t => t.id === id);
    return t ? `${t.firstName} ${t.lastName}` : undefined;
  };

  const openDetail = useCallback((m: MaintenanceRequest) => {
    setDetailTarget(m);
    setHistoryLoading(true);
    maintenanceApi.getHistory(m.id)
      .then(setDetailHistory)
      .catch(() => setDetailHistory([]))
      .finally(() => setHistoryLoading(false));
  }, []);

  const assignHandyman = async (m: MaintenanceRequest, handymanId: string) => {
    setBusyId(m.id);
    try {
      const updated = await maintenanceApi.assign(m.id, handymanId || null);
      dispatch({ type: 'UPDATE_MAINTENANCE', payload: updated });
      showToast(handymanId ? 'Handyman assigned' : 'Assignment cleared', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not assign', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const releaseJob = async (m: MaintenanceRequest) => {
    setBusyId(m.id);
    try {
      const updated = await maintenanceApi.release(m.id);
      dispatch({ type: 'UPDATE_MAINTENANCE', payload: updated });
      showToast('Released to handymen', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not release', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openPay = (m: MaintenanceRequest) => {
    setPayTarget(m);
    setPayCost(m.cost ? String(m.cost) : '');
    setPayInvoiceFile(null);
  };

  const confirmPay = async () => {
    if (!payTarget) return;
    const cost = Number(payCost);
    if (!Number.isFinite(cost) || cost < 0) {
      showToast('Enter a valid amount', 'error');
      return;
    }
    setBusyId(payTarget.id);
    try {
      const updated = await maintenanceApi.pay(payTarget.id, cost);
      dispatch({ type: 'UPDATE_MAINTENANCE', payload: updated });

      // Attach the invoice if one was chosen. The pay step just created the
      // expense "maint-<requestId>"; uploading the receipt to it stores the
      // file in Drive and syncs it back onto the work order. The payment is
      // already recorded, so a failed upload is a soft warning, not a failure.
      if (payInvoiceFile) {
        try {
          await expensesApi.uploadReceipt(`maint-${payTarget.id}`, payInvoiceFile);
          showToast('Recorded as paid with the invoice attached. It now counts in Finances.', 'success');
        } catch (upErr) {
          showToast(`Payment recorded, but the invoice did not upload: ${(upErr as Error).message || 'try again from the work order'}`, 'error');
        }
      } else {
        showToast('Recorded as paid. It now counts in Finances.', 'success');
      }

      await refreshData();
      setPayTarget(null);
      setPayInvoiceFile(null);
    } catch (err) {
      showToast((err as Error).message || 'Could not record payment', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openResolveNoCost = (m: MaintenanceRequest) => {
    setResolveTarget(m);
    setResolveReason('');
  };

  const confirmResolveNoCost = async () => {
    if (!resolveTarget) return;
    setBusyId(resolveTarget.id);
    try {
      const updated = await maintenanceApi.resolveNoCost(resolveTarget.id, resolveReason.trim() || undefined);
      dispatch({ type: 'UPDATE_MAINTENANCE', payload: updated });
      await refreshData();
      showToast('Closed as resolved, no cost. The tenant was notified.', 'success');
      setResolveTarget(null);
    } catch (err) {
      showToast((err as Error).message || 'Could not close the request', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const openApprove = (m: MaintenanceRequest) => {
    setApproveTarget(m);
    setApproveCost(m.reportedCost != null ? String(m.reportedCost) : (m.cost ? String(m.cost) : ''));
  };

  const confirmApprove = async () => {
    if (!approveTarget) return;
    const cost = Number(approveCost);
    if (!Number.isFinite(cost) || cost < 0) {
      showToast('Enter a valid amount', 'error');
      return;
    }
    setBusyId(approveTarget.id);
    try {
      const updated = await maintenanceApi.approve(approveTarget.id, cost);
      dispatch({ type: 'UPDATE_MAINTENANCE', payload: updated });
      await refreshData();
      // Show different message depending on whether it went to invoicing flow.
      if (updated.status === 'approved_for_invoicing') {
        showToast('Approved. The handyman has been notified to submit their invoice.', 'success');
      } else {
        showToast('Approved. Mark it paid when the payment is sent.', 'success');
      }
      setApproveTarget(null);
    } catch (err) {
      showToast((err as Error).message || 'Could not approve', 'error');
    } finally {
      setBusyId(null);
    }
  };

  // Invoice review actions.
  const openInvoiceReview = (m: MaintenanceRequest) => {
    setInvoiceTarget(m);
    setInvoiceAction('approve');
    setInvoiceReason('');
  };

  const confirmInvoiceReview = async () => {
    if (!invoiceTarget) return;
    if (invoiceAction !== 'approve' && !invoiceReason.trim()) {
      showToast('Provide a reason for the rejection or revision.', 'error');
      return;
    }
    setBusyId(invoiceTarget.id);
    try {
      const updated = await maintenanceApi.invoiceReview(
        invoiceTarget.id,
        invoiceAction,
        invoiceAction !== 'approve' ? invoiceReason.trim() : undefined
      );
      dispatch({ type: 'UPDATE_MAINTENANCE', payload: updated });
      await refreshData();
      if (invoiceAction === 'approve') {
        showToast('Invoice approved. The expense has been recorded.', 'success');
      } else {
        showToast('Invoice sent back for revision. The handyman has been notified.', 'success');
      }
      setInvoiceTarget(null);
    } catch (err) {
      showToast((err as Error).message || 'Could not review invoice', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const propertyName = (id?: string) => properties.find(p => p.id === id)?.name || '—';
  const unitNumber = (id?: string) => units.find(u => u.id === id)?.unitNumber;

  const stats = useMemo(() => {
    const pendingApproval = maintenance.filter(m => m.needsApproval && m.status !== 'cancelled').length;
    // "Invoices to review" counts jobs awaiting the handyman's invoice AND invoices already submitted for admin review.
    const invoicesActionNeeded = maintenance.filter(m => m.status === 'approved_for_invoicing' || m.status === 'invoice_submitted').length;
    // "In progress" counts all active work statuses before the invoice phase.
    const activeStatuses = new Set<string>(['submitted', 'available', 'assigned', 'scheduled', 'in_progress', 'completed']);
    const inProgress = maintenance.filter(m => activeStatuses.has(m.status) && !m.needsApproval).length;
    const urgent = maintenance.filter(m => m.priority === 'urgent' && m.status !== 'paid' && m.status !== 'invoice_approved' && m.status !== 'cancelled').length;
    const spend = maintenance.filter(m => m.status === 'paid' || m.status === 'invoice_approved').reduce((s, m) => s + (m.cost || 0), 0);
    return { pendingApproval, invoicesActionNeeded, inProgress, urgent, spend };
  }, [maintenance]);

  const filtered = useMemo(() => {
    return maintenance.filter(m => {
      const matchesStatus =
        statusFilter === 'all' ? true
        : statusFilter === 'pending_approval' ? !!m.needsApproval
        : statusFilter === 'needs_invoice_review' ? m.status === 'invoice_submitted'
        : m.status === statusFilter;
      const q = search.toLowerCase();
      const mt = m.tenantId ? tenants.find(t => t.id === m.tenantId) : null;
      const matchesSearch =
        !q ||
        m.title.toLowerCase().includes(q) ||
        propertyName(m.propertyId).toLowerCase().includes(q) ||
        (m.vendor || '').toLowerCase().includes(q) ||
        (assigneeName(m) || '').toLowerCase().includes(q) ||
        (assigneeCompany(m) || '').toLowerCase().includes(q) ||
        (mt && (
          `${mt.firstName} ${mt.lastName}`.toLowerCase().includes(q) ||
          (mt.tenantNumber || '').toLowerCase().includes(q) ||
          (mt.email || '').toLowerCase().includes(q) ||
          (mt.phone || '').toLowerCase().includes(q) ||
          (mt.notes || '').toLowerCase().includes(q) ||
          (mt.emergencyContact?.name || '').toLowerCase().includes(q) ||
          (mt.emergencyContact?.phone || '').toLowerCase().includes(q)
        ));
      return matchesStatus && matchesSearch;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maintenance, statusFilter, search, properties, tenants]);

  // Map vendor submissions by their linked maintenance request ID for inline display.
  const subsByRequest = useMemo(() => {
    const map = new Map<string, typeof vendorSubmissions>();
    for (const s of vendorSubmissions) {
      if (!s.maintenanceRequestId) continue;
      const arr = map.get(s.maintenanceRequestId) || [];
      arr.push(s);
      map.set(s.maintenanceRequestId, arr);
    }
    return map;
  }, [vendorSubmissions]);

  const availableUnits = units.filter(u => !form.propertyId || u.propertyId === form.propertyId);

  const openNew = () => {
    setForm(emptyForm);
    setEditingId(null);
    setIsModalOpen(true);
  };

  const openEdit = (m: MaintenanceRequest) => {
    setForm({
      title: m.title,
      description: m.description || '',
      propertyId: m.propertyId || '',
      unitId: m.unitId || '',
      tenantId: m.tenantId || '',
      category: m.category || 'general',
      priority: m.priority,
      status: m.status,
      cost: m.cost || 0,
      vendor: m.vendor || '',
      reportedDate: m.reportedDate || todayLocalDate(),
      notes: m.notes || '',
    });
    setEditingId(m.id);
    setIsModalOpen(true);
  };

  const openVendorLink = (m: MaintenanceRequest) => {
    setVendorLinkTarget(m);
    setVendorLinkEmail('');
    setVendorLinkName('');
    setVendorLinkResult(null);
    setVendorLinkCopied(false);
  };

  const generateVendorLink = async () => {
    if (!vendorLinkTarget || vendorLinkSending) return;
    setVendorLinkSending(true);
    try {
      const res = await maintenanceApi.vendorLink(vendorLinkTarget.id, {
        vendorEmail: vendorLinkEmail.trim() || undefined,
        vendorName: vendorLinkName.trim() || undefined,
      });
      setVendorLinkResult({ url: res.url, emailed: res.emailed });
      showToast(res.emailed ? 'Invoice form sent to vendor' : 'Invoice form link generated', 'success');
    } catch {
      showToast('Failed to generate vendor link', 'error');
    } finally {
      setVendorLinkSending(false);
    }
  };

  const copyVendorLink = async () => {
    if (!vendorLinkResult) return;
    try {
      await navigator.clipboard.writeText(vendorLinkResult.url);
      setVendorLinkCopied(true);
      showToast('Link copied to clipboard', 'success');
      setTimeout(() => setVendorLinkCopied(false), 2000);
    } catch {
      showToast('Failed to copy link', 'error');
    }
  };

  const handleVendorSubAction = async (id: string, action: 'approve' | 'paid' | 'reject', rejectionReason?: string) => {
    setVendorSubBusy(id);
    try {
      const updated = await vendorSubmissionsApi.updateStatus(id, action, {
        rejectionReason: rejectionReason || undefined,
      });
      setVendorSubmissions(prev => prev.map(s => s.id === id ? updated : s));
      const msgs = { approve: 'Invoice approved', paid: 'Marked as paid', reject: 'Revision requested' };
      showToast(msgs[action], 'success');
      setVendorSubRejectId(null);
      setVendorSubRejectReason('');
      // Refresh expenses if we approved (new expense created).
      if (action === 'approve') refreshData();
    } catch (err) {
      showToast((err as Error).message || 'Action failed', 'error');
    } finally {
      setVendorSubBusy(null);
    }
  };

  const handleDeleteVendorSub = async (id: string) => {
    setVendorSubBusy(id);
    try {
      await vendorSubmissionsApi.remove(id);
      setVendorSubmissions(prev => prev.filter(s => s.id !== id));
      showToast('Vendor submission deleted', 'success');
      refreshData();
    } catch (err) {
      showToast((err as Error).message || 'Could not delete', 'error');
    } finally {
      setVendorSubBusy(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) return;
    try {
      const payload = {
        ...form,
        cost: Number(form.cost) || 0,
        propertyId: form.propertyId || undefined,
        unitId: form.unitId || undefined,
        tenantId: form.tenantId || undefined,
      };
      if (editingId) {
        await updateMaintenance({ id: editingId, ...payload });
        await refreshData();
        showToast('Request updated', 'success');
      } else {
        await addMaintenance(payload);
        showToast('Request created', 'success');
      }
      setIsModalOpen(false);
    } catch (err) {
      showToast((err as Error).message || 'Could not save the request', 'error');
    }
  };

  const quickStatus = async (m: MaintenanceRequest, status: MaintenanceStatus) => {
    try {
      await updateMaintenance({ ...m, status });
      await refreshData();
      showToast(`Marked ${STATUS_LABEL[status].toLowerCase()}`, 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not update', 'error');
    }
  };

  const handleDelete = async (m: MaintenanceRequest) => {
    try {
      await deleteMaintenance(m.id);
      showToast('Request deleted', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not delete', 'error');
    }
  };

  // Helper: is this request in the active invoice workflow (not just needsApproval).
  const isInvoiceStatus = (s: MaintenanceStatus) =>
    s === 'approved_for_invoicing' || s === 'invoice_submitted' || s === 'invoice_approved';

  // Helper: can the quick Start/Complete buttons show.
  const showQuickToggle = (m: MaintenanceRequest) =>
    !m.needsApproval && !isInvoiceStatus(m.status) &&
    m.status !== 'paid' && m.status !== 'cancelled';

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operations"
        title="Maintenance"
        actions={
          canEditMaintenance ? (
            <div className="flex gap-2">
              {canSplitInvoice && (
                <Button variant="secondary" onClick={() => setSplitOpen(true)}>
                  <FileText className="h-4 w-4 mr-2" />
                  Split invoice
                </Button>
              )}
              <Button onClick={openNew}>
                <Plus className="h-4 w-4 mr-2" />
                New Request
              </Button>
            </div>
          ) : undefined
        }
      />

      {/* Stats — deep evergreen strip matching the dashboard hero. Counts that
          need action turn amber; urgent turns coral. */}
      <div
        className="relative overflow-hidden rounded-2xl px-5 sm:px-7 py-5 shadow-[0_18px_40px_-20px_rgba(16,51,42,0.7)]"
        style={{ background: 'radial-gradient(120% 160% at 100% 0%, rgba(201,169,110,0.18) 0%, transparent 46%), linear-gradient(160deg, #123026 0%, #0b1f19 100%)' }}
      >
        <div aria-hidden className="pointer-events-none absolute inset-0 z-0">
          <span className="absolute rounded-full" style={{ top: -60, right: -30, width: 240, height: 240, background: 'radial-gradient(circle, rgba(142,230,176,0.32) 0%, transparent 68%)', filter: 'blur(18px)' }} />
          <span className="absolute rounded-full" style={{ bottom: -80, left: '14%', width: 260, height: 260, background: 'radial-gradient(circle, rgba(45,160,140,0.24) 0%, transparent 70%)', filter: 'blur(20px)' }} />
        </div>
        <div className="relative z-10 grid grid-cols-2 lg:grid-cols-4 gap-5 lg:gap-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Pending approval</p>
            <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: stats.pendingApproval > 0 ? '#f1b06a' : '#ffffff' }}>{stats.pendingApproval}</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Invoices to review</p>
            <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: stats.invoicesActionNeeded > 0 ? '#f1b06a' : '#ffffff' }}>{stats.invoicesActionNeeded}</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">In progress</p>
            <p className="font-display text-[26px] leading-none font-semibold text-white tnum mt-1.5">{stats.inProgress}</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Urgent</p>
            <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: stats.urgent > 0 ? '#f3b0a8' : '#8ee6b0' }}>{stats.urgent}</p>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-faint" />
          <input
            type="text"
            placeholder="Search by title, property, vendor, or handyman..."
            className="w-full pl-10 pr-4 py-2 border border-line rounded-lg bg-surface text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-primary/10 focus:border-primary-line"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
        <select
          className="px-3 py-2 border border-line rounded-lg bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/10"
          value={statusFilter}
          onChange={e => setStatusFilter(e.target.value as FilterStatus)}
        >
          <option value="all">All Statuses</option>
          <option value="pending_approval">Pending approval</option>
          <option value="needs_invoice_review">Invoices to review</option>
          <option value="submitted">Submitted</option>
          <option value="available">Available</option>
          <option value="assigned">Assigned</option>
          <option value="scheduled">Scheduled</option>
          <option value="in_progress">In progress</option>
          <option value="completed">Completed</option>
          <option value="approved_for_invoicing">Awaiting invoice</option>
          <option value="invoice_submitted">Invoice submitted</option>
          <option value="invoice_approved">Invoice approved</option>
          <option value="paid">Paid</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {/* List */}
      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto sm:overflow-visible">
            <table className="w-full min-w-[820px] sm:min-w-0">
              <thead>
                <tr className="border-b border-line bg-canvas/60">
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Request</th>
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Property</th>
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Priority</th>
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Status</th>
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Handyman</th>
                  <th className="text-right py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Cost</th>
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Reported</th>
                  <th className="text-right py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(m => (
                  <tr key={m.id} onClick={() => openDetail(m)} className="border-b border-line last:border-0 hover:bg-black/[0.02] cursor-pointer">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3">
                        {m.photoUrl && (
                          <div className="flex-shrink-0">
                            <img src={m.photoUrl} alt="" className="w-10 h-10 rounded object-cover border border-line" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="font-medium text-ink">{m.title}</p>
                          {m.category && <p className="text-xs text-muted capitalize">{m.category}</p>}
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-sm text-muted">
                      {propertyName(m.propertyId)}
                      {unitNumber(m.unitId) && <span className="text-faint"> · {unitNumber(m.unitId)}</span>}
                    </td>
                    <td className="py-3 px-4">
                      <Badge variant={priorityBadge[m.priority]} className="capitalize">{m.priority}</Badge>
                    </td>
                    <td className="py-3 px-4">
                      {(() => {
                        const ab = approvalBadge(m);
                        const workLabel = summaryStatusLabel(m.status);
                        const workVariant = isWorkComplete(m.status) ? 'success' : STATUS_BADGE[m.status];
                        return (
                          <span className="inline-flex flex-wrap items-center gap-1">
                            <Badge variant={workVariant}>{workLabel}</Badge>
                            {ab && ab.label !== workLabel && <Badge variant={ab.variant}>{ab.label}</Badge>}
                          </span>
                        );
                      })()}
                      {m.createdBy === 'handyman' && (
                        <span className="block text-[11px] text-muted mt-0.5">Reported by handyman</span>
                      )}
                      {m.status === 'invoice_submitted' && m.invoiceNumber && (
                        <span className="block text-[11px] text-muted mt-0.5">Invoice #{m.invoiceNumber}</span>
                      )}
                    </td>
                    <td className="py-3 px-4" onClick={e => e.stopPropagation()}>
                      {m.status === 'paid' || m.status === 'cancelled' || isInvoiceStatus(m.status) ? (
                        <div className="min-w-0">
                          <span className="text-sm text-muted">{assigneeName(m) || m.vendor || '—'}</span>
                          {assigneeCompany(m) && (
                            <span className="block text-[11px] text-faint">{assigneeCompany(m)}</span>
                          )}
                          {!m.assignedHandymanId && m.vendor && (
                            <span className="block text-[11px] text-faint">Not in roster</span>
                          )}
                        </div>
                      ) : (
                        <select
                          value={m.assignedHandymanId || (m.vendor ? '__other__' : '')}
                          disabled={busyId === m.id}
                          onChange={(e) => {
                            if (e.target.value === '__other__') {
                              const name = prompt('Enter the vendor or handyman name:');
                              if (name?.trim()) {
                                maintenanceApi.update(m.id, { ...m, vendor: name.trim(), assignedHandymanId: undefined })
                                  .then(updated => { dispatch({ type: 'UPDATE_MAINTENANCE', payload: updated }); showToast(`Assigned to ${name.trim()}`, 'success'); })
                                  .catch(() => showToast('Could not update', 'error'));
                              }
                            } else {
                              assignHandyman(m, e.target.value);
                            }
                          }}
                          className="text-sm px-2 py-1 border border-line rounded-md bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 max-w-[150px]"
                        >
                          <option value="">Unassigned</option>
                          {eligibleHandymen(handymen, m.category).map((h) => (
                            <option key={h.id} value={h.id}>{h.name}</option>
                          ))}
                          {/* Keep the current assignee selectable even if now ineligible. */}
                          {m.assignedHandymanId && !eligibleHandymen(handymen, m.category).some((h) => h.id === m.assignedHandymanId) && (
                            <option value={m.assignedHandymanId}>{assigneeName(m) || 'Assigned'}</option>
                          )}
                          <option value="__other__">{m.vendor ? `Other: ${m.vendor}` : 'Other (type a name)'}</option>
                        </select>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right text-sm text-ink tnum">
                      {m.invoiceTotalAmount ? formatCurrency(m.invoiceTotalAmount) : m.cost ? formatCurrency(m.cost) : '—'}
                    </td>
                    <td className="py-3 px-4 text-sm text-muted">
                      {m.reportedDate ? formatDate(m.reportedDate) : '—'}
                    </td>
                    <td className="py-3 px-4" onClick={e => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        {/* Release to handymen: for submitted jobs not yet assigned */}
                        {canEditMaintenance && m.status === 'submitted' && !m.assignedHandymanId && (
                          <button
                            onClick={() => releaseJob(m)}
                            disabled={busyId === m.id}
                            className="text-xs font-semibold text-white bg-primary hover:bg-primary-hover px-2.5 py-1 rounded-md transition-colors disabled:opacity-50"
                          >
                            Release
                          </button>
                        )}
                        {/* Approve: for needsApproval OR completed jobs with a handyman */}
                        {canApproveMaintenance && m.needsApproval && m.status !== 'cancelled' && (
                          <button
                            onClick={() => openApprove(m)}
                            className="text-xs font-semibold text-white bg-primary hover:bg-primary-hover px-2.5 py-1 rounded-md transition-colors"
                          >
                            Approve
                          </button>
                        )}
                        {/* Review submitted invoice */}
                        {canApproveMaintenance && m.status === 'invoice_submitted' && (
                          <button
                            onClick={() => openInvoiceReview(m)}
                            className="text-xs font-semibold text-white bg-primary hover:bg-primary-hover px-2.5 py-1 rounded-md transition-colors"
                          >
                            Review invoice
                          </button>
                        )}
                        {/* Quick start/complete toggle */}
                        {showQuickToggle(m) && (
                          <button
                            onClick={() => quickStatus(m, m.status === 'in_progress' ? 'completed' : 'in_progress')}
                            className="text-xs font-medium text-primary hover:text-primary-hover px-2 py-1 rounded-md hover:bg-primary-soft transition-colors"
                          >
                            {m.status === 'in_progress' ? 'Complete' : 'Start'}
                          </button>
                        )}
                        {/* Mark paid: available on any non-terminal status so the admin can
                            bypass the vendor form when an invoice arrives via chat/email. */}
                        {canApproveMaintenance && !m.needsApproval && m.status !== 'paid' && m.status !== 'cancelled' && (
                          <button
                            onClick={() => openPay(m)}
                            className="text-xs font-medium text-positive hover:opacity-80 px-2 py-1 rounded-md hover:bg-positive-soft transition-colors"
                          >
                            Mark paid
                          </button>
                        )}
                        {/* Close with no work needed (keeps the record, no expense, tenant notified). */}
                        {canApproveMaintenance && m.status !== 'paid' && m.status !== 'cancelled' && m.status !== 'resolved_no_cost' && !isInvoiceStatus(m.status) && (
                          <button
                            onClick={() => openResolveNoCost(m)}
                            className="text-xs font-medium text-muted hover:text-ink px-2 py-1 rounded-md hover:bg-canvas transition-colors"
                          >
                            No fix needed
                          </button>
                        )}
                        {canEditMaintenance && (
                          <button
                            onClick={() => openEdit(m)}
                            className="p-1.5 text-faint hover:text-ink hover:bg-black/[0.05] rounded-md transition-colors"
                            title="Edit"
                          >
                            <Edit2 className="h-4 w-4" />
                          </button>
                        )}
                        {canDeleteMaintenance && (
                          <button
                            onClick={() => setConfirmDelete({ type: 'request', id: m.id })}
                            className="p-1.5 text-faint hover:text-danger hover:bg-danger-soft rounded-md transition-colors"
                            title="Delete"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                        <ChevronRight className="h-4 w-4 text-faint ml-1" />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filtered.length === 0 && (
            <div className="text-center py-16">
              <Wrench className="h-10 w-10 mx-auto text-faint mb-3" />
              <h3 className="font-medium text-ink">No maintenance requests</h3>
              <p className="text-sm text-muted mt-1">Log a repair to start tracking it here.</p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Split one invoice across several jobs/properties */}
      <SplitInvoiceModal
        isOpen={splitOpen}
        onClose={() => setSplitOpen(false)}
        requests={maintenance}
        properties={properties}
        units={units}
        onDone={refreshData}
      />

      {/* Record payment */}
      <Modal isOpen={!!payTarget} onClose={() => setPayTarget(null)} title="Record payment" size="sm">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Record what you paid {payTarget?.assignedHandymanId ? handymanName(payTarget.assignedHandymanId) : payTarget?.vendor || 'the vendor'} for <span className="font-medium text-ink">{payTarget?.title}</span>. This
            marks the job paid and counts it as an expense in Finances. It does not touch the tenant's rent.
          </p>
          <TextInput
            label="Amount paid"
            type="number"
            min="0"
            step="0.01"
            value={payCost}
            onChange={(e) => setPayCost(e.target.value)}
            placeholder="0.00"
          />
          <div className="space-y-1">
            <label className="text-sm font-medium">Invoice image (optional)</label>
            <input
              type="file"
              accept="image/*,.pdf"
              onChange={(e) => setPayInvoiceFile(e.target.files?.[0] ?? null)}
              className="block w-full text-sm text-muted file:mr-3 file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-ink hover:file:border-primary/50"
            />
            <p className="text-xs text-muted">
              {payInvoiceFile
                ? `Selected: ${payInvoiceFile.name}`
                : 'Attach the invoice or receipt. It is stored in the property\'s Drive folder and shown on the work order.'}
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => { setPayTarget(null); setPayInvoiceFile(null); }}>Cancel</Button>
            <Button onClick={confirmPay} disabled={busyId === payTarget?.id}>Mark paid</Button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={!!resolveTarget} onClose={() => setResolveTarget(null)} title="Close with no fix needed" size="sm">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Close <span className="font-medium text-ink">{resolveTarget?.title}</span> as reviewed with nothing to fix. It
            stays on the record as "Resolved (no cost)", nothing is added to Finances, and the tenant is told their
            request was reviewed.
          </p>
          <TextInput
            label="Reason (optional)"
            value={resolveReason}
            onChange={(e) => setResolveReason(e.target.value)}
            placeholder="e.g. Duplicate request, or tenant resolved it themselves"
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setResolveTarget(null)}>Cancel</Button>
            <Button onClick={confirmResolveNoCost} disabled={busyId === resolveTarget?.id}>Close, no fix needed</Button>
          </div>
        </div>
      </Modal>

      {/* Approve reported work */}
      <Modal isOpen={!!approveTarget} onClose={() => setApproveTarget(null)} title="Approve reported work" size="sm">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Approve <span className="font-medium text-ink">{approveTarget?.title}</span>
            {(approveTarget?.assignedHandymanId || approveTarget?.vendor) && <>
              {' '}by <span className="font-medium text-ink">{approveTarget?.assignedHandymanId ? handymanName(approveTarget.assignedHandymanId) : approveTarget?.vendor}</span>
              {approveTarget?.assignedHandymanId && handymanCompany(approveTarget.assignedHandymanId) && (
                <span className="text-muted"> ({handymanCompany(approveTarget.assignedHandymanId)})</span>
              )}
            </>}.
            {approveTarget?.assignedHandymanId
              ? <> The handyman will be notified to submit their invoice.</>
              : <> This records it as an expense on {propertyName(approveTarget?.propertyId)}
                  {unitNumber(approveTarget?.unitId) && <> · {unitNumber(approveTarget?.unitId)}</>}.</>
            }
          </p>
          {approveTarget?.reportedCost != null && (
            <p className="text-xs text-muted">Handyman proposed {formatCurrency(approveTarget.reportedCost)}. Adjust below if needed.</p>
          )}
          <TextInput
            label="Approved cost"
            type="number"
            min="0"
            step="0.01"
            value={approveCost}
            onChange={(e) => setApproveCost(e.target.value)}
            placeholder="0.00"
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setApproveTarget(null)}>Cancel</Button>
            <Button onClick={confirmApprove} disabled={busyId === approveTarget?.id}>Approve</Button>
          </div>
        </div>
      </Modal>

      {/* Invoice review modal */}
      <Modal isOpen={!!invoiceTarget} onClose={() => setInvoiceTarget(null)} title="Review invoice" size="md">
        {invoiceTarget && (
          <div className="space-y-4">
            <div className="space-y-2">
              <p className="text-sm text-muted">
                Review the invoice from <span className="font-medium text-ink">{handymanName(invoiceTarget.assignedHandymanId) || 'the handyman'}</span>
                {handymanCompany(invoiceTarget.assignedHandymanId) && (
                  <span className="text-muted"> ({handymanCompany(invoiceTarget.assignedHandymanId)})</span>
                )} for{' '}
                <span className="font-medium text-ink">{invoiceTarget.title}</span>.
              </p>

              {/* Invoice details */}
              <div className="rounded-lg border border-line bg-canvas p-4 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted">Invoice #</span>
                  <span className="font-medium text-ink">{invoiceTarget.invoiceNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Invoice date</span>
                  <span className="text-ink">{invoiceTarget.invoiceDate ? formatDate(invoiceTarget.invoiceDate) : '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Labor</span>
                  <span className="text-ink tnum">{invoiceTarget.invoiceLaborAmount != null ? formatCurrency(invoiceTarget.invoiceLaborAmount) : '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">Materials</span>
                  <span className="text-ink tnum">{invoiceTarget.invoiceMaterialAmount != null ? formatCurrency(invoiceTarget.invoiceMaterialAmount) : '—'}</span>
                </div>
                <div className="flex justify-between border-t border-line pt-2">
                  <span className="font-medium text-ink">Total</span>
                  <span className="font-semibold text-ink tnum">{invoiceTarget.invoiceTotalAmount != null ? formatCurrency(invoiceTarget.invoiceTotalAmount) : '—'}</span>
                </div>
                {invoiceTarget.cost != null && invoiceTarget.invoiceTotalAmount != null && invoiceTarget.cost !== invoiceTarget.invoiceTotalAmount && (
                  <p className="text-xs text-warning-ink">
                    Note: the approved cost was {formatCurrency(invoiceTarget.cost)}, but the invoice total is {formatCurrency(invoiceTarget.invoiceTotalAmount)}.
                  </p>
                )}
                {invoiceTarget.invoiceNotes && (
                  <div className="pt-1">
                    <span className="text-muted">Notes: </span>
                    <span className="text-ink">{invoiceTarget.invoiceNotes}</span>
                  </div>
                )}
              </div>

              {/* Attached files */}
              {invoiceTarget.invoiceDriveIds && invoiceTarget.invoiceDriveIds.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted">Attached files</p>
                  {invoiceTarget.invoiceDriveIds.map((f, i) => (
                    <a
                      key={i}
                      href={`/api/drive/${f.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 text-sm text-primary hover:text-primary-hover px-3 py-1.5 rounded-md hover:bg-primary-soft transition-colors"
                    >
                      {f.contentType?.startsWith('application/pdf') ? <FileText className="h-4 w-4" /> : <Download className="h-4 w-4" />}
                      <span className="truncate">{f.name}</span>
                    </a>
                  ))}
                </div>
              )}
            </div>

            {/* Action selection */}
            <div>
              <label className="block text-sm font-medium text-ink mb-1.5">Decision</label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setInvoiceAction('approve')}
                  className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
                    invoiceAction === 'approve'
                      ? 'border-primary bg-primary text-white'
                      : 'border-line bg-surface text-ink hover:bg-canvas'
                  }`}
                >
                  Approve
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceAction('revision')}
                  className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
                    invoiceAction === 'revision'
                      ? 'border-warning bg-warning text-warning-ink'
                      : 'border-line bg-surface text-ink hover:bg-canvas'
                  }`}
                >
                  Request revision
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceAction('reject')}
                  className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium border transition-colors ${
                    invoiceAction === 'reject'
                      ? 'border-danger bg-danger text-white'
                      : 'border-line bg-surface text-ink hover:bg-canvas'
                  }`}
                >
                  Reject
                </button>
              </div>
            </div>

            {invoiceAction !== 'approve' && (
              <TextareaInput
                label={`Reason ${invoiceAction === 'revision' ? 'for revision' : 'for rejection'}`}
                required
                rows={2}
                value={invoiceReason}
                onChange={(e) => setInvoiceReason(e.target.value)}
                placeholder={invoiceAction === 'revision' ? 'What needs to be changed?' : 'Why is this invoice being rejected?'}
              />
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" onClick={() => setInvoiceTarget(null)}>Cancel</Button>
              <Button
                onClick={confirmInvoiceReview}
                disabled={busyId === invoiceTarget.id}
                className={invoiceAction === 'reject' ? '!bg-danger hover:!bg-danger/90' : undefined}
              >
                {invoiceAction === 'approve' ? 'Approve invoice' : invoiceAction === 'revision' ? 'Request revision' : 'Reject invoice'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Add / Edit Modal */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingId ? 'Edit Request' : 'New Maintenance Request'}
        size="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <TextInput
            label="Title"
            required
            value={form.title}
            onChange={e => setForm({ ...form, title: e.target.value })}
            placeholder="e.g. Leaking kitchen faucet"
          />

          <TextareaInput
            label="Description"
            rows={2}
            value={form.description}
            onChange={e => setForm({ ...form, description: e.target.value })}
            placeholder="What needs fixing?"
          />

          <div className="grid grid-cols-2 gap-4">
            <SelectInput
              label="Property"
              value={form.propertyId}
              onChange={e => setForm({ ...form, propertyId: e.target.value, unitId: '' })}
            >
              <option value="">Select property</option>
              {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </SelectInput>
            <SelectInput
              label="Unit"
              value={form.unitId}
              onChange={e => setForm({ ...form, unitId: e.target.value })}
            >
              <option value="">Select unit</option>
              {availableUnits.map(u => <option key={u.id} value={u.id}>{u.unitNumber}</option>)}
            </SelectInput>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <SelectInput
              label="Category"
              value={form.category}
              onChange={e => setForm({ ...form, category: e.target.value })}
              className="capitalize"
            >
              {CATEGORIES.map(c => <option key={c} value={c} className="capitalize">{c}</option>)}
            </SelectInput>
            <SelectInput
              label="Priority"
              value={form.priority}
              onChange={e => setForm({ ...form, priority: e.target.value as MaintenancePriority })}
              className="capitalize"
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="urgent">Urgent</option>
            </SelectInput>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <SelectInput
              label="Status"
              value={form.status}
              onChange={e => setForm({ ...form, status: e.target.value as MaintenanceStatus })}
            >
              <option value="submitted">Submitted</option>
              <option value="available">Available</option>
              <option value="assigned">Assigned</option>
              <option value="scheduled">Scheduled</option>
              <option value="in_progress">In Progress</option>
              <option value="completed">Completed</option>
              <option value="approved_for_invoicing">Awaiting Invoice</option>
              <option value="invoice_submitted">Invoice Submitted</option>
              <option value="invoice_approved">Invoice Approved</option>
              <option value="paid">Paid</option>
              <option value="resolved_no_cost">Resolved (no cost)</option>
              <option value="cancelled">Cancelled</option>
            </SelectInput>
            <TextInput
              label="Cost"
              type="number"
              min="0"
              step="0.01"
              value={form.cost}
              onChange={e => setForm({ ...form, cost: Number(e.target.value) })}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <TextInput
              label="Vendor"
              value={form.vendor}
              onChange={e => setForm({ ...form, vendor: e.target.value })}
              placeholder="Who's handling it?"
            />
            <TextInput
              label="Reported Date"
              type="date"
              value={form.reportedDate}
              onChange={e => setForm({ ...form, reportedDate: e.target.value })}
            />
          </div>

          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setIsModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" className="flex-1">
              {editingId ? 'Save Changes' : 'Create Request'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Detail modal */}
      <Modal isOpen={!!detailTarget} onClose={() => setDetailTarget(null)} title="Work Order Details" size="lg">
        {detailTarget && (() => {
          const m = detailTarget;
          const ab = approvalBadge(m);
          const createdDate = m.createdAt
            ? new Date(m.createdAt * 1000).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
            : m.reportedDate ? formatDate(m.reportedDate) : '—';
          const originLabel =
            m.createdBy === 'handyman' ? `Reported by handyman${m.assignedHandymanId ? ` (${assigneeName(m) || 'Unknown'})` : ''}`
            : m.createdBy === 'tenant' ? `Submitted by tenant${m.tenantId ? ` (${tenantName(m.tenantId) || 'Unknown'})` : ''}`
            : 'Created by office';

          return (
            <div className="space-y-6">
              {/* Header: status + priority */}
              <div className="flex items-center gap-2 flex-wrap">
                {(() => {
                  const workLabel = summaryStatusLabel(m.status);
                  const workVariant = isWorkComplete(m.status) ? 'success' : STATUS_BADGE[m.status];
                  return <>
                    <Badge variant={workVariant}>{workLabel}</Badge>
                    {ab && ab.label !== workLabel && <Badge variant={ab.variant}>{ab.label}</Badge>}
                  </>;
                })()}
                <Badge variant={priorityBadge[m.priority]} className="capitalize">{m.priority} priority</Badge>
                {m.category && <Badge variant="secondary" className="capitalize">{tradeLabel(m.category)}</Badge>}
              </div>

              {/* Overview grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Left: request info */}
                <div className="space-y-3">
                  <div>
                    <p className="text-xs font-semibold text-muted uppercase tracking-wider">Request</p>
                    <p className="text-ink font-medium mt-1">{m.title}</p>
                    {m.description && <p className="text-sm text-muted mt-1">{m.description}</p>}
                  </div>

                  <div className="flex items-center gap-2 text-sm text-muted">
                    <MapPin className="h-4 w-4 text-faint flex-shrink-0" />
                    <span>{propertyName(m.propertyId)}{unitNumber(m.unitId) ? ` · Unit ${unitNumber(m.unitId)}` : ''}</span>
                  </div>

                  <div className="flex items-center gap-2 text-sm text-muted">
                    <Calendar className="h-4 w-4 text-faint flex-shrink-0" />
                    <span>{createdDate}</span>
                  </div>

                  <div className="flex items-center gap-2 text-sm text-muted">
                    <User className="h-4 w-4 text-faint flex-shrink-0" />
                    <span>{originLabel}</span>
                  </div>

                  {m.notes && (
                    <div>
                      <p className="text-xs font-semibold text-muted uppercase tracking-wider">Notes</p>
                      <p className="text-sm text-ink mt-1">{m.notes}</p>
                    </div>
                  )}
                </div>

                {/* Right: cost, handyman, photo */}
                <div className="space-y-3">
                  {/* Photo */}
                  {m.photoUrl && (
                    <div>
                      <p className="text-xs font-semibold text-muted uppercase tracking-wider mb-1.5">Reported Photo</p>
                      <a href={m.photoUrl} target="_blank" rel="noreferrer">
                        <img src={m.photoUrl} alt="Reported issue" className="w-full max-w-[240px] rounded-lg border border-line object-cover" />
                      </a>
                    </div>
                  )}

                  {/* Cost info */}
                  <div className="rounded-lg border border-line bg-canvas p-3 space-y-2 text-sm">
                    <p className="text-xs font-semibold text-muted uppercase tracking-wider">Cost</p>
                    {m.reportedCost != null && (
                      <div className="flex justify-between">
                        <span className="text-muted">Handyman proposed</span>
                        <span className="text-ink tnum">{formatCurrency(m.reportedCost)}</span>
                      </div>
                    )}
                    {m.cost > 0 && (
                      <div className="flex justify-between">
                        <span className="text-muted">Approved cost</span>
                        <span className="font-medium text-ink tnum">{formatCurrency(m.cost)}</span>
                      </div>
                    )}
                    {!m.cost && !m.reportedCost && (
                      <p className="text-muted">No cost recorded yet.</p>
                    )}
                  </div>

                  {/* Handyman / vendor info */}
                  <div>
                    <p className="text-xs font-semibold text-muted uppercase tracking-wider">Handyman / Vendor</p>
                    {m.assignedHandymanId ? (
                      <div className="mt-1">
                        <p className="text-sm font-medium text-ink">{assigneeName(m) || 'Unknown'}</p>
                        {assigneeCompany(m) && (
                          <p className="text-xs text-muted">{assigneeCompany(m)}</p>
                        )}
                      </div>
                    ) : m.vendor ? (
                      <div className="mt-1">
                        <p className="text-sm font-medium text-ink">{m.vendor}</p>
                        <p className="text-xs text-muted">Not in roster</p>
                      </div>
                    ) : (
                      <p className="text-sm text-muted mt-1">Not assigned yet.</p>
                    )}
                  </div>

                  {m.scheduledFor && (
                    <div className="flex items-center gap-2 text-sm text-ink">
                      <Clock className="h-4 w-4 text-primary" />
                      <span>Scheduled for {formatDate(m.scheduledFor.split(/[ T]/)[0])}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Invoice section (visible whenever invoice data exists) */}
              {(m.invoiceNumber || (m.invoiceDriveIds && m.invoiceDriveIds.length > 0)) && (
                <div>
                  <p className="text-xs font-semibold text-muted uppercase tracking-wider mb-2">Invoice</p>
                  <div className="rounded-lg border border-line bg-canvas p-4 space-y-2 text-sm">
                    {m.invoiceNumber && (
                      <div className="flex justify-between">
                        <span className="text-muted">Invoice #</span>
                        <span className="font-medium text-ink">{m.invoiceNumber}</span>
                      </div>
                    )}
                    {m.invoiceDate && (
                      <div className="flex justify-between">
                        <span className="text-muted">Invoice date</span>
                        <span className="text-ink">{formatDate(m.invoiceDate)}</span>
                      </div>
                    )}
                    {m.invoiceLaborAmount != null && (
                      <div className="flex justify-between">
                        <span className="text-muted">Labor</span>
                        <span className="text-ink tnum">{formatCurrency(m.invoiceLaborAmount)}</span>
                      </div>
                    )}
                    {m.invoiceMaterialAmount != null && (
                      <div className="flex justify-between">
                        <span className="text-muted">Materials</span>
                        <span className="text-ink tnum">{formatCurrency(m.invoiceMaterialAmount)}</span>
                      </div>
                    )}
                    {m.invoiceTotalAmount != null && (
                      <div className="flex justify-between border-t border-line pt-2">
                        <span className="font-medium text-ink">Total</span>
                        <span className="font-semibold text-ink tnum">{formatCurrency(m.invoiceTotalAmount)}</span>
                      </div>
                    )}
                    {m.invoiceNotes && (
                      <p className="text-muted pt-1">Notes: {m.invoiceNotes}</p>
                    )}
                    {m.invoiceRejectionReason && (
                      <div className="rounded-md border border-warning-line bg-warning-soft p-2 mt-1">
                        <p className="text-xs font-medium text-warning-ink">Revision requested</p>
                        <p className="text-xs text-warning-ink mt-0.5">{m.invoiceRejectionReason}</p>
                      </div>
                    )}
                    {m.invoiceApprovedAt && (
                      <p className="text-xs text-positive">Approved on {formatDate(m.invoiceApprovedAt)}</p>
                    )}

                    {/* Attached files */}
                    {m.invoiceDriveIds && m.invoiceDriveIds.length > 0 && (
                      <div className="pt-2 space-y-1">
                        <p className="text-xs font-medium text-muted">Attached files</p>
                        {m.invoiceDriveIds.map((f, i) => (
                          <a
                            key={i}
                            href={`/api/drive/${f.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-2 text-sm text-primary hover:text-primary-hover px-3 py-1.5 rounded-md hover:bg-primary-soft transition-colors"
                          >
                            {f.contentType?.startsWith('application/pdf') ? <FileText className="h-4 w-4" /> : <Image className="h-4 w-4" />}
                            <span className="truncate">{f.name}</span>
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Vendor invoice submissions (inline per request) */}
              {(() => {
                const subs = subsByRequest.get(m.id);
                if (!subs || subs.length === 0) return null;
                return (
                  <div>
                    <p className="text-xs font-semibold text-muted uppercase tracking-wider mb-2">Vendor Invoices</p>
                    <div className="space-y-2">
                      {subs.map(sub => {
                        const statusLabel =
                          sub.status === 'draft' ? 'Revision requested'
                          : sub.status === 'submitted' ? 'Submitted'
                          : sub.status === 'approved' ? 'Approved'
                          : sub.status === 'paid' ? 'Paid'
                          : sub.status;
                        const statusVariant =
                          sub.status === 'submitted' ? 'warning' as const
                          : sub.status === 'approved' ? 'default' as const
                          : sub.status === 'paid' ? 'secondary' as const
                          : 'outline' as const;

                        return (
                          <div key={sub.id} className="rounded-lg border border-line bg-canvas p-3">
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                <FileText className="h-4 w-4 text-faint flex-shrink-0" />
                                <span className="text-sm font-medium text-ink truncate">
                                  {sub.companyName || sub.vendorName || 'Vendor'}
                                </span>
                                {sub.amount != null && (
                                  <span className="text-sm font-medium text-ink tnum flex-shrink-0">
                                    {formatCurrency(sub.amount)}
                                  </span>
                                )}
                                {sub.paymentMethod && (
                                  <span className="text-xs text-muted capitalize flex-shrink-0">via {sub.paymentMethod}</span>
                                )}
                                <Badge variant={statusVariant}>{statusLabel}</Badge>
                              </div>
                              <div className="flex items-center gap-1.5 flex-shrink-0">
                                {sub.status === 'submitted' && vendorSubRejectId !== sub.id && (
                                  <>
                                    <Button size="sm" onClick={() => handleVendorSubAction(sub.id, 'approve')} disabled={vendorSubBusy === sub.id}>
                                      Approve
                                    </Button>
                                    <Button size="sm" variant="outline" onClick={() => { setVendorSubRejectId(sub.id); setVendorSubRejectReason(''); }} disabled={vendorSubBusy === sub.id}>
                                      Revision
                                    </Button>
                                  </>
                                )}
                                {sub.status === 'approved' && (
                                  <Button size="sm" variant="secondary" onClick={() => handleVendorSubAction(sub.id, 'paid')} disabled={vendorSubBusy === sub.id}>
                                    Mark paid
                                  </Button>
                                )}
                                <button
                                  onClick={() => setConfirmDelete({ type: 'vendor', id: sub.id })}
                                  disabled={vendorSubBusy === sub.id}
                                  className="text-faint hover:text-danger transition-colors p-1 rounded hover:bg-danger-soft disabled:opacity-50"
                                  title="Delete"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                            {/* Reject reason input */}
                            {sub.status === 'submitted' && vendorSubRejectId === sub.id && (
                              <div className="flex items-center gap-2 mt-2">
                                <input
                                  type="text"
                                  placeholder="Reason for revision (optional)"
                                  value={vendorSubRejectReason}
                                  onChange={e => setVendorSubRejectReason(e.target.value)}
                                  className="flex-1 text-xs border border-line rounded px-2 py-1.5 bg-surface focus:outline-none focus:ring-1 focus:ring-primary/10"
                                />
                                <Button size="sm" variant="destructive" onClick={() => handleVendorSubAction(sub.id, 'reject', vendorSubRejectReason)} disabled={vendorSubBusy === sub.id}>
                                  Send
                                </Button>
                                <Button size="sm" variant="outline" onClick={() => setVendorSubRejectId(null)}>Cancel</Button>
                              </div>
                            )}
                            {/* Show rejection reason if in draft (revision requested) */}
                            {sub.status === 'draft' && sub.rejectionReason && (
                              <p className="text-xs text-warning-ink mt-1.5">Reason: {sub.rejectionReason}</p>
                            )}
                            {sub.workDescription && (
                              <p className="text-xs text-muted mt-1.5">{sub.workDescription}</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {/* Status history timeline */}
              <div>
                <p className="text-xs font-semibold text-muted uppercase tracking-wider mb-2">History</p>
                {historyLoading ? (
                  <div className="py-6 text-center text-sm text-muted animate-pulse">Loading history...</div>
                ) : detailHistory.length === 0 ? (
                  <p className="text-sm text-muted py-3">No status changes recorded yet.</p>
                ) : (
                  <div className="relative pl-5 space-y-0">
                    {/* Timeline line */}
                    <div className="absolute left-[7px] top-2 bottom-2 w-px bg-line" />
                    {detailHistory.map((entry) => {
                      const ts = new Date(entry.createdAt * 1000);
                      const dateStr = ts.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
                      const toLabel = STATUS_LABEL[entry.toStatus as MaintenanceStatus] || entry.toStatus;
                      return (
                        <div key={entry.id} className="relative pb-4 last:pb-0">
                          {/* Dot */}
                          <div className="absolute -left-5 top-1 w-[11px] h-[11px] rounded-full border-2 border-primary bg-surface" />
                          <div className="ml-1">
                            <p className="text-sm font-medium text-ink">{toLabel}</p>
                            <p className="text-xs text-muted mt-0.5">
                              {dateStr}
                              {entry.changedByName && <> · {entry.changedByName}</>}
                            </p>
                            {entry.notes && (
                              <p className="text-xs text-muted mt-0.5 italic">{entry.notes}</p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Quick actions from the detail view */}
              <div className="flex flex-wrap gap-2 pt-2 border-t border-line">
                {canApproveMaintenance && m.needsApproval && m.status !== 'cancelled' && (
                  <Button onClick={() => { setDetailTarget(null); openApprove(m); }}>Approve</Button>
                )}
                {canApproveMaintenance && m.status === 'invoice_submitted' && (
                  <Button onClick={() => { setDetailTarget(null); openInvoiceReview(m); }}>Review invoice</Button>
                )}
                {canApproveMaintenance && !m.needsApproval && m.status !== 'paid' && m.status !== 'cancelled' && (
                  <Button variant="secondary" onClick={() => { setDetailTarget(null); openPay(m); }}>Mark paid</Button>
                )}
                {canApproveMaintenance && m.status !== 'paid' && m.status !== 'cancelled' && m.status !== 'resolved_no_cost' && !isInvoiceStatus(m.status) && (
                  <Button variant="outline" onClick={() => { setDetailTarget(null); openResolveNoCost(m); }}>No fix needed</Button>
                )}
                {canApproveMaintenance && m.status !== 'paid' && m.status !== 'cancelled' && (
                  <Button variant="outline" onClick={() => { setDetailTarget(null); openVendorLink(m); }}>
                    <Send className="h-4 w-4 mr-1.5" />Send vendor form
                  </Button>
                )}
                {canEditMaintenance && (
                  <Button variant="outline" onClick={() => { setDetailTarget(null); openEdit(m); }}>
                    <Edit2 className="h-4 w-4 mr-1.5" />Edit
                  </Button>
                )}
                {canCreateTask && (
                  <Button variant="outline" onClick={() => { setDetailTarget(null); setTaskTarget(m); }}>
                    <ClipboardList className="h-4 w-4 mr-1.5" />Create task
                  </Button>
                )}
              </div>

              {hasPermission('staff_messaging') && (
                <div className="border-t border-line pt-5">
                  <h3 className="font-semibold text-ink flex items-center gap-2 mb-1">
                    <MessageSquare className="h-4 w-4 text-faint" /> Staff discussion
                  </h3>
                  <p className="text-sm text-muted mb-4">A private thread for the team about this work order.</p>
                  <StaffThread scope="maintenance" recordId={m.id} heightClass="max-h-[40vh]" />
                </div>
              )}
            </div>
          );
        })()}
      </Modal>

      {/* Create a follow-up task from a work order */}
      {taskTarget && (
        <QuickTaskModal
          isOpen={!!taskTarget}
          onClose={() => setTaskTarget(null)}
          maintenanceRequestId={taskTarget.id}
          tenantId={taskTarget.tenantId || undefined}
          propertyId={taskTarget.propertyId || undefined}
          unitId={taskTarget.unitId || undefined}
          contextLabel={`work order: ${taskTarget.title}`}
          defaultCategory="maintenance"
          defaultTitle={`Follow up: ${taskTarget.title}`}
          defaultDescription={taskTarget.description || undefined}
        />
      )}

      {/* Vendor invoice form link modal */}
      <Modal
        isOpen={!!vendorLinkTarget}
        onClose={() => setVendorLinkTarget(null)}
        title="Send Vendor Invoice Form"
      >
        {vendorLinkTarget && !vendorLinkResult && (
          <div className="space-y-4">
            <p className="text-sm text-muted">
              Generate a link for a vendor to submit their invoice for this job.
              If you provide their email, the form will be sent to them directly.
            </p>
            <div className="p-3 rounded-lg bg-surface-alt border border-line">
              <p className="text-xs uppercase tracking-wider font-semibold text-muted mb-1">Job reference</p>
              <p className="text-sm font-medium text-ink">{vendorLinkTarget.title}</p>
            </div>

            {/* Pick from registered handymen or enter manually */}
            {handymen.filter(h => h.isActive).length > 0 && (
              <SelectInput
                label="Select a registered vendor"
                value=""
                onChange={(e) => {
                  const h = handymen.find(hm => hm.id === e.target.value);
                  if (h) {
                    setVendorLinkName(h.name);
                    setVendorLinkEmail(h.email || '');
                  }
                }}
              >
                <option value="">Choose from roster, or enter manually below</option>
                {handymen.filter(h => h.isActive).map(h => (
                  <option key={h.id} value={h.id}>
                    {h.name}{h.companyName ? ` (${h.companyName})` : ''}{h.email ? `, ${h.email}` : ''}
                  </option>
                ))}
              </SelectInput>
            )}

            <TextInput
              label="Vendor Name"
              value={vendorLinkName}
              onChange={(e) => setVendorLinkName(e.target.value)}
              placeholder="e.g. John Smith"
            />
            <div>
              <label className="block text-sm font-medium text-ink mb-1.5">Vendor Email</label>
              <EmailInput
                value={vendorLinkEmail}
                onChange={(e) => setVendorLinkEmail(e.target.value)}
                className="w-full border border-line rounded-lg px-3 py-2.5 text-sm bg-canvas focus:outline-none focus:ring-2 focus:ring-primary/10"
                placeholder="vendor@example.com (optional)"
              />
              <p className="text-xs text-muted mt-1">Leave blank to generate a link you can share manually.</p>
            </div>
            <div className="flex gap-2 pt-2">
              <Button onClick={generateVendorLink} disabled={vendorLinkSending} className="flex-1">
                <Send className="h-4 w-4 mr-1.5" />
                {vendorLinkSending ? 'Generating...' : vendorLinkEmail.trim() ? 'Send to vendor' : 'Generate link'}
              </Button>
              <Button variant="outline" onClick={() => setVendorLinkTarget(null)}>Cancel</Button>
            </div>
          </div>
        )}

        {vendorLinkResult && (
          <div className="space-y-4">
            <div className="text-center py-2">
              <div className="inline-flex items-center justify-center h-10 w-10 rounded-full bg-primary/10 mb-3">
                <Check className="h-5 w-5 text-primary" />
              </div>
              <p className="text-sm font-medium text-ink">
                {vendorLinkResult.emailed
                  ? 'Invoice form sent to vendor'
                  : 'Invoice form link generated'}
              </p>
              {vendorLinkResult.emailed && (
                <p className="text-xs text-muted mt-1">The vendor will receive an email with instructions.</p>
              )}
            </div>
            <div className="flex items-center gap-2 p-3 rounded-lg bg-surface-alt border border-line">
              <input
                type="text"
                readOnly
                value={vendorLinkResult.url}
                className="flex-1 text-xs bg-transparent text-ink truncate focus:outline-none"
              />
              <Button variant="outline" size="sm" onClick={copyVendorLink}>
                {vendorLinkCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
            </div>
            <p className="text-xs text-muted">
              The vendor can use this link to fill out their invoice details. You will see the submission on this page once they complete it.
            </p>
            <Button variant="outline" onClick={() => setVendorLinkTarget(null)} className="w-full">Done</Button>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (!confirmDelete) return;
          if (confirmDelete.type === 'vendor') handleDeleteVendorSub(confirmDelete.id);
          else handleDelete({ id: confirmDelete.id } as MaintenanceRequest);
          setConfirmDelete(null);
        }}
        title={confirmDelete?.type === 'vendor' ? 'Delete Vendor Submission' : 'Delete Maintenance Request'}
        message={confirmDelete?.type === 'vendor'
          ? 'Delete this vendor submission? If an expense was created from it, that will also be removed.'
          : 'Delete this maintenance request? This cannot be undone.'}
        confirmText="Delete"
        variant="danger"
      />
    </div>
  );
}
