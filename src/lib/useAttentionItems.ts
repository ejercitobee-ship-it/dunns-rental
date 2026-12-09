import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { depositReturnsApi } from './api';
import { activeLeases, settleMonthWithCredit, leasesOwingMonth, daysUntilLeaseEnd, leaseCoversMonth } from './rent';
import { todayLocalDate } from './utils';
import type { Unit, DepositReturn } from '../types';

// One overdue tenancy: a lease behind on one or more elapsed months this year.
export interface OverdueUnit {
  key: string;
  unitNumber: string;
  tenantNames: string;
  firstTenantId?: string;
  monthlyRent: number;
  months: number;
  total: number;
  propertyName: string;
}

// A deposit deadline or an expiring contract, merged into one list sorted by how
// soon each is due.
export interface TimeSensitiveItem {
  id: string;
  kind: 'deposit' | 'contract';
  name: string;
  place: string;
  days: number;
  amount: number | undefined;
  tenantId?: string;
  endDate?: string;
}

// A vacant unit flattened to a row, with whether a future lease already covers it.
export interface VacantRow {
  id: string;
  propertyName: string;
  unit: Unit;
  leased: boolean;
}

export interface AttentionItems {
  overdueList: OverdueUnit[];
  timeSensitive: TimeSensitiveItem[];
  vacantRows: VacantRow[];
  vacantUnits: Unit[];
  attentionCounts: { money: number; timeSensitive: number; occupancy: number };
  totalAttention: number;
}

/**
 * The shared "needs attention" computation used by both the dashboard Action
 * Center and the Rent Management "Needs attention" tab. Keeping it in one place
 * means the tab and the dashboard can never drift apart: money owed, then
 * time-sensitive deadlines (deposits + expiring contracts), then vacant units.
 */
