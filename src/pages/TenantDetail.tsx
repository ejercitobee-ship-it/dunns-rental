import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, Mail, Phone, User, Edit2, Home, DoorOpen, Calendar, DollarSign,
  FileText, Upload, Trash2, Users, ShieldAlert, KeyRound, Briefcase, Check, CheckCircle,
  Pause, Play, LogOut, MessageSquare, Send, Clock, RotateCcw, Plus, Download, UserPlus, MapPin,
  ChevronDown, AlertCircle, Wrench, ClipboardList, Paperclip, X,
} from 'lucide-react';
import { Card, CardContent } from '../components/ui/Card';
import { StaffThread } from '../components/StaffThread';
import { Button } from '../components/ui/Button';
import { Badge } from '../components/ui/Badge';
import { Avatar } from '../components/ui/Avatar';
import { Modal } from '../components/ui/Modal';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmailInput } from '../components/ui/EmailInput';
import { formatCurrency, formatDate, formatMonthYear, todayLocalDate, parseLocalDate, formatPhone } from '../lib/utils';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import {
  documentsApi, tenantsApi, householdApi, photoApi, paymentsApi, messagesApi, leasesApi, tenantNotesApi, tasksApi,
  type AppDocument, type TenantRealtorLink, type RealtorUserOption, type HouseholdMember, type Message, type TenantEmail,
  type TenantCreditEntry, type TenantNote,
} from '../lib/api';
import { resizeImage } from '../lib/image';
import { leasesOwingMonth, settleMonthWithCredit, unsettledMonths } from '../lib/rent';
import { settlementDisplay, isManuallySettled, MANUAL_STATUS_OPTIONS } from '../lib/paymentStatus';
import { RecordPaymentModal, type LeaseMonthRow } from '../components/RecordPaymentModal';
import { MarkLateFeePaidModal } from '../components/MarkLateFeePaidModal';
import { QuickTaskModal } from '../components/QuickTaskModal';
import { CreateMaintenanceModal } from '../components/CreateMaintenanceModal';
import type { LeaseStatus, PaymentMethod, LeaseAuditEntry, LeaseNotification, Task, TaskStatus, LateFee } from '../types';
import { ActivityTimeline } from '../components/ActivityTimeline';
import { DepositReturnSection } from '../components/DepositReturnSection';
import { InspectionSection } from '../components/InspectionSection';
import { NoticeSection } from '../components/NoticeSection';
import { EvictionSection, EvictionBadge } from '../components/EvictionSection';
import { PaymentPlanBadge, NoticeFlagBadge } from '../components/TenantFlags';
import { PaymentPlansSection } from '../components/PaymentPlansSection';
import { STATUS_BADGE as MAINT_STATUS_BADGE, tradeLabel, isActiveStatus, summaryStatusLabel } from '../lib/maintenance';
import { SendPaymentLinkModal } from '../components/SendPaymentLinkModal';
import { TextInput, SelectInput, TextareaInput } from '../components/ui/FormField';

// A manually settled payment (check / money order) shows an editable status
// dropdown so the office can update it as the bank clears it. Once it has been
// Succeeded for this many days, it locks to a static badge like Zelle.
const MANUAL_SETTLE_LOCK_DAYS = 5;
function manualStatusLocked(status: string, effectiveDate?: string): boolean {
  if (status !== 'paid' || !effectiveDate) return false;
  const days = Math.floor(
    (parseLocalDate(todayLocalDate()).getTime() - parseLocalDate(effectiveDate).getTime()) / 86400000
  );
  return days >= MANUAL_SETTLE_LOCK_DAYS;
}

const leaseStatusBadge: Record<LeaseStatus, 'success' | 'warning' | 'secondary'> = {
  active: 'success',
  paused: 'warning',
  ended: 'secondary',
};

const leaseStatusLabel: Record<LeaseStatus, string> = {
  active: 'Active',
  paused: 'Paused',
  ended: 'Ended',
};

const settlementBadge = {
  paid: 'success',
  partial: 'warning',
  unpaid: 'destructive',
} as const;

const taskStatusMeta: Record<TaskStatus, { label: string; variant: 'default' | 'warning' | 'secondary' | 'success' }> = {
  todo: { label: 'To do', variant: 'default' },
  in_progress: { label: 'In progress', variant: 'warning' },
  waiting: { label: 'Waiting', variant: 'secondary' },
  completed: { label: 'Completed', variant: 'success' },
  cancelled: { label: 'Cancelled', variant: 'secondary' },
};
const OPEN_TASK_STATUSES = new Set<TaskStatus>(['todo', 'in_progress', 'waiting']);

// Tabs that group the profile's sections so the page is a set of focused views
// instead of one long scroll. Nothing is removed — every section lives under one
// tab (the identity header stays pinned above the tabs).
const PROFILE_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'rent', label: 'Rent & Payments' },
  { key: 'work', label: 'Maintenance & Tasks' },
  { key: 'legal', label: 'Documents & Legal' },
  { key: 'history', label: 'History' },
] as const;
type ProfileTab = typeof PROFILE_TABS[number]['key'] | 'discussion';

