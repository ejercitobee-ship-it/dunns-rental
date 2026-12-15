import React, { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Search, Users, Home, DoorOpen, Mail, Phone, Calendar,
  Plus, Trash2, UserPlus, Check, X, ChevronDown, Download, PauseCircle, UserCheck, KeyRound,
} from 'lucide-react';
import { Card, CardContent } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { PageHeader } from '../components/ui/PageHeader';
import { Modal } from '../components/ui/Modal';
import { TextInput, TextareaInput } from '../components/ui/FormField';
import { formatCurrency, formatDate, todayLocalDate, cn, formatPhone } from '../lib/utils';
import { EmailInput } from '../components/ui/EmailInput';
import { ProspectiveTenantsPanel } from '../components/ProspectiveTenantsPanel';
import { tenantsApi, leasesApi } from '../lib/api';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { monthlyRevenue, isLeaseExpiringSoon, leasesOwingMonth, settleMonthWithCredit } from '../lib/rent';
import { tenantDisplayName } from '../lib/tenantName';
import { useTenantFlagMaps, TenantFlags, type TenantFlag } from '../components/TenantFlags';
import type { Lease, LeaseStatus, Property, Unit, Tenant } from '../types';

interface PersonRow {
  key: string;
  /** Set once addTenant succeeds for this row, so a retry after a partial
   * failure reuses the person instead of creating a duplicate. */
  tenantId?: string;
  firstName: string;
  lastName: string;
  preferredName: string;
  email: string;
  phone: string;
}

let personRowSeq = 0;
function createPersonRow(): PersonRow {
  personRowSeq += 1;
  return { key: `person-${personRowSeq}`, firstName: '', lastName: '', preferredName: '', email: '', phone: '' };
}

const emptyTenancyForm = {
  unitId: '',
  leaseType: 'fixed' as 'fixed' | 'month_to_month',
  startDate: '',
  endDate: '',
  monthlyRent: '',
  securityDeposit: '',
  moveInFeePaid: true,
  moveInFeePaidDate: '',
  moveInFeeMethod: '',
  depositAmount: '',
  depositPaid: false,
  depositPaidDate: '',
  depositMethod: '',
  notes: '',
  rentDueDay: '',
};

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

const leaseStatusIcon: Record<LeaseStatus, typeof Check> = {
  active: Check,
  paused: PauseCircle,
  ended: DoorOpen,
};