export function useAttentionItems(): AttentionItems {
  const {
    properties, units, leases, rentPayments, paymentAllocations, getLeaseTenants,
  } = useApp();

  const currentMonth = new Date().getMonth() + 1;
  const currentYear = new Date().getFullYear();

  // Overdue rent as a flat list: one row per overdue tenancy, most owed first.
  const overdueList = useMemo<OverdueUnit[]>(() => {
    const now = new Date();
    const curMonth = now.getMonth() + 1;
    const curYear = now.getFullYear();
    const elapsed = Array.from({ length: curMonth }, (_, i) => i + 1);
    const perLease = new Map<string, { lease: ReturnType<typeof leasesOwingMonth>[number]; months: number; total: number }>();
    for (const month of elapsed) {
      for (const lease of leasesOwingMonth(leases, month, curYear)) {
        if (lease.status === 'ended') continue;
        const s = settleMonthWithCredit(lease, rentPayments, month, curYear, leases, paymentAllocations);
        if (s.status === 'paid') continue;
        let e = perLease.get(lease.id);
        if (!e) { e = { lease, months: 0, total: 0 }; perLease.set(lease.id, e); }
        e.months += 1;
        e.total = Math.round((e.total + s.balance) * 100) / 100;
      }
    }

    const rows: OverdueUnit[] = [];
    for (const { lease, months, total } of perLease.values()) {
      const property = lease.propertyId ? properties.find(p => p.id === lease.propertyId) : undefined;
      const unit = lease.unitId ? units.find(u => u.id === lease.unitId) : undefined;
      const occupants = getLeaseTenants(lease.id);
      rows.push({
        key: lease.id,
        unitNumber: unit?.unitNumber ?? '',
        tenantNames: occupants.map(t => `${t.firstName} ${t.lastName}`).join(', ') || 'Tenant',
        firstTenantId: occupants[0]?.id,
        monthlyRent: lease.monthlyRent || 0,
        months,
        total,
        propertyName: property?.name ?? property?.address ?? 'Unassigned',
      });
    }
    return rows.sort((a, b) => b.total - a.total);
  }, [leases, rentPayments, paymentAllocations, properties, units, getLeaseTenants]);

  // Active fixed-term (contract) leases, soonest expiry first. Month-to-month
  // leases carry no end date and are excluded.
  const expiringSoon = useMemo(() => {
    const today = todayLocalDate();
    return activeLeases(leases)
      .filter(lease => {
        const d = daysUntilLeaseEnd(lease, today);
        return d !== null && d >= 0;
      })
      .map(lease => ({
        lease,
        days: daysUntilLeaseEnd(lease, today) ?? 0,
        property: lease.propertyId ? properties.find(p => p.id === lease.propertyId) : undefined,
        unit: lease.unitId ? units.find(u => u.id === lease.unitId) : undefined,
        occupants: getLeaseTenants(lease.id),
      }))
      .sort((a, b) => a.days - b.days);
  }, [leases, properties, units, getLeaseTenants]);

  // Vacant units: no non-ended lease covers the current month. Units under
  // maintenance / renovation / owner-hold / unrentable are not a listing concern.
  const vacantUnits = useMemo(() => {
    return units
      .filter(u => u.status !== 'maintenance' && u.status !== 'renovation'
        && u.status !== 'owner_hold' && u.status !== 'unrentable')
      .filter(u => {
        const unitLeases = leases.filter(l => l.unitId === u.id && l.status !== 'ended');
        return !unitLeases.some(l => leaseCoversMonth(l, currentMonth, currentYear));
      });
  }, [units, leases, currentMonth, currentYear]);

  // Units vacant now but with a lease starting in the future (not available for
  // a new listing).
  const futureLeaseUnitIds = useMemo(() => {
    const ids = new Set<string>();
    const target = currentYear * 12 + currentMonth;
    for (const u of vacantUnits) {
      const hasUpcoming = leases.some(l =>
        l.unitId === u.id && l.status !== 'ended' && !l.needsReview
        && l.renewalStatus !== 'pending' && l.renewalStatus !== 'rejected'
        && l.renewalStatus !== 'draft' && l.renewalStatus !== 'cancelled'
        && l.startDate && (() => {
          const [y, m] = l.startDate!.split('-').map(Number);
          return y * 12 + m > target;
        })()
      );
      if (hasUpcoming) ids.add(u.id);
    }
    return ids;
  }, [vacantUnits, leases, currentMonth, currentYear]);

  const vacantByProperty = useMemo(() => {
    const groups = new Map<string, { key: string; name: string; units: Unit[] }>();
    for (const u of vacantUnits) {
      const key = u.propertyId ?? 'unassigned';
      const name = properties.find(p => p.id === u.propertyId)?.name ?? 'Unassigned';
      if (!groups.has(key)) groups.set(key, { key, name, units: [] });
      groups.get(key)!.units.push(u);
    }
    return Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [vacantUnits, properties]);

  const vacantRows = useMemo<VacantRow[]>(() =>
    vacantByProperty
      .flatMap(g => g.units.map(u => ({ id: u.id, propertyName: g.name, unit: u, leased: futureLeaseUnitIds.has(u.id) })))
      .sort((a, b) => Number(a.leased) - Number(b.leased)),
  [vacantByProperty, futureLeaseUnitIds]);

  // Deposit returns approaching their statutory deadline.
  const [pendingDeposits, setPendingDeposits] = useState<DepositReturn[]>([]);
  useEffect(() => {
    depositReturnsApi.getAll({ status: 'pending' }).then(setPendingDeposits).catch(() => {});
    depositReturnsApi.getAll({ status: 'processing' }).then(more => {
      setPendingDeposits(prev => [...prev, ...more]);
    }).catch(() => {});
  }, []);

  const urgentDeposits = useMemo(() => {
    const today = todayLocalDate();
    return pendingDeposits
      .filter(dr => {
        const daysLeft = Math.ceil(
          (new Date(dr.deadlineDate + 'T00:00:00').getTime() - new Date(today + 'T00:00:00').getTime()) / (1000 * 60 * 60 * 24)
        );
        return daysLeft <= 14;
      })
      .sort((a, b) => a.deadlineDate.localeCompare(b.deadlineDate));
  }, [pendingDeposits]);

  // Deposit deadlines (within 14 days) and contracts ending within ~90 days,
  // merged and sorted by how soon each is due.
  const timeSensitive = useMemo<TimeSensitiveItem[]>(() => {
    const today = todayLocalDate();
    const deposits: TimeSensitiveItem[] = urgentDeposits.map(dr => ({
      id: `dep-${dr.id}`,
      kind: 'deposit',
      name: dr.tenantName || 'Tenant',
      place: `${dr.propertyName}${dr.unitNumber ? ` · Unit ${dr.unitNumber}` : ''}`,
      days: Math.ceil((new Date(dr.deadlineDate + 'T00:00:00').getTime() - new Date(today + 'T00:00:00').getTime()) / 86400000),
      amount: dr.depositAmount,
      tenantId: dr.tenantId,
      endDate: undefined,
    }));
    const contracts: TimeSensitiveItem[] = expiringSoon
      .filter(r => r.days <= 90)
      .map(r => ({
        id: `con-${r.lease.id}`,
        kind: 'contract',
        name: r.occupants.map(t => `${t.firstName} ${t.lastName}`).join(', ') || 'Tenant',
        place: [r.property?.name ?? r.property?.address, r.unit ? `Unit ${r.unit.unitNumber}` : null].filter(Boolean).join(' · '),
        days: r.days,
        amount: undefined,
        tenantId: r.occupants[0]?.id,
        endDate: r.lease.endDate,
      }));
    return [...deposits, ...contracts].sort((a, b) => a.days - b.days);
  }, [urgentDeposits, expiringSoon]);

  const attentionCounts = {
    money: overdueList.length,
    timeSensitive: timeSensitive.length,
    occupancy: vacantRows.length,
  };
  const totalAttention = attentionCounts.money + attentionCounts.timeSensitive + attentionCounts.occupancy;

  return { overdueList, timeSensitive, vacantRows, vacantUnits, attentionCounts, totalAttention };
}
