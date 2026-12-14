import { useMemo, useState } from 'react';
import {
  Download, ClipboardList, AlertTriangle, Building2,
  DollarSign, TrendingDown, TrendingUp, Wrench,
  ChevronDown, ShieldCheck, CheckCircle2,
} from 'lucide-react';
import { runBooksHealth, booksAllClear } from '../lib/booksHealth';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { PageHeader } from '../components/ui/PageHeader';
import { CHART_TOOLTIP, CHART_AXIS, CHART_GRID, INCOME_COLOR, EXPENSE_COLOR } from '../components/ui/chartConstants';
import { Badge } from '../components/ui/Badge';
import { formatCurrency, formatDate, getMonthName, cn } from '../lib/utils';
import { useApp } from '../context/AppContext';
import { activeLeases, monthlyRevenue, settleMonthWithCredit, leaseCoversMonth, vacancyLossForYear, type MonthSettlement } from '../lib/rent';
import {
  expenseCategoryLabel, expensesByCategory, expensesByTier,
  EXPENSE_TIERS, propertyFinancials, maintenanceCosts,
  monthlyBreakdown, incomeSourceLabel, rentCollected, otherIncome,
  type DateRange, periodToDateRange,
} from '../lib/financials';
import { TransactionDrillDown } from '../components/TransactionDrillDown';
import { isWorkComplete } from '../lib/maintenance';
import type { Lease, Tenant, Expense } from '../types';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer,
} from 'recharts';

const COLORS = [
  '#24503f', '#2c7a58', '#97671c', '#a23429', '#7e8b83',
  '#5b6abf', '#c2553a', '#3a8a6e', '#8b6f47', '#6b4c8a',
];

// ---------------------------------------------------------------------------
// Shared filter bar
// ---------------------------------------------------------------------------

function useReportFilters() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [scope, setScope] = useState<'year' | 'quarter' | 'month'>('year');
  const [quarter, setQuarter] = useState(Math.floor(now.getMonth() / 3) + 1);
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [propertyFilter, setPropertyFilter] = useState('all');

  const range: DateRange = useMemo(
    () => periodToDateRange(scope, year, quarter, month),
    [scope, year, quarter, month],
  );

  const availableYears = useMemo(() => {
    const s = new Set<number>();
    for (let y = 2020; y <= now.getFullYear() + 1; y++) s.add(y);
    return Array.from(s).sort((a, b) => b - a);
  }, []);

  return { year, setYear, scope, setScope, quarter, setQuarter, month, setMonth,
           propertyFilter, setPropertyFilter, range, availableYears };
}

const selectCls = 'px-3 py-2 border border-line rounded-lg text-sm bg-surface text-ink focus:outline-none focus:ring-2 focus:ring-primary/10';

interface FilterBarProps {
  f: ReturnType<typeof useReportFilters>;
  properties: { id: string; name: string }[];
  onExport?: () => void;
  exportLabel?: string;
}