function formatMethod(method?: PaymentMethod): string {
  if (!method) return '—';
  return method
    .split('_')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function TenantDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const {
    tenants, properties, units, leases, rentPayments, paymentAllocations,
    updateTenant, deleteTenant, addTenant, updateLease, getLeaseTenants, getTenantLeases,
    refreshData, setPaymentSettlement, maintenance, lateFees, waiveLateFee,
  } = useApp();
  const { user, hasPermission } = useAuth();
  const { showToast } = useToast();

  const tenant = tenants.find(t => t.id === id);
  const canManagePortal = hasPermission('tenants_edit');
  const canCreateMaintenance = hasPermission('properties_edit');
  const [showNewMaint, setShowNewMaint] = useState(false);

  // This tenant's maintenance requests, open work first then newest-resolved, so
  // the office sees their repair history on the profile without leaving for the
  // Maintenance page.
  const tenantMaintenance = useMemo(() => {
    if (!id) return [];
    // A request belongs on this profile if it's tagged to the tenant, OR it's on
    // a unit they lease(d) and was reported during their tenancy there. The admin
    // maintenance form files a request against the UNIT with no tenant_id, so
    // unit-matching is what surfaces those; the tenancy window keeps a prior
    // tenant's pre-move-in work off this profile.
    const windows = getTenantLeases(id)
      .filter(l => l.unitId)
      .map(l => ({ unitId: l.unitId as string, start: l.startDate || '0000-00-00', end: l.endDate || '9999-12-31' }));
    const belongs = (m: typeof maintenance[number]) => {
      if (m.tenantId === id) return true;
      if (!m.unitId) return false;
      const d = m.reportedDate;
      return windows.some(w => w.unitId === m.unitId && (!d || (d >= w.start && d <= w.end)));
    };
    return maintenance
      .filter(belongs)
      .sort((a, b) => {
        const aOpen = isActiveStatus(a.status) ? 0 : 1;
        const bOpen = isActiveStatus(b.status) ? 0 : 1;
        return aOpen - bOpen || (b.reportedDate || '').localeCompare(a.reportedDate || '');
      });
  }, [maintenance, id, getTenantLeases]);

  // Tasks linked to this tenant. Tasks aren't in global app state, so fetch all
  // and keep the ones tagged to this tenant (the volume is small for a solo
  // landlord). Open work first, then by soonest due date.
  const [tenantTasks, setTenantTasks] = useState<Task[]>([]);
  useEffect(() => {
    if (!id) { setTenantTasks([]); return; }
    let cancelled = false;
    tasksApi.list()
      .then(all => { if (!cancelled) setTenantTasks(all.filter(t => t.tenantId === id)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [id]);
  const sortedTenantTasks = useMemo(() => {
    return [...tenantTasks].sort((a, b) => {
      const aOpen = OPEN_TASK_STATUSES.has(a.status) ? 0 : 1;
      const bOpen = OPEN_TASK_STATUSES.has(b.status) ? 0 : 1;
      return aOpen - bOpen || (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99');
    });
  }, [tenantTasks]);

  // The tenant's photo as loaded from context (tenant.photoUrl) can go stale
  // right after an upload/remove until the next context refresh, so a local
  // override (undefined = "no override, use tenant.photoUrl") takes
  // precedence for the avatar shown on this page.
  const [photoOverride, setPhotoOverride] = useState<string | null | undefined>(undefined);
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const displayedPhotoUrl = photoOverride !== undefined ? photoOverride : (tenant?.photoUrl ?? null);

  const [isEditOpen, setIsEditOpen] = useState(false);
  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    preferredName: '',
    email: '',
    phone: '',
    notes: '',
    emergencyName: '',
    emergencyPhone: '',
    emergencyRelationship: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    zip: '',
  });
  const [docs, setDocs] = useState<AppDocument[]>([]);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Separate input for the "No lease uploaded" shortcut on the Overview tab:
  // the Documents section's own input only mounts on the Documents & Legal tab,
  // so the Overview button needs an input that is always present.
  const leaseInputRef = useRef<HTMLInputElement>(null);
  const hasLeaseDoc = useMemo(() => docs.some(d => /lease/i.test(d.name)), [docs]);

  // Credits
  const [creditBalance, setCreditBalance] = useState(0);
  const [creditEntries, setCreditEntries] = useState<TenantCreditEntry[]>([]);
  const [showAddCredit, setShowAddCredit] = useState(false);
  const [creditForm, setCreditForm] = useState({ amount: '', reason: 'maintenance' as string, notes: '' });
  const [creditBusy, setCreditBusy] = useState(false);
  const [editingCredit, setEditingCredit] = useState<TenantCreditEntry | null>(null);
  const [editCreditForm, setEditCreditForm] = useState({ amount: '', reason: '', notes: '' });
  const [editCreditBusy, setEditCreditBusy] = useState(false);
  const [deletingCredit, setDeletingCredit] = useState<TenantCreditEntry | null>(null);
  const [deleteCreditBusy, setDeleteCreditBusy] = useState(false);

  // Portal access: who is invited, and which realtors are linked. Only
  // fetched when this viewer can act on it, since the endpoints require
  // tenants_edit and would otherwise just 403.
  const [realtors, setRealtors] = useState<TenantRealtorLink[]>([]);
  const [realtorOptions, setRealtorOptions] = useState<RealtorUserOption[]>([]);
  const [realtorsLoading, setRealtorsLoading] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [invited, setInvited] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [resettingPw, setResettingPw] = useState(false);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  // Receipt ids generated in this session, so a freshly created receipt links
  // immediately without a full payments refetch (they overlay p.receiptDocumentId).
  const [receiptIds, setReceiptIds] = useState<Record<string, string>>({});
  const [generatingReceipt, setGeneratingReceipt] = useState<string | null>(null);
  const [statusUpdating, setStatusUpdating] = useState<string | null>(null);
  // The lease-month the shared Record Payment modal is open against (null = closed).
  const [recordRow, setRecordRow] = useState<LeaseMonthRow | null>(null);
  const [profileTab, setProfileTab] = useState<ProfileTab>('overview');
  const [selectedRealtorId, setSelectedRealtorId] = useState('');
  const [linking, setLinking] = useState(false);
  const [removingRealtorId, setRemovingRealtorId] = useState<string | null>(null);

  // Household: the people living with this tenant. Loaded regardless of
  // permission so a view-only admin still sees the roster; the add/edit/
  // remove controls are gated on canManagePortal below.
  const [householdMembers, setHouseholdMembers] = useState<HouseholdMember[]>([]);
  const [householdForm, setHouseholdForm] = useState({ name: '', phone: '', relationship: '' });
  const [editingHouseholdId, setEditingHouseholdId] = useState<string | null>(null);
  const [householdToRemove, setHouseholdToRemove] = useState<HouseholdMember | null>(null);
  const [householdBusy, setHouseholdBusy] = useState(false);
  const [tenantToDelete, setTenantToDelete] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    open: boolean; title: string; message: string; onConfirm: () => void;
  }>({ open: false, title: '', message: '', onConfirm: () => {} });

  useEffect(() => {
    if (!id) return;
    documentsApi.list(id).then(setDocs).catch(() => setDocs([]));
  }, [id]);

  const loadCredits = useCallback(() => {
    if (!id) return;
    tenantsApi.getCredits(id).then(res => {
      setCreditBalance(res.balance);
      setCreditEntries(res.entries);
    }).catch(() => {});
  }, [id]);
  useEffect(loadCredits, [loadCredits]);

  useEffect(() => {
    if (!id) return;
    householdApi.list(id).then(setHouseholdMembers).catch(() => {});
  }, [id]);

  useEffect(() => {
    if (!id || !canManagePortal) return;
    let cancelled = false;
    // Flip to loading before this fetch; the async result clears it in finally.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRealtorsLoading(true);
    // The realtor-role users come from /api/realtors (gated on tenants_edit),
    // not the full users list, so the picker is populated for any staff member
    // who can link a realtor, not only those who also hold users_view.
    Promise.all([tenantsApi.getRealtors(id), tenantsApi.listRealtorUsers()])
      .then(([links, options]) => {
        if (cancelled) return;
        setRealtors(links);
        setRealtorOptions(options);
      })
      .catch(() => {
        if (cancelled) return;
        setRealtors([]);
        setRealtorOptions([]);
      })
      .finally(() => {
        if (!cancelled) setRealtorsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id, canManagePortal]);

  // Pick the current active lease, but NEVER the pending renewal — that one
  // should stay in the Renewal History section until approved.
  const lease = useMemo(() => {
    if (!id) return undefined;
    return getTenantLeases(id).find(
      l => l.status !== 'ended' && l.renewalStatus !== 'pending' && l.renewalStatus !== 'rejected'
    );
  }, [id, getTenantLeases]);

  // The most recent ENDED tenancy, shown only when there is no current one, so a
  // terminated tenant still displays when and why they left.
  const endedLease = useMemo(() => {
    if (!id) return null;
    return getTenantLeases(id)
      .filter(l => l.status === 'ended')
      .sort((a, b) => (b.endDate || b.startDate || '').localeCompare(a.endDate || a.startDate || ''))[0] ?? null;
  }, [id, getTenantLeases]);

  // True when there is already a pending renewal — prevents generating another.
  const hasPendingRenewal = useMemo(() => {
    if (!id) return false;
    return getTenantLeases(id).some(l => l.renewalStatus === 'pending');
  }, [id, getTenantLeases]);

  const housemates = useMemo(() => {
    if (!lease || !id) return [];
    return getLeaseTenants(lease.id).filter(h => h.id !== id);
  }, [lease, id, getLeaseTenants]);

  const property = lease?.propertyId ? properties.find(p => p.id === lease.propertyId) : undefined;
  const unit = lease?.unitId ? units.find(u => u.id === lease.unitId) : undefined;

  // Former-tenancy place: prefer the snapshot taken at termination, falling back
  // to a live lookup (for tenancies ended before the snapshot existed).
  const endedProp = endedLease?.propertyId ? properties.find(p => p.id === endedLease.propertyId) : undefined;
  const endedUnitRow = endedLease?.unitId ? units.find(u => u.id === endedLease.unitId) : undefined;
  const endedPropLabel = endedLease?.endedPropertyLabel || endedProp?.name || endedProp?.address;
  const endedUnitLabel = endedLease?.endedUnitLabel || (endedUnitRow ? `Unit ${endedUnitRow.unitNumber}` : undefined);

  // All leases for this tenant, needed so the renewal overlap de-duplication
  // in leasesOwingMonth fires correctly (it requires seeing both the old and
  // new lease to skip the overlap month on the renewal).
  const allTenantLeases = useMemo(() => id ? getTenantLeases(id) : [], [id, getTenantLeases]);

  const thisMonth = useMemo(() => {
    if (!lease) return undefined;
    const now = new Date();
    const month = now.getMonth() + 1;
    const year = now.getFullYear();
    // Use allTenantLeases so the renewal overlap de-duplication fires: a
    // renewal that starts in the same month as the old lease ends is
    // excluded from that month because the old lease already covers it.
    const owing = leasesOwingMonth(allTenantLeases, month, year);
    if (!owing.some(l => l.id === lease.id)) return undefined;
    return settleMonthWithCredit(lease, rentPayments, month, year, allTenantLeases, paymentAllocations);
  }, [lease, allTenantLeases, rentPayments, paymentAllocations]);

  // Every month this tenancy still owes (oldest first), with the amount, so the
  // profile shows exactly which months are behind, not just a total.
  // Only include the current month if today is on or past the rent due day.
  const owed = useMemo(() => {
    if (!lease) return { months: [] as { month: number; year: number; amount: number }[], total: 0 };
    const now = new Date();
    let throughMonth = now.getMonth() + 1;
    let throughYear = now.getFullYear();
    const dueDay = lease.rentDueDay ?? 1;
    if (now.getDate() < dueDay) {
      throughMonth -= 1;
      if (throughMonth <= 0) { throughMonth = 12; throughYear -= 1; }
    }
    const months = unsettledMonths(lease, rentPayments, throughMonth, throughYear, allTenantLeases, paymentAllocations);
    const total = Math.round(months.reduce((s, m) => s + m.amount, 0) * 100) / 100;
    return { months, total };
  }, [lease, allTenantLeases, rentPayments, paymentAllocations]);

  const nextDue = useMemo(() => {
    if (!lease || owed.months.length > 0) return null;
    const now = new Date();
    const dueDay = lease.rentDueDay ?? 1;
    let lookMonth = now.getMonth() + 4;
    let lookYear = now.getFullYear();
    while (lookMonth > 12) { lookMonth -= 12; lookYear += 1; }
    const months = unsettledMonths(lease, rentPayments, lookMonth, lookYear, allTenantLeases, paymentAllocations);
    if (months.length === 0) return null;
    const next = months[0];
    // Rent for a month is due on the due day OF THAT month (clamped to the
    // month's length) — not relative to today. Computing it from today showed
    // the next calendar occurrence of the due day (e.g. "Nov 30") for a tenant
    // who is already paid ahead, instead of the owed month's real due date.
    const daysInDueMonth = new Date(next.year, next.month, 0).getDate();
    const clampedDueDay = Math.min(dueDay, daysInDueMonth);
    const dueDateLabel = new Date(next.year, next.month - 1, clampedDueDay)
      .toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return { month: next.month, year: next.year, amount: next.amount, dueDateLabel };
  }, [lease, owed, rentPayments, allTenantLeases, paymentAllocations]);

  // Outstanding late fees for this tenancy (assessed, not yet paid or waived).
  // Surfaced in the status banner so "Paid up" can't hide a fee still owed.
  // No per-fee remaining-balance is stored, so a partial fee counts at its full
  // amount — rare, and it errs toward showing the office more, not less.
  const lateFeeOwed = useMemo(() => {
    if (!lease) return { total: 0, count: 0 };
    const open = lateFees.filter(lf => lf.leaseId === lease.id
      && (lf.status === 'outstanding' || lf.status === 'partial'));
    const total = Math.round(open.reduce((s, f) => s + f.amount, 0) * 100) / 100;
    return { total, count: open.length };
  }, [lease, lateFees]);

  // Rent management on the profile: build a recordable LeaseMonthRow per owed
  // month so the office can record (or catch up) rent here, with the same flow
  // as the Rent Management page, instead of hopping to it.
  const occupantsForLease = useMemo(
    () => (lease ? getLeaseTenants(lease.id) : []),
    [lease, getLeaseTenants]
  );
  const makeRentRow = useCallback((month: number, year: number): LeaseMonthRow | null => {
    if (!lease) return null;
    return {
      lease, unit, property, occupants: occupantsForLease, month, year,
      settlement: settleMonthWithCredit(lease, rentPayments, month, year, allTenantLeases, paymentAllocations),
    };
  }, [lease, unit, property, occupantsForLease, rentPayments, allTenantLeases, paymentAllocations]);

  const owedRentRows = useMemo(
    () => owed.months.map(m => makeRentRow(m.month, m.year)).filter((r): r is LeaseMonthRow => !!r),
    [owed.months, makeRentRow]
  );

  // Open the modal on the oldest owed month (its auto-allocation then catches up
  // the rest); if nothing is owed, open on the current month for a prepayment.
  const openRecordRent = () => {
    const now = new Date();
    const target = owedRentRows[0] || makeRentRow(now.getMonth() + 1, now.getFullYear());
    if (target) setRecordRow(target);
  };

  // This tenancy's late fees (newest first), shown in the Rent section with a
  // Waive action for the ones still outstanding.
  const leaseLateFees = useMemo(
    () => (lease ? lateFees.filter(lf => lf.leaseId === lease.id).sort((a, b) => (b.year - a.year) || (b.month - a.month)) : []),
    [lease, lateFees]
  );

  // Waiving opens a dialog so a reason can be recorded for the audit trail,
  // matching the Rent Management page (the backend already stores waive_reason).
  const [lfWaiveId, setLfWaiveId] = useState<string | null>(null);
  const [lfWaiveReason, setLfWaiveReason] = useState('');
  const [lfWaiveBusy, setLfWaiveBusy] = useState(false);

  // Mark an outstanding late fee as collected (records it as Late Fee income).
  const [lfPayFee, setLfPayFee] = useState<LateFee | null>(null);

  const handleWaiveLateFee = async () => {
    if (!lfWaiveId || lfWaiveBusy) return;
    setLfWaiveBusy(true);
    try {
      await waiveLateFee(lfWaiveId, lfWaiveReason.trim() || undefined);
      showToast('Late fee waived.', 'success');
      setLfWaiveId(null);
      setLfWaiveReason('');
    } catch (err) {
      showToast((err as Error).message || 'Could not waive the late fee.', 'error');
    } finally {
      setLfWaiveBusy(false);
    }
  };

  const payments = useMemo(() => {
    if (!id) return [];
    // Rent lives on the LEASE, not the payer: a payment recorded without a
    // "who paid" (the common case) has a null paidByTenantId, so filtering by
    // payer showed nothing here even though the tenant portal (which scopes by
    // lease) showed the same payments. Match that: every payment on any lease
    // this person is on.
    const leaseIds = new Set(getTenantLeases(id).map(l => l.id));
    return rentPayments
      .filter(p => leaseIds.has(p.leaseId))
      .sort((a, b) => (b.year - a.year) || (b.month - a.month));
  }, [rentPayments, id, getTenantLeases]);

  // Years this tenant has paid rent in, for the office tax-statement picker.
  // Matches the statement's own rule exactly: paid, non-credit rent, bucketed by
  // the date received (falling back to the rent month's year).
  const taxYears = useMemo(() => {
    const ys = new Set<number>();
    for (const p of payments) {
      if (p.status !== 'paid' || p.type === 'credit') continue;
      const d = p.receivedDate || p.paidDate;
      const y = d ? Number(d.slice(0, 4)) : p.year;
      if (y) ys.add(y);
    }
    return [...ys].sort((a, b) => b - a);
  }, [payments]);
  const [taxYear, setTaxYear] = useState<number | null>(null);
  const activeTaxYear = taxYear ?? taxYears[0] ?? null;

  // Paid move-in fees show in the payment history alongside rent, each with its
  // receipt. Derived from the lease, not a rent_payment.
  const moveInFeeRows = useMemo(() => {
    if (!id) return [];
    return getTenantLeases(id).filter(l => l.moveInFeePaid && (l.securityDeposit || 0) > 0);
  }, [id, getTenantLeases]);

  const downloadLedger = useCallback(() => {
    if (!tenant) return;
    const rows: string[][] = [['Date', 'Type', 'Month', 'Amount', 'Method', 'Status']];
    for (const l of moveInFeeRows) {
      rows.push([
        l.moveInFeePaidDate || '',
        'Move-in fee',
        '',
        (l.securityDeposit || 0).toFixed(2),
        formatMethod(l.moveInFeeMethod as PaymentMethod | undefined),
        'Succeeded',
      ]);
    }
    for (const p of payments) {
      const isCredit = p.type === 'credit';
      rows.push([
        p.paidDate || p.dueDate || '',
        isCredit ? 'Credit' : 'Rent',
        formatMonthYear(p.month, p.year),
        p.amount.toFixed(2),
        isCredit
          ? (p.creditReason === 'maintenance' ? 'Repair/Maintenance' : p.creditReason === 'proration' ? 'Proration' : 'Credit')
          : formatMethod(p.paymentMethod),
        isCredit ? 'Credit' : settlementDisplay(p.status).label,
      ]);
    }
    const csv = rows.map(r => r.map(c => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const name = `${tenant.firstName}_${tenant.lastName}`.replace(/\s+/g, '_');
    a.download = `${name}_ledger_${todayLocalDate()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [tenant, payments, moveInFeeRows]);

  const openEdit = () => {
    if (!tenant) return;
    setForm({
      firstName: tenant.firstName,
      lastName: tenant.lastName,
      preferredName: tenant.preferredName || '',
      email: tenant.email || '',
      phone: tenant.phone || '',
      notes: tenant.notes || '',
      emergencyName: tenant.emergencyContact?.name || '',
      emergencyPhone: tenant.emergencyContact?.phone || '',
      emergencyRelationship: tenant.emergencyContact?.relationship || '',
      addressLine1: tenant.address?.line1 || '',
      addressLine2: tenant.address?.line2 || '',
      city: tenant.address?.city || '',
      state: tenant.address?.state || '',
      zip: tenant.address?.zip || '',
    });
    setIsEditOpen(true);
  };

  // Move-in fee recording modal — replaces the old boolean toggle with a proper
  // flow that captures date, method, records income, and generates a receipt.
  const [moveInFeeModalOpen, setMoveInFeeModalOpen] = useState(false);
  const [moveInFeeForm, setMoveInFeeForm] = useState({ paidDate: '', method: '' });
  const [recordingMoveInFee, setRecordingMoveInFee] = useState(false);

  const openMoveInFeeModal = () => {
    setMoveInFeeForm({ paidDate: todayLocalDate(), method: '' });
    setMoveInFeeModalOpen(true);
  };

  const handleRecordMoveInFee = async () => {
    if (!lease || recordingMoveInFee) return;
    if (!moveInFeeForm.paidDate) {
      showToast('Enter the date the fee was paid.', 'error');
      return;
    }
    setRecordingMoveInFee(true);
    try {
      await leasesApi.recordMoveInFee(lease.id, {
        amount: lease.securityDeposit || 0,
        paidDate: moveInFeeForm.paidDate,
        method: moveInFeeForm.method || undefined,
      });
      showToast('Move-in fee recorded with receipt.', 'success');
      setMoveInFeeModalOpen(false);
      refreshData();
    } catch (err) {
      showToast((err as Error).message || 'Could not record the move-in fee.', 'error');
    } finally {
      setRecordingMoveInFee(false);
    }
  };

  // Super-admin move-in fee editing modal (date + amount + method + reason).
  const canEditMoveIn = hasPermission('leases_move_in');
  const [editMoveInFeeOpen, setEditMoveInFeeOpen] = useState(false);
  const [editMoveInFeeLeaseId, setEditMoveInFeeLeaseId] = useState('');
  const [editMoveInFeeForm, setEditMoveInFeeForm] = useState({ paidDate: '', amount: '', method: '', reason: '' });
  const [savingMoveInFee, setSavingMoveInFee] = useState(false);

  const openEditMoveInFee = (l: { id: string; moveInFeePaidDate?: string; securityDeposit?: number; moveInFeeMethod?: string }) => {
    setEditMoveInFeeLeaseId(l.id);
    setEditMoveInFeeForm({
      paidDate: l.moveInFeePaidDate || '',
      amount: l.securityDeposit ? String(l.securityDeposit) : '',
      method: (l.moveInFeeMethod as string) || '',
      reason: '',
    });
    setEditMoveInFeeOpen(true);
  };

  const handleSaveEditMoveInFee = async () => {
    if (savingMoveInFee) return;
    setSavingMoveInFee(true);
    try {
      await leasesApi.editMoveInFee(editMoveInFeeLeaseId, {
        paidDate: editMoveInFeeForm.paidDate || undefined,
        amount: editMoveInFeeForm.amount ? Number(editMoveInFeeForm.amount) : undefined,
        method: editMoveInFeeForm.method || undefined,
        reason: editMoveInFeeForm.reason || undefined,
      });
      showToast('Move-in fee updated.', 'success');
      setEditMoveInFeeOpen(false);
      refreshData();
    } catch (err) {
      showToast((err as Error).message || 'Could not update the move-in fee.', 'error');
    } finally {
      setSavingMoveInFee(false);
    }
  };

  // Pause or resume rent collection on the current tenancy. The server stamps
  // the pause/resume interval from statusChangedOn, so today is the day sent.
  const handlePauseResume = async () => {
    if (!lease) return;
    const resuming = lease.status === 'paused';
    try {
      await updateLease({ ...lease, status: resuming ? 'active' : 'paused', statusChangedOn: todayLocalDate() });
      showToast(resuming ? 'Rent resumed.' : 'Rent paused.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not update the tenancy.', 'error');
    }
  };

  // Terminate the tenancy: records the move-out date and the reason, ends the
  // lease (so it stops billing from the following month), and frees the unit.
  const [pauseResumeOpen, setPauseResumeOpen] = useState(false);
  const [terminateOpen, setTerminateOpen] = useState(false);
  const [terminating, setTerminating] = useState(false);
  const [termForm, setTermForm] = useState({ date: todayLocalDate(), reason: '' });
  // Supporting documents (eviction order, judgment, final inspection, key
  // receipt) to attach when ending the tenancy. Uploaded after termination.
  const [termFiles, setTermFiles] = useState<File[]>([]);
  const termFileInputRef = useRef<HTMLInputElement>(null);
  const openTerminate = (prefill?: { date?: string; reason?: string }) => {
    setTermForm({ date: prefill?.date || todayLocalDate(), reason: prefill?.reason ?? '' });
    setTermFiles([]);
    setTerminateOpen(true);
  };
  const closeTerminate = () => { setTerminateOpen(false); setTermFiles([]); };

  // Email the tenant an itemized rent statement (this month's rent balance plus
  // any outstanding late fees) with payment options. Amounts are computed
  // server-side so the invoice always matches the ledger.
  const [sendingStatement, setSendingStatement] = useState(false);
  const sendStatement = async () => {
    if (!tenant || !lease || sendingStatement) return;
    if (!tenant.email) {
      showToast('This tenant has no email address on file.', 'error');
      return;
    }
    setSendingStatement(true);
    try {
      const res = await leasesApi.sendStatement(lease.id);
      showToast(`Statement for ${formatCurrency(res.total)} sent to ${res.to}`, 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not send the statement', 'error');
    } finally {
      setSendingStatement(false);
    }
  };

  const [leaseGenOpen, setLeaseGenOpen] = useState(false);
  const [generatingLease, setGeneratingLease] = useState(false);
  const openRenewalModal = () => {
    if (!lease) return;
    const endDate = lease.endDate || '';
    const nextStart = endDate || todayLocalDate();
    const nextEndParts = nextStart.split('-');
    const nextEnd = nextEndParts.length === 3
      ? `${Number(nextEndParts[0]) + 1}-${nextEndParts[1]}-${nextEndParts[2]}`
      : '';
    setRenewalForm({
      newStartDate: nextStart,
      newEndDate: nextEnd,
      newMonthlyRent: String(lease.monthlyRent),
      rentDueDay: String(lease.rentDueDay ?? 1),
      lateFeeAmount: '50',
      lateFeeGraceDays: '5',
      utilities: '',
      additionalTerms: '',
      emailToTenant: true,
    });
    setLeaseGenOpen(true);
  };
  const [renewalForm, setRenewalForm] = useState({
    newStartDate: '', newEndDate: '', newMonthlyRent: '',
    rentDueDay: '1', lateFeeAmount: '50', lateFeeGraceDays: '5',
    utilities: '', additionalTerms: '', emailToTenant: true,
  });

  const handleGenerateRenewal = async () => {
    if (!lease || generatingLease) return;
    if (!renewalForm.newStartDate || !renewalForm.newEndDate) {
      showToast('Start and end dates are required.', 'error');
      return;
    }
    const rent = Number(renewalForm.newMonthlyRent);
    if (!rent || rent <= 0) {
      showToast('Monthly rent must be a positive number.', 'error');
      return;
    }
    setGeneratingLease(true);
    try {
      const res = await fetch(`/api/leases/${lease.id}/generate-renewal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newStartDate: renewalForm.newStartDate,
          newEndDate: renewalForm.newEndDate,
          newMonthlyRent: rent,
          rentDueDay: Number(renewalForm.rentDueDay) || 1,
          lateFeeAmount: Number(renewalForm.lateFeeAmount) || 50,
          lateFeeGraceDays: Number(renewalForm.lateFeeGraceDays) || 5,
          utilities: renewalForm.utilities || undefined,
          additionalTerms: renewalForm.additionalTerms || undefined,
          emailToTenant: renewalForm.emailToTenant,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error((err as Record<string, string>)?.error || 'Failed to generate renewal');
      }
      showToast('Lease renewal created and pending approval.', 'success');
      setLeaseGenOpen(false);
      refreshData();
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setGeneratingLease(false);
    }
  };

  const handleTerminate = async () => {
    if (!lease || terminating) return;
    if (!termForm.date) {
      showToast('Enter the move-out date.', 'error');
      return;
    }
    setTerminating(true);
    const isFuture = termForm.date > todayLocalDate();
    try {
      await updateLease({
        ...lease,
        // Future termination: keep active until the date arrives. The cron job
        // will flip the status to 'ended' once the date passes.
        status: isFuture ? lease.status : 'ended',
        endDate: termForm.date,
        endReason: termForm.reason.trim() || undefined,
        endedPropertyLabel: property?.name || property?.address || undefined,
        endedUnitLabel: unit ? `Unit ${unit.unitNumber}` : undefined,
        statusChangedOn: isFuture ? undefined : termForm.date,
      });
      showToast(
        isFuture
          ? `Termination scheduled for ${termForm.date}. Tenancy stays active until then.`
          : 'Tenancy terminated.',
        'success',
      );
      setTerminateOpen(false);
      // Attach any supporting documents to the tenant file (office-only).
      if (termFiles.length && id) {
        try {
          for (const f of termFiles) {
            await documentsApi.upload(f, { tenantId: id, propertyId: property?.id, officeOnly: true });
          }
          setDocs(await documentsApi.list(id));
          showToast(`${termFiles.length} document${termFiles.length > 1 ? 's' : ''} attached to the tenant file.`, 'success');
        } catch (err) {
          showToast((err as Error).message || 'Tenancy ended, but a document could not be uploaded. Add it from the Documents section.', 'error');
        }
      }
      setTermFiles([]);
    } catch (err) {
      showToast((err as Error).message || 'Could not terminate the tenancy.', 'error');
    } finally {
      setTerminating(false);
    }
  };

  // Reactivate an ended tenancy (undo a termination).
  const [reactivating, setReactivating] = useState(false);
  const handleReactivate = async () => {
    if (!endedLease || reactivating) return;
    setReactivating(true);
    try {
      await updateLease({
        ...endedLease,
        status: 'active' as LeaseStatus,
        endReason: undefined,
        endedPropertyLabel: undefined,
        endedUnitLabel: undefined,
      });
      await refreshData();
      showToast('Tenancy reactivated.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not reactivate the tenancy.', 'error');
    } finally {
      setReactivating(false);
    }
  };

  const [auditHistory, setAuditHistory] = useState<LeaseAuditEntry[]>([]);
  const [notifHistory, setNotifHistory] = useState<LeaseNotification[]>([]);
  const [showAudit, setShowAudit] = useState(false);
  const [showNotifs, setShowNotifs] = useState(false);
  const [renewalApproving, setRenewalApproving] = useState(false);

  const loadAuditHistory = useCallback(async (leaseId: string) => {
    try {
      const data = await leasesApi.getAuditHistory(leaseId);
      setAuditHistory(data);
    } catch { /* */ }
  }, []);

  const loadNotifHistory = useCallback(async (leaseId: string) => {
    try {
      const data = await leasesApi.getNotifications(leaseId);
      setNotifHistory(data);
    } catch { /* */ }
  }, []);

  useEffect(() => {
    if (lease?.id && showAudit) loadAuditHistory(lease.id);
  }, [lease?.id, showAudit, loadAuditHistory]);

  useEffect(() => {
    if (lease?.id && showNotifs) loadNotifHistory(lease.id);
  }, [lease?.id, showNotifs, loadNotifHistory]);

  const handleRenewalApproval = async (renewalLeaseId: string, action: 'approve' | 'reject') => {
    setRenewalApproving(true);
    try {
      await leasesApi.approveRenewal(renewalLeaseId, action);
      showToast(action === 'approve' ? 'Renewal approved and activated.' : 'Renewal rejected.', 'success');
      refreshData();
    } catch (err) {
      showToast((err as Error).message || `Could not ${action} the renewal.`, 'error');
    } finally {
      setRenewalApproving(false);
    }
  };

  const handleResendNotification = async () => {
    if (!lease) return;
    try {
      await leasesApi.resendNotification(lease.id);
      showToast('Notification resent.', 'success');
      if (showNotifs) loadNotifHistory(lease.id);
    } catch (err) {
      showToast((err as Error).message || 'Could not resend notification.', 'error');
    }
  };

  // Approving a realtor's draft placement: the office confirms the rent and
  // dates, then it becomes a live tenancy (needs_review cleared, so it starts
  // billing and shows Active). The unit was already occupied while pending.
  const [approveOpen, setApproveOpen] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approveForm, setApproveForm] = useState({ leaseType: 'fixed' as 'fixed' | 'month_to_month', monthlyRent: '', startDate: '', endDate: '', moveInFee: '', moveInFeePaid: true, moveInFeePaidDate: '', moveInFeeMethod: '', depositAmount: '', depositPaid: false, depositPaidDate: '', depositMethod: '' });

  const openApprove = () => {
    if (!lease) return;
    setApproveForm({
      leaseType: lease.leaseType || 'fixed',
      monthlyRent: lease.monthlyRent ? String(lease.monthlyRent) : '',
      startDate: lease.startDate || '',
      endDate: lease.endDate || '',
      moveInFee: lease.securityDeposit ? String(lease.securityDeposit) : '',
      moveInFeePaid: lease.moveInFeePaid !== false,
      moveInFeePaidDate: lease.moveInFeePaidDate || '',
      moveInFeeMethod: (lease.moveInFeeMethod as string) || '',
      depositAmount: lease.depositAmount ? String(lease.depositAmount) : '',
      depositPaid: !!lease.depositPaid,
      depositPaidDate: lease.depositPaidDate || '',
      depositMethod: (lease.depositMethod as string) || '',
    });
    setApproveOpen(true);
  };

  const handleApprove = async () => {
    if (!lease || approving) return;
    const rent = Number(approveForm.monthlyRent);
    if (!Number.isFinite(rent) || rent <= 0) {
      showToast('Enter the monthly rent.', 'error');
      return;
    }
    if (!approveForm.startDate) {
      showToast('Enter the start date.', 'error');
      return;
    }
    setApproving(true);
    try {
      const feeAmount = approveForm.moveInFee ? Number(approveForm.moveInFee) : 0;
      await updateLease({
        ...lease,
        leaseType: approveForm.leaseType,
        monthlyRent: rent,
        startDate: approveForm.startDate,
        endDate: approveForm.leaseType === 'month_to_month' ? undefined : (approveForm.endDate || undefined),
        securityDeposit: feeAmount,
        moveInFeePaid: approveForm.moveInFeePaid,
        depositAmount: approveForm.depositAmount ? Number(approveForm.depositAmount) : 0,
        depositPaid: approveForm.depositPaid,
        depositPaidDate: approveForm.depositPaidDate || undefined,
        depositMethod: approveForm.depositMethod || undefined,
        needsReview: false,
      });

      // Record the move-in fee properly when marked as paid during approval.
      if (approveForm.moveInFeePaid && feeAmount > 0 && approveForm.moveInFeePaidDate) {
        await leasesApi.recordMoveInFee(lease.id, {
          amount: feeAmount,
          paidDate: approveForm.moveInFeePaidDate,
          method: approveForm.moveInFeeMethod || undefined,
        });
      }

      await refreshData();
      showToast('Tenancy approved. It is now active.', 'success');
      setApproveOpen(false);
    } catch (err) {
      showToast((err as Error).message || 'Could not approve the tenancy.', 'error');
    } finally {
      setApproving(false);
    }
  };

  // Edit an existing tenancy's rent, dates, and move-in fee (the Tenancy card).
  const [tenancyOpen, setTenancyOpen] = useState(false);
  const [savingTenancy, setSavingTenancy] = useState(false);
  const [tenancyForm, setTenancyForm] = useState({ leaseType: 'fixed' as 'fixed' | 'month_to_month', monthlyRent: '', startDate: '', endDate: '', moveInFee: '', moveInFeePaid: true, moveInFeePaidDate: '', moveInFeeMethod: '', depositAmount: '', depositPaid: false, depositPaidDate: '', depositMethod: '', rentDueDay: '' });

  const openEditTenancy = () => {
    if (!lease) return;
    setTenancyForm({
      leaseType: lease.leaseType || 'fixed',
      monthlyRent: lease.monthlyRent ? String(lease.monthlyRent) : '',
      startDate: lease.startDate || '',
      endDate: lease.endDate || '',
      moveInFee: lease.securityDeposit ? String(lease.securityDeposit) : '',
      moveInFeePaid: lease.moveInFeePaid !== false,
      moveInFeePaidDate: lease.moveInFeePaidDate || '',
      moveInFeeMethod: (lease.moveInFeeMethod as string) || '',
      depositAmount: lease.depositAmount ? String(lease.depositAmount) : '',
      depositPaid: !!lease.depositPaid,
      depositPaidDate: lease.depositPaidDate || '',
      depositMethod: (lease.depositMethod as string) || '',
      rentDueDay: lease.rentDueDay ? String(lease.rentDueDay) : '',
    });
    setTenancyOpen(true);
  };

  const handleSaveTenancy = async () => {
    if (!lease || savingTenancy) return;
    const rent = Number(tenancyForm.monthlyRent);
    if (!Number.isFinite(rent) || rent <= 0) {
      showToast('Enter the monthly rent.', 'error');
      return;
    }
    setSavingTenancy(true);
    try {
      const feeAmount = tenancyForm.moveInFee ? Number(tenancyForm.moveInFee) : 0;
      // If the fee is being newly marked paid (was unpaid before) and we have
      // a date, use the proper recording endpoint that creates income + receipt.
      const newlyPaid = tenancyForm.moveInFeePaid && lease.moveInFeePaid === false && feeAmount > 0 && tenancyForm.moveInFeePaidDate;

      await updateLease({
        ...lease,
        leaseType: tenancyForm.leaseType,
        monthlyRent: rent,
        startDate: tenancyForm.startDate || undefined,
        endDate: tenancyForm.leaseType === 'month_to_month' ? undefined : (tenancyForm.endDate || undefined),
        securityDeposit: feeAmount,
        moveInFeePaid: tenancyForm.moveInFeePaid,
        depositAmount: tenancyForm.depositAmount ? Number(tenancyForm.depositAmount) : 0,
        depositPaid: tenancyForm.depositPaid,
        depositPaidDate: tenancyForm.depositPaidDate || undefined,
        depositMethod: tenancyForm.depositMethod || undefined,
        rentDueDay: tenancyForm.rentDueDay ? Number(tenancyForm.rentDueDay) : undefined,
      });

      // Record the move-in fee properly: income row + receipt + audit log.
      if (newlyPaid) {
        await leasesApi.recordMoveInFee(lease.id, {
          amount: feeAmount,
          paidDate: tenancyForm.moveInFeePaidDate,
          method: tenancyForm.moveInFeeMethod || undefined,
        });
      }

      // Refresh so the incomes table (move-in fee) is current on the Finances
      // page and Tax Report without a full page reload.
      await refreshData();
      showToast('Tenancy updated.', 'success');
      setTenancyOpen(false);
    } catch (err) {
      showToast((err as Error).message || 'Could not update the tenancy.', 'error');
    } finally {
      setSavingTenancy(false);
    }
  };

  // ── Transfer tenant to a different unit ──────────────────────────────
  const [transferOpen, setTransferOpen] = useState(false);
  const [paymentLinkOpen, setPaymentLinkOpen] = useState(false);
  const [transferUnitId, setTransferUnitId] = useState('');
  const [transferring, setTransferring] = useState(false);

  const vacantUnits = useMemo(() => {
    const occupiedUnitIds = new Set(
      leases.filter(l => l.status === 'active' && l.unitId).map(l => l.unitId!)
    );
    return units.filter(u => !occupiedUnitIds.has(u.id));
  }, [leases, units]);

  const handleTransfer = async () => {
    if (!lease || !transferUnitId || transferring) return;
    const targetUnit = units.find(u => u.id === transferUnitId);
    if (!targetUnit) return;
    setTransferring(true);
    try {
      await updateLease({
        ...lease,
        unitId: targetUnit.id,
        propertyId: targetUnit.propertyId,
      });
      await refreshData();
      showToast('Tenant transferred successfully.', 'success');
      setTransferOpen(false);
      setTransferUnitId('');
    } catch (err) {
      showToast((err as Error).message || 'Could not transfer tenant.', 'error');
    } finally {
      setTransferring(false);
    }
  };

  // ── Add housemate to an existing lease ──────────────────────────────
  const [hmOpen, setHmOpen] = useState(false);
  const [hmSaving, setHmSaving] = useState(false);
  const [hmMode, setHmMode] = useState<'new' | 'existing'>('new');
  const [hmExistingId, setHmExistingId] = useState('');
  const [hmForm, setHmForm] = useState({ firstName: '', lastName: '', email: '', phone: '' });
  const [hmInvite, setHmInvite] = useState(true);

  // Tenants not already on this lease, available for the "existing" picker.
  const hmCandidates = useMemo(() => {
    if (!lease) return [];
    const onLease = new Set(lease.tenantIds);
    return tenants
      .filter(t => !onLease.has(t.id))
      .sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
  }, [lease, tenants]);

  const openAddHousemate = () => {
    setHmMode('new');
    setHmExistingId('');
    setHmForm({ firstName: '', lastName: '', email: '', phone: '' });
    setHmInvite(true);
    setHmOpen(true);
  };

  const handleAddHousemate = async () => {
    if (!lease || hmSaving) return;
    setHmSaving(true);
    try {
      let newTenantId: string;
      let newEmail: string | undefined;

      if (hmMode === 'existing') {
        if (!hmExistingId) { showToast('Select a person.', 'error'); setHmSaving(false); return; }
        newTenantId = hmExistingId;
        newEmail = tenants.find(t => t.id === hmExistingId)?.email;
      } else {
        const fn = hmForm.firstName.trim();
        const ln = hmForm.lastName.trim();
        if (!fn || !ln) { showToast('First and last name are required.', 'error'); setHmSaving(false); return; }
        const created = await addTenant({
          firstName: fn,
          lastName: ln,
          email: hmForm.email.trim() || undefined,
          phone: hmForm.phone.trim() || undefined,
        });
        newTenantId = created.id;
        newEmail = hmForm.email.trim() || undefined;
      }

      // Update the lease with the expanded tenant list.
      await updateLease({ ...lease, tenantIds: [...lease.tenantIds, newTenantId] });

      // Send a portal invite if the housemate has an email.
      if (hmInvite && newEmail) {
        try { await tenantsApi.invite(newTenantId); } catch { /* invite can be resent from their profile */ }
      }

      await refreshData();
      showToast('Housemate added.', 'success');
      setHmOpen(false);
    } catch (err) {
      showToast((err as Error).message || 'Could not add housemate.', 'error');
    } finally {
      setHmSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenant) return;
    try {
      const hasEmergencyContact =
        form.emergencyName.trim() || form.emergencyPhone.trim() || form.emergencyRelationship.trim();
      const hasAddress = form.addressLine1.trim() || form.city.trim() || form.state.trim() || form.zip.trim();
      await updateTenant({
        ...tenant,
        firstName: form.firstName,
        lastName: form.lastName,
        preferredName: form.preferredName.trim() || undefined,
        email: form.email.trim() || undefined,
        phone: form.phone.trim() || undefined,
        notes: form.notes.trim() || undefined,
        emergencyContact: hasEmergencyContact
          ? {
              name: form.emergencyName.trim(),
              phone: form.emergencyPhone.trim(),
              relationship: form.emergencyRelationship.trim(),
            }
          : undefined,
        address: hasAddress
          ? {
              line1: form.addressLine1.trim(),
              line2: form.addressLine2.trim(),
              city: form.city.trim(),
              state: form.state.trim(),
              zip: form.zip.trim(),
            }
          : undefined,
      });
      showToast('Person updated', 'success');
      setIsEditOpen(false);
    } catch (err) {
      showToast((err as Error).message || 'Could not save changes', 'error');
    }
  };

  const handleUploadDoc = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !id) return;
    setUploadingDoc(true);
    try {
      await documentsApi.upload(file, { tenantId: id, propertyId: property?.id });
      setDocs(await documentsApi.list(id));
      showToast('Document uploaded', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Upload failed', 'error');
    } finally {
      setUploadingDoc(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (leaseInputRef.current) leaseInputRef.current.value = '';
    }
  };

  const handlePhotoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !id || photoBusy) return;
    setPhotoBusy(true);
    try {
      const blob = await resizeImage(file);
      const { photoUrl } = await photoApi.uploadTenant(id, blob);
      setPhotoOverride(`${photoUrl}?t=${Date.now()}`);
      showToast('Photo updated.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not update the photo.', 'error');
    } finally {
      setPhotoBusy(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  const handlePhotoRemove = async () => {
    if (!id || photoBusy) return;
    setPhotoBusy(true);
    try {
      await photoApi.removeTenant(id);
      setPhotoOverride(null);
      showToast('Photo removed.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not remove the photo.', 'error');
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    try {
      await documentsApi.delete(docId);
      setDocs(prev => prev.filter(d => d.id !== docId));
      showToast('Document removed', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not delete', 'error');
    }
  };

  const handleAddCredit = async () => {
    if (!id) return;
    const amount = Number(creditForm.amount);
    if (!creditForm.amount || Number.isNaN(amount) || amount <= 0) {
      showToast('Enter a credit amount greater than zero.', 'error');
      return;
    }
    setCreditBusy(true);
    try {
      await tenantsApi.addCredit(id, {
        amount,
        reason: creditForm.reason || undefined,
        notes: creditForm.notes.trim() || undefined,
      });
      showToast(`${formatCurrency(amount)} credit added.`, 'success');
      setShowAddCredit(false);
      setCreditForm({ amount: '', reason: 'maintenance', notes: '' });
      loadCredits();
    } catch (err) {
      showToast((err as Error).message || 'Could not add credit.', 'error');
    } finally {
      setCreditBusy(false);
    }
  };

  const openEditCredit = (entry: TenantCreditEntry) => {
    setEditingCredit(entry);
    setEditCreditForm({
      amount: String(Math.abs(entry.amount)),
      reason: entry.reason || '',
      notes: entry.notes || '',
    });
  };

  const handleEditCredit = async () => {
    if (!id || !editingCredit) return;
    const rawAmount = Number(editCreditForm.amount);
    if (!editCreditForm.amount || Number.isNaN(rawAmount) || rawAmount <= 0) {
      showToast('Amount must be greater than zero.', 'error');
      return;
    }
    // Keep original sign: positive entries stay positive, negative stay negative.
    const amount = editingCredit.amount > 0 ? rawAmount : -rawAmount;
    setEditCreditBusy(true);
    try {
      await tenantsApi.updateCredit(id, editingCredit.id, {
        amount,
        reason: editCreditForm.reason || undefined,
        notes: editCreditForm.notes.trim() || undefined,
      });
      showToast('Credit entry updated.', 'success');
      setEditingCredit(null);
      loadCredits();
    } catch (err) {
      showToast((err as Error).message || 'Could not update credit.', 'error');
    } finally {
      setEditCreditBusy(false);
    }
  };

  const handleDeleteCredit = async () => {
    if (!id || !deletingCredit) return;
    setDeleteCreditBusy(true);
    try {
      await tenantsApi.deleteCredit(id, deletingCredit.id);
      showToast('Credit entry deleted.', 'success');
      setDeletingCredit(null);
      loadCredits();
    } catch (err) {
      showToast((err as Error).message || 'Could not delete credit.', 'error');
    } finally {
      setDeleteCreditBusy(false);
    }
  };

  // There is no field that says a tenant already has a login: the invite
  // endpoint is the source of truth, and answers with a 400 ("This tenant
  // already has a login") when one exists. So the button is always shown,
  // and whatever the server says is passed straight through as the toast.
  const handleInvite = async () => {
    if (!id || inviting) return;
    setInviting(true);
    try {
      const result = await tenantsApi.invite(id);
      if (result.inviteUrl) setInviteUrl(result.inviteUrl);
      setInvited(true);
      // The account is always created; the email may not have gone out (an
      // unverified sending domain, say). Say which happened so Belle knows
      // whether she still needs to pass the link below on by hand.
      if (result.emailSent) {
        showToast(result.resent ? 'A fresh set-password link was sent.' : 'Invite email sent.', 'success');
      } else {
        showToast('Link ready, but the email could not be sent. Copy the link below and send it to the tenant.', 'info');
      }
    } catch (err) {
      showToast((err as Error).message || 'Could not send the invite', 'error');
    } finally {
      setInviting(false);
    }
  };

  // Like invite, the server is the source of truth on whether a login exists:
  // a tenant with none gets a 400 ("no portal login yet"), shown as the toast.
  const handleResetPassword = async () => {
    if (!id || resettingPw) return;
    setResettingPw(true);
    try {
      const result = await tenantsApi.resetPassword(id);
      setTempPassword(result.tempPassword);
      showToast('Temporary password generated. Share it with the tenant.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not reset the password', 'error');
    } finally {
      setResettingPw(false);
    }
  };

  const handleGenerateReceipt = async (paymentId: string) => {
    if (generatingReceipt) return;
    setGeneratingReceipt(paymentId);
    try {
      const { receiptDocumentId } = await paymentsApi.generateReceipt(paymentId);
      setReceiptIds(prev => ({ ...prev, [paymentId]: receiptDocumentId }));
      showToast('Receipt created.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not create the receipt', 'error');
    } finally {
      setGeneratingReceipt(null);
    }
  };

  // Attach proof of payment (Zelle screenshot, etc.) to a payment after the
  // fact, in case it was not added when the payment was recorded. Like the
  // record-payment flow, it is saved as an office-only file in the tenant's
  // Drive folder named for the month; it is not shown to the tenant.
  const [proofUploadingId, setProofUploadingId] = useState<string | null>(null);
  const [proofModalPayment, setProofModalPayment] = useState<{ id: string; month: number; year: number; amount: number } | null>(null);
  // Owner override: decline a check / money order whose Succeeded status has
  // already locked (a bounced check often surfaces after the 5-day window).
  // Confirmed through a modal because it re-flags the month as owed.
  const [declineLockedPayment, setDeclineLockedPayment] = useState<{ id: string; month: number; year: number; amount: number } | null>(null);
  const handleAddProof = async (p: { id: string; month: number; year: number }, file: File) => {
    if (!file || !id) return;
    setProofUploadingId(p.id);
    try {
      const dot = file.name.lastIndexOf('.');
      const ext = dot >= 0 ? file.name.slice(dot) : '';
      const named = new File(
        [file],
        `Proof of payment - ${formatMonthYear(p.month, p.year)}${ext}`,
        { type: file.type || 'application/octet-stream' }
      );
      await documentsApi.upload(named, { tenantId: id, officeOnly: true });
      setDocs(await documentsApi.list(id));
      showToast('Proof of payment saved to the tenant\'s documents.', 'success');
      setProofModalPayment(null);
    } catch (err) {
      showToast((err as Error).message || 'Could not upload the proof', 'error');
    } finally {
      setProofUploadingId(null);
    }
  };

  // Move a check / money order between Pending / Succeeded / Declined. Succeeded
  // counts it as collected (and triggers its receipt); Declined re-flags the
  // month as owed.
  const handleSettlementChange = async (paymentId: string, status: 'pending' | 'paid' | 'failed') => {
    if (statusUpdating) return;
    setStatusUpdating(paymentId);
    try {
      await setPaymentSettlement(paymentId, status);
      showToast(status === 'paid' ? 'Marked as Succeeded.' : status === 'failed' ? 'Marked as Declined.' : 'Marked as Pending.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not update the status', 'error');
    } finally {
      setStatusUpdating(null);
    }
  };

  const handleLinkRealtor = async () => {
    if (!id || !selectedRealtorId || linking) return;
    setLinking(true);
    try {
      await tenantsApi.linkRealtor(id, selectedRealtorId);
      setRealtors(await tenantsApi.getRealtors(id));
      setSelectedRealtorId('');
      showToast('Realtor linked', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not link that realtor', 'error');
    } finally {
      setLinking(false);
    }
  };

  const handleRemoveRealtor = async (realtorUserId: string) => {
    if (!id || removingRealtorId) return;
    setRemovingRealtorId(realtorUserId);
    try {
      await tenantsApi.unlinkRealtor(id, realtorUserId);
      setRealtors(prev => prev.filter(r => r.realtorUserId !== realtorUserId));
      showToast('Realtor removed', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not remove that realtor', 'error');
    } finally {
      setRemovingRealtorId(null);
    }
  };

  const availableRealtors = realtorOptions.filter(
    u => !realtors.some(r => r.realtorUserId === u.id)
  );

  const resetHouseholdForm = () => {
    setHouseholdForm({ name: '', phone: '', relationship: '' });
    setEditingHouseholdId(null);
  };

  const submitHousehold = async () => {
    if (!id || !householdForm.name.trim() || householdBusy) return;
    setHouseholdBusy(true);
    try {
      if (editingHouseholdId) await householdApi.update(editingHouseholdId, householdForm);
      else await householdApi.add(id, householdForm);
      setHouseholdMembers(await householdApi.list(id));
      resetHouseholdForm();
      showToast('Saved.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not save.', 'error');
    } finally {
      setHouseholdBusy(false);
    }
  };

  const handleDeleteTenant = async () => {
    if (!id) return;
    try {
      await deleteTenant(id);
      showToast('Tenant deleted', 'success');
      navigate('/tenants');
    } catch (err) {
      showToast((err as Error).message || 'Could not delete this tenant', 'error');
    } finally {
      setTenantToDelete(false);
    }
  };

  const confirmRemoveHousehold = async () => {
    if (!householdToRemove) return;
    try {
      await householdApi.remove(householdToRemove.id);
      setHouseholdMembers(prev => prev.filter(m => m.id !== householdToRemove.id));
      if (editingHouseholdId === householdToRemove.id) resetHouseholdForm();
      showToast('Removed.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not remove.', 'error');
    } finally {
      setHouseholdToRemove(null);
    }
  };

  if (!tenant) {
    return (
      <div className="space-y-6">
        <Link to="/tenants" className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:text-primary-hover">
          <ArrowLeft className="h-4 w-4" /> Back to Tenants
        </Link>
        <div className="text-center py-16">
          <User className="h-10 w-10 mx-auto text-faint mb-3" />
          <h3 className="font-medium text-ink">Person not found</h3>
          <p className="text-sm text-muted mt-1">This person may have been removed.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Link to="/tenants" className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:text-primary-hover">
        <ArrowLeft className="h-4 w-4" /> Back to Tenants
      </Link>

      {owed.months.length > 0 && (
        <div className="rounded-xl border border-danger/30 bg-danger-soft p-4 flex items-start gap-3">
          <ShieldAlert className="h-5 w-5 text-danger flex-shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="font-semibold text-ink">
              Owes {formatCurrency(owed.total)} across {owed.months.length} {owed.months.length === 1 ? 'month' : 'months'}
            </p>
            <div className="flex flex-wrap gap-1.5 mt-2">
              {owed.months.map(m => (
                <span key={`${m.year}-${m.month}`} className="text-xs font-medium px-2 py-1 rounded-md bg-surface border border-danger/25 text-danger whitespace-nowrap">
                  {formatMonthYear(m.month, m.year)} · {formatCurrency(m.amount)}
                </span>
              ))}
            </div>
            {lateFeeOwed.total > 0 && (
              <p className="text-sm font-medium text-danger mt-2">
                Plus {formatCurrency(lateFeeOwed.total)} in late fees outstanding.
              </p>
            )}
            <div className="flex items-center gap-3 mt-3">
              <p className="text-sm text-muted">The full record is in Payment History below.</p>
              {tenant?.email && lease && (
                <button
                  type="button"
                  disabled={sendingStatement}
                  onClick={sendStatement}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg bg-primary text-white hover:bg-primary-hover transition-colors disabled:opacity-50 whitespace-nowrap flex-shrink-0"
                >
                  <FileText className="h-3.5 w-3.5" />
                  {sendingStatement ? 'Sending...' : 'Send Statement'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {owed.months.length === 0 && nextDue && (
        <div className={`rounded-xl border p-4 flex items-start gap-3 ${lateFeeOwed.total > 0 ? 'border-warning/30 bg-warning-soft' : 'border-primary/20 bg-[#f2f5f2]'}`}>
          {lateFeeOwed.total > 0
            ? <AlertCircle className="h-5 w-5 text-warning flex-shrink-0 mt-0.5" />
            : <CheckCircle className="h-5 w-5 text-primary flex-shrink-0 mt-0.5" />}
          <div>
            <p className="font-semibold text-ink">{lateFeeOwed.total > 0 ? 'Paid up on rent' : 'Paid up'}</p>
            <p className="text-sm text-muted mt-1">
              {formatCurrency(nextDue.amount)} due {nextDue.dueDateLabel} for {formatMonthYear(nextDue.month, nextDue.year)}
            </p>
            {lateFeeOwed.total > 0 && (
              <p className="text-sm font-medium text-warning mt-1">
                {formatCurrency(lateFeeOwed.total)} late fee{lateFeeOwed.count === 1 ? '' : 's'} outstanding
              </p>
            )}
          </div>
        </div>
      )}

      {/* No rent owed and no upcoming rent to anchor the banner, but a late fee
          is still outstanding — surface it on its own so it is never hidden. */}
      {owed.months.length === 0 && !nextDue && lateFeeOwed.total > 0 && (
        <div className="rounded-xl border border-warning/30 bg-warning-soft p-4 flex items-start gap-3">
          <AlertCircle className="h-5 w-5 text-warning flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-ink">{formatCurrency(lateFeeOwed.total)} late fee{lateFeeOwed.count === 1 ? '' : 's'} outstanding</p>
            <p className="text-sm text-muted mt-1">Rent is settled. The late fee detail is below.</p>
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex flex-col items-center gap-1.5">
            <Avatar
              photoUrl={displayedPhotoUrl}
              initials={`${tenant.firstName?.[0] ?? ''}${tenant.lastName?.[0] ?? ''}`}
              className="w-14 h-14 flex-shrink-0"
              initialsClassName="text-lg"
            />
            {canManagePortal && (
              <div className="flex items-center gap-2 whitespace-nowrap">
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handlePhotoPick}
                />
                <button
                  type="button"
                  disabled={photoBusy}
                  onClick={() => photoInputRef.current?.click()}
                  className="text-xs font-medium text-primary hover:text-primary-hover disabled:opacity-50"
                >
                  {displayedPhotoUrl ? 'Change photo' : 'Add photo'}
                </button>
                {displayedPhotoUrl && (
                  <button
                    type="button"
                    disabled={photoBusy}
                    onClick={handlePhotoRemove}
                    className="text-xs font-medium text-muted hover:text-danger disabled:opacity-50"
                  >
                    Remove
                  </button>
                )}
              </div>
            )}
          </div>
          <div>
            <h1 className="font-display text-[26px] sm:text-[30px] font-medium text-ink leading-tight">
              {tenant.preferredName?.trim() || `${tenant.firstName} ${tenant.lastName}`}
            </h1>
            {tenant.preferredName?.trim() && (
              <p className="text-xs text-muted mt-0.5">Legal name: {tenant.firstName} {tenant.lastName}</p>
            )}
            {tenant.tenantNumber && (
              <p className="text-xs text-muted font-medium tracking-wide mt-0.5">{tenant.tenantNumber}</p>
            )}
            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
              {lease ? (
                /* While a realtor's placement is under review it is not yet a
                   live tenancy, so it shows "Pending review", not "Active". */
                lease.needsReview ? (
                  <Badge variant="warning">Pending review</Badge>
                ) : (
                  <>
                    <Badge variant={leaseStatusBadge[lease.status]}>{leaseStatusLabel[lease.status]}</Badge>
                    {lease.status !== 'ended' && lease.startDate && lease.startDate > todayLocalDate() && (
                      <Badge variant="default">Moving in {formatDate(lease.startDate)}</Badge>
                    )}
                    {lease.status !== 'ended' && lease.endDate && lease.endReason && (
                      <Badge variant="warning">Leaving {formatDate(lease.endDate)}</Badge>
                    )}
                  </>
                )
              ) : (
                <Badge variant="outline">No tenancy</Badge>
              )}
              {/* Confirms the tenant has actually signed in to their portal. */}
              {tenant.verified && (
                <Badge variant="success" className="flex items-center gap-1">
                  <Check className="h-3 w-3" /> Verified
                </Badge>
              )}
              {id && <EvictionBadge tenantId={id} />}
              {id && <NoticeFlagBadge tenantId={id} />}
              {id && <PaymentPlanBadge tenantId={id} />}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 w-full sm:w-auto">
          {lease?.needsReview && canManagePortal && (
            <Button onClick={openApprove} className="flex-1 sm:flex-none">
              <Check className="h-4 w-4 mr-2" />
              Approve
            </Button>
          )}
          {canManagePortal && (
            <Button variant="outline" onClick={openEdit} className="flex-1 sm:flex-none">
              <Edit2 className="h-4 w-4 mr-2" />
              Edit Tenant
            </Button>
          )}
          {canManagePortal && lease && lease.status !== 'ended' && (
            <Button variant="outline" onClick={() => setPauseResumeOpen(true)} className="flex-1 sm:flex-none">
              {lease.status === 'paused' ? (
                <><Play className="h-4 w-4 mr-2" /> Resume rent</>
              ) : (
                <><Pause className="h-4 w-4 mr-2" /> Pause rent</>
              )}
            </Button>
          )}
          {canManagePortal && lease && lease.status !== 'ended' && (
            <Button variant="outline" onClick={() => openTerminate()} className="flex-1 sm:flex-none">
              <LogOut className="h-4 w-4 mr-2" />
              Terminate
            </Button>
          )}
          {hasPermission('tenants_delete') && (
            <Button
              variant="destructive"
              className="flex-1 sm:flex-none"
              onClick={() => setTenantToDelete(true)}
            >
              <Trash2 className="h-4 w-4 mr-2" />
              Delete
            </Button>
          )}
        </div>
      </div>

      {/* Section tabs — group the profile into focused views (nothing removed). */}
      <div className="flex gap-1 overflow-x-auto border-b border-line">
        {PROFILE_TABS.map(t => (
          <button
            key={t.key}
            type="button"
            onClick={() => setProfileTab(t.key)}
            className={`px-3.5 py-2 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors ${profileTab === t.key ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-ink'}`}
          >
            {t.label}
          </button>
        ))}
        {hasPermission('staff_messaging') && (
          <button
            type="button"
            onClick={() => setProfileTab('discussion')}
            className={`px-3.5 py-2 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors ${profileTab === 'discussion' ? 'border-primary text-primary' : 'border-transparent text-muted hover:text-ink'}`}
          >
            Discussion
          </button>
        )}
      </div>

      {profileTab === 'discussion' && hasPermission('staff_messaging') && id && (
        <Card>
          <CardContent className="p-5">
            <h3 className="font-semibold text-ink flex items-center gap-2 mb-3">
              <MessageSquare className="h-4 w-4 text-faint" /> Staff discussion
            </h3>
            <p className="text-sm text-muted mb-4">A private thread for the team about this tenant. Tenants never see this.</p>
            <StaffThread scope="tenant" recordId={id} />
          </CardContent>
        </Card>
      )}

      {profileTab === 'overview' && (<>
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Contact & emergency contact */}
        <Card>
          <CardContent className="p-5 space-y-4">
            <h3 className="font-semibold text-ink flex items-center gap-2">
              <User className="h-4 w-4 text-faint" /> Contact
            </h3>
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-2 text-muted">
                <Mail className="h-3.5 w-3.5 text-faint" />
                <span className="truncate">{tenant.email || '—'}</span>
              </div>
              <div className="flex items-center gap-2 text-muted">
                <Phone className="h-3.5 w-3.5 text-faint" />
                <span>{tenant.phone ? formatPhone(tenant.phone) : '—'}</span>
              </div>
            </div>

            {tenant.notes && (
              <div className="pt-2 border-t border-line">
                <p className="eyebrow mb-1">Notes</p>
                <p className="text-sm text-muted">{tenant.notes}</p>
              </div>
            )}

            <div className="pt-2 border-t border-line">
              <p className="eyebrow mb-2 flex items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5" /> Emergency Contact
              </p>
              {tenant.emergencyContact ? (
                <div className="text-sm space-y-1">
                  <p className="text-ink font-medium">{tenant.emergencyContact.name}</p>
                  <p className="text-muted">{tenant.emergencyContact.phone ? formatPhone(tenant.emergencyContact.phone) : ''}</p>
                  <p className="text-muted capitalize">{tenant.emergencyContact.relationship}</p>
                </div>
              ) : (
                <p className="text-sm text-faint">Not on file.</p>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Tenancy summary */}
        <Card>
          <CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-ink flex items-center gap-2">
                <Home className="h-4 w-4 text-faint" /> Tenancy
              </h3>
              {lease && canManagePortal && (
                <div className="flex items-center gap-3">
                  {hasPendingRenewal ? (
                    <span className="text-sm font-medium text-warning inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" /> Renewal Pending Approval
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={openRenewalModal}
                      className="text-sm font-medium text-primary hover:text-primary-hover inline-flex items-center gap-1"
                    >
                      <FileText className="h-3.5 w-3.5" /> Renew Lease
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={openEditTenancy}
                    className="text-sm font-medium text-primary hover:text-primary-hover inline-flex items-center gap-1"
                  >
                    <Edit2 className="h-3.5 w-3.5" /> Edit
                  </button>
                  {hasPermission('tenants_edit') && (
                    <button
                      type="button"
                      onClick={() => { setTransferUnitId(''); setTransferOpen(true); }}
                      className="text-sm font-medium text-primary hover:text-primary-hover inline-flex items-center gap-1"
                    >
                      <Home className="h-3.5 w-3.5" /> Transfer
                    </button>
                  )}
                </div>
              )}
            </div>
            {lease ? (
              <div className="space-y-3 text-sm">
                {hasPendingRenewal && (
                  <div className="bg-warning/10 border border-warning/30 text-warning rounded-md px-3 py-2 text-xs flex items-center gap-2">
                    <Clock className="h-3.5 w-3.5 flex-shrink-0" />
                    A lease renewal is pending approval. Scroll down to the Renewal History section to approve or reject it.
                  </div>
                )}
                <div className="flex items-center gap-2 text-ink">
                  <Home className="h-3.5 w-3.5 text-faint" />
                  <span>{property?.name || '—'}</span>
                </div>
                <div className="flex items-center gap-2 text-muted">
                  <DoorOpen className="h-3.5 w-3.5 text-faint" />
                  <span>{unit ? `Unit ${unit.unitNumber}` : 'Unit no longer on file'}</span>
                </div>
                <div className="flex items-center gap-2 text-muted">
                  <Calendar className="h-3.5 w-3.5 text-faint" />
                  <span>
                    {lease.leaseType === 'month_to_month'
                      ? `${lease.startDate ? formatDate(lease.startDate) : '—'} · Month to Month`
                      : `${lease.startDate ? formatDate(lease.startDate) : '—'} to ${lease.endDate ? formatDate(lease.endDate) : '—'}`
                    }
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {hasLeaseDoc ? (
                    <button type="button" onClick={() => setProfileTab('legal')} className="flex items-center gap-2 hover:opacity-80 transition-opacity">
                      <CheckCircle className="h-3.5 w-3.5 text-success" />
                      <span className="text-success text-sm font-medium">Lease on file</span>
                    </button>
                  ) : (
                    <>
                      <input ref={leaseInputRef} type="file" className="hidden" onChange={handleUploadDoc} />
                      <button type="button" disabled={uploadingDoc} onClick={() => leaseInputRef.current?.click()} className="flex items-center gap-2 hover:opacity-80 transition-opacity disabled:opacity-50">
                        <AlertCircle className="h-3.5 w-3.5 text-warning" />
                        <span className="text-warning text-sm">{uploadingDoc ? 'Uploading...' : 'No lease uploaded'}</span>
                        <Upload className="h-3 w-3 text-warning" />
                      </button>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-2 text-ink">
                  <DollarSign className="h-3.5 w-3.5 text-faint" />
                  <span className="font-semibold tnum">{formatCurrency(lease.monthlyRent)}</span>
                  <span className="text-muted">/month</span>
                </div>
                {(lease.securityDeposit ?? 0) > 0 && (
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-line">
                    <span className="text-sm text-muted flex items-center gap-1">
                      Move-in fee {formatCurrency(lease.securityDeposit ?? 0)}
                      {canEditMoveIn && (
                        <button onClick={() => openEditMoveInFee(lease)} className="text-faint hover:text-primary" title="Edit move-in fee">
                          <Edit2 className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                    {lease.moveInFeePaid === false ? (
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <Badge variant="destructive">Owed</Badge>
                        {canManagePortal && (
                          <button onClick={openMoveInFeeModal} className="text-xs text-primary hover:underline">Record payment</button>
                        )}
                      </div>
                    ) : (
                      <Badge variant="success">Paid</Badge>
                    )}
                  </div>
                )}
                {(lease.depositAmount ?? 0) > 0 && (
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-line">
                    <span className="text-sm text-muted">Security deposit {formatCurrency(lease.depositAmount ?? 0)}</span>
                    {lease.depositPaid ? (
                      <Badge variant="success">Collected</Badge>
                    ) : (
                      <Badge variant="destructive">Owed</Badge>
                    )}
                  </div>
                )}
                {lease.status !== 'active' && (
                  <div className="pt-2 border-t border-line flex items-start justify-between gap-2">
                    <span className="eyebrow">Status</span>
                    <div className="text-right">
                      <Badge variant={lease.status === 'ended' ? 'secondary' : 'warning'}>
                        {leaseStatusLabel[lease.status]}
                      </Badge>
                      {lease.status === 'ended' && lease.endReason && (
                        <p className="text-xs text-muted mt-1 max-w-[190px]">{lease.endReason}</p>
                      )}
                    </div>
                  </div>
                )}
                {thisMonth && lease.status === 'active' && (
                  <div className="pt-2 border-t border-line flex items-center justify-between">
                    <span className="eyebrow">This Month</span>
                    <Badge variant={settlementBadge[thisMonth.status]} className="capitalize">{thisMonth.status}</Badge>
                  </div>
                )}
                {lease.status === 'active' && canManagePortal && (
                  <div className="pt-2 border-t border-line flex items-center justify-between">
                    <span className="eyebrow">Late Fees</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={!!lease.lateFeeEnabled}
                      onClick={async () => {
                        try {
                          await leasesApi.toggleLateFee(lease.id, !lease.lateFeeEnabled);
                          refreshData();
                        } catch (err) {
                          alert((err as Error).message);
                        }
                      }}
                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${lease.lateFeeEnabled ? 'bg-primary' : 'bg-muted/40'}`}
                    >
                      <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${lease.lateFeeEnabled ? 'translate-x-4.5' : 'translate-x-0.5'}`} />
                    </button>
                  </div>
                )}
              </div>
            ) : endedLease ? (
              <div className="space-y-3 text-sm">
                <div className="flex items-center gap-2">
                  <Badge variant="secondary">Ended</Badge>
                  {endedLease.endDate && <span className="text-muted">Moved out {formatDate(endedLease.endDate)}</span>}
                </div>
                <div className="space-y-2 pt-2 border-t border-line">
                  <p className="eyebrow">Former tenancy</p>
                  <div className="flex items-center gap-2 text-ink">
                    <Home className="h-3.5 w-3.5 text-faint" />
                    <span>{endedPropLabel || 'Property not recorded'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-muted">
                    <DoorOpen className="h-3.5 w-3.5 text-faint" />
                    <span>{endedUnitLabel || 'Unit not recorded'}</span>
                  </div>
                  <div className="flex items-center gap-2 text-muted">
                    <Calendar className="h-3.5 w-3.5 text-faint" />
                    <span>
                      {endedLease.leaseType === 'month_to_month'
                        ? `${endedLease.startDate ? formatDate(endedLease.startDate) : '—'} · Month to Month`
                        : `${endedLease.startDate ? formatDate(endedLease.startDate) : '—'} to ${endedLease.endDate ? formatDate(endedLease.endDate) : '—'}`
                      }
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-muted">
                    <DollarSign className="h-3.5 w-3.5 text-faint" />
                    <span>{formatCurrency(endedLease.monthlyRent)}<span className="text-faint">/month</span></span>
                  </div>
                </div>
                {endedLease.endReason && <p className="text-muted">Reason for leaving: {endedLease.endReason}</p>}
                <p className="text-xs text-faint">The unit is freed up. This record and payment history are kept.</p>
                {canManagePortal && (
                  <Button variant="outline" size="sm" onClick={handleReactivate} disabled={reactivating} className="mt-1">
                    <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                    {reactivating ? 'Reactivating...' : 'Reactivate tenancy'}
                  </Button>
                )}
              </div>
            ) : (
              <p className="text-sm text-faint">No active or paused lease on file.</p>
            )}
          </CardContent>
        </Card>

        {/* Housemates */}
        <Card>
          <CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-ink flex items-center gap-2">
                <Users className="h-4 w-4 text-faint" /> Housemates
              </h3>
              {lease && lease.status !== 'ended' && hasPermission('tenants_edit') && (
                <button type="button" onClick={openAddHousemate} className="text-sm font-medium text-primary hover:text-primary-hover inline-flex items-center gap-1">
                  <UserPlus className="h-3.5 w-3.5" /> Add
                </button>
              )}
            </div>
            {housemates.length > 0 ? (
              <div className="space-y-2">
                {housemates.map(h => (
                  <Link
                    key={h.id}
                    to={`/tenants/${h.id}`}
                    className="flex items-center gap-2.5 p-2 -mx-2 rounded-lg hover:bg-black/[0.03] transition-colors"
                  >
                    <div className="w-8 h-8 rounded-full bg-primary-soft flex items-center justify-center flex-shrink-0">
                      <span className="text-xs font-semibold text-primary">{h.firstName[0]}{h.lastName[0]}</span>
                    </div>
                    <span className="text-sm text-ink">{h.firstName} {h.lastName}</span>
                  </Link>
                ))}
              </div>
            ) : (
              <p className="text-sm text-faint">Lives alone on this lease.</p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Household */}
      <Card>
        <CardContent className="p-5 space-y-4">
          <h3 className="font-semibold text-ink flex items-center gap-2">
            <Users className="h-4 w-4 text-faint" /> Household
          </h3>
          {!lease ? (
            <p className="text-sm text-faint">This tenant has no active lease, so there is no household to manage.</p>
          ) : (
            <>
              <ul className="space-y-2">
                {householdMembers.map(m => (
                  <li
                    key={m.id}
                    className="flex items-center justify-between gap-3 border-b border-line pb-2 last:border-0 last:pb-0"
                  >
                    <div>
                      <p className="text-ink font-medium text-sm">{m.name}</p>
                      <p className="text-muted text-xs">
                        {[m.relationship, m.phone ? formatPhone(m.phone) : null].filter(Boolean).join(' · ') || 'No details on file'}
                      </p>
                    </div>
                    {canManagePortal && (
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setEditingHouseholdId(m.id);
                            setHouseholdForm({ name: m.name, phone: m.phone ?? '', relationship: m.relationship ?? '' });
                          }}
                        >
                          Edit
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setHouseholdToRemove(m)}>Remove</Button>
                      </div>
                    )}
                  </li>
                ))}
                {householdMembers.length === 0 && <li className="text-sm text-faint">No one added yet.</li>}
              </ul>
              {canManagePortal && (
                <>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <input
                      className="rounded-lg border border-line px-3 py-2 text-sm"
                      placeholder="Name"
                      value={householdForm.name}
                      onChange={(e) => setHouseholdForm({ ...householdForm, name: e.target.value })}
                    />
                    <input
                      className="rounded-lg border border-line px-3 py-2 text-sm"
                      placeholder="Relationship"
                      value={householdForm.relationship}
                      onChange={(e) => setHouseholdForm({ ...householdForm, relationship: e.target.value })}
                    />
                    <input
                      className="rounded-lg border border-line px-3 py-2 text-sm"
                      placeholder="Phone"
                      value={formatPhone(householdForm.phone)}
                      onChange={(e) => setHouseholdForm({ ...householdForm, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                    />
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      disabled={!householdForm.name.trim() || householdBusy}
                      onClick={submitHousehold}
                    >
                      {editingHouseholdId ? 'Save changes' : 'Add person'}
                    </Button>
                    {editingHouseholdId && (
                      <Button variant="outline" size="sm" onClick={resetHouseholdForm}>Cancel</Button>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </CardContent>
        <ConfirmDialog
          isOpen={!!householdToRemove}
          onClose={() => setHouseholdToRemove(null)}
          onConfirm={confirmRemoveHousehold}
          title="Remove household member"
          message={`Remove ${householdToRemove?.name} from this household?`}
          confirmText="Remove"
        />
      </Card>

      </>)}

      {profileTab === 'rent' && (<>
      {/* Credits */}
      <Card>
        <CardContent className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-ink flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-faint" /> Credit Balance
              {creditBalance > 0 && (
                <Badge variant="warning" className="ml-1">{formatCurrency(creditBalance)}</Badge>
              )}
            </h3>
            {hasPermission('rents_record') && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setShowAddCredit(true);
                  setCreditForm({ amount: '', reason: 'maintenance', notes: '' });
                }}
              >
                <Plus className="h-4 w-4 mr-1" /> Add Credit
              </Button>
            )}
          </div>

          {creditBalance <= 0 && creditEntries.length === 0 && (
            <p className="text-sm text-muted">No credits on file. Add one above when a tenant is owed a balance reduction (e.g. a repair reimbursement or move-in proration).</p>
          )}

          {creditEntries.length > 0 && (
            <div className="space-y-1.5">
              {creditEntries.slice(0, 10).map(entry => {
                const isAdd = entry.amount > 0;
                const reasonLabels: Record<string, string> = {
                  maintenance: 'Repair/Maintenance',
                  proration: 'Proration',
                  overpayment: 'Overpayment',
                  balance: 'Applied to rent',
                  other: 'Other',
                };
                const isSA = hasPermission('rents_credits_manage');
                return (
                  <div key={entry.id} className={`flex items-center justify-between px-3 py-2 rounded-lg border ${isAdd ? 'border-positive/30 bg-positive-soft/20' : 'border-amber-200 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20'}`}>
                    <div className="min-w-0">
                      <p className="text-sm text-ink">
                        {isAdd ? 'Credit added' : 'Credit applied'}
                        {entry.reason && ` · ${reasonLabels[entry.reason] || entry.reason}`}
                      </p>
                      {entry.notes && <p className="text-xs text-muted truncate">{entry.notes}</p>}
                      <p className="text-xs text-faint">{formatDate(new Date(entry.createdAt * 1000).toISOString().slice(0, 10))}</p>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0 ml-3">
                      <span className={`text-sm font-semibold tnum ${isAdd ? 'text-positive' : 'text-amber-600 dark:text-amber-400'}`}>
                        {isAdd ? '+' : ''}{formatCurrency(Math.abs(entry.amount))}
                      </span>
                      {isSA && (
                        <div className="flex items-center gap-0.5">
                          <button type="button" title="Edit" onClick={() => openEditCredit(entry)} className="p-1 rounded hover:bg-surface-raised text-faint hover:text-primary transition-colors">
                            <Edit2 className="h-3.5 w-3.5" />
                          </button>
                          <button type="button" title="Delete" onClick={() => setDeletingCredit(entry)} className="p-1 rounded hover:bg-surface-raised text-faint hover:text-destructive transition-colors">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              {creditEntries.length > 10 && (
                <p className="text-xs text-muted text-center pt-1">Showing the 10 most recent entries.</p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      </>)}

      {/* Add Credit Modal */}
      <Modal isOpen={showAddCredit} onClose={creditBusy ? () => {} : () => setShowAddCredit(false)} title="Add Credit" size="md">
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="text-sm font-medium text-ink">Reason</label>
            <div className="grid grid-cols-3 gap-2">
              {([
                { key: 'maintenance', label: 'Repair/Maintenance' },
                { key: 'proration', label: 'Move-in Proration' },
                { key: 'other', label: 'Other' },
              ] as const).map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setCreditForm(f => ({ ...f, reason: key }))}
                  className={`px-3 py-2 rounded-lg border text-sm transition-colors ${
                    creditForm.reason === key
                      ? 'border-primary bg-primary/5 text-primary'
                      : 'border-line hover:border-primary/50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium text-ink">Amount *</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                value={creditForm.amount}
                onChange={(e) => setCreditForm(f => ({ ...f, amount: e.target.value }))}
                className="w-full pl-8 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                placeholder="0.00"
              />
            </div>
            <p className="text-xs text-muted">This adds to the tenant's credit balance. It can be applied when recording rent.</p>
          </div>

          <TextareaInput label="Notes" name="addCreditNotes" rows={2}
            value={creditForm.notes} onChange={(e) => setCreditForm(f => ({ ...f, notes: e.target.value }))}
            placeholder="What is this credit for? (e.g. tenant paid $150 for plumbing repair)" className="resize-none" />

          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setShowAddCredit(false)} disabled={creditBusy}>
              Cancel
            </Button>
            <Button className="flex-1" onClick={handleAddCredit} disabled={creditBusy}>
              {creditBusy ? 'Adding...' : 'Add Credit'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Edit Credit Modal (super admin) */}
      <Modal isOpen={!!editingCredit} onClose={editCreditBusy ? () => {} : () => setEditingCredit(null)} title="Edit Credit Entry" size="md">
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="text-sm font-medium text-ink">Reason</label>
            <div className="grid grid-cols-3 gap-2">
              {([
                { key: 'maintenance', label: 'Repair/Maintenance' },
                { key: 'proration', label: 'Move-in Proration' },
                { key: 'other', label: 'Other' },
              ] as const).map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setEditCreditForm(f => ({ ...f, reason: key }))}
                  className={`px-3 py-2 rounded-lg border text-sm transition-colors ${
                    editCreditForm.reason === key
                      ? 'border-primary bg-primary/5 text-primary'
                      : 'border-line hover:border-primary/50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-medium text-ink">Amount *</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                value={editCreditForm.amount}
                onChange={(e) => setEditCreditForm(f => ({ ...f, amount: e.target.value }))}
                className="w-full pl-8 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                placeholder="0.00"
              />
            </div>
          </div>

          <TextareaInput label="Notes" name="editCreditNotes" rows={2}
            value={editCreditForm.notes} onChange={(e) => setEditCreditForm(f => ({ ...f, notes: e.target.value }))}
            placeholder="Optional notes" className="resize-none" />

          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setEditingCredit(null)} disabled={editCreditBusy}>
              Cancel
            </Button>
            <Button className="flex-1" onClick={handleEditCredit} disabled={editCreditBusy}>
              {editCreditBusy ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Credit Confirmation (super admin) */}
      <ConfirmDialog
        isOpen={!!deletingCredit}
        onClose={() => setDeletingCredit(null)}
        onConfirm={handleDeleteCredit}
        title="Delete Credit Entry"
        message={`Remove this ${formatCurrency(Math.abs(deletingCredit?.amount ?? 0))} credit entry? This cannot be undone.`}
        confirmText={deleteCreditBusy ? 'Deleting...' : 'Delete'}
        variant="danger"
      />

      <ConfirmDialog
        isOpen={pauseResumeOpen}
        onClose={() => setPauseResumeOpen(false)}
        onConfirm={() => { handlePauseResume(); setPauseResumeOpen(false); }}
        title={lease?.status === 'paused' ? 'Resume Rent' : 'Pause Rent'}
        message={lease?.status === 'paused' ? 'Resume rent collection for this tenancy?' : 'Pause rent for this tenancy? You can resume it later.'}
        confirmText={lease?.status === 'paused' ? 'Resume' : 'Pause'}
        variant="warning"
      />

      {profileTab === 'legal' && (<>
      {/* Documents */}
      <Card id="docs-section">
        <CardContent className="p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-ink flex items-center gap-2">
              <FileText className="h-4 w-4 text-faint" /> Documents
              {hasLeaseDoc && <Badge variant="success" className="text-[10px] px-1.5 py-0">Lease</Badge>}
            </h3>
            <input ref={fileInputRef} type="file" className="hidden" onChange={handleUploadDoc} />
            <button
              type="button"
              disabled={uploadingDoc}
              onClick={() => fileInputRef.current?.click()}
              className="text-sm font-medium text-primary hover:text-primary-hover flex items-center gap-1.5 disabled:opacity-50"
            >
              <Upload className="h-4 w-4" />
              {uploadingDoc ? 'Uploading...' : 'Upload'}
            </button>
          </div>
          {docs.length === 0 ? (
            <p className="text-sm text-muted">No documents yet. Upload a lease, ID, or receipt.</p>
          ) : (
            <div className="space-y-1.5">
              {docs.map(doc => (
                <div key={doc.id} className="flex items-center justify-between px-3 py-2 border border-line rounded-lg">
                  <a
                    href={documentsApi.downloadUrl(doc.id)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-2 min-w-0 flex-1 text-sm text-ink hover:text-primary transition-colors"
                  >
                    <FileText className="h-4 w-4 text-faint flex-shrink-0" />
                    <span className="truncate">{doc.name}</span>
                  </a>
                  {hasPermission('documents_delete') && (
                    <button
                      onClick={() => handleDeleteDoc(doc.id)}
                      className="p-1.5 text-faint hover:text-danger hover:bg-danger-soft rounded-md transition-colors flex-shrink-0 ml-1"
                      title="Delete"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      </>)}

      {profileTab === 'overview' && (<>
      {/* Portal access */}
      {canManagePortal && (
        <Card>
          <CardContent className="p-5 space-y-5">
            <h3 className="font-semibold text-ink flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-faint" /> Portal Access
            </h3>

            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <p className="text-sm text-ink font-medium">Tenant login</p>
                <p className="text-xs text-muted mt-0.5">
                  Give this person their own sign in to the tenant portal, or reset it for them.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {/* A tenant who already has a login (or was just invited) can be
                    RE-sent a fresh set-password link — vital when the first one
                    expired. Otherwise it's a first invite. */}
                <Button variant="outline" size="sm" disabled={inviting} onClick={handleInvite}>
                  {inviting
                    ? 'Sending...'
                    : (tenant?.hasLogin || invited) ? 'Resend invite' : 'Invite to Portal'}
                </Button>
                <Button variant="outline" size="sm" disabled={resettingPw} onClick={handleResetPassword}>
                  {resettingPw ? 'Resetting...' : 'Reset Password'}
                </Button>
              </div>
            </div>

            {tempPassword && (
              <div className="px-3 py-2.5 bg-canvas border border-line rounded-lg space-y-1.5">
                <p className="text-xs text-muted">
                  Temporary password. Share it securely; the tenant must change it at next sign in.
                </p>
                <div className="flex items-center gap-2">
                  <code className="text-sm text-ink break-all flex-1">{tempPassword}</code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      navigator.clipboard?.writeText(tempPassword);
                      showToast('Password copied', 'success');
                    }}
                  >
                    Copy
                  </Button>
                </div>
              </div>
            )}

            {inviteUrl && (
              <div className="px-3 py-2.5 bg-canvas border border-line rounded-lg space-y-1.5">
                <p className="text-xs text-muted">
                  Email is not set up, so send this link to the tenant yourself.
                </p>
                <div className="flex items-center gap-2">
                  <code className="text-xs text-ink break-all flex-1">{inviteUrl}</code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      navigator.clipboard?.writeText(inviteUrl);
                      showToast('Link copied', 'success');
                    }}
                  >
                    Copy
                  </Button>
                </div>
              </div>
            )}

            <div className="pt-3 border-t border-line space-y-3">
              <p className="text-sm text-ink font-medium flex items-center gap-2">
                <Briefcase className="h-3.5 w-3.5 text-faint" /> Realtors
              </p>

              {realtorsLoading ? (
                <p className="text-sm text-muted">Loading.</p>
              ) : realtors.length === 0 ? (
                <p className="text-sm text-faint">No realtor linked to this person.</p>
              ) : (
                <div className="space-y-1.5">
                  {realtors.map(r => (
                    <div key={r.id} className="flex items-center justify-between px-3 py-2 border border-line rounded-lg">
                      <div>
                        <p className="text-sm text-ink">{r.name}</p>
                        <p className="text-xs text-muted">Access ends {formatDate(r.accessEndsOn)}</p>
                      </div>
                      {hasPermission('tenants_edit') && (
                        <button
                          onClick={() => handleRemoveRealtor(r.realtorUserId)}
                          disabled={removingRealtorId === r.realtorUserId}
                          className="p-1.5 text-faint hover:text-danger hover:bg-danger-soft rounded-md transition-colors disabled:opacity-50"
                          title="Remove"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {availableRealtors.length > 0 && (
                <div className="flex items-center gap-2">
                  <select
                    className="flex-1 px-3 py-2 border border-line rounded-lg bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/10"
                    value={selectedRealtorId}
                    onChange={(e) => setSelectedRealtorId(e.target.value)}
                  >
                    <option value="">Choose a realtor...</option>
                    {availableRealtors.map(u => (
                      <option key={u.id} value={u.id}>{u.name || u.email}</option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!selectedRealtorId || linking}
                    onClick={handleLinkRealtor}
                  >
                    {linking ? 'Linking...' : 'Link'}
                  </Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Agent notes: timestamped staff notes with audit trail */}
      {id && <AgentNotesCard tenantId={id} tenantName={tenant.preferredName?.trim() || `${tenant.firstName} ${tenant.lastName}`} />}

      </>)}

      {profileTab === 'history' && (<>
      {/* Conversation history with this tenant, from the portal messaging. */}
      {id && <MessagesCard tenantId={id} />}

      {/* Email correspondence (outbound, logged here, backend only). */}
      {id && <EmailCard tenantId={id} tenantEmail={tenant.email} tenantName={`${tenant.firstName} ${tenant.lastName}`.trim()} canSend={canManagePortal} />}

      </>)}

      {profileTab === 'rent' && (<>
      {/* Security deposit return (shown for ended leases or existing returns) */}
      {id && (lease || endedLease) && (
        <DepositReturnSection
          tenantId={id}
          leaseId={(lease || endedLease)!.id}
          propertyId={(lease || endedLease)!.propertyId}
          unitId={(lease || endedLease)!.unitId}
          depositAmount={(lease || endedLease)!.depositAmount || 0}
          leaseStatus={(lease || endedLease)!.status || 'active'}
        />
      )}

      </>)}

      {profileTab === 'legal' && (<>
      {/* Inspection reports (move-in / move-out checklists) */}
      {id && (lease || endedLease) && (
        <InspectionSection
          tenantId={id}
          leaseId={(lease || endedLease)!.id}
          propertyId={(lease || endedLease)!.propertyId}
          unitId={(lease || endedLease)!.unitId}
        />
      )}

      {/* Notices & Letters */}
      {id && (lease || endedLease) && (
        <NoticeSection
          tenantId={id}
          tenantName={`${tenant.firstName} ${tenant.lastName}`.trim()}
          leaseId={(lease || endedLease)!.id}
          propertyId={(lease || endedLease)!.propertyId}
          unitId={(lease || endedLease)!.unitId}
          propertyAddress={(property || endedProp)?.address}
          unitNumber={(unit || endedUnitRow)?.unitNumber}
          monthlyRent={(lease || endedLease)!.monthlyRent}
          leaseEndDate={(lease || endedLease)!.endDate}
        />
      )}

      {/* Eviction Cases */}
      {id && (
        <EvictionSection
          tenantId={id}
          leaseId={(lease || endedLease)?.id}
          propertyId={(lease || endedLease)?.propertyId}
          unitId={(lease || endedLease)?.unitId}
          onCompleted={(suggestedDate) => {
            if (lease && lease.status !== 'ended') {
              openTerminate({ date: suggestedDate, reason: 'Eviction completed' });
            } else {
              showToast('Eviction marked completed. This tenancy is already ended.', 'info');
            }
          }}
        />
      )}

      </>)}

      {profileTab === 'work' && (<>
      {/* Maintenance requests for this tenant. The office can file a new request
          here (prefilled to this tenant/unit); the full workflow (assign,
          schedule, approve, pay) continues on the Maintenance page. */}
      {id && (
        <Card>
          <CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-ink flex items-center gap-2">
                <Wrench className="h-4 w-4 text-faint" /> Maintenance
              </h3>
              <div className="flex items-center gap-3">
                {canCreateMaintenance && (
                  <button
                    type="button"
                    onClick={() => setShowNewMaint(true)}
                    className="text-xs font-medium text-primary hover:text-primary-hover"
                  >
                    New request
                  </button>
                )}
                <Link to="/maintenance" className="text-xs font-medium text-primary hover:text-primary-hover">
                  Open Maintenance
                </Link>
              </div>
            </div>
            {tenantMaintenance.length === 0 ? (
              <p className="text-sm text-muted">No maintenance requests for this tenant.</p>
            ) : (
              <div className="divide-y divide-line rounded-lg border border-line overflow-hidden">
                {tenantMaintenance.map(m => (
                  <div key={m.id} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink truncate">{m.title}</p>
                      <p className="text-xs text-muted truncate">
                        {tradeLabel(m.category)}
                        {m.reportedDate ? ` · ${formatDate(m.reportedDate)}` : ''}
                        {m.assignedHandymanName ? ` · ${m.assignedHandymanName}` : ''}
                        {m.cost > 0 ? ` · ${formatCurrency(m.cost)}` : ''}
                      </p>
                    </div>
                    <Badge variant={MAINT_STATUS_BADGE[m.status]} className="flex-shrink-0">
                      {summaryStatusLabel(m.status)}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Tasks linked to this tenant (read-only; manage on the Tasks page). */}
      {id && sortedTenantTasks.length > 0 && (
        <Card>
          <CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-ink flex items-center gap-2">
                <ClipboardList className="h-4 w-4 text-faint" /> Tasks
              </h3>
              <Link to="/tasks" className="text-xs font-medium text-primary hover:text-primary-hover">
                Open Tasks
              </Link>
            </div>
            <div className="divide-y divide-line rounded-lg border border-line overflow-hidden">
              {sortedTenantTasks.map(t => {
                const meta = taskStatusMeta[t.status];
                return (
                  <div key={t.id} className="flex items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink truncate">{t.title}</p>
                      <p className="text-xs text-muted truncate">
                        {t.dueDate ? `Due ${formatDate(t.dueDate)}` : 'No due date'}
                        {t.assignedToName ? ` · ${t.assignedToName}` : ''}
                      </p>
                    </div>
                    <Badge variant={meta.variant} className="flex-shrink-0">{meta.label}</Badge>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {id && (
        <CreateMaintenanceModal
          open={showNewMaint}
          onClose={() => setShowNewMaint(false)}
          tenantId={id}
          propertyId={lease?.propertyId ?? endedLease?.propertyId}
          unitId={lease?.unitId ?? endedLease?.unitId}
          tenantName={tenant ? (tenant.preferredName || tenant.firstName) : undefined}
        />
      )}

      </>)}

      {profileTab === 'rent' && (<>
      {/* Payment Plans */}
      {id && <PaymentPlansSection tenantId={id} />}

      {/* Rent management: record (or catch up) rent and manage late fees here,
          the same flow as the Rent Management page, without leaving the profile. */}
      {lease && lease.status !== 'ended' && (
        <Card>
          <CardContent className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-ink flex items-center gap-2">
                <DollarSign className="h-4 w-4 text-faint" /> Rent
              </h3>
              {hasPermission('rents_record') && (
                <button
                  type="button"
                  onClick={openRecordRent}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary-hover"
                >
                  <Plus className="h-3.5 w-3.5" /> Record Payment
                </button>
              )}
            </div>

            {owed.total > 0 ? (
              <div className="flex items-start gap-2 p-3 rounded-lg bg-danger-soft border border-danger/20">
                <AlertCircle className="h-4 w-4 text-danger flex-shrink-0 mt-0.5" />
                <p className="text-sm text-danger">
                  <span className="font-semibold tnum">{formatCurrency(owed.total)}</span> owed across {owed.months.length} {owed.months.length === 1 ? 'month' : 'months'}.
                </p>
              </div>
            ) : (
              <p className="text-sm text-muted">
                All caught up.{nextDue ? ` Next rent of ${formatCurrency(nextDue.amount)} is due ${nextDue.dueDateLabel}.` : ''}
              </p>
            )}

            {owedRentRows.length > 0 && (
              <div className="divide-y divide-line rounded-lg border border-line overflow-hidden">
                {owedRentRows.map(row => {
                  const partial = row.settlement.paid > 0;
                  return (
                    <div key={`${row.year}-${row.month}`} className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-ink">{formatMonthYear(row.month, row.year)}</p>
                        <p className="text-xs text-muted tnum">
                          {formatCurrency(row.settlement.balance)} owed{partial ? ` · ${formatCurrency(row.settlement.paid)} paid` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <Badge variant={partial ? 'warning' : 'destructive'}>{partial ? 'Partial' : 'Unpaid'}</Badge>
                        {hasPermission('rents_record') && (
                          <button
                            type="button"
                            onClick={() => setRecordRow(row)}
                            className="text-xs font-medium text-primary hover:text-primary-hover"
                          >
                            Record
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {leaseLateFees.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-muted uppercase tracking-wider">Late Fees</h4>
                <div className="divide-y divide-line rounded-lg border border-line overflow-hidden">
                  {leaseLateFees.map(fee => (
                    <div key={fee.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                      <div className="min-w-0">
                        <p className="text-sm text-ink tnum">{formatCurrency(fee.amount)} · {formatMonthYear(fee.month, fee.year)}</p>
                        <p className="text-xs text-muted">
                          Assessed {formatDate(fee.assessedDate)}{fee.waiveReason ? ` · ${fee.waiveReason}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <Badge variant={fee.status === 'paid' ? 'success' : fee.status === 'waived' ? 'secondary' : fee.status === 'partial' ? 'warning' : 'destructive'}>
                          {fee.status === 'paid' ? 'Paid' : fee.status === 'waived' ? 'Waived' : fee.status === 'partial' ? 'Partial' : 'Outstanding'}
                        </Badge>
                        {(fee.status === 'outstanding' || fee.status === 'partial') && hasPermission('rents_record') && (
                          <button
                            type="button"
                            onClick={() => setLfPayFee(fee)}
                            className="text-xs font-medium text-primary hover:text-primary-hover"
                          >
                            Mark paid
                          </button>
                        )}
                        {(fee.status === 'outstanding' || fee.status === 'partial') && hasPermission('rents_edit') && (
                          <button
                            type="button"
                            onClick={() => { setLfWaiveId(fee.id); setLfWaiveReason(''); }}
                            className="text-xs font-medium text-muted hover:text-ink"
                          >
                            Waive
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <RecordPaymentModal row={recordRow} onClose={() => setRecordRow(null)} />

      <MarkLateFeePaidModal fee={lfPayFee} onClose={() => setLfPayFee(null)} />

      {/* Waive Late Fee: capture a reason for the audit trail. */}
      <Modal isOpen={!!lfWaiveId} onClose={() => !lfWaiveBusy && setLfWaiveId(null)} title="Waive Late Fee">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            This waives the late fee, the tenant will no longer owe it. A record of the waiver, with your reason, is kept for your audit trail.
          </p>
          <div>
            <label className="text-sm font-medium text-ink">Reason (optional)</label>
            <textarea
              className="w-full mt-1 px-3 py-2 border border-line rounded-lg text-sm bg-surface"
              rows={2}
              value={lfWaiveReason}
              onChange={e => setLfWaiveReason(e.target.value)}
              placeholder="e.g. First-time courtesy, payment was only 1 day late"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setLfWaiveId(null)} disabled={lfWaiveBusy}>Cancel</Button>
            <Button variant="destructive" onClick={handleWaiveLateFee} disabled={lfWaiveBusy}>{lfWaiveBusy ? 'Waiving...' : 'Waive Late Fee'}</Button>
          </div>
        </div>
      </Modal>

      {/* Payment history */}
      <Card>
        <CardContent className="p-0">
          <div className="p-5 pb-0 flex items-center justify-between">
            <h3 className="font-semibold text-ink flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-faint" /> Payment History
            </h3>
            <div className="flex items-center gap-3">
              {hasPermission('rents_manage') && lease && tenant?.email && (
                <button
                  type="button"
                  onClick={() => setPaymentLinkOpen(true)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary-hover"
                >
                  <Send className="h-3.5 w-3.5" /> Send Payment Link
                </button>
              )}
              {(payments.length > 0 || moveInFeeRows.length > 0) && (
                <button
                  type="button"
                  onClick={downloadLedger}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary-hover"
                >
                  <Download className="h-3.5 w-3.5" /> Download CSV
                </button>
              )}
              {hasPermission('rents_view') && activeTaxYear !== null && (
                <div className="flex items-center gap-1.5">
                  {taxYears.length > 1 && (
                    <select
                      value={activeTaxYear}
                      onChange={(e) => setTaxYear(Number(e.target.value))}
                      className="text-xs border border-line rounded-lg px-2 py-1 bg-surface text-ink focus:outline-none focus:ring-2 focus:ring-primary/10"
                      aria-label="Tax statement year"
                    >
                      {taxYears.map((y) => <option key={y} value={y}>{y}</option>)}
                    </select>
                  )}
                  <a
                    href={tenantsApi.taxStatementUrl(id!, activeTaxYear)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary-hover"
                  >
                    <FileText className="h-3.5 w-3.5" /> Tax statement
                  </a>
                </div>
              )}
            </div>
          </div>
          <div className="overflow-x-auto mt-3">
            <table className="w-full min-w-[700px]">
              <thead>
                <tr className="border-b border-line bg-canvas/60">
                  <th className="text-left py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Month</th>
                  <th className="text-right py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Amount</th>
                  <th className="text-left py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Method</th>
                  <th className="text-left py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Status</th>
                  <th className="text-left py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Date</th>
                  <th className="text-left py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Receipt</th>
                </tr>
              </thead>
              <tbody>
                {moveInFeeRows.map(l => (
                  <tr key={`mif-${l.id}`} className="border-b border-line last:border-0 bg-primary-soft/20">
                    <td className="py-3 px-5 text-sm text-ink font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        Move-in fee
                        {canEditMoveIn && (
                          <button
                            onClick={() => openEditMoveInFee(l)}
                            className="text-faint hover:text-primary"
                            title="Edit move-in fee details"
                          >
                            <Edit2 className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    </td>
                    <td className="py-3 px-5 text-sm text-ink text-right tnum">{formatCurrency(l.securityDeposit || 0)}</td>
                    <td className="py-3 px-5 text-sm text-muted">{formatMethod(l.moveInFeeMethod as PaymentMethod | undefined)}</td>
                    <td className="py-3 px-5 text-sm"><Badge variant="success">Succeeded</Badge></td>
                    <td className="py-3 px-5 text-sm text-muted">{l.moveInFeePaidDate ? formatDate(l.moveInFeePaidDate) : '—'}</td>
                    <td className="py-3 px-5 text-sm">
                      {l.moveInFeeReceiptDocumentId ? (
                        <a href={`/api/documents/${l.moveInFeeReceiptDocumentId}`} target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:text-primary-hover">Download</a>
                      ) : <span className="text-faint">—</span>}
                    </td>
                  </tr>
                ))}
                {payments.map(p => {
                  const receiptId = p.receiptDocumentId ?? receiptIds[p.id];
                  const isCredit = p.type === 'credit';
                  return (
                  <tr key={p.id} className={`border-b border-line last:border-0${isCredit ? ' bg-amber-50/50 dark:bg-amber-950/20' : ''}`}>
                    <td className="py-3 px-5 text-sm text-ink">
                      <span className="inline-flex items-center gap-1.5">
                        {formatMonthYear(p.month, p.year)}
                        {isCredit && <span className="text-xs font-medium text-amber-600 dark:text-amber-400">Credit</span>}
                        {!isCredit && hasPermission('rents_record') && (
                          <button
                            type="button"
                            onClick={() => setProofModalPayment({ id: p.id, month: p.month, year: p.year, amount: p.amount })}
                            className="text-faint hover:text-primary"
                            title="Add proof of payment"
                          >
                            <Edit2 className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    </td>
                    <td className={`py-3 px-5 text-sm text-right tnum ${isCredit ? 'text-amber-600 dark:text-amber-400' : 'text-ink'}`}>{formatCurrency(p.amount)}</td>
                    <td className="py-3 px-5 text-sm text-muted">{isCredit ? (p.creditReason === 'maintenance' ? 'Repair/Maintenance' : p.creditReason === 'proration' ? 'Proration' : 'Credit') : formatMethod(p.paymentMethod)}</td>
                    <td className="py-3 px-5 text-sm">
                      {isCredit ? (
                        <span className="text-faint">—</span>
                      ) : isManuallySettled(p.paymentMethod) && hasPermission('rents_edit') && !manualStatusLocked(p.status, p.paidDate ?? p.dueDate) ? (
                        <select
                          value={p.status === 'paid' ? 'paid' : p.status === 'failed' ? 'failed' : 'pending'}
                          onChange={(e) => handleSettlementChange(p.id, e.target.value as 'pending' | 'paid' | 'failed')}
                          disabled={statusUpdating === p.id}
                          className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs font-medium text-ink focus:border-primary focus:outline-none disabled:opacity-50"
                          title="Set the status according to the bank"
                        >
                          {MANUAL_STATUS_OPTIONS.map(o => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      ) : isManuallySettled(p.paymentMethod) && hasPermission('rents_reverse_locked') && p.status === 'paid' && manualStatusLocked(p.status, p.paidDate ?? p.dueDate) ? (
                        <span className="inline-flex items-center gap-2">
                          <Badge variant={settlementDisplay(p.status).variant}>{settlementDisplay(p.status).label}</Badge>
                          <button
                            type="button"
                            onClick={() => setDeclineLockedPayment({ id: p.id, month: p.month, year: p.year, amount: p.amount })}
                            disabled={statusUpdating === p.id}
                            className="text-xs font-medium text-danger hover:underline disabled:opacity-50"
                            title="Owner override: mark this bounced check as Declined and re-flag the month as owed"
                          >
                            Mark declined
                          </button>
                        </span>
                      ) : (
                        <Badge variant={settlementDisplay(p.status).variant}>{settlementDisplay(p.status).label}</Badge>
                      )}
                    </td>
                    <td className="py-3 px-5 text-sm text-muted">
                      {p.paidDate ? formatDate(p.paidDate) : p.dueDate ? formatDate(p.dueDate) : '—'}
                    </td>
                    <td className="py-3 px-5 text-sm">
                      {receiptId ? (
                        <a
                          href={`/api/documents/${receiptId}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-primary hover:text-primary-hover"
                        >
                          Download
                        </a>
                      ) : p.status === 'paid' && hasPermission('rents_record') ? (
                        <button
                          type="button"
                          onClick={() => handleGenerateReceipt(p.id)}
                          disabled={generatingReceipt === p.id}
                          className="font-medium text-muted hover:text-ink disabled:opacity-50"
                        >
                          {generatingReceipt === p.id ? 'Generating...' : 'Generate'}
                        </button>
                      ) : (
                        <span className="text-faint">—</span>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {payments.length === 0 && moveInFeeRows.length === 0 && (
            <div className="text-center py-12">
              <DollarSign className="h-8 w-8 mx-auto text-faint mb-2" />
              <p className="text-sm text-muted">No payments recorded for this person yet.</p>
            </div>
          )}
        </CardContent>
      </Card>

      </>)}

      {profileTab === 'history' && (<>
      {/* Renewal History */}
      {(() => {
        if (!id) return null;
        const allLeases = getTenantLeases(id).sort((a, b) =>
          (a.startDate || '').localeCompare(b.startDate || '')
        );
        const renewals = allLeases.filter(l => l.renewedFromLeaseId || l.previousRent != null);
        if (renewals.length === 0) return null;
        return (
          <Card className="shadow-lg">
            <CardContent className="p-5">
              <h3 className="font-semibold text-ink flex items-center gap-2 mb-4">
                <FileText className="h-4 w-4 text-faint" /> Renewal History
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[500px]">
                  <thead>
                    <tr className="border-b border-line bg-canvas/60">
                      <th className="text-left py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Renewal Period</th>
                      <th className="text-right py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Previous Rent</th>
                      <th className="text-right py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">New Rent</th>
                      <th className="text-right py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Change</th>
                      <th className="text-left py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Generated</th>
                      <th className="text-left py-2 px-3 text-xs font-semibold text-muted uppercase tracking-wider">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {renewals.map(l => {
                      const prev = l.previousRent ?? 0;
                      const curr = l.monthlyRent;
                      const diff = curr - prev;
                      const pct = prev > 0 ? ((diff / prev) * 100).toFixed(1) : '—';
                      return (
                        <tr key={l.id} className="border-b border-line last:border-0">
                          <td className="py-3 px-4 text-sm text-ink">
                            {l.leaseType === 'month_to_month'
                              ? `${l.startDate ? formatDate(l.startDate) : '—'} · Month to Month`
                              : `${l.startDate ? formatDate(l.startDate) : '—'} to ${l.endDate ? formatDate(l.endDate) : '—'}`
                            }
                          </td>
                          <td className="py-3 px-4 text-sm text-muted text-right tnum">{prev > 0 ? formatCurrency(prev) : '—'}</td>
                          <td className="py-3 px-4 text-sm text-ink text-right tnum font-medium">{formatCurrency(curr)}</td>
                          <td className="py-3 px-4 text-sm text-right tnum">
                            {prev > 0 ? (
                              <span className={diff > 0 ? 'text-destructive' : diff < 0 ? 'text-positive' : 'text-muted'}>
                                {diff > 0 ? '+' : ''}{formatCurrency(diff)} ({pct}%)
                              </span>
                            ) : '—'}
                          </td>
                          <td className="py-3 px-4 text-sm text-muted">
                            {l.renewalGeneratedAt ? formatDate(new Date(l.renewalGeneratedAt * 1000).toISOString().slice(0, 10)) : '—'}
                          </td>
                          <td className="py-3 px-4">
                            {l.renewalStatus === 'pending' ? (
                              <div className="flex items-center gap-2 flex-wrap">
                                <Badge variant="warning">Pending Approval</Badge>
                                <Button
                                  size="sm"
                                  variant="default"
                                  onClick={() => setConfirmState({
                                    open: true,
                                    title: 'Approve Lease Renewal',
                                    message: `Approve this renewal? The current lease will be ended and the new lease (${formatCurrency(l.monthlyRent)}/month, ${l.startDate ? formatDate(l.startDate) : '—'} to ${l.endDate ? formatDate(l.endDate) : '—'}) will become active.`,
                                    onConfirm: () => handleRenewalApproval(l.id, 'approve'),
                                  })}
                                  disabled={renewalApproving}
                                >
                                  <Check className="h-3.5 w-3.5 mr-1" /> Approve
                                </Button>
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => setConfirmState({
                                    open: true,
                                    title: 'Reject Lease Renewal',
                                    message: 'Reject this renewal? The current lease will remain active and the renewal will be cancelled.',
                                    onConfirm: () => handleRenewalApproval(l.id, 'reject'),
                                  })}
                                  disabled={renewalApproving}
                                >
                                  Reject
                                </Button>
                              </div>
                            ) : l.renewalStatus === 'rejected' ? (
                              <Badge variant="destructive">Rejected</Badge>
                            ) : (
                              <Badge variant={l.status === 'active' ? 'success' : l.status === 'ended' ? 'secondary' : 'warning'}>
                                {l.status === 'active' ? 'Active' : l.status === 'ended' ? 'Superseded' : 'Paused'}
                              </Badge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        );
      })()}

      {/* Lease Audit History */}
      {lease && (
        <Card className="shadow-lg">
          <CardContent className="p-5">
            <button
              type="button"
              className="w-full flex items-center justify-between"
              onClick={() => { setShowAudit(!showAudit); if (!showAudit && auditHistory.length === 0 && lease) loadAuditHistory(lease.id); }}
            >
              <h3 className="font-semibold text-ink flex items-center gap-2">
                <FileText className="h-4 w-4 text-faint" /> Lease Change History
              </h3>
              <span className="text-xs text-muted">{showAudit ? 'Hide' : 'Show'}</span>
            </button>
            {showAudit && (
              <div className="mt-4">
                {auditHistory.length === 0 ? (
                  <p className="text-sm text-muted text-center py-6">No changes recorded yet.</p>
                ) : (
                  <div className="space-y-3">
                    {auditHistory.map(entry => (
                      <div key={entry.id} className="border border-line rounded-lg p-3">
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-sm font-medium text-ink">{entry.action}</span>
                          <span className="text-xs text-muted">
                            {new Date(entry.createdAt * 1000).toLocaleString()}
                          </span>
                        </div>
                        {entry.changedByName && (
                          <p className="text-xs text-muted mb-1">by {entry.changedByName}</p>
                        )}
                        {entry.notes && (
                          <p className="text-xs text-muted italic">{entry.notes}</p>
                        )}
                        {entry.previousData && entry.newData && (
                          <div className="mt-2 text-xs grid grid-cols-2 gap-2">
                            <div>
                              <span className="font-medium text-muted">Before:</span>
                              {Object.entries(entry.previousData).map(([k, v]) => (
                                <div key={k} className="text-muted">{k}: {String(v)}</div>
                              ))}
                            </div>
                            <div>
                              <span className="font-medium text-muted">After:</span>
                              {Object.entries(entry.newData).map(([k, v]) => (
                                <div key={k} className="text-ink">{k}: {String(v)}</div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Lease Notification History */}
      {lease && (
        <Card className="shadow-lg">
          <CardContent className="p-5">
            <button
              type="button"
              className="w-full flex items-center justify-between"
              onClick={() => { setShowNotifs(!showNotifs); if (!showNotifs && notifHistory.length === 0 && lease) loadNotifHistory(lease.id); }}
            >
              <h3 className="font-semibold text-ink flex items-center gap-2">
                <Mail className="h-4 w-4 text-faint" /> Notification History
              </h3>
              <span className="text-xs text-muted">{showNotifs ? 'Hide' : 'Show'}</span>
            </button>
            {showNotifs && (
              <div className="mt-4">
                {notifHistory.length === 0 ? (
                  <p className="text-sm text-muted text-center py-6">No notifications sent yet.</p>
                ) : (
                  <div className="space-y-2">
                    {notifHistory.map(n => (
                      <div key={n.id} className="flex items-center justify-between border border-line rounded-lg p-3">
                        <div>
                          <p className="text-sm text-ink">{n.subject || n.notificationType}</p>
                          <p className="text-xs text-muted">
                            To: {n.tenantName || n.tenantEmail || 'Unknown'}
                            {' · '}
                            {new Date(n.createdAt * 1000).toLocaleString()}
                          </p>
                        </div>
                        <Badge variant={n.status === 'sent' ? 'success' : 'destructive'}>
                          {n.status === 'sent' ? 'Sent' : 'Failed'}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
                {hasPermission('tenants_edit') && (
                  <button
                    type="button"
                    onClick={handleResendNotification}
                    className="mt-3 text-sm font-medium text-primary hover:text-primary-hover"
                  >
                    Resend current status notification
                  </button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Activity Timeline */}
      {id && (
        <Card>
          <CardContent className="p-5">
            <ActivityTimeline tenantId={id} title="Activity Timeline" />
          </CardContent>
        </Card>
      )}

      </>)}

      {/* Record move-in fee modal */}
      <Modal isOpen={moveInFeeModalOpen} onClose={() => (recordingMoveInFee ? undefined : setMoveInFeeModalOpen(false))} title="Record move-in fee payment" size="sm">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Recording {formatCurrency(lease?.securityDeposit || 0)} for this tenancy. This creates an income entry, generates a receipt, and logs the payment.
          </p>
          <TextInput label="Date Paid" name="moveInFeePaidDate" type="date" required
            value={moveInFeeForm.paidDate} onChange={(e) => setMoveInFeeForm({ ...moveInFeeForm, paidDate: e.target.value })} />
          <SelectInput label="Payment Method" name="moveInFeeMethod"
            value={moveInFeeForm.method} onChange={(e) => setMoveInFeeForm({ ...moveInFeeForm, method: e.target.value })}>
            <option value="">Select method</option>
            <option value="check">Check</option>
            <option value="money_order">Money Order</option>
            <option value="zelle">Zelle</option>
            <option value="venmo">Venmo</option>
            <option value="cash">Cash</option>
            <option value="other">Other</option>
          </SelectInput>
          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setMoveInFeeModalOpen(false)} disabled={recordingMoveInFee}>
              Cancel
            </Button>
            <Button type="button" className="flex-1" onClick={handleRecordMoveInFee} disabled={recordingMoveInFee || !moveInFeeForm.paidDate}>
              {recordingMoveInFee ? 'Recording...' : 'Record Payment'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Add proof of payment to a recorded payment after the fact */}
      <Modal
        isOpen={!!proofModalPayment}
        onClose={() => (proofUploadingId ? undefined : setProofModalPayment(null))}
        title="Add proof of payment"
        size="sm"
      >
        {proofModalPayment && (
          <div className="space-y-4">
            <p className="text-sm text-muted">
              Attach a screenshot or file as proof for the{' '}
              <span className="font-medium text-ink">{formatMonthYear(proofModalPayment.month, proofModalPayment.year)}</span>{' '}
              payment of <span className="font-medium text-ink">{formatCurrency(proofModalPayment.amount)}</span>. It is saved in the tenant's documents (office-only) and is not shown to the tenant.
            </p>
            <label
              className={`flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line px-4 py-8 text-sm font-medium cursor-pointer ${proofUploadingId ? 'text-faint' : 'text-muted hover:text-ink hover:border-primary'}`}
            >
              <Paperclip className="h-5 w-5" />
              {proofUploadingId ? 'Uploading…' : 'Choose a file to upload'}
              <span className="text-xs text-faint">Image or PDF</span>
              <input
                type="file"
                accept="image/*,.pdf"
                className="hidden"
                disabled={!!proofUploadingId}
                onChange={(e) => { const f = e.target.files?.[0]; if (f && proofModalPayment) handleAddProof(proofModalPayment, f); e.target.value = ''; }}
              />
            </label>
          </div>
        )}
      </Modal>

      {/* Owner override: decline a locked (bounced) check / money order */}
      <Modal
        isOpen={!!declineLockedPayment}
        onClose={() => (statusUpdating ? undefined : setDeclineLockedPayment(null))}
        title="Mark this check as Declined?"
        size="sm"
      >
        {declineLockedPayment && (
          <div className="space-y-4">
            <p className="text-sm text-muted">
              This marks the{' '}
              <span className="font-medium text-ink">{formatMonthYear(declineLockedPayment.month, declineLockedPayment.year)}</span>{' '}
              check of <span className="font-medium text-ink">{formatCurrency(declineLockedPayment.amount)}</span> as{' '}
              <span className="font-medium text-danger">Declined</span>. The month goes back to owed and the amount comes out of collected. Use this when a check bounced after it was marked Succeeded.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setDeclineLockedPayment(null)} disabled={!!statusUpdating}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={!!statusUpdating}
                onClick={async () => {
                  await handleSettlementChange(declineLockedPayment.id, 'failed');
                  setDeclineLockedPayment(null);
                }}
              >
                {statusUpdating ? 'Updating…' : 'Mark Declined'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Super-admin edit move-in fee modal */}
      <Modal isOpen={editMoveInFeeOpen} onClose={() => (savingMoveInFee ? undefined : setEditMoveInFeeOpen(false))} title="Edit move-in fee" size="sm">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Update the move-in fee details. Every change is audit logged with your name and reason.
          </p>
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Amount</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                className="w-full pl-7 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                value={editMoveInFeeForm.amount}
                onChange={(e) => setEditMoveInFeeForm({ ...editMoveInFeeForm, amount: e.target.value })}
                placeholder="0.00"
              />
            </div>
          </div>
          <TextInput label="Date Paid" name="editMoveInFeePaidDate" type="date"
            value={editMoveInFeeForm.paidDate} onChange={(e) => setEditMoveInFeeForm({ ...editMoveInFeeForm, paidDate: e.target.value })} />
          <SelectInput label="Payment Method" name="editMoveInFeeMethod"
            value={editMoveInFeeForm.method} onChange={(e) => setEditMoveInFeeForm({ ...editMoveInFeeForm, method: e.target.value })}>
            <option value="">Select method</option>
            <option value="check">Check</option>
            <option value="money_order">Money Order</option>
            <option value="zelle">Zelle</option>
            <option value="venmo">Venmo</option>
            <option value="cash">Cash</option>
            <option value="other">Other</option>
          </SelectInput>
          <TextInput label="Reason for Edit" name="editMoveInFeeReason"
            value={editMoveInFeeForm.reason} onChange={(e) => setEditMoveInFeeForm({ ...editMoveInFeeForm, reason: e.target.value })}
            placeholder="e.g. Correcting payment date" />
          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setEditMoveInFeeOpen(false)} disabled={savingMoveInFee}>
              Cancel
            </Button>
            <Button type="button" className="flex-1" onClick={handleSaveEditMoveInFee} disabled={savingMoveInFee}>
              {savingMoveInFee ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Edit modal */}
      <Modal isOpen={tenancyOpen} onClose={() => (savingTenancy ? undefined : setTenancyOpen(false))} title="Edit tenancy" size="md">
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Monthly Rent *</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                className="w-full pl-7 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                value={tenancyForm.monthlyRent}
                onChange={(e) => setTenancyForm({ ...tenancyForm, monthlyRent: e.target.value })}
                placeholder="0.00"
              />
            </div>
            <p className="text-xs text-muted mt-1">Saving this also sets the unit's current rent to match.</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Lease Type</label>
            <div className="flex rounded-lg border border-line overflow-hidden">
              <button
                type="button"
                onClick={() => setTenancyForm({ ...tenancyForm, leaseType: 'fixed' })}
                className={`flex-1 py-2 text-sm font-medium transition-colors ${tenancyForm.leaseType === 'fixed' ? 'bg-primary text-white' : 'bg-surface text-muted hover:bg-canvas'}`}
              >
                Fixed Term
              </button>
              <button
                type="button"
                onClick={() => setTenancyForm({ ...tenancyForm, leaseType: 'month_to_month', endDate: '' })}
                className={`flex-1 py-2 text-sm font-medium transition-colors ${tenancyForm.leaseType === 'month_to_month' ? 'bg-primary text-white' : 'bg-surface text-muted hover:bg-canvas'}`}
              >
                Month to Month
              </button>
            </div>
          </div>
          <div className={`grid gap-4 ${tenancyForm.leaseType === 'month_to_month' ? '' : 'grid-cols-2'}`}>
            <TextInput label="Start Date" name="tenancyStartDate" type="date"
              value={tenancyForm.startDate} onChange={(e) => setTenancyForm({ ...tenancyForm, startDate: e.target.value })} />
            {tenancyForm.leaseType === 'fixed' && (
              <TextInput label="End Date" name="tenancyEndDate" type="date"
                value={tenancyForm.endDate} onChange={(e) => setTenancyForm({ ...tenancyForm, endDate: e.target.value })} />
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Move-In Fee</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                className="w-full pl-7 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                value={tenancyForm.moveInFee}
                onChange={(e) => setTenancyForm({ ...tenancyForm, moveInFee: e.target.value })}
                placeholder="0.00"
              />
            </div>
            <label className="mt-2 flex items-center gap-2 text-sm text-ink cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-line-strong"
                checked={tenancyForm.moveInFeePaid}
                onChange={(e) => setTenancyForm({ ...tenancyForm, moveInFeePaid: e.target.checked, ...(!e.target.checked ? {} : { moveInFeePaidDate: tenancyForm.moveInFeePaidDate || todayLocalDate() }) })}
              />
              Move-in fee already paid
            </label>
            {tenancyForm.moveInFeePaid && tenancyForm.moveInFee && lease?.moveInFeePaid === false && (
              <div className="mt-3 grid grid-cols-2 gap-3 pl-6 border-l-2 border-primary/20">
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Date Paid *</label>
                  <input
                    type="date"
                    className="w-full px-3 py-1.5 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 text-sm"
                    value={tenancyForm.moveInFeePaidDate}
                    onChange={(e) => setTenancyForm({ ...tenancyForm, moveInFeePaidDate: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Method</label>
                  <select
                    className="w-full px-3 py-1.5 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 text-sm"
                    value={tenancyForm.moveInFeeMethod}
                    onChange={(e) => setTenancyForm({ ...tenancyForm, moveInFeeMethod: e.target.value })}
                  >
                    <option value="">Select</option>
                    <option value="check">Check</option>
                    <option value="money_order">Money Order</option>
                    <option value="zelle">Zelle</option>
                    <option value="venmo">Venmo</option>
                    <option value="cash">Cash</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Security Deposit (refundable)</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                className="w-full pl-7 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                value={tenancyForm.depositAmount}
                onChange={(e) => setTenancyForm({ ...tenancyForm, depositAmount: e.target.value })}
                placeholder="0.00"
              />
            </div>
            <label className="mt-2 flex items-center gap-2 text-sm text-ink cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-line-strong"
                checked={tenancyForm.depositPaid}
                onChange={(e) => setTenancyForm({ ...tenancyForm, depositPaid: e.target.checked, ...(!e.target.checked ? {} : { depositPaidDate: tenancyForm.depositPaidDate || todayLocalDate() }) })}
              />
              Deposit collected
            </label>
            {tenancyForm.depositPaid && tenancyForm.depositAmount && (
              <div className="mt-3 grid grid-cols-2 gap-3 pl-6 border-l-2 border-primary/20">
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Date Collected</label>
                  <input
                    type="date"
                    className="w-full px-3 py-1.5 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 text-sm"
                    value={tenancyForm.depositPaidDate}
                    onChange={(e) => setTenancyForm({ ...tenancyForm, depositPaidDate: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Method</label>
                  <select
                    className="w-full px-3 py-1.5 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 text-sm"
                    value={tenancyForm.depositMethod}
                    onChange={(e) => setTenancyForm({ ...tenancyForm, depositMethod: e.target.value })}
                  >
                    <option value="">Select</option>
                    <option value="check">Check</option>
                    <option value="money_order">Money Order</option>
                    <option value="zelle">Zelle</option>
                    <option value="venmo">Venmo</option>
                    <option value="cash">Cash</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>
            )}
          </div>
          <TextInput label="Rent Due Day" name="tenancyRentDueDay" type="number"
            min={1} max={31} value={tenancyForm.rentDueDay}
            onChange={(e) => setTenancyForm({ ...tenancyForm, rentDueDay: e.target.value })}
            placeholder="Global default" hint="Leave blank to use the global setting." />
          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setTenancyOpen(false)} disabled={savingTenancy}>
              Cancel
            </Button>
            <Button type="button" className="flex-1" onClick={handleSaveTenancy} disabled={savingTenancy}>
              {savingTenancy ? 'Saving…' : 'Save tenancy'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Transfer tenant modal */}
      <Modal isOpen={transferOpen} onClose={() => (transferring ? undefined : setTransferOpen(false))} title="Transfer tenant" size="md">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Move {tenant?.firstName} to a different unit. The lease and payment history stay the same.
          </p>

          {lease && (
            <div className="bg-canvas rounded-lg p-3 text-sm space-y-1">
              <p className="font-medium text-ink">Current unit</p>
              <p className="text-muted">{property?.name || '—'} &middot; Unit {unit?.unitNumber || '—'}</p>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-ink mb-1">Move to</label>
            {vacantUnits.length === 0 ? (
              <p className="text-sm text-muted">No vacant units available.</p>
            ) : (
              <select
                className="input"
                value={transferUnitId}
                onChange={e => setTransferUnitId(e.target.value)}
              >
                <option value="">Select a vacant unit</option>
                {properties.map(p => {
                  const pUnits = vacantUnits.filter(u => u.propertyId === p.id);
                  if (pUnits.length === 0) return null;
                  return (
                    <optgroup key={p.id} label={p.name}>
                      {pUnits.map(u => (
                        <option key={u.id} value={u.id}>Unit {u.unitNumber}</option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>
            )}
          </div>

          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setTransferOpen(false)} disabled={transferring}>
              Cancel
            </Button>
            <Button type="button" className="flex-1" onClick={handleTransfer} disabled={transferring || !transferUnitId}>
              {transferring ? 'Transferring...' : 'Transfer'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Add housemate modal */}
      <Modal isOpen={hmOpen} onClose={() => (hmSaving ? undefined : setHmOpen(false))} title="Add housemate" size="md">
        <div className="space-y-4">
          <p className="text-sm text-muted">Add another person to this lease. They will share the same unit and rent obligation.</p>

          {/* Mode toggle */}
          <div className="flex rounded-lg overflow-hidden border border-line">
            <button
              type="button"
              onClick={() => setHmMode('new')}
              className={`flex-1 py-2 text-sm font-medium transition-colors ${hmMode === 'new' ? 'bg-primary text-white' : 'bg-surface text-muted hover:bg-canvas'}`}
            >New person</button>
            <button
              type="button"
              onClick={() => setHmMode('existing')}
              className={`flex-1 py-2 text-sm font-medium transition-colors ${hmMode === 'existing' ? 'bg-primary text-white' : 'bg-surface text-muted hover:bg-canvas'}`}
            >Existing tenant</button>
          </div>

          {hmMode === 'new' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <TextInput label="First Name" name="hmFirstName" required
                  value={hmForm.firstName} onChange={e => setHmForm({ ...hmForm, firstName: e.target.value })} placeholder="First name" />
                <TextInput label="Last Name" name="hmLastName" required
                  value={hmForm.lastName} onChange={e => setHmForm({ ...hmForm, lastName: e.target.value })} placeholder="Last name" />
              </div>
              <div>
                <label className="block text-sm font-medium text-ink mb-1">Email</label>
                <EmailInput className="input" value={hmForm.email} onChange={e => setHmForm({ ...hmForm, email: e.target.value })} placeholder="Email address" />
              </div>
              <TextInput label="Phone" name="hmPhone" type="tel"
                value={formatPhone(hmForm.phone)} onChange={e => setHmForm({ ...hmForm, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })} placeholder="Phone number" />
            </div>
          ) : (
            <div>
              {hmCandidates.length > 0 ? (
                <SelectInput label="Select a tenant" name="hmExistingTenant"
                  value={hmExistingId} onChange={e => setHmExistingId(e.target.value)}>
                  <option value="">Choose...</option>
                  {hmCandidates.map(t => (
                    <option key={t.id} value={t.id}>{t.lastName}, {t.firstName}</option>
                  ))}
                </SelectInput>
              ) : (
                <>
                  <label className="block text-sm font-medium text-ink mb-1">Select a tenant</label>
                  <p className="text-sm text-faint">All tenants are already on this lease.</p>
                </>
              )}
            </div>
          )}

          {/* Portal invite toggle */}
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" className="accent-primary" checked={hmInvite} onChange={e => setHmInvite(e.target.checked)} />
            <span className="text-sm text-ink">Send portal invite email</span>
          </label>

          <div className="flex gap-3 pt-2">
            <Button variant="outline" className="flex-1" onClick={() => setHmOpen(false)} disabled={hmSaving}>Cancel</Button>
            <Button className="flex-1" onClick={handleAddHousemate} disabled={hmSaving || (hmMode === 'existing' && !hmExistingId)}>
              {hmSaving ? 'Adding…' : 'Add housemate'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={approveOpen} onClose={() => (approving ? undefined : setApproveOpen(false))} title="Approve tenancy" size="md">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Confirm the rent and dates for this placement. Approving makes it a live tenancy: it starts billing rent and
            the status becomes Active. The unit is already marked occupied.
          </p>
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Monthly Rent *</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                className="w-full pl-7 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                value={approveForm.monthlyRent}
                onChange={(e) => setApproveForm({ ...approveForm, monthlyRent: e.target.value })}
                placeholder="0.00"
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Lease Type</label>
            <div className="flex rounded-lg border border-line overflow-hidden">
              <button
                type="button"
                onClick={() => setApproveForm({ ...approveForm, leaseType: 'fixed' })}
                className={`flex-1 py-2 text-sm font-medium transition-colors ${approveForm.leaseType === 'fixed' ? 'bg-primary text-white' : 'bg-surface text-muted hover:bg-canvas'}`}
              >
                Fixed Term
              </button>
              <button
                type="button"
                onClick={() => setApproveForm({ ...approveForm, leaseType: 'month_to_month', endDate: '' })}
                className={`flex-1 py-2 text-sm font-medium transition-colors ${approveForm.leaseType === 'month_to_month' ? 'bg-primary text-white' : 'bg-surface text-muted hover:bg-canvas'}`}
              >
                Month to Month
              </button>
            </div>
          </div>
          <div className={`grid gap-4 ${approveForm.leaseType === 'month_to_month' ? '' : 'grid-cols-2'}`}>
            <TextInput label="Start Date" name="approveStartDate" type="date" required
              value={approveForm.startDate} onChange={(e) => setApproveForm({ ...approveForm, startDate: e.target.value })} />
            {approveForm.leaseType === 'fixed' && (
              <TextInput label="End Date" name="approveEndDate" type="date"
                value={approveForm.endDate} onChange={(e) => setApproveForm({ ...approveForm, endDate: e.target.value })} />
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Move-In Fee</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                className="w-full pl-7 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                value={approveForm.moveInFee}
                onChange={(e) => setApproveForm({ ...approveForm, moveInFee: e.target.value })}
                placeholder="0.00"
              />
            </div>
            <label className="mt-2 flex items-center gap-2 text-sm text-ink cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-line-strong"
                checked={approveForm.moveInFeePaid}
                onChange={(e) => setApproveForm({ ...approveForm, moveInFeePaid: e.target.checked, ...(!e.target.checked ? {} : { moveInFeePaidDate: approveForm.moveInFeePaidDate || todayLocalDate() }) })}
              />
              Move-in fee already paid
            </label>
            {approveForm.moveInFeePaid && approveForm.moveInFee && (
              <div className="mt-3 grid grid-cols-2 gap-3 pl-6 border-l-2 border-primary/20">
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Date Paid *</label>
                  <input
                    type="date"
                    className="w-full px-3 py-1.5 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 text-sm"
                    value={approveForm.moveInFeePaidDate}
                    onChange={(e) => setApproveForm({ ...approveForm, moveInFeePaidDate: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Method</label>
                  <select
                    className="w-full px-3 py-1.5 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 text-sm"
                    value={approveForm.moveInFeeMethod}
                    onChange={(e) => setApproveForm({ ...approveForm, moveInFeeMethod: e.target.value })}
                  >
                    <option value="">Select</option>
                    <option value="check">Check</option>
                    <option value="money_order">Money Order</option>
                    <option value="zelle">Zelle</option>
                    <option value="venmo">Venmo</option>
                    <option value="cash">Cash</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>
            )}
            {!approveForm.moveInFeePaid && approveForm.moveInFee && (
              <p className="text-xs text-muted mt-1">Will show as owed on their record until you mark it paid.</p>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium text-ink mb-1.5">Security Deposit (refundable)</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-faint">$</span>
              <input
                type="number"
                min={0}
                step="0.01"
                className="w-full pl-7 pr-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                value={approveForm.depositAmount}
                onChange={(e) => setApproveForm({ ...approveForm, depositAmount: e.target.value })}
                placeholder="0.00"
              />
            </div>
            <label className="mt-2 flex items-center gap-2 text-sm text-ink cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-line-strong"
                checked={approveForm.depositPaid}
                onChange={(e) => setApproveForm({ ...approveForm, depositPaid: e.target.checked, ...(!e.target.checked ? {} : { depositPaidDate: approveForm.depositPaidDate || todayLocalDate() }) })}
              />
              Deposit collected
            </label>
            {approveForm.depositPaid && approveForm.depositAmount && (
              <div className="mt-3 grid grid-cols-2 gap-3 pl-6 border-l-2 border-primary/20">
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Date Collected</label>
                  <input
                    type="date"
                    className="w-full px-3 py-1.5 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 text-sm"
                    value={approveForm.depositPaidDate}
                    onChange={(e) => setApproveForm({ ...approveForm, depositPaidDate: e.target.value })}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Method</label>
                  <select
                    className="w-full px-3 py-1.5 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10 text-sm"
                    value={approveForm.depositMethod}
                    onChange={(e) => setApproveForm({ ...approveForm, depositMethod: e.target.value })}
                  >
                    <option value="">Select</option>
                    <option value="check">Check</option>
                    <option value="money_order">Money Order</option>
                    <option value="zelle">Zelle</option>
                    <option value="venmo">Venmo</option>
                    <option value="cash">Cash</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>
            )}
          </div>
          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setApproveOpen(false)} disabled={approving}>
              Cancel
            </Button>
            <Button type="button" className="flex-1" onClick={handleApprove} disabled={approving}>
              <Check className="h-4 w-4 mr-2" />
              {approving ? 'Approving…' : 'Approve tenancy'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={isEditOpen} onClose={() => setIsEditOpen(false)} title="Edit Tenant" size="lg">
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <TextInput label="First Name" name="editFirstName" required
              value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
            <TextInput label="Last Name" name="editLastName" required
              value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
          </div>

          <TextInput label="Preferred Name" name="editPreferredName"
            placeholder="What they go by, if different from their legal name"
            value={form.preferredName} onChange={(e) => setForm({ ...form, preferredName: e.target.value })} />

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-ink mb-1.5">Email</label>
              <EmailInput
                className="w-full px-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </div>
            <TextInput label="Phone" name="editPhone" type="tel"
              value={formatPhone(form.phone)} onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })} />
          </div>

          <TextareaInput label="Notes" name="editNotes" rows={3}
            value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })}
            placeholder="Private notes, for example who pays the rent, their phone number, or any payment arrangement."
            hint="Private to the office, never shown to the tenant. Searchable from the Tenants page." />

          <hr className="border-line" />

          <h3 className="font-semibold text-ink flex items-center gap-2">
            <MapPin className="h-4 w-4 text-faint" /> Mailing Address
          </h3>

          <TextInput label="Street Address" name="editStreet"
            placeholder="123 Main St" value={form.addressLine1}
            onChange={(e) => setForm({ ...form, addressLine1: e.target.value })} />

          <TextInput label="Apt / Suite / Unit" name="editApt"
            value={form.addressLine2} onChange={(e) => setForm({ ...form, addressLine2: e.target.value })} />

          <div className="grid grid-cols-6 gap-4">
            <div className="col-span-3">
              <TextInput label="City" name="editCity"
                value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
            </div>
            <div className="col-span-1">
              <TextInput label="State" name="editState" maxLength={2} placeholder="IL"
                value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value.toUpperCase() })} />
            </div>
            <div className="col-span-2">
              <TextInput label="ZIP" name="editZip" maxLength={10} placeholder="60630"
                value={form.zip} onChange={(e) => setForm({ ...form, zip: e.target.value })} />
            </div>
          </div>

          <hr className="border-line" />

          <h3 className="font-semibold text-ink flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-faint" /> Emergency Contact
          </h3>

          <TextInput label="Name" name="emergencyName"
            value={form.emergencyName} onChange={(e) => setForm({ ...form, emergencyName: e.target.value })} />

          <div className="grid grid-cols-2 gap-4">
            <TextInput label="Phone" name="emergencyPhone" type="tel"
              value={formatPhone(form.emergencyPhone)}
              onChange={(e) => setForm({ ...form, emergencyPhone: e.target.value.replace(/\D/g, '').slice(0, 10) })} />
            <TextInput label="Relationship" name="emergencyRelationship"
              placeholder="e.g. Parent, Sibling" value={form.emergencyRelationship}
              onChange={(e) => setForm({ ...form, emergencyRelationship: e.target.value })} />
          </div>

          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={() => setIsEditOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" className="flex-1">
              Save Changes
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={tenantToDelete}
        onClose={() => setTenantToDelete(false)}
        onConfirm={handleDeleteTenant}
        title="Delete tenant"
        message={
          user?.roleId === 'super_admin'
            ? 'This permanently deletes this tenant, frees up their unit, and removes their lease and all their rent records (paid and unpaid). Their Google Drive folder is left as is. This cannot be undone.'
            : 'This removes this tenant. Their lease payment records are kept. This cannot be undone.'
        }
        confirmText="Delete"
      />

      {/* Generic confirm dialog for renewal approval/rejection */}
      <ConfirmDialog
        isOpen={confirmState.open}
        onClose={() => setConfirmState(s => ({ ...s, open: false }))}
        onConfirm={() => { confirmState.onConfirm(); setConfirmState(s => ({ ...s, open: false })); }}
        title={confirmState.title}
        message={confirmState.message}
        confirmText="Confirm"
      />

      {/* Terminate tenancy: capture the move-out date, reason, and documents. */}
      <Modal isOpen={terminateOpen} onClose={closeTerminate} title="Terminate tenancy" size="md">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            This ends the tenancy and frees up the unit. Rent stops from the month after the move-out date. The lease and payment history are kept.
          </p>
          <TextInput label="Move-out date" name="termDate" type="date" required
            value={termForm.date} onChange={(e) => setTermForm({ ...termForm, date: e.target.value })} />
          <TextareaInput label="Reason for leaving" name="termReason" rows={3}
            value={termForm.reason} onChange={(e) => setTermForm({ ...termForm, reason: e.target.value })}
            placeholder="e.g. Lease ended, moving out of state, non-renewal, eviction." />
          <div>
            <label className="block text-sm font-medium mb-1">Supporting documents</label>
            <input ref={termFileInputRef} type="file" multiple className="hidden"
              onChange={(e) => { setTermFiles(prev => [...prev, ...Array.from(e.target.files || [])]); if (e.target) e.target.value = ''; }} />
            <button type="button" onClick={() => termFileInputRef.current?.click()}
              className="inline-flex items-center gap-2 text-sm text-primary hover:opacity-80">
              <Upload className="h-4 w-4" /> Add documents
            </button>
            <p className="text-xs text-muted mt-1">
              Attach the eviction order, court judgment, final inspection, or key receipt. Saved to the tenant file, office only.
            </p>
            {termFiles.length > 0 && (
              <ul className="mt-2 space-y-1">
                {termFiles.map((f, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 text-sm bg-canvas rounded px-2 py-1">
                    <span className="truncate">{f.name}</span>
                    <button type="button" className="text-danger text-xs shrink-0"
                      onClick={() => setTermFiles(prev => prev.filter((_, j) => j !== i))}>Remove</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" onClick={closeTerminate}>Cancel</Button>
            <Button variant="destructive" onClick={handleTerminate} disabled={terminating}>
              {terminating ? 'Terminating...' : 'Terminate tenancy'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Generate Lease Renewal Agreement */}
      <Modal isOpen={leaseGenOpen} onClose={() => (generatingLease ? undefined : setLeaseGenOpen(false))} title="Generate Lease Renewal" size="lg">
        <div className="space-y-5">
          <p className="text-sm text-muted">
            Creates a renewal agreement PDF for the current tenancy. The existing lease will be marked as ended (reason: Renewed) and a new lease created with the dates and rent below.
          </p>

          {/* Read-only current lease info */}
          {lease && (
            <div className="bg-canvas rounded-lg p-4 space-y-2 border border-line">
              <h4 className="text-xs font-semibold text-muted uppercase tracking-wide">Current Lease</h4>
              <div className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
                <div><span className="text-muted">Tenant:</span> <span className="text-ink font-medium">{tenant ? `${tenant.firstName} ${tenant.lastName}` : '—'}</span></div>
                <div><span className="text-muted">Property:</span> <span className="text-ink">{property?.name || '—'}</span></div>
                <div><span className="text-muted">Unit:</span> <span className="text-ink">{unit ? `Unit ${unit.unitNumber}` : '—'}</span></div>
                <div><span className="text-muted">Address:</span> <span className="text-ink">{property ? [property.address, property.city, property.state, property.zipCode].filter(Boolean).join(', ') : '—'}</span></div>
                <div><span className="text-muted">Term:</span> <span className="text-ink">{lease.leaseType === 'month_to_month' ? `${lease.startDate ? formatDate(lease.startDate) : '—'} · Month to Month` : `${lease.startDate ? formatDate(lease.startDate) : '—'} to ${lease.endDate ? formatDate(lease.endDate) : '—'}`}</span></div>
                <div><span className="text-muted">Current Rent:</span> <span className="text-ink font-semibold">{formatCurrency(lease.monthlyRent)}/mo</span></div>
              </div>
            </div>
          )}

          {/* Editable renewal fields */}
          <div className="space-y-4">
            <h4 className="text-xs font-semibold text-muted uppercase tracking-wide">Renewal Terms</h4>
            <div className="grid grid-cols-2 gap-3">
              <TextInput label="New Start Date" name="renewalStartDate" type="date"
                value={renewalForm.newStartDate} onChange={e => setRenewalForm({ ...renewalForm, newStartDate: e.target.value })} />
              <TextInput label="New End Date" name="renewalEndDate" type="date"
                value={renewalForm.newEndDate} onChange={e => setRenewalForm({ ...renewalForm, newEndDate: e.target.value })} />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <TextInput label="New Monthly Rent" name="renewalMonthlyRent" type="number" min={0} step="0.01"
                  value={renewalForm.newMonthlyRent} onChange={e => setRenewalForm({ ...renewalForm, newMonthlyRent: e.target.value })} />
                {lease && Number(renewalForm.newMonthlyRent) !== lease.monthlyRent && Number(renewalForm.newMonthlyRent) > 0 && (
                  <p className="text-xs text-muted mt-1">
                    {Number(renewalForm.newMonthlyRent) > lease.monthlyRent ? 'Increase' : 'Decrease'}: {formatCurrency(Math.abs(Number(renewalForm.newMonthlyRent) - lease.monthlyRent))} ({((Math.abs(Number(renewalForm.newMonthlyRent) - lease.monthlyRent) / lease.monthlyRent) * 100).toFixed(1)}%)
                  </p>
                )}
              </div>
              <TextInput label="Rent Due Day" name="renewalRentDueDay" type="number" min={1} max={31}
                value={renewalForm.rentDueDay} onChange={e => setRenewalForm({ ...renewalForm, rentDueDay: e.target.value })} />
              <TextInput label="Late Fee" name="renewalLateFee" type="number" min={0} step="0.01"
                value={renewalForm.lateFeeAmount} onChange={e => setRenewalForm({ ...renewalForm, lateFeeAmount: e.target.value })} />
            </div>
            <TextareaInput label="Utilities (if changing)" name="renewalUtilities" rows={2}
              value={renewalForm.utilities} onChange={e => setRenewalForm({ ...renewalForm, utilities: e.target.value })}
              placeholder="Tenant is responsible for all utilities." />
            <TextareaInput label="Special Renewal Terms or Notes (optional)" name="renewalTerms" rows={3}
              value={renewalForm.additionalTerms} onChange={e => setRenewalForm({ ...renewalForm, additionalTerms: e.target.value })}
              placeholder="Any additional renewal clauses, updated pet policies, parking agreements..." />
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={renewalForm.emailToTenant}
              onChange={e => setRenewalForm({ ...renewalForm, emailToTenant: e.target.checked })}
              className="rounded border-line"
            />
            Email the tenant that their renewal is ready
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" onClick={() => setLeaseGenOpen(false)} disabled={generatingLease}>Cancel</Button>
            <Button onClick={handleGenerateRenewal} disabled={generatingLease}>
              {generatingLease ? 'Generating...' : 'Generate Renewal PDF'}
            </Button>
          </div>
        </div>
      </Modal>

      {lease && tenant?.email && (
        <SendPaymentLinkModal
          isOpen={paymentLinkOpen}
          onClose={() => setPaymentLinkOpen(false)}
          tenantName={`${tenant.firstName} ${tenant.lastName}`}
          tenantEmail={tenant.email}
          tenantId={tenant.id}
          leaseId={lease.id}
          owedMonths={owed.months}
        />
      )}
    </div>
  );
}

/** A real instant (unix seconds), so toLocaleString is correct here. */
function messageWhen(createdAt: number): string {
  return new Date(createdAt * 1000).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

// ── Agent Notes: timestamped notes from staff with full audit trail ──────────
function noteFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function AgentNotesCard({ tenantId, tenantName }: { tenantId: string; tenantName?: string }) {
  const { hasPermission, user } = useAuth();
  const { showToast } = useToast();
  const [notes, setNotes] = useState<TenantNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<TenantNote | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [uploadingFor, setUploadingFor] = useState<string | null>(null);
  const [taskForNote, setTaskForNote] = useState<TenantNote | null>(null);
  const canEditNotes = hasPermission('tenants_edit');
  const canCreateTask = hasPermission('tasks_create');

  const handleAttachmentUpload = async (noteId: string, file: File) => {
    setUploadingFor(noteId);
    try {
      const attachment = await tenantNotesApi.uploadAttachment(tenantId, noteId, file);
      setNotes(prev => prev.map(n => n.id === noteId
        ? { ...n, attachments: [...(n.attachments || []), attachment] }
        : n));
      showToast('File attached to the note.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Upload failed.', 'error');
    } finally {
      setUploadingFor(null);
    }
  };

  const handleAttachmentDelete = async (noteId: string, attachmentId: string) => {
    try {
      await tenantNotesApi.deleteAttachment(tenantId, noteId, attachmentId);
      setNotes(prev => prev.map(n => n.id === noteId
        ? { ...n, attachments: (n.attachments || []).filter(a => a.id !== attachmentId) }
        : n));
      showToast('Attachment removed.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not remove attachment.', 'error');
    }
  };

  const fetchNotes = useCallback(async () => {
    try {
      const data = await tenantNotesApi.list(tenantId);
      setNotes(data);
    } catch { /* quiet */ }
    finally { setLoading(false); }
  }, [tenantId]);

  useEffect(() => { fetchNotes(); }, [fetchNotes]);

  const handleAdd = async () => {
    if (!draft.trim() || saving) return;
    setSaving(true);
    try {
      const note = await tenantNotesApi.add(tenantId, draft.trim());
      setNotes(prev => [note, ...prev]);
      setDraft('');
      showToast('Note added.', 'success');
    } catch {
      showToast('Could not save note.', 'error');
    } finally { setSaving(false); }
  };

  const handleUpdate = async () => {
    if (!editingId || !editBody.trim() || saving) return;
    setSaving(true);
    try {
      await tenantNotesApi.update(tenantId, editingId, editBody.trim());
      setNotes(prev => prev.map(n => n.id === editingId ? { ...n, body: editBody.trim(), updatedAt: Math.floor(Date.now() / 1000) } : n));
      setEditingId(null);
      setEditBody('');
      showToast('Note updated.', 'success');
    } catch {
      showToast('Could not update note.', 'error');
    } finally { setSaving(false); }
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await tenantNotesApi.remove(tenantId, deleteTarget.id);
      setNotes(prev => prev.filter(n => n.id !== deleteTarget.id));
      showToast('Note deleted.', 'success');
    } catch {
      showToast('Could not delete note.', 'error');
    } finally { setDeleting(false); setDeleteTarget(null); }
  };

  const formatNoteDate = (ts: number) =>
    new Date(ts * 1000).toLocaleString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    });

  const [expanded, setExpanded] = useState(false);

  return (
    <Card>
      <CardContent className="p-5">
        {/* Collapsible header */}
        <button
          type="button"
          onClick={() => setExpanded(e => !e)}
          className="w-full flex items-center justify-between"
        >
          <h3 className="font-semibold text-ink flex items-center gap-2">
            <FileText className="h-4 w-4 text-faint" /> Internal Notes
            {!loading && notes.length > 0 && (
              <span className="text-xs font-normal text-muted bg-canvas border border-line rounded-full px-2 py-0.5">
                {notes.length}
              </span>
            )}
          </h3>
          <ChevronDown className={`h-4 w-4 text-faint transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>

        {expanded && (
          <div className="mt-4 space-y-4">
            {/* Compose */}
            <div className="space-y-2">
              <textarea
                rows={2}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                placeholder="Add a note about this tenant..."
                className="w-full px-3 py-2 border border-line rounded-lg bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/10 resize-none"
              />
              <div className="flex justify-end">
                <Button size="sm" onClick={handleAdd} disabled={!draft.trim() || saving}>
                  {saving && !editingId ? 'Saving...' : 'Add Note'}
                </Button>
              </div>
            </div>

            {/* Notes list */}
            {loading ? (
              <p className="text-sm text-muted">Loading...</p>
            ) : notes.length === 0 ? (
              <p className="text-sm text-faint text-center py-3">No notes yet.</p>
            ) : (
              <div className="space-y-3 border-t border-line pt-3">
                {notes.map(note => (
                  <div key={note.id} className="group relative border border-line rounded-lg p-3">
                    {editingId === note.id ? (
                      <div className="space-y-2">
                        <textarea
                          rows={3}
                          value={editBody}
                          onChange={e => setEditBody(e.target.value)}
                          className="w-full px-3 py-2 border border-line rounded-lg bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/10 resize-none"
                        />
                        <div className="flex gap-2 justify-end">
                          <Button size="sm" variant="outline" onClick={() => { setEditingId(null); setEditBody(''); }}>Cancel</Button>
                          <Button size="sm" onClick={handleUpdate} disabled={!editBody.trim() || saving}>
                            {saving ? 'Saving...' : 'Save'}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="text-sm text-ink whitespace-pre-wrap leading-relaxed">{note.body}</p>
                        <div className="flex items-center gap-2 mt-2 text-xs text-faint">
                          <span className="font-medium text-muted">{note.authorName || 'Staff'}</span>
                          <span>&middot;</span>
                          <span>{formatNoteDate(note.createdAt)}</span>
                          {note.updatedAt && (
                            <>
                              <span>&middot;</span>
                              <span className="italic">edited {formatNoteDate(note.updatedAt)}</span>
                            </>
                          )}
                        </div>
                        {/* Attachments */}
                        {(note.attachments?.length ?? 0) > 0 && (
                          <div className="mt-2 space-y-1">
                            {note.attachments.map(att => (
                              <div key={att.id} className="flex items-center gap-2 text-sm group/att">
                                <Paperclip className="h-3.5 w-3.5 text-faint flex-shrink-0" />
                                <a
                                  href={`/api/drive/${att.driveFileId}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-primary hover:underline truncate"
                                >
                                  {att.name}
                                </a>
                                <span className="text-xs text-faint flex-shrink-0">{noteFileSize(att.size)}</span>
                                {(hasPermission('tenants_edit') || att.uploadedBy === user?.id) && (
                                  <button
                                    onClick={() => handleAttachmentDelete(note.id, att.id)}
                                    className="opacity-0 group-hover/att:opacity-100 p-0.5 text-faint hover:text-danger transition-opacity"
                                    title="Remove attachment"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                        {/* Attach a file / image */}
                        {canEditNotes && (
                          <label className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline cursor-pointer">
                            <Paperclip className="h-3 w-3" />
                            {uploadingFor === note.id ? 'Uploading…' : 'Attach file'}
                            <input
                              type="file"
                              accept="image/*,.pdf"
                              className="hidden"
                              disabled={uploadingFor === note.id}
                              onChange={e => { const f = e.target.files?.[0]; if (f) handleAttachmentUpload(note.id, f); e.target.value = ''; }}
                            />
                          </label>
                        )}
                        {/* Turn this note into a task for the team */}
                        {canCreateTask && (
                          <button
                            onClick={() => setTaskForNote(note)}
                            className="mt-2 ml-3 inline-flex items-center gap-1 text-xs text-primary hover:underline"
                          >
                            <ClipboardList className="h-3 w-3" />
                            Create task
                          </button>
                        )}
                        {/* Edit / Delete — anyone who can edit this tenant */}
                        {hasPermission('tenants_edit') && (
                          <div className="absolute top-2 right-2 hidden group-hover:flex items-center gap-1">
                            <button
                              onClick={() => { setEditingId(note.id); setEditBody(note.body); }}
                              className="p-1 rounded text-faint hover:text-primary hover:bg-primary-soft transition-colors"
                              title="Edit note"
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => setDeleteTarget(note)}
                              className="p-1 rounded text-faint hover:text-danger hover:bg-danger-soft transition-colors"
                              title="Delete note"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>

      <ConfirmDialog
        isOpen={!!deleteTarget}
        onClose={() => { if (!deleting) setDeleteTarget(null); }}
        onConfirm={handleDelete}
        title="Delete Note"
        message="This note will be permanently removed. The deletion will be recorded in the activity log."
        confirmText="Delete"
        variant="danger"
        loading={deleting}
      />

      <QuickTaskModal
        isOpen={!!taskForNote}
        onClose={() => setTaskForNote(null)}
        tenantId={tenantId}
        contextLabel={tenantName || 'this tenant'}
        defaultCategory="tenant"
        defaultTitle={taskForNote ? `Follow up: ${noteExcerpt(taskForNote.body)}` : ''}
        defaultDescription={taskForNote?.body}
      />
    </Card>
  );
}

// First line of a note, trimmed to a short title-friendly length.
function noteExcerpt(body: string): string {
  const firstLine = body.split('\n')[0].trim();
  return firstLine.length > 60 ? `${firstLine.slice(0, 57).trimEnd()}...` : firstLine;
}

// Quick-glance messages summary with a link to the full conversation on the
// Messages page. Replaces the old inline chat so the profile stays compact.
function MessagesCard({ tenantId }: { tenantId: string }) {
  const navigate = useNavigate();
  const [lastMessage, setLastMessage] = useState<Message | null>(null);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    messagesApi.thread(tenantId)
      .then((res) => {
        if (cancelled) return;
        const msgs = res.messages;
        setCount(msgs.length);
        if (msgs.length > 0) setLastMessage(msgs[msgs.length - 1]);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [tenantId]);

  const goToConversation = () => navigate(`/messages?tenant=${tenantId}`);

  return (
    <Card>
      <CardContent className="p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-ink flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-faint" /> Messages
          </h3>
          {count > 0 && (
            <span className="text-xs text-muted">{count} message{count !== 1 ? 's' : ''}</span>
          )}
        </div>

        {loading ? (
          <p className="text-sm text-muted">Loading.</p>
        ) : lastMessage ? (
          <button
            type="button"
            onClick={goToConversation}
            className="w-full text-left rounded-lg border border-line bg-canvas p-3 hover:border-primary/40 transition-colors group"
          >
            <p className="text-sm text-ink line-clamp-2">{lastMessage.body || '(attachment)'}</p>
            <p className="text-[11px] text-faint mt-1">
              {lastMessage.senderRole === 'office' ? 'You' : 'Tenant'} · {messageWhen(lastMessage.createdAt)}
            </p>
            <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-primary group-hover:text-primary-hover">
              View full conversation
              <MessageSquare className="h-3 w-3" />
            </span>
          </button>
        ) : (
          <p className="text-sm text-muted mb-3">No messages with this tenant yet.</p>
        )}

        {!loading && !lastMessage && (
          <Button size="sm" variant="outline" onClick={goToConversation} className="mt-1">
            <Send className="h-3.5 w-3.5 mr-2" />
            Send a Message
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Outbound email to the tenant, plus a log of everything sent. This is a
 * back-office record only: it never appears in the tenant portal. Replies from
 * the tenant land in the office's real inbox, not here.
 */
function EmailCard({ tenantId, tenantEmail, tenantName, canSend }: { tenantId: string; tenantEmail?: string; tenantName: string; canSend: boolean }) {
  const { showToast } = useToast();
  const [emails, setEmails] = useState<TenantEmail[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    tenantsApi.emails(tenantId)
      .then((rows) => { if (!cancelled) setEmails(rows); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [tenantId]);

  const send = async () => {
    if (sendingRef.current) return;
    if (!subject.trim() || !body.trim()) { showToast('Add a subject and a message.', 'error'); return; }
    sendingRef.current = true;
    setSending(true);
    try {
      const sent = await tenantsApi.sendEmail(tenantId, subject.trim(), body.trim());
      setEmails((prev) => [sent, ...prev]);
      setOpen(false);
      setSubject('');
      setBody('');
      showToast('Email sent and logged.', 'success');
    } catch (err) {
      showToast((err as Error).message || 'Could not send the email.', 'error');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <Card>
      <CardContent className="p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-ink flex items-center gap-2">
            <Mail className="h-4 w-4 text-faint" /> Email correspondence
          </h3>
          {canSend && (
            <Button size="sm" onClick={() => setOpen(true)} disabled={!tenantEmail} title={tenantEmail ? '' : 'No email address on file'}>
              <Send className="h-4 w-4 mr-2" /> Send email
            </Button>
          )}
        </div>

        {!tenantEmail && <p className="text-xs text-warning mb-3">No email address on file for this tenant. Add one to send email.</p>}

        {loading ? (
          <p className="text-sm text-muted">Loading correspondence.</p>
        ) : emails.length === 0 ? (
          <p className="text-sm text-muted">No emails sent to this tenant yet.</p>
        ) : (
          <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
            {emails.map((e) => (
              <div key={e.id} className="border border-line rounded-xl p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium text-ink text-sm">{e.subject}</p>
                  {!e.delivered && <Badge variant="warning" className="flex-shrink-0">Not delivered</Badge>}
                </div>
                <p className="text-sm text-muted whitespace-pre-wrap mt-1">{e.body}</p>
                <p className="text-[11px] text-faint mt-1.5">To {e.toEmail} · {messageWhen(e.createdAt)}</p>
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <Modal isOpen={open} onClose={() => setOpen(false)} title="Email tenant" size="md">
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Sends an email to <span className="font-medium text-ink">{tenantName || 'this tenant'}</span>
            {tenantEmail && <> at <span className="font-medium text-ink">{tenantEmail}</span></>}. A copy is saved here. Their reply goes to your normal inbox.
          </p>
          <TextInput label="Subject" name="emailSubject"
            value={subject} onChange={(e) => setSubject(e.target.value)}
            maxLength={200} placeholder="e.g. About your lease renewal" />
          <TextareaInput label="Message" name="emailBody" rows={8}
            value={body} onChange={(e) => setBody(e.target.value)}
            maxLength={8000} placeholder="Write your message..." className="resize-none" />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={send} disabled={sending || !subject.trim() || !body.trim()}>
              {sending ? 'Sending...' : 'Send email'}
            </Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}