export function Tenants() {
  const {
    tenants, properties, units, leases, rentPayments, paymentAllocations,
    getLeaseTenants, getTenantLeases, getUnitLease,
    addTenant, addLease,
  } = useApp();
  const { showToast } = useToast();
  const { hasPermission } = useAuth();
  const { flagsFor } = useTenantFlagMaps();
  const canCreateTenant = hasPermission('tenants_create');
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchTerm, setSearchTerm] = useState('');
  // Filter the list to households whose lease is expiring soon. Opens on when
  // the page is reached with ?expiring=1 (from the Dashboard section).
  const [expiringOnly, setExpiringOnly] = useState(searchParams.get('expiring') === '1');
  const today = todayLocalDate();

  const [isAddOpen, setIsAddOpen] = useState(false);
  // Which list we are looking at: current tenants, terminated tenancies, or
  // prospective applicants.
  const [view, setView] = useState<'active' | 'terminated' | 'prospective'>('active');
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Synchronous re-entry guard for handleAddTenancy. isSubmitting (state)
  // only flips the disabled prop after a re-render, so a fast double-click
  // or double-Enter can start a second overlapping submit before that
  // render lands. This ref is set the instant the first submit starts, so
  // the second invocation sees it immediately and bails out.
  const isSubmittingRef = useRef(false);
  const [tenancyForm, setTenancyForm] = useState(emptyTenancyForm);
  const [personRows, setPersonRows] = useState<PersonRow[]>(() => [createPersonRow()]);
  // Invite people with an email to the portal as soon as the tenancy is created,
  // so it's never a forgotten second step. Only those with an email are invited.
  const [inviteOnCreate, setInviteOnCreate] = useState(true);

  const rows = useMemo(() => {
    return tenants.map(tenant => {
      const all = getTenantLeases(tenant.id);
      // The lease to display: the current (active/paused) one, or, for a
      // terminated tenant with no current tenancy, their most recent ended one.
      const current = all.find(l => l.status !== 'ended');
      const ended = current
        ? undefined
        : all.filter(l => l.status === 'ended')
             .sort((a, b) => (b.endDate || b.startDate || '').localeCompare(a.endDate || a.startDate || ''))[0];
      const lease: Lease | undefined = current || ended;
      const property = lease?.propertyId ? properties.find(p => p.id === lease.propertyId) : undefined;
      const unit = lease?.unitId ? units.find(u => u.id === lease.unitId) : undefined;
      const housemates = lease ? getLeaseTenants(lease.id).filter(h => h.id !== tenant.id) : [];
      return { tenant, lease, property, unit, housemates };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenants, leases, properties, units]);

  // One row per household (lease/unit) rather than per person: everyone on the
  // same lease is shown together on a single line. People with no current
  // tenancy each stand alone. Sorted by property then unit. (This replaces the
  // old per-person filteredRows list.)
  interface HouseholdRow {
    key: string;
    lease?: Lease;
    property?: Property;
    unit?: Unit;
    occupants: Tenant[];
  }
  const households = useMemo<HouseholdRow[]>(() => {
    const byLease = new Map<string, HouseholdRow>();
    const singles: HouseholdRow[] = [];
    for (const r of rows) {
      if (r.lease) {
        const g = byLease.get(r.lease.id);
        if (g) g.occupants.push(r.tenant);
        else byLease.set(r.lease.id, { key: r.lease.id, lease: r.lease, property: r.property, unit: r.unit, occupants: [r.tenant] });
      } else {
        singles.push({ key: r.tenant.id, occupants: [r.tenant] });
      }
    }
    const groups = [...byLease.values(), ...singles];
    groups.forEach(g =>
      g.occupants.sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`))
    );
    return groups.sort((a, b) => {
      const an = a.property?.name || '~';
      const bn = b.property?.name || '~';
      if (an !== bn) return an.localeCompare(bn);
      return (a.unit?.unitNumber || '').localeCompare(b.unit?.unitNumber || '');
    });
  }, [rows]);

  // A household is 'terminated' when the lease it shows has ended, 'active' when
  // it has a current lease, or 'unplaced' (no lease) — which sits with active so
  // the terminated tab stays purely former tenants.
  const categoryOf = (g: HouseholdRow): 'active' | 'terminated' | 'unplaced' =>
    g.lease ? (g.lease.status === 'ended' ? 'terminated' : 'active') : 'unplaced';

  const filteredGroups = useMemo(() => {
    // Terminated tab shows only ended tenancies; the current-tenants tab shows
    // everything else (active leases plus not-yet-placed people).
    let list = households.filter(g => {
      const isTerminated = categoryOf(g) === 'terminated';
      return view === 'terminated' ? isTerminated : !isTerminated;
    });
    if (expiringOnly && view === 'active') {
      list = list.filter(g => g.lease && isLeaseExpiringSoon(g.lease, today));
    }
    const q = searchTerm.trim().toLowerCase();
    if (!q) return list;
    return list.filter(g =>
      g.occupants.some(t =>
        `${t.firstName} ${t.lastName}`.toLowerCase().includes(q) ||
        (t.preferredName || '').toLowerCase().includes(q) ||
        (t.tenantNumber || '').toLowerCase().includes(q) ||
        (t.email || '').toLowerCase().includes(q) ||
        (t.phone || '').toLowerCase().includes(q) ||
        (t.notes || '').toLowerCase().includes(q) ||
        (t.emergencyContact?.name || '').toLowerCase().includes(q) ||
        (t.emergencyContact?.phone || '').toLowerCase().includes(q) ||
        (t.emergencyContact?.relationship || '').toLowerCase().includes(q) ||
        (t.address?.line1 || '').toLowerCase().includes(q) ||
        (t.address?.city || '').toLowerCase().includes(q) ||
        (t.address?.state || '').toLowerCase().includes(q) ||
        (t.address?.zip || '').toLowerCase().includes(q)
      ) ||
      (g.property?.name || '').toLowerCase().includes(q) ||
      (g.unit ? `unit ${g.unit.unitNumber}`.toLowerCase().includes(q) : false)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [households, searchTerm, expiringOnly, today, view]);

  interface PropertyGroup {
    propertyId: string;
    propertyName: string;
    households: typeof filteredGroups;
  }
  const propertyGroups = useMemo<PropertyGroup[]>(() => {
    const map = new Map<string, PropertyGroup>();
    for (const g of filteredGroups) {
      const pid = g.property?.id || '__none__';
      const pname = g.property?.name || 'Unassigned';
      let grp = map.get(pid);
      if (!grp) {
        grp = { propertyId: pid, propertyName: pname, households: [] };
        map.set(pid, grp);
      }
      grp.households.push(g);
    }
    return [...map.values()].sort((a, b) => a.propertyName.localeCompare(b.propertyName));
  }, [filteredGroups]);

  const [collapsedProps, setCollapsedProps] = useState<Set<string>>(() => {
    try {
      const raw = sessionStorage.getItem('tenants_collapsed');
      return raw ? new Set(JSON.parse(raw)) : new Set();
    } catch { return new Set(); }
  });
  const toggleProperty = (pid: string) => {
    setCollapsedProps(prev => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid); else next.add(pid);
      sessionStorage.setItem('tenants_collapsed', JSON.stringify([...next]));
      return next;
    });
  };

  const hasActiveSearch = searchTerm.trim().length > 0;
  const isCollapsed = (pid: string) => !hasActiveSearch && collapsedProps.has(pid);

  const highlightMatch = (text: string) => {
    if (!hasActiveSearch || !text) return text;
    const q = searchTerm.trim();
    const idx = text.toLowerCase().indexOf(q.toLowerCase());
    if (idx === -1) return text;
    return (
      <>
        {text.slice(0, idx)}
        <mark className="bg-amber-200/60 text-inherit rounded-sm px-0.5">{text.slice(idx, idx + q.length)}</mark>
        {text.slice(idx + q.length)}
      </>
    );
  };

  // Toggle the expiring-soon filter and keep it in the URL so the view is
  // shareable and survives a refresh.
  const toggleExpiring = () => {
    setExpiringOnly(prev => {
      const next = !prev;
      const params = new URLSearchParams(searchParams);
      if (next) params.set('expiring', '1');
      else params.delete('expiring');
      setSearchParams(params, { replace: true });
      return next;
    });
  };

  // Export active tenants to CSV with rent details for the current month.
  const exportActiveCSV = () => {
    const now = new Date();
    const curMonth = now.getMonth() + 1;
    const curYear = now.getFullYear();
    const owingLeaseIds = new Set(
      leasesOwingMonth(leases, curMonth, curYear).map(l => l.id)
    );

    const csvRows: string[][] = [];
    csvRows.push([
      'Tenant ID', 'Tenant', 'Email', 'Phone', 'Property', 'Unit',
      'Monthly Rent', 'Lease Start', 'Lease End', 'Status',
      `${curMonth}/${curYear} Owed`, `${curMonth}/${curYear} Paid`,
      `${curMonth}/${curYear} Balance`, `${curMonth}/${curYear} Status`,
    ]);

    // Walk active households and emit one row per tenant.
    const activeHouseholds = households.filter(g => categoryOf(g) !== 'terminated');
    for (const group of activeHouseholds) {
      const { lease, property, unit, occupants } = group;
      const propName = property?.name || '';
      const unitNum = unit ? `Unit ${unit.unitNumber}` : '';
      const rent = lease ? formatCurrency(lease.monthlyRent) : '';
      const start = lease?.startDate || '';
      const end = lease?.leaseType === 'month_to_month' ? 'Month to Month' : (lease?.endDate || '');
      const status = lease ? (lease.status === 'active' ? 'Active' : lease.status === 'paused' ? 'Paused' : lease.status) : 'No tenancy';

      // Current month settlement
      let owed = '', paid = '', balance = '', monthStatus = '';
      if (lease && owingLeaseIds.has(lease.id)) {
        const s = settleMonthWithCredit(lease, rentPayments, curMonth, curYear, leases, paymentAllocations);
        owed = formatCurrency(s.due);
        paid = formatCurrency(s.paid);
        balance = formatCurrency(s.balance);
        monthStatus = s.status === 'paid' ? 'Paid' : s.status === 'partial' ? 'Partial' : 'Unpaid';
      } else if (lease) {
        owed = '$0.00';
        paid = '$0.00';
        balance = '$0.00';
        monthStatus = 'N/A';
      }

      for (const t of occupants) {
        csvRows.push([
          t.tenantNumber || '',
          `${t.firstName} ${t.lastName}`,
          t.email || '',
          t.phone || '',
          propName,
          unitNum,
          rent,
          start,
          end,
          status,
          owed,
          paid,
          balance,
          monthStatus,
        ]);
      }
    }

    const escaped = csvRows.map(row =>
      row.map(cell => {
        const s = String(cell);
        return s.includes(',') || s.includes('"') || s.includes('\n')
          ? `"${s.replace(/"/g, '""')}"`
          : s;
      }).join(',')
    ).join('\n');

    const blob = new Blob([escaped], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `active-tenants-${curYear}-${String(curMonth).padStart(2, '0')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };


  const stats = useMemo(() => {
    const totalPeople = tenants.length;
    const housed = rows.filter(r => r.lease?.status === 'active').length;
    const expiringSoon = leases.filter(l => isLeaseExpiringSoon(l, today)).length;
    return {
      totalPeople,
      housed,
      expiringSoon,
      revenue: monthlyRevenue(leases),
    };
  }, [tenants, rows, leases, today]);

  // The "Expiring Soon" cell doubles as a filter: clicking it narrows the list
  // to households whose lease is expiring soon. `?expiring=1` opens it that way
  // (the Dashboard section links here).

  // A unit is free when its current lease has ended. A paused lease still has
  // people living there (paused just means rent collection is on hold), so it
  // stays blocked to avoid double-booking and double-counted revenue.
  //
  // ALSO include units whose current tenant has a scheduled termination (active
  // lease with endDate + endReason set). These appear in the dropdown labelled
  // with the date they free up, so Belle can pre-schedule a replacement tenant.
  const availableUnits = useMemo(() => {
    return units
      .map(unit => {
        const currentLease = getUnitLease(unit.id);
        const property = properties.find(p => p.id === unit.propertyId);
        if (!currentLease) {
          // Fully free right now.
          return { unit, property, leavingDate: undefined as string | undefined };
        }
        // Scheduled termination: active lease with a future end date + reason.
        if (currentLease.status === 'active' && currentLease.endDate && currentLease.endReason) {
          return { unit, property, leavingDate: currentLease.endDate };
        }
        // Occupied (active or paused, no scheduled termination) — blocked.
        return null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [units, leases, properties]);

  const resetTenancyModal = () => {
    setTenancyForm(emptyTenancyForm);
    setPersonRows([createPersonRow()]);
    setInviteOnCreate(true);
  };

  const closeTenancyModal = () => {
    setIsAddOpen(false);
    resetTenancyModal();
  };

  const updatePersonRow = (key: string, patch: Partial<PersonRow>) => {
    setPersonRows(prev => prev.map(row => (row.key === key ? { ...row, ...patch } : row)));
  };

  const addPersonRow = () => {
    setPersonRows(prev => [...prev, createPersonRow()]);
  };

  const removePersonRow = (key: string) => {
    setPersonRows(prev => prev.filter(row => row.key !== key));
  };

  const handleUnitChange = (unitId: string) => {
    const unit = units.find(u => u.id === unitId);
    const avail = availableUnits.find(a => a.unit.id === unitId);
    setTenancyForm(prev => ({
      ...prev,
      unitId,
      // Prefill the unit's listed rent as a starting point, but never
      // overwrite a value the user already typed in.
      monthlyRent: prev.monthlyRent || (unit ? String(unit.monthlyRent) : ''),
      // When picking a unit with a scheduled termination, auto-fill the start
      // date to the day the current tenant leaves so the new lease begins when
      // the old one ends. The user can still adjust it.
      startDate: avail?.leavingDate && !prev.startDate ? avail.leavingDate : prev.startDate,
    }));
  };

  const handleAddTenancy = async (e: React.FormEvent) => {
    e.preventDefault();
    // Bail out immediately if a submit is already in flight. This check has
    // to happen synchronously, before any state update, or a fast
    // double-click/double-Enter can slip a second invocation through while
    // both read the same personRows snapshot (no tenantId yet on either
    // read) and both call addTenant for the same person.
    if (isSubmittingRef.current) return;

    const unit = units.find(u => u.id === tenancyForm.unitId);
    if (!unit) {
      showToast('Please choose a unit.', 'error');
      return;
    }

    // If the unit has a current tenant leaving on a scheduled date, the new
    // lease must start on or after that date to avoid overlap.
    const avail = availableUnits.find(a => a.unit.id === unit.id);
    if (avail?.leavingDate) {
      if (!tenancyForm.startDate) {
        showToast(`This unit is occupied until ${formatDate(avail.leavingDate)}. Please set a start date on or after that.`, 'error');
        return;
      }
      if (tenancyForm.startDate < avail.leavingDate) {
        showToast(`Start date must be on or after ${formatDate(avail.leavingDate)} (current tenant's move-out date).`, 'error');
        return;
      }
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      // Create each person who doesn't already have an id from a previous,
      // partially failed attempt. Reusing ids on retry means a failed
      // addLease call never leaves duplicate people behind.
      const nextRows = [...personRows];
      for (let i = 0; i < nextRows.length; i++) {
        const row = nextRows[i];
        if (row.tenantId) continue;
        const created = await addTenant({
          firstName: row.firstName.trim(),
          lastName: row.lastName.trim(),
          preferredName: row.preferredName.trim() || undefined,
          email: row.email.trim() || undefined,
          phone: row.phone.trim() || undefined,
        });
        nextRows[i] = { ...row, tenantId: created.id };
        setPersonRows([...nextRows]);
      }

      const tenantIds = nextRows.map(row => row.tenantId).filter((id): id is string => !!id);

      const feeAmount = tenancyForm.securityDeposit ? Number(tenancyForm.securityDeposit) : 0;
      const newLease = await addLease({
        unitId: unit.id,
        propertyId: unit.propertyId,
        leaseType: tenancyForm.leaseType,
        startDate: tenancyForm.startDate || undefined,
        endDate: tenancyForm.leaseType === 'month_to_month' ? undefined : (tenancyForm.endDate || undefined),
        monthlyRent: Number(tenancyForm.monthlyRent) || 0,
        securityDeposit: feeAmount || undefined,
        moveInFeePaid: tenancyForm.moveInFeePaid,
        depositAmount: tenancyForm.depositAmount ? Number(tenancyForm.depositAmount) : 0,
        depositPaid: tenancyForm.depositPaid,
        depositPaidDate: tenancyForm.depositPaidDate || undefined,
        depositMethod: tenancyForm.depositMethod || undefined,
        rentDueDay: tenancyForm.rentDueDay ? Number(tenancyForm.rentDueDay) : undefined,
        status: 'active',
        notes: tenancyForm.notes.trim() || undefined,
        tenantIds,
        // A brand new tenancy starts with no pause history; the server
        // stamps this list itself from then on.
        pauses: [],
      });

      // When the fee is marked "already paid" with a date, record it properly:
      // income row + receipt + audit log. Best-effort; the tenancy is already
      // created, so a failed recording can be retried from the tenant profile.
      if (tenancyForm.moveInFeePaid && feeAmount > 0 && tenancyForm.moveInFeePaidDate) {
        try {
          await leasesApi.recordMoveInFee(newLease.id, {
            amount: feeAmount,
            paidDate: tenancyForm.moveInFeePaidDate,
            method: tenancyForm.moveInFeeMethod || undefined,
          });
        } catch { /* the tenancy is safe; fee can be recorded from profile */ }
      }

      // Best-effort portal invites right after the tenancy exists, so onboarding
      // is one step. Only people with an email are invited; a failed invite
      // never fails the tenancy (it can be re-sent from the profile).
      let invited = 0;
      if (inviteOnCreate) {
        for (const row of nextRows) {
          if (!row.tenantId || !row.email.trim()) continue;
          try { await tenantsApi.invite(row.tenantId); invited += 1; } catch { /* re-send from profile */ }
        }
      }

      showToast(
        invited > 0
          ? `Tenancy added. Portal invite sent to ${invited} ${invited === 1 ? 'tenant' : 'tenants'}.`
          : 'Tenancy added.',
        'success'
      );
      closeTenancyModal();
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };


  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="People"
        title="Tenants"
        actions={
          <div className="flex gap-2 w-full sm:w-auto flex-wrap">
            {view === 'active' && (
              <Button variant="outline" onClick={exportActiveCSV} className="w-full sm:w-auto">
                <Download className="h-4 w-4 mr-2" />
                Export CSV
              </Button>
            )}
            {canCreateTenant && view === 'active' && (
              <Button onClick={() => setIsAddOpen(true)} className="w-full sm:w-auto">
                <Plus className="h-4 w-4 mr-2" />
                Add Tenancy
              </Button>
            )}
          </div>
        }
      />

      {/* Current tenants vs terminated tenancies vs prospective applicants */}
      <div className="rounded-xl border border-line bg-surface p-1 inline-flex -mt-2">
        {([['active', 'Current tenants'], ['terminated', 'Terminated'], ['prospective', 'Prospective']] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setView(key)}
            className={cn(
              'px-4 py-2 rounded-lg text-sm font-medium transition-all',
              view === key ? 'bg-primary text-white shadow-sm' : 'text-muted hover:text-ink'
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {view === 'prospective' ? (
        <ProspectiveTenantsPanel canCreate={canCreateTenant} />
      ) : (
      <>
      {/* Stats (current tenants only — expiry/revenue don't apply to former tenants).
          A deep evergreen strip matching the dashboard hero; the Expiring Soon
          cell stays clickable to filter the list. */}
      {view === 'active' && (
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
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Total people</p>
            <p className="font-display text-[26px] leading-none font-semibold text-white tnum mt-1.5">{stats.totalPeople}</p>
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Housed</p>
            <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: '#8ee6b0' }}>{stats.housed}</p>
          </div>
          {(() => {
            const active = expiringOnly;
            const clickable = stats.expiringSoon > 0 || expiringOnly;
            const cell = (
              <>
                <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Expiring soon</p>
                <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: stats.expiringSoon > 0 ? '#f1b06a' : '#ffffff' }}>{stats.expiringSoon}</p>
                <span className="mt-1.5 block text-[11px] text-white/50">
                  {active ? 'Filtering · click to clear' : clickable ? 'Click to filter' : 'None expiring'}
                </span>
              </>
            );
            return clickable ? (
              <button
                type="button"
                onClick={toggleExpiring}
                className={cn(
                  'text-left -m-2 p-2 rounded-xl transition-colors',
                  active ? 'bg-white/10 ring-1 ring-[#f1b06a]/60' : 'hover:bg-white/5'
                )}
              >
                {cell}
              </button>
            ) : (
              <div>{cell}</div>
            );
          })()}
          <div>
            <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Monthly revenue</p>
            <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: '#e8cf9a' }}>{formatCurrency(stats.revenue)}</p>
          </div>
        </div>
      </div>
      )}

      {/* Search */}
      <div className="flex flex-col sm:flex-row gap-3 items-center">
        <div className="relative flex-1 w-full">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-faint" />
          <input
            type="text"
            placeholder="Search by name, email, or phone..."
            className="w-full pl-10 pr-4 py-2 border border-line rounded-lg bg-surface text-sm text-ink placeholder:text-faint focus:outline-none focus:ring-2 focus:ring-primary/10 focus:border-primary-line"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
        {expiringOnly && (
          <button
            type="button"
            onClick={toggleExpiring}
            className="flex-shrink-0 inline-flex items-center gap-1.5 text-sm text-primary border border-primary/30 bg-primary-soft rounded-lg px-3 py-2"
          >
            <Calendar className="h-4 w-4" />
            Showing leases expiring soon
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* People table */}
      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto sm:overflow-visible">
            <table className="w-full min-w-[860px] sm:min-w-0">
              <thead>
                <tr className="border-b border-line bg-canvas/60">
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Household</th>
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Property & Unit</th>
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Contact</th>
                  <th className="text-left py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Lease Term</th>
                  <th className="text-right py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Rent</th>
                  <th className="text-center py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider">Status</th>
                </tr>
              </thead>
              <tbody>
                {propertyGroups.map(pg => {
                  const collapsed = isCollapsed(pg.propertyId);
                  const totalRent = pg.households.reduce((s, h) => s + (h.lease?.monthlyRent || 0), 0);
                  return (
                    <React.Fragment key={pg.propertyId}>
                      {propertyGroups.length > 1 && (
                        <tr
                          className="bg-canvas border-b border-line cursor-pointer select-none"
                          onClick={() => toggleProperty(pg.propertyId)}
                        >
                          <td colSpan={6} className="py-2.5 px-4">
                            <div className="flex items-center gap-2">
                              <ChevronDown className={cn('h-4 w-4 text-muted transition-transform', collapsed && '-rotate-90')} />
                              <Home className="h-4 w-4 text-primary" />
                              <span className="font-semibold text-ink text-sm">{pg.propertyName}</span>
                              <span className="text-xs text-muted">
                                {pg.households.length} {pg.households.length === 1 ? 'household' : 'households'}
                                {totalRent > 0 ? ` · ${formatCurrency(totalRent)}/mo` : ''}
                              </span>
                            </div>
                          </td>
                        </tr>
                      )}
                      {!collapsed && pg.households.map(({ key, lease, property, unit, occupants }) => (
                        <tr
                          key={key}
                          onClick={() => navigate(`/tenants/${occupants[0].id}`)}
                          className="border-b border-line last:border-0 hover:bg-black/[0.02] cursor-pointer align-top"
                        >
                          <td className="py-4 px-4">
                            <div className="flex items-start gap-3">
                              <div className="w-10 h-10 rounded-full bg-primary-soft flex items-center justify-center flex-shrink-0">
                                {occupants.length > 1 ? (
                                  <Users className="h-4 w-4 text-primary" />
                                ) : (
                                  <span className="font-semibold text-primary text-sm">
                                    {occupants[0].firstName[0]}{occupants[0].lastName[0]}
                                  </span>
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap gap-x-1.5">
                                  {occupants.map((t, i) => (
                                    <span key={t.id} className="whitespace-nowrap inline-flex items-center gap-0.5">
                                      <Link
                                        to={`/tenants/${t.id}`}
                                        onClick={(e) => e.stopPropagation()}
                                        className="font-medium text-ink hover:text-primary"
                                      >
                                        {highlightMatch(tenantDisplayName(t))}
                                      </Link>
                                      {t.tenantNumber && (
                                        <span className="text-[11px] text-faint font-medium">{t.tenantNumber}</span>
                                      )}
                                      {t.verified ? (
                                        <span title="Signed in to the portal" aria-label="Signed in to the portal" className="inline-flex">
                                          <UserCheck className="h-3.5 w-3.5 text-positive" aria-hidden="true" />
                                        </span>
                                      ) : t.hasLogin ? (
                                        <span title="Has a portal login, not signed in yet" aria-label="Has a portal login, not signed in yet" className="inline-flex">
                                          <KeyRound className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
                                        </span>
                                      ) : null}{i < occupants.length - 1 ? ',' : ''}
                                    </span>
                                  ))}
                                </div>
                                {occupants.length > 1 && (
                                  <p className="text-xs text-muted mt-0.5">{occupants.length} housemates</p>
                                )}
                              </div>
                            </div>
                          </td>

                          <td className="py-4 px-4">
                            {(() => {
                              const propLabel = property?.name || lease?.endedPropertyLabel;
                              const unitLabel = unit ? `Unit ${unit.unitNumber}` : lease?.endedUnitLabel;
                              return propLabel || unitLabel ? (
                                <div className="space-y-1">
                                  <div className="flex items-center gap-2 text-sm text-ink">
                                    <Home className="h-3.5 w-3.5 text-faint" />
                                    <span>{propLabel ? highlightMatch(propLabel) : '—'}</span>
                                  </div>
                                  <div className="flex items-center gap-2 text-sm text-muted">
                                    <DoorOpen className="h-3.5 w-3.5 text-faint" />
                                    <span>{unitLabel ? highlightMatch(unitLabel) : '—'}</span>
                                  </div>
                                </div>
                              ) : (
                                <span className="text-sm text-faint">—</span>
                              );
                            })()}
                          </td>

                          <td className="py-4 px-4">
                            {occupants.length === 1 ? (
                              <div className="space-y-1">
                                <div className="flex items-center gap-2 text-sm text-muted">
                                  <Mail className="h-3 w-3 text-faint" />
                                  <span className="truncate">{occupants[0].email ? highlightMatch(occupants[0].email) : '—'}</span>
                                </div>
                                <div className="flex items-center gap-2 text-sm text-muted">
                                  <Phone className="h-3 w-3 text-faint" />
                                  <span>{occupants[0].phone ? highlightMatch(formatPhone(occupants[0].phone)) : '—'}</span>
                                </div>
                              </div>
                            ) : (
                              <span className="text-sm text-muted">{occupants.length} people</span>
                            )}
                          </td>

                          <td className="py-4 px-4">
                            {lease?.startDate || lease?.endDate ? (
                              <span className="text-sm text-ink">
                                {lease?.startDate ? formatDate(lease.startDate) : '—'} to {lease?.endDate ? formatDate(lease.endDate) : '—'}
                              </span>
                            ) : (
                              <span className="text-sm text-faint">—</span>
                            )}
                          </td>

                          <td className="py-4 px-4 text-right">
                            {lease ? (
                              <p className="font-semibold text-ink tnum">{formatCurrency(lease.monthlyRent)}</p>
                            ) : (
                              <span className="text-sm text-faint">—</span>
                            )}
                          </td>

                          <td className="py-4 px-4 text-center">
                            {lease ? (
                              lease.needsReview ? (
                                <Badge variant="warning">Pending review</Badge>
                              ) : (
                                <div className="inline-flex flex-col items-center gap-1">
                                  {(() => {
                                    const StatusIcon = leaseStatusIcon[lease.status];
                                    return (
                                      <Badge
                                        variant={leaseStatusBadge[lease.status]}
                                        title={leaseStatusLabel[lease.status]}
                                        aria-label={leaseStatusLabel[lease.status]}
                                        className="px-1.5 py-1"
                                      >
                                        <StatusIcon className="h-3.5 w-3.5" />
                                      </Badge>
                                    );
                                  })()}
                                  {lease.status !== 'ended' && lease.startDate && lease.startDate > today && (
                                    <Badge variant="default">Moving in {formatDate(lease.startDate)}</Badge>
                                  )}
                                  {lease.status !== 'ended' && lease.endDate && lease.endReason && (
                                    <Badge variant="warning">Leaving {formatDate(lease.endDate)}</Badge>
                                  )}
                                  {lease.status === 'ended' && lease.endReason && (
                                    <span className="text-[11px] text-muted max-w-[160px] truncate" title={lease.endReason}>
                                      {lease.endReason}
                                    </span>
                                  )}
                                  {(() => {
                                    // Collections/notice chips (Judgment, 5 Day, Pre 5 Day, Payment
                                    // plan) for any housemate. Paused and move-out are already shown
                                    // by this column, so drop them to avoid a duplicate chip.
                                    const seen = new Set<string>();
                                    const flags: TenantFlag[] = [];
                                    for (const occ of occupants) {
                                      for (const f of flagsFor(occ.id, lease)) {
                                        if (f.key === 'paused' || f.key === 'moveout') continue;
                                        if (seen.has(f.key)) continue;
                                        seen.add(f.key);
                                        flags.push(f);
                                      }
                                    }
                                    return flags.length > 0 ? (
                                      <TenantFlags flags={flags} iconOnly className="justify-center" />
                                    ) : null;
                                  })()}
                                </div>
                              )
                            ) : (
                              <Badge variant="outline">No tenancy</Badge>
                            )}
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {filteredGroups.length === 0 && (
            <div className="text-center py-16">
              <Users className="h-10 w-10 mx-auto text-faint mb-3" />
              <h3 className="font-medium text-ink">
                {view === 'terminated' ? 'No terminated tenancies' : 'No people found'}
              </h3>
              <p className="text-sm text-muted mt-1">
                {view === 'terminated'
                  ? searchTerm
                    ? 'Try adjusting your search.'
                    : 'Tenancies you terminate will appear here.'
                  : expiringOnly
                    ? 'No leases are expiring in the next 60 days.'
                    : 'Try adjusting your search.'}
              </p>
            </div>
          )}
        </CardContent>
      </Card>
      </>
      )}

      {/* Add Tenancy modal: pick a unit, set the rent once, add one or more people.
          The backdrop click and header X both call onClose directly and aren't
          gated by isSubmitting the way the in-form Cancel button is, so while a
          submit is in flight this is a no-op: otherwise addLease could still
          resolve and silently create a lease after the user thought they'd
          cancelled, and the abandoned closure's setPersonRows call could
          clobber whatever the user typed after reopening the modal. */}
      <Modal
        isOpen={isAddOpen}
        onClose={isSubmitting ? () => {} : closeTenancyModal}
        title="Add Tenancy"
        size="xl"
      >
        <form onSubmit={handleAddTenancy} className="space-y-6">
          <div className="space-y-4">
            <h3 className="font-semibold text-ink">The tenancy</h3>

            <div>
              <label className="block text-sm font-medium text-ink mb-1.5">Unit *</label>
              <select
                required
                className="w-full px-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                value={tenancyForm.unitId}
                onChange={(e) => handleUnitChange(e.target.value)}
              >
                <option value="">Select a unit</option>
                {availableUnits.map(({ unit, property, leavingDate }) => (
                  <option key={unit.id} value={unit.id}>
                    {property ? `${property.name}, Unit ${unit.unitNumber}` : `Unit ${unit.unitNumber}`}
                    {leavingDate ? ` (available ${leavingDate})` : ''}
                  </option>
                ))}
              </select>
              {availableUnits.length === 0 && (
                <p className="text-xs text-muted mt-1.5">No units are free right now. Every unit already has an active tenancy.</p>
              )}
              {tenancyForm.unitId && availableUnits.find(a => a.unit.id === tenancyForm.unitId)?.leavingDate && (
                <p className="text-xs text-amber-600 mt-1.5">
                  This unit has a tenant leaving on {formatDate(availableUnits.find(a => a.unit.id === tenancyForm.unitId)!.leavingDate!)}.
                  The new lease must start on or after that date.
                </p>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-ink mb-1.5">Lease Type</label>
              <div className="flex rounded-lg border border-line overflow-hidden">
                <button
                  type="button"
                  onClick={() => setTenancyForm({ ...tenancyForm, leaseType: 'fixed', endDate: tenancyForm.endDate })}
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
              <TextInput
                label="Start Date"
                type="date"
                value={tenancyForm.startDate}
                onChange={(e) => setTenancyForm({ ...tenancyForm, startDate: e.target.value })}
              />
              {tenancyForm.leaseType === 'fixed' && (
                <TextInput
                  label="End Date"
                  type="date"
                  value={tenancyForm.endDate}
                  onChange={(e) => setTenancyForm({ ...tenancyForm, endDate: e.target.value })}
                />
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <TextInput
                label="Monthly Rent"
                required
                type="number"
                min={0}
                step="0.01"
                value={tenancyForm.monthlyRent}
                onChange={(e) => setTenancyForm({ ...tenancyForm, monthlyRent: e.target.value })}
                placeholder="0.00"
              />
              <div>
                <label className="block text-sm font-medium text-ink mb-1.5">Move-In Fee</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  className="w-full px-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                  value={tenancyForm.securityDeposit}
                  onChange={(e) => setTenancyForm({ ...tenancyForm, securityDeposit: e.target.value })}
                  placeholder="0.00"
                />
                <label className="mt-2 flex items-center gap-2 text-sm text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-line-strong"
                    checked={tenancyForm.moveInFeePaid}
                    onChange={(e) => setTenancyForm({ ...tenancyForm, moveInFeePaid: e.target.checked, ...(!e.target.checked ? {} : { moveInFeePaidDate: tenancyForm.moveInFeePaidDate || todayLocalDate() }) })}
                  />
                  Move-in fee already paid
                </label>
                {tenancyForm.moveInFeePaid && tenancyForm.securityDeposit && (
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
                {!tenancyForm.moveInFeePaid && tenancyForm.securityDeposit && (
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
            </div>

            <div className="grid grid-cols-2 gap-4">
              <TextInput
                label="Rent Due Day"
                type="number"
                min={1}
                max={31}
                value={tenancyForm.rentDueDay}
                onChange={(e) => setTenancyForm({ ...tenancyForm, rentDueDay: e.target.value })}
                placeholder="Global default"
                hint="Leave blank to use the global setting from Settings."
              />
            </div>

            <TextareaInput
              label="Notes"
              rows={2}
              value={tenancyForm.notes}
              onChange={(e) => setTenancyForm({ ...tenancyForm, notes: e.target.value })}
              placeholder="Any additional notes..."
            />
          </div>

          <hr className="border-line" />

          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-ink">The people</h3>
              <button
                type="button"
                onClick={addPersonRow}
                className="text-sm font-medium text-primary hover:text-primary-hover flex items-center gap-1.5"
              >
                <UserPlus className="h-4 w-4" />
                Add another person
              </button>
            </div>

            {personRows.map((row, index) => (
              <div key={row.key} className="border border-line rounded-lg p-4 space-y-3 relative">
                {index > 0 && (
                  <button
                    type="button"
                    onClick={() => removePersonRow(row.key)}
                    className="absolute top-3 right-3 p-1 text-faint hover:text-danger hover:bg-danger-soft rounded transition-colors"
                    title="Remove person"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <p className="eyebrow">Person {index + 1}</p>
                <div className="grid grid-cols-2 gap-4">
                  <TextInput
                    label="First Name"
                    required
                    value={row.firstName}
                    onChange={(e) => updatePersonRow(row.key, { firstName: e.target.value })}
                  />
                  <TextInput
                    label="Last Name"
                    required
                    value={row.lastName}
                    onChange={(e) => updatePersonRow(row.key, { lastName: e.target.value })}
                  />
                </div>
                <TextInput
                  label="Preferred Name"
                  placeholder="What they go by, if different"
                  value={row.preferredName}
                  onChange={(e) => updatePersonRow(row.key, { preferredName: e.target.value })}
                />
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-ink mb-1.5">Email</label>
                    <EmailInput
                      className="w-full px-3 py-2 border border-line rounded-lg bg-surface focus:outline-none focus:ring-2 focus:ring-primary/10"
                      value={row.email}
                      onChange={(e) => updatePersonRow(row.key, { email: e.target.value })}
                    />
                  </div>
                  <TextInput
                    label="Phone"
                    type="tel"
                    value={formatPhone(row.phone)}
                    onChange={(e) => updatePersonRow(row.key, { phone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                  />
                </div>
              </div>
            ))}
          </div>

          <label className="flex items-start gap-2.5 rounded-lg border border-line p-3 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={inviteOnCreate}
              onChange={(e) => setInviteOnCreate(e.target.checked)}
            />
            <span className="text-sm text-ink">
              Invite to the tenant portal now
              <span className="block text-xs text-muted">Emails a set-password link to anyone above with an email address.</span>
            </span>
          </label>

          <div className="flex gap-3 pt-2">
            <Button type="button" variant="outline" className="flex-1" onClick={closeTenancyModal} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button type="submit" className="flex-1" disabled={isSubmitting}>
              {isSubmitting ? 'Saving...' : 'Add Tenancy'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