function FilterBar({ f, properties, onExport, exportLabel }: FilterBarProps) {
  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3 rounded-xl border border-line bg-surface p-4">
      <div>
        <label className="block text-xs text-muted mb-1">Period</label>
        <select value={f.scope} onChange={e => f.setScope(e.target.value as 'year' | 'quarter' | 'month')} className={selectCls}>
          <option value="year">Year</option>
          <option value="quarter">Quarter</option>
          <option value="month">Month</option>
        </select>
      </div>
      <div>
        <label className="block text-xs text-muted mb-1">Year</label>
        <select value={f.year} onChange={e => f.setYear(Number(e.target.value))} className={selectCls}>
          {f.availableYears.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>
      {f.scope === 'quarter' && (
        <div>
          <label className="block text-xs text-muted mb-1">Quarter</label>
          <select value={f.quarter} onChange={e => f.setQuarter(Number(e.target.value))} className={selectCls}>
            <option value={1}>Q1</option><option value={2}>Q2</option>
            <option value={3}>Q3</option><option value={4}>Q4</option>
          </select>
        </div>
      )}
      {f.scope === 'month' && (
        <div>
          <label className="block text-xs text-muted mb-1">Month</label>
          <select value={f.month} onChange={e => f.setMonth(Number(e.target.value))} className={selectCls}>
            {Array.from({ length: 12 }, (_, i) => (
              <option key={i + 1} value={i + 1}>{getMonthName(i + 1)}</option>
            ))}
          </select>
        </div>
      )}
      <div>
        <label className="block text-xs text-muted mb-1">Property</label>
        <select value={f.propertyFilter} onChange={e => f.setPropertyFilter(e.target.value)} className={selectCls}>
          <option value="all">All Properties</option>
          {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      {onExport && (
        <Button variant="outline" size="sm" onClick={onExport} className="mb-0.5">
          <Download className="h-4 w-4 mr-1.5" />{exportLabel || 'Export CSV'}
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Report tabs
// ---------------------------------------------------------------------------

type ReportTab = 'overview' | 'income' | 'expenses' | 'profitability' | 'maintenance' | 'books';

/** One row of the rent roll: a single active lease and this month's settlement. */
interface RentRollRow {
  lease: Lease;
  property: string;
  unit: string;
  occupants: Tenant[];
  rent: number;
  leaseEnd?: string;
  settlement: MonthSettlement | null;
}

// ---------------------------------------------------------------------------
// Collapsible section helper
// ---------------------------------------------------------------------------

function Section({ id, title, icon: Icon, badge, collapsed, toggle, children }: {
  id: string;
  title: string;
  icon: typeof DollarSign;
  badge?: React.ReactNode;
  collapsed: Set<string>;
  toggle: (key: string) => void;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="cursor-pointer select-none" onClick={() => toggle(id)}>
        <CardTitle className="flex items-center gap-2.5">
          <ChevronDown className={cn('h-4 w-4 text-muted transition-transform', collapsed.has(id) && '-rotate-90')} />
          <span className="w-10 h-10 rounded-xl bg-primary-soft text-primary grid place-items-center shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]">
            <Icon className="h-[20px] w-[20px]" />
          </span>
          <span className="flex-1">{title}</span>
          {badge}
        </CardTitle>
      </CardHeader>
      {!collapsed.has(id) && <CardContent>{children}</CardContent>}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Reports page
// ---------------------------------------------------------------------------

export function Reports() {
  const { properties, units, leases, tenants, rentPayments, expenses, incomes, maintenance, paymentAllocations, lateFees, getLeaseTenants } = useApp();
  const [tab, setTab] = useState<ReportTab>('overview');
  const f = useReportFilters();

  // Collapsed sections
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try { const raw = sessionStorage.getItem('reports_collapsed'); return raw ? new Set(JSON.parse(raw)) : new Set(); }
    catch { return new Set(); }
  });
  const toggle = (key: string) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    sessionStorage.setItem('reports_collapsed', JSON.stringify([...next]));
    return next;
  });

  // Drilldown state
  const [drillTitle, setDrillTitle] = useState('');
  const [drillExpenses, setDrillExpenses] = useState<Expense[]>([]);
  const [drillOpen, setDrillOpen] = useState(false);

  const openDrill = (title: string, exps: Expense[]) => {
    setDrillTitle(title);
    setDrillExpenses(exps);
    setDrillOpen(true);
  };

  const propertyName = (id?: string) => properties.find(p => p.id === id)?.name || '—';
  const unitNumber = (id?: string) => units.find(u => u.id === id)?.unitNumber || '—';
  const tenantName = (id?: string) => {
    const t = tenants.find(x => x.id === id);
    return t ? `${t.preferredName || t.firstName} ${t.lastName}` : '';
  };

  // Books Health: deterministic reconciliation checks over the selected year.
  const booksChecks = useMemo(
    () => runBooksHealth({ rentPayments, paymentAllocations, lateFees, incomes, year: f.year }),
    [rentPayments, paymentAllocations, lateFees, incomes, f.year],
  );
  const booksClear = booksAllClear(booksChecks);

  // Filter data by property when selected.
  const filteredExpenses = useMemo(() =>
    f.propertyFilter === 'all' ? expenses : expenses.filter(e => e.propertyId === f.propertyFilter),
    [expenses, f.propertyFilter]);

  const filteredIncomes = useMemo(() =>
    f.propertyFilter === 'all' ? incomes : incomes.filter(i => i.propertyId === f.propertyFilter),
    [incomes, f.propertyFilter]);

  const filteredPayments = useMemo(() => {
    if (f.propertyFilter === 'all') return rentPayments;
    const leaseIds = new Set(leases.filter(l => l.propertyId === f.propertyFilter).map(l => l.id));
    return rentPayments.filter(p => leaseIds.has(p.leaseId));
  }, [rentPayments, leases, f.propertyFilter]);

  // ── Overview tab ───────────────────────────────────────────────────
  const now = new Date();
  const currentMonth = now.getMonth() + 1;
  const currentYear = now.getFullYear();

  const rentRoll = useMemo<RentRollRow[]>(() => {
    return activeLeases(leases)
      .map(lease => {
        const covers = leaseCoversMonth(lease, currentMonth, currentYear);
        return {
          lease,
          property: propertyName(lease.propertyId),
          unit: unitNumber(lease.unitId),
          occupants: getLeaseTenants(lease.id),
          rent: lease.monthlyRent || 0,
          leaseEnd: lease.endDate,
          settlement: covers ? settleMonthWithCredit(lease, rentPayments, currentMonth, currentYear, leases, paymentAllocations) : null,
        };
      })
      .sort((a, b) => a.property.localeCompare(b.property));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leases, rentPayments, paymentAllocations, properties, units, getLeaseTenants, currentMonth, currentYear]);

  const totals = useMemo(() => {
    const scheduled = monthlyRevenue(leases);
    const collected = rentPayments
      .filter(p => p.status === 'paid' && p.month === currentMonth && p.year === currentYear && p.type !== 'credit')
      .reduce((s, p) => s + p.amount, 0);
    const outstanding = rentRoll.reduce((s, r) => s + (r.settlement?.balance || 0), 0);
    return { scheduled, collected, outstanding };
  }, [leases, rentPayments, rentRoll, currentMonth, currentYear]);

  const delinquencies = useMemo(() => {
    return rentRoll
      .filter(r => r.settlement && r.settlement.status !== 'paid')
      .sort((a, b) => (b.settlement?.balance || 0) - (a.settlement?.balance || 0));
  }, [rentRoll]);

  const statusView = (status: MonthSettlement['status'] | null) => {
    switch (status) {
      case 'paid': return <Badge variant="success">Paid</Badge>;
      case 'partial': return <Badge variant="secondary">Partial</Badge>;
      case 'unpaid': return <Badge variant="destructive">Unpaid</Badge>;
      default: return <Badge variant="secondary">N/A</Badge>;
    }
  };

  // ── Income report ───────────────────────────────────────────────────
  // Vacancy loss for the selected period (daily-prorated).
  const vacancyData = useMemo(() => {
    // Determine the through-month from the range.
    const toStr = f.range.to || `${f.year}-12-31`;
    const throughMonth = parseInt(toStr.slice(5, 7), 10) || 12;
    return vacancyLossForYear(units, leases, f.year, throughMonth);
  }, [units, leases, f.year, f.range]);

  const incomeData = useMemo(() => {
    const rent = rentCollected(filteredPayments, f.range);
    const other = otherIncome(filteredIncomes, f.range);
    const vacancyLoss = vacancyData.total;
    const grossPotentialRent = rent + vacancyLoss;
    const netRentalIncome = rent; // rent collected is already the net
    const total = rent + other;
    const bySource: Record<string, number> = { rent };
    for (const i of filteredIncomes) {
      if (i.source === 'deposit') continue; // deposits held are not income
      if (f.range.from && i.date < f.range.from) continue;
      if (f.range.to && i.date > f.range.to) continue;
      bySource[i.source] = (bySource[i.source] || 0) + i.amount;
    }
    const byProperty: Record<string, number> = {};
    for (const p of filteredPayments) {
      if (p.status !== 'paid') continue;
      const pDate = `${p.year}-${String(p.month).padStart(2, '0')}-01`;
      if (f.range.from && pDate < f.range.from) continue;
      if (f.range.to && pDate > f.range.to) continue;
      const lease = leases.find(l => l.id === p.leaseId);
      const pid = lease?.propertyId || 'unassigned';
      byProperty[pid] = (byProperty[pid] || 0) + p.amount;
    }
    for (const i of filteredIncomes) {
      if (i.source === 'deposit') continue; // deposits held are not income
      if (f.range.from && i.date < f.range.from) continue;
      if (f.range.to && i.date > f.range.to) continue;
      const pid = i.propertyId || 'unassigned';
      byProperty[pid] = (byProperty[pid] || 0) + i.amount;
    }
    return { rent, other, total, bySource, byProperty, vacancyLoss, grossPotentialRent, netRentalIncome };
  }, [filteredPayments, filteredIncomes, leases, f.range, vacancyData]);

  // ── Expense report ──────────────────────────────────────────────────
  const expenseData = useMemo(() => {
    const inRange = filteredExpenses.filter(e => {
      if (f.range.from && e.date < f.range.from) return false;
      if (f.range.to && e.date > f.range.to) return false;
      return true;
    });
    const total = inRange.reduce((s, e) => s + e.amount, 0);
    const byCategory = expensesByCategory(inRange);
    const byTier = expensesByTier(inRange);
    const byProperty: Record<string, number> = {};
    for (const e of inRange) {
      const pid = e.propertyId || 'unassigned';
      byProperty[pid] = (byProperty[pid] || 0) + e.amount;
    }
    const byVendor: Record<string, number> = {};
    for (const e of inRange) {
      const v = e.vendor || 'No vendor';
      byVendor[v] = (byVendor[v] || 0) + e.amount;
    }
    const monthly = monthlyBreakdown(f.year, filteredPayments, filteredIncomes, inRange);
    return { total, byCategory, byTier, byProperty, byVendor, monthly, inRange };
  }, [filteredExpenses, filteredPayments, filteredIncomes, f.range, f.year]);

  // ── Profitability report ────────────────────────────────────────────
  const profitData = useMemo(() => {
    const targetProperties = f.propertyFilter === 'all'
      ? properties
      : properties.filter(p => p.id === f.propertyFilter);
    return targetProperties
      .map(p => propertyFinancials(p, leases, rentPayments, incomes, expenses, f.range))
      .sort((a, b) => a.propertyName.localeCompare(b.propertyName));
  }, [properties, leases, rentPayments, incomes, expenses, f.range, f.propertyFilter]);

  const profitTotals = useMemo(() => {
    return profitData.reduce(
      (t, r) => ({
        totalIncome: t.totalIncome + r.totalIncome,
        totalExpenses: t.totalExpenses + r.totalExpenses,
        noi: t.noi + r.noi,
        netProfit: t.netProfit + r.netProfit,
      }),
      { totalIncome: 0, totalExpenses: 0, noi: 0, netProfit: 0 },
    );
  }, [profitData]);

  // ── Maintenance cost report ─────────────────────────────────────────
  const maintData = useMemo(() => maintenanceCosts(maintenance, f.range), [maintenance, f.range]);

  // ── CSV exports ─────────────────────────────────────────────────────
  const downloadCSV = (headers: string[], rows: (string | number)[][], filename: string) => {
    const csv = [headers, ...rows].map(row => row.map(c => `"${String(c ?? '')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportRentRoll = () => {
    downloadCSV(
      ['Property', 'Unit', 'Occupants', 'Monthly Rent', 'Lease End', 'This Month'],
      rentRoll.map(r => [r.property, r.unit,
        r.occupants.map(t => `${t.firstName} ${t.lastName}`).join(', '),
        r.rent, r.leaseEnd || '', r.settlement?.status || 'not_due']),
      `rent-roll-${currentYear}-${String(currentMonth).padStart(2, '0')}.csv`,
    );
  };

  const exportProfitability = () => {
    downloadCSV(
      ['Property', 'Gross Rent', 'Other Income', 'Total Income', 'Total Expenses', 'NOI', 'Net Profit'],
      profitData.map(r => [r.propertyName, r.grossRentalIncome, r.otherIncome, r.totalIncome, r.totalExpenses, r.noi, r.netProfit]),
      `profitability-${f.year}.csv`,
    );
  };

  const exportExpenses = () => {
    downloadCSV(
      ['Date', 'Property', 'Category', 'Description', 'Vendor', 'Amount'],
      expenseData.inRange.map(e => [e.date, propertyName(e.propertyId), expenseCategoryLabel(e.category), e.description, e.vendor || '', e.amount]),
      `expenses-${f.year}.csv`,
    );
  };

  // ── Tab config ──────────────────────────────────────────────────────
  const tabs: { key: ReportTab; label: string; icon: typeof DollarSign; count?: number }[] = [
    { key: 'overview', label: 'Overview', icon: ClipboardList },
    { key: 'income', label: 'Income', icon: TrendingUp },
    { key: 'expenses', label: 'Expenses', icon: TrendingDown },
    { key: 'profitability', label: 'Profitability', icon: DollarSign },
    { key: 'maintenance', label: 'Maintenance', icon: Wrench },
    { key: 'books', label: 'Books Health', icon: ShieldCheck, count: booksChecks.filter(c => !c.ok).length || undefined },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Portfolio analytics"
        title="Financial Reports"
        description="Comprehensive financial analysis across all properties."
      />

      {/* ── Tab bar ─────────────────────────────────────────────────── */}
      <div className="rounded-xl border border-line bg-surface p-1 flex gap-1 overflow-x-auto">
        {tabs.map(t => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={cn(
                'flex items-center gap-1.5 px-4 py-2.5 rounded-lg text-sm font-medium whitespace-nowrap transition-all',
                active
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-muted hover:text-ink hover:bg-canvas',
              )}
            >
              <Icon className="h-4 w-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* ═══════════════════════ OVERVIEW ═══════════════════════ */}
      {tab === 'overview' && (
        <>
          {/* Summary — deep evergreen strip matching the dashboard hero. */}
          <div
            className="relative overflow-hidden rounded-2xl px-5 sm:px-7 py-5 shadow-[0_18px_40px_-20px_rgba(16,51,42,0.7)]"
            style={{ background: 'radial-gradient(120% 160% at 100% 0%, rgba(201,169,110,0.18) 0%, transparent 46%), linear-gradient(160deg, #123026 0%, #0b1f19 100%)' }}
          >
            <div aria-hidden className="pointer-events-none absolute inset-0 z-0">
              <span className="absolute rounded-full" style={{ top: -60, right: -30, width: 240, height: 240, background: 'radial-gradient(circle, rgba(142,230,176,0.32) 0%, transparent 68%)', filter: 'blur(18px)' }} />
              <span className="absolute rounded-full" style={{ bottom: -80, left: '14%', width: 260, height: 260, background: 'radial-gradient(circle, rgba(45,160,140,0.24) 0%, transparent 70%)', filter: 'blur(20px)' }} />
            </div>
            <div className="relative z-10 grid grid-cols-1 sm:grid-cols-3 gap-5 sm:gap-4">
              <div>
                <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Scheduled rent</p>
                <p className="font-display text-[26px] leading-none font-semibold text-white tnum mt-1.5">{formatCurrency(totals.scheduled)}</p>
                <span className="mt-1.5 block text-[11px] text-white/50">Active leases, monthly</span>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Collected this month</p>
                <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: '#8ee6b0' }}>{formatCurrency(totals.collected)}</p>
                <span className="mt-1.5 block text-[11px] text-white/50">{getMonthName(currentMonth)} {currentYear}</span>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Outstanding</p>
                <p className="font-display text-[26px] leading-none font-semibold tnum mt-1.5" style={{ color: totals.outstanding > 0 ? '#f3b0a8' : '#ffffff' }}>{formatCurrency(totals.outstanding)}</p>
                <span className="mt-1.5 block text-[11px] text-white/50">Balance due this month</span>
              </div>
            </div>
          </div>

          {/* Rent Roll */}
          <Section id="rentRoll" title="Rent Roll" icon={ClipboardList}
            badge={
              <div className="flex items-center gap-2">
                <Badge variant="secondary">{rentRoll.length} lease{rentRoll.length !== 1 ? 's' : ''}</Badge>
                <Button variant="outline" size="sm" onClick={(e) => { e.stopPropagation(); exportRentRoll(); }}>
                  <Download className="h-3.5 w-3.5 mr-1" />Export
                </Button>
              </div>
            }
            collapsed={collapsed} toggle={toggle}
          >
            <div className="overflow-x-auto -mx-6 -mb-6">
              <table className="w-full min-w-[720px]">
                <thead>
                  <tr className="border-b border-line bg-canvas/60">
                    <th className="text-left py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Property & Unit</th>
                    <th className="text-left py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Occupants</th>
                    <th className="text-right py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Monthly Rent</th>
                    <th className="text-left py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Lease Ends</th>
                    <th className="text-center py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rentRoll.map(r => (
                    <tr key={r.lease.id} className="border-b border-line last:border-0 hover:bg-canvas/50 transition-colors">
                      <td className="py-3 px-5 text-sm">
                        <span className="font-medium text-ink">{r.property}</span>
                        <span className="text-faint"> · {r.unit}</span>
                      </td>
                      <td className="py-3 px-5 text-sm text-ink">
                        {r.occupants.length > 0 ? r.occupants.map(t => `${t.firstName} ${t.lastName}`).join(', ') : <span className="text-faint">—</span>}
                      </td>
                      <td className="py-3 px-5 text-right text-sm font-semibold text-ink tnum">{formatCurrency(r.rent)}</td>
                      <td className="py-3 px-5 text-sm text-muted">{r.leaseEnd ? formatDate(r.leaseEnd) : '—'}</td>
                      <td className="py-3 px-5 text-center">{statusView(r.settlement?.status ?? null)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rentRoll.length === 0 && (
                <div className="text-center py-16 text-sm text-muted">No active leases to report yet.</div>
              )}
            </div>
          </Section>

          {/* Delinquency */}
          {delinquencies.length > 0 && (
            <Section id="delinquency" title="Outstanding Balances" icon={AlertTriangle}
              badge={<Badge variant="destructive">{delinquencies.length}</Badge>}
              collapsed={collapsed} toggle={toggle}
            >
              <div className="overflow-x-auto -mx-6 -mb-6">
                <table className="w-full min-w-[640px]">
                  <thead>
                    <tr className="border-b border-line bg-canvas/60">
                      <th className="text-left py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Property & Unit</th>
                      <th className="text-left py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Occupants</th>
                      <th className="text-right py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Balance</th>
                      <th className="text-center py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {delinquencies.map(r => (
                      <tr key={r.lease.id} className="border-b border-line last:border-0 hover:bg-canvas/50 transition-colors">
                        <td className="py-3 px-5 text-sm">
                          <span className="font-medium text-ink">{r.property}</span>
                          <span className="text-faint"> · {r.unit}</span>
                        </td>
                        <td className="py-3 px-5 text-sm text-ink">
                          {r.occupants.length > 0 ? r.occupants.map(t => `${t.firstName} ${t.lastName}`).join(', ') : '—'}
                        </td>
                        <td className="py-3 px-5 text-right text-sm text-danger font-semibold tnum">{formatCurrency(r.settlement?.balance || 0)}</td>
                        <td className="py-3 px-5 text-center">{statusView(r.settlement?.status ?? null)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          )}
        </>
      )}

      {/* ═══════════════════════ INCOME REPORT ═══════════════════════ */}
      {tab === 'income' && (
        <>
          <FilterBar f={f} properties={properties} />

          {/* Gross Potential Rent → Vacancy Loss → Net Rental Income pipeline */}
          {incomeData.vacancyLoss > 0 && (
            <Card>
              <div className="p-5">
                <h3 className="section-heading mb-3">Rental Income Pipeline</h3>
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end text-center">
                  <div>
                    <p className="text-xs text-muted mb-1">Gross Potential Rent</p>
                    <p className="font-display text-lg font-semibold text-ink tnum">{formatCurrency(incomeData.grossPotentialRent)}</p>
                  </div>
                  <div className="hidden sm:block text-muted text-lg">&minus;</div>
                  <div>
                    <p className="text-xs text-muted mb-1">Vacancy Loss</p>
                    <p className="font-display text-lg font-semibold text-amber-600 tnum">({formatCurrency(incomeData.vacancyLoss)})</p>
                  </div>
                  <div className="hidden sm:block text-muted text-lg">=</div>
                  <div>
                    <p className="text-xs text-muted mb-1">Net Rental Income</p>
                    <p className="font-display text-lg font-semibold text-positive tnum">{formatCurrency(incomeData.netRentalIncome)}</p>
                  </div>
                </div>
              </div>
            </Card>
          )}

          <div className="grid gap-4 sm:gap-6 grid-cols-1 sm:grid-cols-3">
            {[
              { label: 'Rental Income', value: incomeData.rent, color: 'text-positive', icon: <Building2 /> },
              { label: 'Other Income', value: incomeData.other, color: 'text-positive', icon: <DollarSign /> },
              { label: 'Total Income', value: incomeData.total, color: 'text-ink', icon: <TrendingUp /> },
            ].map(s => (
              <Card key={s.label}>
                <div className="p-5">
                  <div className="flex items-center justify-between mb-1">
                    <span className="eyebrow">{s.label}</span>
                    <span className="w-10 h-10 rounded-xl bg-primary-soft text-primary grid place-items-center [&_svg]:h-[20px] [&_svg]:w-[20px] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]">
                      {s.icon}
                    </span>
                  </div>
                  <div className={`mt-3 font-display text-[28px] leading-none font-semibold tnum ${s.color}`}>{formatCurrency(s.value)}</div>
                </div>
              </Card>
            ))}
          </div>

          <div className="grid gap-6 grid-cols-1 lg:grid-cols-2">
            <Section id="incBySource" title="By Category" icon={TrendingUp} collapsed={collapsed} toggle={toggle}>
              <div className="space-y-3">
                {Object.entries(incomeData.bySource)
                  .sort(([, a], [, b]) => b - a)
                  .map(([source, amount], idx) => (
                    <div key={source} className="flex items-center justify-between py-1">
                      <div className="flex items-center gap-2.5">
                        <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: COLORS[idx % COLORS.length] }} />
                        <span className="text-sm text-ink">{incomeSourceLabel(source)}</span>
                      </div>
                      <span className="text-sm font-semibold text-ink tnum">{formatCurrency(amount)}</span>
                    </div>
                  ))}
              </div>
            </Section>

            <Section id="incByProp" title="By Property" icon={Building2} collapsed={collapsed} toggle={toggle}>
              <div className="space-y-3">
                {Object.entries(incomeData.byProperty)
                  .sort(([, a], [, b]) => b - a)
                  .map(([pid, amount], idx) => (
                    <div key={pid} className="flex items-center justify-between py-1">
                      <div className="flex items-center gap-2.5">
                        <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: COLORS[idx % COLORS.length] }} />
                        <span className="text-sm text-ink">{propertyName(pid)}</span>
                      </div>
                      <span className="text-sm font-semibold text-ink tnum">{formatCurrency(amount)}</span>
                    </div>
                  ))}
              </div>
            </Section>
          </div>
        </>
      )}

      {/* ═══════════════════════ EXPENSE REPORT ═══════════════════════ */}
      {tab === 'expenses' && (
        <>
          <FilterBar f={f} properties={properties} onExport={exportExpenses} />

          <div className="grid gap-4 sm:gap-6 grid-cols-1 sm:grid-cols-3">
            {EXPENSE_TIERS.map(tier => (
              <Card key={tier.value}>
                <div className="p-5">
                  <div className="flex items-center justify-between mb-1">
                    <span className="eyebrow">{tier.label}</span>
                    <span className="w-10 h-10 rounded-xl bg-primary-soft text-primary grid place-items-center [&_svg]:h-[20px] [&_svg]:w-[20px] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]">
                      <TrendingDown />
                    </span>
                  </div>
                  <div className="mt-3 font-display text-[28px] leading-none font-semibold text-danger tnum">
                    {formatCurrency(expenseData.byTier[tier.value])}
                  </div>
                </div>
              </Card>
            ))}
          </div>

          <Section id="expBreakdown" title={`Total Expenses: ${formatCurrency(expenseData.total)}`} icon={TrendingDown} collapsed={collapsed} toggle={toggle}>
            <div className="grid gap-0 grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-line -mx-6 -mb-6">
              {/* By category */}
              <div className="p-5">
                <h3 className="section-heading mb-4">By Category</h3>
                <div className="space-y-2">
                  {expenseData.byCategory.map((cat, idx) => (
                    <button
                      key={cat.category}
                      onClick={() => openDrill(`${cat.label} Expenses`, expenseData.inRange.filter(e => e.category === cat.category))}
                      className="flex items-center justify-between w-full text-left hover:bg-canvas rounded-lg px-2 py-1.5 -mx-2 transition-colors"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: COLORS[idx % COLORS.length] }} />
                        <span className="text-sm text-ink">{cat.label}</span>
                      </div>
                      <span className="text-sm font-semibold text-ink tnum">{formatCurrency(cat.total)}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* By vendor */}
              <div className="p-5">
                <h3 className="section-heading mb-4">By Vendor</h3>
                <div className="space-y-2 max-h-80 overflow-y-auto">
                  {Object.entries(expenseData.byVendor)
                    .sort(([, a], [, b]) => b - a)
                    .map(([vendor, amount]) => (
                      <button
                        key={vendor}
                        onClick={() => openDrill(`${vendor} Expenses`, expenseData.inRange.filter(e => (e.vendor || 'No vendor') === vendor))}
                        className="flex items-center justify-between w-full text-left hover:bg-canvas rounded-lg px-2 py-1.5 -mx-2 transition-colors"
                      >
                        <span className="text-sm text-ink truncate mr-2">{vendor}</span>
                        <span className="text-sm font-semibold text-ink tnum">{formatCurrency(amount)}</span>
                      </button>
                    ))}
                </div>
              </div>
            </div>
          </Section>

          {/* By property table */}
          <Section id="expByProp" title="Expenses by Property" icon={Building2} collapsed={collapsed} toggle={toggle}>
            <div className="overflow-x-auto -mx-6 -mb-6">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-line bg-canvas/60">
                    <th className="text-left py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Property</th>
                    <th className="text-right py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">Amount</th>
                    <th className="text-right py-3 px-5 text-xs font-semibold text-muted uppercase tracking-wider">% of Total</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(expenseData.byProperty)
                    .sort(([, a], [, b]) => b - a)
                    .map(([pid, amount]) => (
                      <tr key={pid}
                        className="border-b border-line last:border-0 hover:bg-canvas/50 cursor-pointer transition-colors"
                        onClick={() => openDrill(`${propertyName(pid)} Expenses`, expenseData.inRange.filter(e => (e.propertyId || 'unassigned') === pid))}
                      >
                        <td className="py-3 px-5 text-sm font-medium text-ink">{propertyName(pid)}</td>
                        <td className="py-3 px-5 text-right text-sm text-danger font-semibold tnum">{formatCurrency(amount)}</td>
                        <td className="py-3 px-5 text-right text-sm text-muted tnum">
                          {expenseData.total > 0 ? `${((amount / expenseData.total) * 100).toFixed(1)}%` : '—'}
                        </td>
                      </tr>
                    ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line-strong bg-canvas">
                    <td className="py-3 px-5 text-sm font-bold text-ink">Total</td>
                    <td className="py-3 px-5 text-right text-sm font-bold text-danger tnum">{formatCurrency(expenseData.total)}</td>
                    <td className="py-3 px-5 text-right text-sm text-muted font-semibold">100%</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </Section>

          {/* Monthly chart */}
          <Section id="expMonthly" title={`Monthly Trend (${f.year})`} icon={TrendingDown} collapsed={collapsed} toggle={toggle}>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={expenseData.monthly}>
                  <CartesianGrid {...CHART_GRID} />
                  <XAxis dataKey="label" {...CHART_AXIS} />
                  <YAxis tickFormatter={v => `$${(v / 1000).toFixed(0)}k`} {...CHART_AXIS} />
                  <Tooltip formatter={(value) => formatCurrency(Number(value))} contentStyle={CHART_TOOLTIP} />
                  <Bar dataKey="income" fill={INCOME_COLOR} name="Income" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="expenses" fill={EXPENSE_COLOR} name="Expenses" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Section>
        </>
      )}

      {/* ═══════════════════════ PROFITABILITY ═══════════════════════ */}
      {tab === 'profitability' && (
        <>
          <FilterBar f={f} properties={properties} onExport={exportProfitability} exportLabel="Export Profitability" />

          <div className="grid gap-4 sm:gap-6 grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Total Income', value: profitTotals.totalIncome, color: 'text-positive', icon: <TrendingUp /> },
              { label: 'Total Expenses', value: profitTotals.totalExpenses, color: 'text-danger', icon: <TrendingDown /> },
              { label: 'NOI', value: profitTotals.noi, color: profitTotals.noi >= 0 ? 'text-ink' : 'text-danger', icon: <DollarSign />, sub: 'Net Operating Income' },
              { label: 'Net Profit', value: profitTotals.netProfit, color: profitTotals.netProfit >= 0 ? 'text-positive' : 'text-danger', icon: <DollarSign /> },
            ].map(s => (
              <Card key={s.label}>
                <div className="p-5">
                  <div className="flex items-center justify-between mb-1">
                    <span className="eyebrow">{s.label}</span>
                    <span className="w-10 h-10 rounded-xl bg-primary-soft text-primary grid place-items-center [&_svg]:h-[20px] [&_svg]:w-[20px] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]">
                      {s.icon}
                    </span>
                  </div>
                  <div className={`mt-3 font-display text-[28px] leading-none font-semibold tnum ${s.color}`}>{formatCurrency(s.value)}</div>
                  {'sub' in s && s.sub && <p className="mt-1.5 text-[12px] text-muted">{s.sub}</p>}
                </div>
              </Card>
            ))}
          </div>

          {/* Vacancy loss banner for profitability */}
          {incomeData.vacancyLoss > 0 && (
            <Card>
              <div className="p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <span className="eyebrow text-amber-700">Vacancy Loss</span>
                  <p className="font-display text-xl font-semibold text-amber-600 tnum mt-1">{formatCurrency(incomeData.vacancyLoss)}</p>
                </div>
                <div className="text-sm text-muted">
                  <p>Gross Potential: <span className="font-semibold text-ink tnum">{formatCurrency(incomeData.grossPotentialRent)}</span></p>
                  <p className="mt-0.5">Vacancy Rate: <span className="font-semibold text-ink tnum">{incomeData.grossPotentialRent > 0 ? ((incomeData.vacancyLoss / incomeData.grossPotentialRent) * 100).toFixed(1) : '0.0'}%</span></p>
                </div>
              </div>
            </Card>
          )}

          <Section id="profTable" title="Property Profitability" icon={Building2} collapsed={collapsed} toggle={toggle}>
            <div className="overflow-x-auto -mx-6 -mb-6">
              <table className="w-full min-w-[900px]">
                <thead>
                  <tr className="border-b border-line bg-canvas/60">
                    {['Property', 'Gross Rent', 'Other', 'Total Income', 'Expenses', 'HOA', 'Taxes', 'Insurance', 'NOI', 'Net Profit'].map(h => (
                      <th key={h} className={cn('py-3 px-4 text-xs font-semibold text-muted uppercase tracking-wider', h === 'Property' ? 'text-left' : 'text-right')}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {profitData.map(r => (
                    <tr key={r.propertyId} className="border-b border-line last:border-0 hover:bg-canvas/50 transition-colors">
                      <td className="py-3 px-4 text-sm font-medium text-ink">{r.propertyName}</td>
                      <td className="py-3 px-4 text-right text-sm text-positive tnum">{formatCurrency(r.grossRentalIncome)}</td>
                      <td className="py-3 px-4 text-right text-sm text-positive tnum">{formatCurrency(r.otherIncome)}</td>
                      <td className="py-3 px-4 text-right text-sm text-positive font-semibold tnum">{formatCurrency(r.totalIncome)}</td>
                      <td className="py-3 px-4 text-right text-sm text-danger tnum">{formatCurrency(r.totalExpenses)}</td>
                      <td className="py-3 px-4 text-right text-sm text-muted tnum">{formatCurrency(r.hoaExpenses)}</td>
                      <td className="py-3 px-4 text-right text-sm text-muted tnum">{formatCurrency(r.taxExpenses)}</td>
                      <td className="py-3 px-4 text-right text-sm text-muted tnum">{formatCurrency(r.insuranceExpenses)}</td>
                      <td className={`py-3 px-4 text-right text-sm font-semibold tnum ${r.noi >= 0 ? 'text-ink' : 'text-danger'}`}>{formatCurrency(r.noi)}</td>
                      <td className={`py-3 px-4 text-right text-sm font-semibold tnum ${r.netProfit >= 0 ? 'text-positive' : 'text-danger'}`}>{formatCurrency(r.netProfit)}</td>
                    </tr>
                  ))}
                </tbody>
                {profitData.length > 1 && (
                  <tfoot>
                    <tr className="border-t-2 border-line-strong bg-canvas">
                      <td className="py-3 px-4 text-sm font-bold text-ink">Total</td>
                      <td className="py-3 px-4 text-right text-sm font-bold text-positive tnum">{formatCurrency(profitData.reduce((s, r) => s + r.grossRentalIncome, 0))}</td>
                      <td className="py-3 px-4 text-right text-sm font-bold text-positive tnum">{formatCurrency(profitData.reduce((s, r) => s + r.otherIncome, 0))}</td>
                      <td className="py-3 px-4 text-right text-sm font-bold text-positive tnum">{formatCurrency(profitTotals.totalIncome)}</td>
                      <td className="py-3 px-4 text-right text-sm font-bold text-danger tnum">{formatCurrency(profitTotals.totalExpenses)}</td>
                      <td className="py-3 px-4 text-right text-sm font-bold text-muted tnum">{formatCurrency(profitData.reduce((s, r) => s + r.hoaExpenses, 0))}</td>
                      <td className="py-3 px-4 text-right text-sm font-bold text-muted tnum">{formatCurrency(profitData.reduce((s, r) => s + r.taxExpenses, 0))}</td>
                      <td className="py-3 px-4 text-right text-sm font-bold text-muted tnum">{formatCurrency(profitData.reduce((s, r) => s + r.insuranceExpenses, 0))}</td>
                      <td className={`py-3 px-4 text-right text-sm font-bold tnum ${profitTotals.noi >= 0 ? 'text-ink' : 'text-danger'}`}>{formatCurrency(profitTotals.noi)}</td>
                      <td className={`py-3 px-4 text-right text-sm font-bold tnum ${profitTotals.netProfit >= 0 ? 'text-positive' : 'text-danger'}`}>{formatCurrency(profitTotals.netProfit)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
              {profitData.length === 0 && (
                <div className="text-center py-16 text-sm text-muted">No properties to report yet.</div>
              )}
            </div>
          </Section>
        </>
      )}

      {/* ═══════════════════════ MAINTENANCE COSTS ═══════════════════════ */}
      {tab === 'maintenance' && (
        <>
          <FilterBar f={f} properties={properties} />

          <div className="grid gap-4 sm:gap-6 grid-cols-1 sm:grid-cols-2">
            <Card>
              <div className="p-5">
                <div className="flex items-center justify-between mb-1">
                  <span className="eyebrow">Total Maintenance Cost</span>
                  <span className="w-10 h-10 rounded-xl bg-primary-soft text-primary grid place-items-center [&_svg]:h-[20px] [&_svg]:w-[20px] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]"><Wrench /></span>
                </div>
                <div className="mt-3 font-display text-[28px] leading-none font-semibold text-danger tnum">{formatCurrency(maintData.totalCost)}</div>
              </div>
            </Card>
            <Card>
              <div className="p-5">
                <div className="flex items-center justify-between mb-1">
                  <span className="eyebrow">Jobs Completed</span>
                  <span className="w-10 h-10 rounded-xl bg-positive-soft text-positive grid place-items-center [&_svg]:h-[20px] [&_svg]:w-[20px] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]"><ClipboardList /></span>
                </div>
                <div className="mt-3 font-display text-[28px] leading-none font-semibold text-ink tnum">
                  {maintenance.filter(m => isWorkComplete(m.status)).length}
                </div>
              </div>
            </Card>
          </div>

          <div className="grid gap-6 grid-cols-1 lg:grid-cols-2">
            <Section id="maintByProp" title="Cost by Property" icon={Building2} collapsed={collapsed} toggle={toggle}>
              <div className="space-y-3">
                {Object.entries(maintData.byProperty)
                  .sort(([, a], [, b]) => b - a)
                  .map(([pid, amount], idx) => (
                    <div key={pid} className="flex items-center justify-between py-1">
                      <div className="flex items-center gap-2.5">
                        <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: COLORS[idx % COLORS.length] }} />
                        <span className="text-sm text-ink">{propertyName(pid)}</span>
                      </div>
                      <span className="text-sm font-semibold text-ink tnum">{formatCurrency(amount)}</span>
                    </div>
                  ))}
                {Object.keys(maintData.byProperty).length === 0 && (
                  <p className="text-sm text-muted py-4 text-center">No maintenance costs recorded.</p>
                )}
              </div>
            </Section>

            <Section id="maintByVendor" title="Cost by Vendor" icon={Wrench} collapsed={collapsed} toggle={toggle}>
              <div className="space-y-3">
                {Object.entries(maintData.byVendor)
                  .sort(([, a], [, b]) => b - a)
                  .map(([vendor, amount], idx) => (
                    <div key={vendor} className="flex items-center justify-between py-1">
                      <div className="flex items-center gap-2.5">
                        <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: COLORS[idx % COLORS.length] }} />
                        <span className="text-sm text-ink">{vendor}</span>
                      </div>
                      <span className="text-sm font-semibold text-ink tnum">{formatCurrency(amount)}</span>
                    </div>
                  ))}
              </div>
            </Section>

            <Section id="maintByCat" title="Cost by Category" icon={Wrench} collapsed={collapsed} toggle={toggle}>
              <div className="space-y-3">
                {Object.entries(maintData.byCategory)
                  .sort(([, a], [, b]) => b - a)
                  .map(([cat, amount], idx) => (
                    <div key={cat} className="flex items-center justify-between py-1">
                      <div className="flex items-center gap-2.5">
                        <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: COLORS[idx % COLORS.length] }} />
                        <span className="text-sm text-ink capitalize">{cat}</span>
                      </div>
                      <span className="text-sm font-semibold text-ink tnum">{formatCurrency(amount)}</span>
                    </div>
                  ))}
              </div>
            </Section>
          </div>
        </>
      )}

      {/* ═══════════════════════ BOOKS HEALTH ═══════════════════════ */}
      {tab === 'books' && (
        <>
          <FilterBar f={f} properties={properties} />

          <Card>
            <div className="p-5 flex items-start gap-3">
              {booksClear ? (
                <span className="w-10 h-10 rounded-xl bg-positive-soft text-positive grid place-items-center [&_svg]:h-[22px] [&_svg]:w-[22px] shrink-0"><CheckCircle2 /></span>
              ) : (
                <span className="w-10 h-10 rounded-xl bg-danger/10 text-danger grid place-items-center [&_svg]:h-[22px] [&_svg]:w-[22px] shrink-0"><AlertTriangle /></span>
              )}
              <div>
                <div className="font-display text-lg font-semibold text-ink">
                  {booksClear
                    ? `Everything ties out for ${f.year}`
                    : `${booksChecks.filter(c => !c.ok).length} thing${booksChecks.filter(c => !c.ok).length === 1 ? '' : 's'} to review for ${f.year}`}
                </div>
                <p className="text-sm text-muted mt-0.5">
                  Cross-checks rent, payments, late fees, and manual income against each other, so a mismatch shows up here instead of being found by accident.
                </p>
              </div>
            </div>
          </Card>

          <div className="space-y-4">
            {booksChecks.map(check => (
              <Card key={check.id}>
                <div className="p-5">
                  <div className="flex items-center gap-2.5 mb-1">
                    {check.ok
                      ? <CheckCircle2 className="h-[18px] w-[18px] text-positive shrink-0" />
                      : <AlertTriangle className="h-[18px] w-[18px] text-danger shrink-0" />}
                    <span className="font-medium text-ink">{check.title}</span>
                    {!check.ok && <Badge variant="destructive">Needs review</Badge>}
                  </div>
                  <p className="text-sm text-muted">{check.summary}</p>
                  {check.findings.length > 0 && (
                    <ul className="mt-3 space-y-1.5 border-t border-line pt-3">
                      {check.findings.map((fd, i) => (
                        <li key={i} className="text-sm text-ink flex flex-wrap items-baseline gap-x-2">
                          <span className="font-medium">
                            {tenantName(fd.tenantId) || propertyName(fd.propertyId) || 'Record'}
                            {fd.month ? ` — ${getMonthName(fd.month)} ${fd.year}` : ''}
                          </span>
                          <span className="text-muted">{fd.note}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      {/* Drill-down modal */}
      <TransactionDrillDown
        isOpen={drillOpen}
        onClose={() => setDrillOpen(false)}
        title={drillTitle}
        expenses={drillExpenses}
        properties={properties}
        units={units}
        forceTab="expenses"
      />
    </div>
  );
}
