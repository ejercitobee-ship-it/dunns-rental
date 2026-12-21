import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUpRight, ArrowDownRight,
  Activity, Building2, BarChart3, Users, AlertTriangle,
  Home, ChevronLeft, ChevronRight,
  CalendarDays, ArrowRight, PieChart as PieChartIcon, Check, Wallet,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Skeleton, StatCardSkeleton } from '../components/ui/Skeleton';
import { NotificationBell } from '../components/NotificationBell';
import { CHART_TOOLTIP, CHART_AXIS, CHART_GRID, INCOME_COLOR, EXPENSE_COLOR } from '../components/ui/chartConstants';
import { formatCurrency, getMonthName, yearOf, monthOf, todayLocalDate } from '../lib/utils';
import { expenseCategoryLabel } from '../lib/financials';
import { TransactionDrillDown } from '../components/TransactionDrillDown';
import { TenantFlags, useTenantFlagMaps } from '../components/TenantFlags';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { calendarApi } from '../lib/api';
import { activeLeases, monthlyRevenue, settleMonthWithCredit, leasesOwingMonth, vacancyLossForYear } from '../lib/rent';
import { useAttentionItems } from '../lib/useAttentionItems';
import type { DashboardStats, Expense, CalendarEvent } from '../types';
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from 'recharts';

const COLORS = [
  '#24503f', '#2c7a58', '#97671c', '#a23429', '#7e8b83',
  '#5b6abf', '#c2553a', '#3a8a6e', '#8b6f47', '#6b4c8a',
  '#2e8b8b', '#b5651d', '#5f7a3a', '#9b3a5f', '#4a7a9b',
];

// Mint accent + dark chart tokens for the dark feature card (the light-card
// equivalents live in chartConstants).
const MINT = '#8ee6b0';
// Warm amber for the expense-pace card (money going out), so it never reads as
// income green.
const AMBER = '#f1b06a';
const DARK_AXIS = { stroke: 'rgba(255,255,255,0.45)', fontSize: 11, tickLine: false as const, axisLine: false as const };
const DARK_GRID = { strokeDasharray: '3 3', stroke: 'rgba(255,255,255,0.1)', vertical: false as const };
const DARK_TOOLTIP: CSSProperties = {
  borderRadius: '10px',
  border: '1px solid rgba(255,255,255,0.15)',
  background: '#16332a',
  boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
  fontSize: '13px',
};
const ESPRESSO_TOOLTIP: CSSProperties = {
  borderRadius: '10px',
  border: '1px solid rgba(255,255,255,0.15)',
  background: '#2e1a12',
  boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
  fontSize: '13px',
};

// Frosted premium surface for the cards: translucent warm cream, a blur, a
// bright top edge, and a soft layered shadow so each card reads as a lifted
// glass object. Kept ~0.8 opaque so numbers and charts stay legible over the
// warm paper. Gold (#c9a96e family) is the metallic accent threaded back in.
const GOLD = '#c9a96e';
const GOLD_TILE = 'linear-gradient(135deg, #ecd6a4, #c2a05e)';
const GREEN_TILE = 'linear-gradient(135deg, #9fc3b2, #2f5a48)';
const PREMIUM_CLASS = 'rounded-2xl backdrop-blur-xl';
const PREMIUM_STYLE: CSSProperties = {
  background: 'linear-gradient(170deg, rgba(255,253,248,0.84), rgba(251,249,243,0.72))',
  border: '0.5px solid rgba(236,228,211,0.9)',
  boxShadow: '0 1px 2px rgba(40,30,10,0.04), 0 14px 30px -20px rgba(40,30,10,0.34), inset 0 1px 0 rgba(255,255,255,0.85)',
};
const STAT_STYLE: CSSProperties = {
  background: 'linear-gradient(170deg, rgba(255,253,248,0.84), rgba(251,249,243,0.72))',
  border: '0.5px solid rgba(236,228,211,0.9)',
  boxShadow: '0 1px 2px rgba(40,30,10,0.04), 0 12px 28px -20px rgba(40,30,10,0.32), inset 0 1px 0 rgba(255,255,255,0.85)',
};

export function Dashboard() {
  const navigate = useNavigate();
  const { properties, units, leases, rentPayments, expenses, incomes, paymentAllocations, getUnitLease, isLoading, error } = useApp();
  const { user } = useAuth();
  const greetingHour = new Date().getHours();
  const greeting = greetingHour < 12 ? 'Good morning' : greetingHour < 18 ? 'Good afternoon' : 'Good evening';
  const [expenseView, setExpenseView] = useState<'monthly' | 'annual'>('monthly');
  const [upcomingTab, setUpcomingTab] = useState<'all' | 'week' | 'month'>('all');
  // Which month the collection-pace chart shows: 0 = this month, 1 = last month, …
  const [paceMonthsBack, setPaceMonthsBack] = useState(0);
  // Same stepper, for the expense-pace chart.
  const [expensePaceMonthsBack, setExpensePaceMonthsBack] = useState(0);
  const [drillTitle, setDrillTitle] = useState('');
  const [drillExpenses, setDrillExpenses] = useState<Expense[]>([]);
  const [drillOpen, setDrillOpen] = useState(false);
  const { flagsFor } = useTenantFlagMaps();

  const openDrill = (title: string, exps: Expense[]) => {
    setDrillTitle(title);
    setDrillExpenses(exps);
    setDrillOpen(true);
  };

  // ---------------------------------------------------------------------------
  // Data computations (unchanged logic)
  // ---------------------------------------------------------------------------
  const stats: DashboardStats = useMemo(() => {
    const totalProperties = properties.length;
    const totalUnits = units.length;
    const occupiedUnits = units.filter(u => !!getUnitLease(u.id)).length;
    const totalTenants = new Set(activeLeases(leases).flatMap(l => l.tenantIds)).size;

    const currentMonth = new Date().getMonth() + 1;
    const currentYear = new Date().getFullYear();

    const monthlyRentIncome = rentPayments
      .filter(r => r.status === 'paid' && r.month === currentMonth && r.year === currentYear && r.type !== 'credit')
      .reduce((sum, r) => sum + r.amount, 0);

    const monthlyOtherIncome = incomes
      .filter(i => i.source !== 'deposit' && monthOf(i.date) === currentMonth && yearOf(i.date) === currentYear)
      .reduce((sum, i) => sum + i.amount, 0);

    const monthlyIncome = monthlyRentIncome + monthlyOtherIncome;

    const monthlyExpenses = expenses
      .filter(e => monthOf(e.date) === currentMonth && yearOf(e.date) === currentYear)
      .reduce((sum, e) => sum + e.amount, 0);

    const elapsedMonths = Array.from({ length: currentMonth }, (_, i) => i + 1);
    let totalOwed = 0;
    for (const month of elapsedMonths) {
      for (const lease of leasesOwingMonth(leases, month, currentYear)) {
        if (lease.status === 'ended') continue;
        totalOwed += settleMonthWithCredit(lease, rentPayments, month, currentYear, leases, paymentAllocations).balance;
      }
    }

    const projectedYearlyIncome = monthlyRevenue(leases) * 12;

    // Vacancy loss: daily-prorated rent lost from vacant units.
    const vacancy = vacancyLossForYear(units, leases, currentYear, currentMonth);
    const vacancyRate = vacancy.totalAvailableDays > 0
      ? (vacancy.totalVacantDays / vacancy.totalAvailableDays) * 100
      : 0;

    return {
      totalProperties,
      totalUnits,
      occupiedUnits,
      totalTenants,
      monthlyIncome,
      monthlyExpenses,
      netIncome: monthlyIncome - monthlyExpenses,
      totalOwed,
      occupancyRate: totalUnits > 0 ? (occupiedUnits / totalUnits) * 100 : 0,
      projectedYearlyIncome,
      vacancyLossThisMonth: vacancy.thisMonth,
      vacancyLossYTD: vacancy.total,
      grossPotentialRentMonth: vacancy.grossPotentialRentMonth,
      vacancyRate,
      vacantAvailable: 0, // filled after vacantUnits computed
      vacantPendingLease: 0, // filled after futureLeaseUnitIds computed
    };
  }, [properties, units, leases, expenses, incomes, rentPayments, paymentAllocations, getUnitLease]);

  const monthlyData = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    return months.map(month => {
      const rent = rentPayments
        .filter(r => r.status === 'paid' && r.month === month && r.year === currentYear && r.type !== 'credit')
        .reduce((sum, r) => sum + r.amount, 0);
      const other = incomes
        .filter(i => i.source !== 'deposit' && monthOf(i.date) === month && yearOf(i.date) === currentYear)
        .reduce((sum, i) => sum + i.amount, 0);
      const monthIncome = rent + other;
      const monthExpenses = expenses
        .filter(e => monthOf(e.date) === month && yearOf(e.date) === currentYear)
        .reduce((sum, e) => sum + e.amount, 0);
      return { name: getMonthName(month), income: monthIncome, expenses: monthExpenses, net: monthIncome - monthExpenses };
    });
  }, [rentPayments, incomes, expenses]);

  // Month-over-month deltas for the hero cards. Compared against the previous
  // calendar month in this year; hidden in January (no prior month to compare).
  // Percent guards on a positive prior value so a sign flip never shows a
  // misleading figure.
  const heroDeltas = useMemo(() => {
    const curIdx = new Date().getMonth(); // 0-based
    const cur = monthlyData[curIdx];
    const prev = curIdx > 0 ? monthlyData[curIdx - 1] : null;
    const pct = (c: number, p: number) => (p > 0 ? ((c - p) / p) * 100 : null);
    return {
      prevName: prev?.name ?? '',
      incomePct: prev ? pct(cur.income, prev.income) : null,
      netPct: prev ? pct(cur.net, prev.net) : null,
      expenseDiff: prev ? cur.expenses - prev.expenses : null,
    };
  }, [monthlyData]);

  // Rent collection pace: cumulative rent collected by day of month for a chosen
  // month vs the month before it. Rent counts toward the month it is FOR (so the
  // line's end matches the dashboard's Collected figure) and is plotted on the
  // day the money was received, so the curve still shows how fast it came in.
  // paceMonthsBack picks the primary month (0 = this month). For the live current
  // month the primary line stops at today ("so far"); a past month runs in full.
  const collectionPace = useMemo(() => {
    const now = new Date();
    const realY = now.getFullYear();
    const realM = now.getMonth();
    // Primary (selected) month, and the comparison month right before it.
    const anchor = new Date(realY, realM - paceMonthsBack, 1);
    const curY = anchor.getFullYear();
    const curM = anchor.getMonth(); // 0-based
    const prev = new Date(curY, curM - 1, 1);
    const prevY = prev.getFullYear();
    const prevM = prev.getMonth();
    const daysInMonth = (y: number, m0: number) => new Date(y, m0 + 1, 0).getDate();
    const curDays = daysInMonth(curY, curM);
    const prevDays = daysInMonth(prevY, prevM);
    const maxDays = Math.max(curDays, prevDays);

    // Only cap at "today" when the selected month is the live current month.
    const isCurrentMonth = paceMonthsBack === 0;
    const cap = isCurrentMonth ? now.getDate() : curDays;

    // A payment counts toward the accounting month the rent is FOR (p.month /
    // p.year), matching the dashboard's Collected figure, and is placed on the
    // day the money arrived so the line still reads as pace:
    //   received before that month -> day 1 (already in hand at the start)
    //   received during that month -> the received day
    //   received after that month  -> the last day (a late catch-up still lands
    //                                 the month on its full total)
    // Date strings are local calendar days (YYYY-MM-DD); split rather than
    // new Date() to stay timezone-safe.
    const curByDay = new Array(curDays + 1).fill(0);
    const prevByDay = new Array(prevDays + 1).fill(0);
    const effDay = (p: (typeof rentPayments)[number], y: number, m0: number, dim: number): number | null => {
      if (p.year !== y || p.month - 1 !== m0) return null;
      const d = p.receivedDate || p.paidDate;
      if (!d) return 1;
      const [ry, rm, rd] = d.split('-').map(Number);
      if (!ry || !rm || !rd) return 1;
      if (ry < y || (ry === y && rm < m0 + 1)) return 1;        // received early
      if (ry > y || (ry === y && rm > m0 + 1)) return dim;       // received late
      return Math.min(rd, dim);                                  // received in-month
    };
    for (const p of rentPayments) {
      if (p.status !== 'paid' || p.type === 'credit') continue;
      const dc = effDay(p, curY, curM, curDays);
      if (dc !== null) { curByDay[dc] += p.amount; continue; }
      const dp = effDay(p, prevY, prevM, prevDays);
      if (dp !== null) prevByDay[dp] += p.amount;
    }

    let curCum = 0;
    let prevCum = 0;
    let thisToDate = 0;
    let lastSameDay = 0;
    const rows: { day: number; thisMonth: number | null; lastMonth: number | null }[] = [];
    for (let day = 1; day <= maxDays; day++) {
      if (day <= curDays) curCum += curByDay[day];
      if (day <= prevDays) prevCum += prevByDay[day];
      if (day <= cap && day <= curDays) thisToDate = curCum;
      if (day <= cap && day <= prevDays) lastSameDay = prevCum;
      rows.push({
        day,
        // Primary line runs only up to the cap (today for the live month).
        thisMonth: day <= cap && day <= curDays ? curCum : null,
        lastMonth: day <= prevDays ? prevCum : null,
      });
    }

    // Label with the year only when it isn't the current calendar year.
    const label = (y: number, m0: number) => getMonthName(m0 + 1) + (y !== realY ? ` ${y}` : '');

    return {
      rows,
      isCurrentMonth,
      monthsBack: paceMonthsBack,
      thisLabel: label(curY, curM),
      lastLabel: label(prevY, prevM),
      thisToDate,
      lastSameDay,
      lastTotal: prevCum,
      hasData: thisToDate > 0 || prevCum > 0,
    };
  }, [rentPayments, paceMonthsBack]);

  // Expense pace: cumulative spending by day of month for a chosen month vs the
  // one before it. An expense counts toward the month it is dated and is plotted
  // on its date, so the line reads as how fast money went out. For the live
  // current month the primary line stops at today ("so far"); a past month runs
  // in full. Uses the same expense universe as the Income-vs-expenses bar and
  // the Expense breakdown, so the totals agree.
  const expensePace = useMemo(() => {
    const now = new Date();
    const realY = now.getFullYear();
    const realM = now.getMonth();
    const anchor = new Date(realY, realM - expensePaceMonthsBack, 1);
    const curY = anchor.getFullYear();
    const curM = anchor.getMonth();
    const prev = new Date(curY, curM - 1, 1);
    const prevY = prev.getFullYear();
    const prevM = prev.getMonth();
    const daysInMonth = (y: number, m0: number) => new Date(y, m0 + 1, 0).getDate();
    const curDays = daysInMonth(curY, curM);
    const prevDays = daysInMonth(prevY, prevM);
    const maxDays = Math.max(curDays, prevDays);

    const isCurrentMonth = expensePaceMonthsBack === 0;
    const cap = isCurrentMonth ? now.getDate() : curDays;

    // Expense dates are local calendar days (YYYY-MM-DD); split rather than
    // new Date() to stay timezone-safe.
    const curByDay = new Array(curDays + 1).fill(0);
    const prevByDay = new Array(prevDays + 1).fill(0);
    for (const e of expenses) {
      const [ey, em, ed] = (e.date || '').split('-').map(Number);
      if (!ey || !em || !ed) continue;
      if (ey === curY && em - 1 === curM) curByDay[Math.min(ed, curDays)] += e.amount;
      else if (ey === prevY && em - 1 === prevM) prevByDay[Math.min(ed, prevDays)] += e.amount;
    }

    let curCum = 0;
    let prevCum = 0;
    let thisToDate = 0;
    let lastSameDay = 0;
    const rows: { day: number; thisMonth: number | null; lastMonth: number | null }[] = [];
    for (let day = 1; day <= maxDays; day++) {
      if (day <= curDays) curCum += curByDay[day];
      if (day <= prevDays) prevCum += prevByDay[day];
      if (day <= cap && day <= curDays) thisToDate = curCum;
      if (day <= cap && day <= prevDays) lastSameDay = prevCum;
      rows.push({
        day,
        thisMonth: day <= cap && day <= curDays ? curCum : null,
        lastMonth: day <= prevDays ? prevCum : null,
      });
    }

    const label = (y: number, m0: number) => getMonthName(m0 + 1) + (y !== realY ? ` ${y}` : '');

    // Spending is the opposite of rent: a smaller pace than last month is the
    // good direction, so the delta's sign is read that way in the UI.
    const deltaPct = lastSameDay > 0 ? ((thisToDate - lastSameDay) / lastSameDay) * 100 : null;

    return {
      rows,
      isCurrentMonth,
      monthsBack: expensePaceMonthsBack,
      thisLabel: label(curY, curM),
      lastLabel: label(prevY, prevM),
      thisToDate,
      lastSameDay,
      lastTotal: prevCum,
      deltaPct,
      hasData: thisToDate > 0 || prevCum > 0,
    };
  }, [expenses, expensePaceMonthsBack]);

  const { expenseByCategory, filteredDashExpenses } = useMemo(() => {
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();
    const filtered = expenses.filter(e => {
      const y = yearOf(e.date);
      if (expenseView === 'annual') return y === currentYear;
      return y === currentYear && monthOf(e.date) === currentMonth;
    });
    const categories: Record<string, number> = {};
    filtered.forEach(e => {
      categories[e.category] = (categories[e.category] || 0) + e.amount;
    });
    return {
      expenseByCategory: Object.entries(categories)
        .map(([name, value]) => ({ name, value }))
        .sort((a, b) => b.value - a.value),
      filteredDashExpenses: filtered,
    };
  }, [expenses, expenseView]);

  // Everything that needs attention (money owed, time-sensitive deadlines, and
  // vacant units) comes from one shared hook, so the Action Center below and the
  // Rent Management "Needs attention" tab can never drift apart.
  const { overdueList, timeSensitive, vacantRows, vacantUnits, totalAttention } = useAttentionItems();

  // Calendar
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([]);
  const loadCalendar = useCallback(() => {
    calendarApi.list().then(setCalendarEvents).catch(() => {});
  }, []);
  useEffect(() => { loadCalendar(); }, [loadCalendar]);

  const upcomingActivities = useMemo(() => {
    const t = todayLocalDate();
    return calendarEvents
      .filter(e => !e.completed && e.eventDate >= t)
      .sort((a, b) => a.eventDate.localeCompare(b.eventDate))
      .slice(0, 8);
  }, [calendarEvents]);

  // Projected rent for collection rate
  const projectedMonthlyRent = monthlyRevenue(leases);
  const collectionRate = projectedMonthlyRent > 0
    ? Math.round((stats.monthlyIncome / projectedMonthlyRent) * 100)
    : 0;
  const unitsPaid = useMemo(() => {
    const now = new Date();
    const currentMonth = now.getMonth() + 1;
    const currentYear = now.getFullYear();
    const currentLeases = leasesOwingMonth(leases, currentMonth, currentYear).filter(l => l.status !== 'ended');
    let paid = 0;
    for (const lease of currentLeases) {
      if (settleMonthWithCredit(lease, rentPayments, currentMonth, currentYear, leases, paymentAllocations).status === 'paid') paid++;
    }
    return { paid, total: currentLeases.length };
  }, [leases, rentPayments, paymentAllocations]);

  if (isLoading) return <DashboardSkeleton />;

  if (error) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-danger">Error loading data: {error}</div>
      </div>
    );
  }

  return (
    <div className="relative space-y-6">
      {/* Ambient warmth behind the frosted cards: faint evergreen + gold glows
          so the glass has something to refract instead of flat paper. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <span className="absolute rounded-full" style={{ top: 140, left: '-8%', width: 440, height: 440, background: 'radial-gradient(circle, rgba(142,230,176,0.12) 0%, transparent 70%)', filter: 'blur(44px)' }} />
        <span className="absolute rounded-full" style={{ top: 520, right: '-10%', width: 480, height: 480, background: 'radial-gradient(circle, rgba(201,169,110,0.1) 0%, transparent 72%)', filter: 'blur(48px)' }} />
        <span className="absolute rounded-full" style={{ bottom: 40, left: '28%', width: 420, height: 420, background: 'radial-gradient(circle, rgba(36,80,63,0.08) 0%, transparent 72%)', filter: 'blur(46px)' }} />
      </div>
      {/* ================================================================
          ZONE 1: HEADER BAND + PORTFOLIO STATS — a slim green banner, then the
          portfolio headline numbers with an occupancy ring. The Collected
          figure now lives in the collection-pace card below.
          ================================================================ */}
      <section
        className="relative overflow-hidden rounded-[18px] px-5 sm:px-7 py-5 shadow-[0_18px_40px_-20px_rgba(16,51,42,0.7)]"
        style={{ background: 'linear-gradient(160deg, #123026 0%, #0b1f19 100%)' }}
      >
        <div aria-hidden className="pointer-events-none absolute inset-0 z-0">
          <span className="absolute rounded-full" style={{ top: -70, right: -40, width: 280, height: 280, background: 'radial-gradient(circle, rgba(142,230,176,0.4) 0%, transparent 68%)', filter: 'blur(16px)' }} />
          <span className="absolute rounded-full" style={{ top: 0, left: '34%', width: 220, height: 220, background: 'radial-gradient(circle, rgba(201,169,110,0.42) 0%, transparent 66%)', filter: 'blur(18px)' }} />
          <span className="absolute rounded-full" style={{ bottom: -90, left: '10%', width: 300, height: 300, background: 'radial-gradient(circle, rgba(45,160,140,0.28) 0%, transparent 70%)', filter: 'blur(20px)' }} />
        </div>
        <div className="relative z-10 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#e8cf9a]">Executive dashboard</p>
            <h1 className="font-display text-[26px] sm:text-[32px] font-semibold text-white truncate leading-tight">
              {user ? `${user.firstName} ${user.lastName ?? ''}`.trim() : 'Dashboard'}
            </h1>
            <p className="text-[13px] text-white/70 mt-0.5">{greeting}. Here is your portfolio overview for today.</p>
          </div>
          <div className="flex items-center gap-3 flex-shrink-0">
            <div className="hidden sm:flex items-center gap-2 text-[13px] text-white/85 bg-white/10 border border-[#c9a96e]/40 px-3 py-1.5 rounded-full backdrop-blur-md">
              <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf9a]" />
              {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })}
            </div>
            <div className="hidden lg:block"><NotificationBell tone="onDark" /></div>
          </div>
        </div>
      </section>

      {/* Portfolio headline numbers */}
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        <button type="button" onClick={() => navigate('/properties')} style={STAT_STYLE} className={`${PREMIUM_CLASS} group text-left p-4 flex items-center justify-between gap-3 transition-all hover:-translate-y-0.5`}>
          <div className="min-w-0">
            <p className="eyebrow !text-[10.5px]">Properties</p>
            <p className="font-display text-[28px] font-semibold text-ink leading-tight">{stats.totalProperties}</p>
          </div>
          {(() => { const img = properties.find(p => p.image)?.image; return (
            <div className="w-14 h-14 rounded-[13px] bg-cover bg-center grid place-items-center flex-shrink-0 [&_svg]:h-6 [&_svg]:w-6" style={img ? { backgroundImage: `url("${img}")`, boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.4), 0 4px 10px -4px rgba(150,110,40,0.5)' } : { background: GOLD_TILE, color: '#4a3718', boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.6), 0 4px 10px -4px rgba(150,110,40,0.5)' }}>
              {!img && <Building2 />}
            </div>
          ); })()}
        </button>
        <button type="button" onClick={() => navigate('/properties')} style={STAT_STYLE} className={`${PREMIUM_CLASS} group text-left p-4 flex items-center justify-between gap-3 transition-all hover:-translate-y-0.5`}>
          <div className="min-w-0">
            <p className="eyebrow !text-[10.5px]">Total units</p>
            <p className="font-display text-[28px] font-semibold text-ink leading-tight">{stats.totalUnits}</p>
          </div>
          {(() => { const img = properties.filter(p => p.image)[1]?.image ?? properties.find(p => p.image)?.image; return (
            <div className="w-14 h-14 rounded-[13px] bg-cover bg-center grid place-items-center flex-shrink-0 [&_svg]:h-6 [&_svg]:w-6" style={img ? { backgroundImage: `url("${img}")`, boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.4), 0 4px 10px -4px rgba(20,49,39,0.5)' } : { background: GREEN_TILE, color: '#eaf5ef', boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.3), 0 4px 10px -4px rgba(20,49,39,0.5)' }}>
              {!img && <Home />}
            </div>
          ); })()}
        </button>
        <button type="button" onClick={() => navigate('/tenants')} style={STAT_STYLE} className={`${PREMIUM_CLASS} group text-left p-4 flex items-center justify-between gap-3 transition-all hover:-translate-y-0.5`}>
          <div className="min-w-0">
            <p className="eyebrow !text-[10.5px]">Active tenants</p>
            <p className="font-display text-[28px] font-semibold text-ink leading-tight">{stats.totalTenants}</p>
          </div>
          <span className="w-14 h-14 rounded-[13px] grid place-items-center flex-shrink-0 [&_svg]:h-6 [&_svg]:w-6" style={{ background: GREEN_TILE, color: '#eaf5ef', boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.3), 0 4px 10px -4px rgba(20,49,39,0.5)' }}><Users /></span>
        </button>
        <button type="button" onClick={() => navigate('/properties')} style={STAT_STYLE} className={`${PREMIUM_CLASS} group text-left p-4 flex items-center justify-between gap-3 transition-all hover:-translate-y-0.5`}>
          <div className="min-w-0">
            <p className="eyebrow !text-[10.5px]">Occupancy</p>
            <p className="text-[12px] text-muted mt-1.5">{vacantUnits.length} vacant {vacantUnits.length === 1 ? 'unit' : 'units'}</p>
          </div>
          <div className="relative w-14 h-14 rounded-full grid place-items-center flex-shrink-0" style={{ background: `conic-gradient(#2c7a58 ${stats.occupancyRate}%, #e7dfcf ${stats.occupancyRate}%)`, boxShadow: '0 4px 10px -4px rgba(20,49,39,0.4)' }}>
            <div className="w-[42px] h-[42px] rounded-full grid place-items-center text-[12px] font-semibold text-primary" style={{ background: 'linear-gradient(170deg,#fffdf8,#fbf9f3)' }}>{stats.occupancyRate.toFixed(0)}%</div>
          </div>
        </button>
      </div>

      {/* ================================================================
          ZONE 2: VACANCY OVERVIEW
          ================================================================ */}
      <div>
        {/* Portfolio vacancy overview */}
        <Card className={`${PREMIUM_CLASS} overflow-hidden relative`} style={PREMIUM_STYLE}>
          <div aria-hidden className="absolute top-0 inset-x-0 h-[3px]" style={{ background: 'linear-gradient(90deg, #e8cf9a, #c2a05e)' }} />
          <div className="px-5 py-4 h-full flex flex-col">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-medium text-ink flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-xl grid place-items-center [&_svg]:h-[18px] [&_svg]:w-[18px]" style={{ background: GOLD_TILE, color: '#4a3718', boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.5)' }}><AlertTriangle /></span>
                Portfolio vacancy overview
              </h3>
              <button type="button" onClick={() => navigate('/properties')} className="text-xs font-medium hover:underline flex items-center gap-0.5 flex-shrink-0" style={{ color: '#97671c' }}>Review details <ArrowRight className="h-3.5 w-3.5" /></button>
            </div>
            <div className="grid grid-cols-3 gap-3 mt-5">
              <div>
                <p className="font-display text-[22px] font-semibold text-danger tnum leading-tight">{formatCurrency(stats.vacancyLossYTD)}</p>
                <p className="eyebrow !text-[10px] mt-1">YTD vacancy loss</p>
              </div>
              <div>
                <p className="font-display text-[22px] font-semibold text-ink tnum leading-tight">{stats.vacancyRate.toFixed(1)}%</p>
                <p className="eyebrow !text-[10px] mt-1">Vacancy rate</p>
              </div>
              <div>
                <p className="font-display text-[22px] font-semibold text-ink tnum leading-tight">{vacantUnits.length}</p>
                <p className="eyebrow !text-[10px] mt-1">Vacant {vacantUnits.length === 1 ? 'unit' : 'units'}</p>
              </div>
            </div>
            {/* Fill the body with the vacant units themselves, or an
                all-occupied note. The occupancy % lives on the stat ring
                above, so it isn't repeated here. */}
            <div className="flex-1 flex flex-col justify-center gap-3 mt-5">
              {vacantRows.length > 0 ? (
                <div className="space-y-1.5">
                  {vacantRows.slice(0, 3).map(v => (
                    <button key={v.id} type="button" onClick={() => navigate('/properties')} className="w-full flex items-center gap-2.5 text-left rounded-lg px-2 py-1.5 -mx-2 hover:bg-canvas/60 transition-colors">
                      <span className="w-7 h-7 rounded-lg bg-canvas text-muted grid place-items-center flex-shrink-0 [&_svg]:h-[14px] [&_svg]:w-[14px]"><Home /></span>
                      <div className="flex-1 min-w-0">
                        <p className="text-[12.5px] font-medium text-ink truncate">{v.propertyName}</p>
                        <p className="text-[11px] text-muted truncate">Unit {v.unit.unitNumber}</p>
                      </div>
                      <span className="text-[12.5px] font-semibold text-primary tnum flex-shrink-0">{formatCurrency(v.unit.monthlyRent)}<span className="text-[10px] text-faint font-normal">/mo</span></span>
                    </button>
                  ))}
                  {vacantRows.length > 3 && <p className="text-[11px] text-muted text-center">+{vacantRows.length - 3} more</p>}
                </div>
              ) : (
                <div className="flex items-center gap-2.5 rounded-xl px-3 py-2.5" style={{ background: 'rgba(44,122,88,0.07)' }}>
                  <span className="w-8 h-8 rounded-full bg-positive-soft text-positive grid place-items-center flex-shrink-0 [&_svg]:h-[16px] [&_svg]:w-[16px]"><Check /></span>
                  <div>
                    <p className="text-[13px] font-medium text-ink">All units occupied</p>
                    <p className="text-[11px] text-muted">No vacancy loss is accruing right now.</p>
                  </div>
                </div>
              )}
            </div>
            <div className="mt-auto pt-4 flex items-center justify-between border-t border-line text-sm">
              <span className="text-muted">Gross potential monthly rent</span>
              <span className="font-semibold tnum" style={{ color: '#97671c' }}>{formatCurrency(stats.grossPotentialRentMonth)}</span>
            </div>
          </div>
        </Card>
      </div>

      {/* ================================================================
          ZONE 2b: PACE PAIR — money in (collection) beside money out
          (expense), read as one matched set.
          ================================================================ */}
      {/* ================================================================
          TWO-COLUMN BODY: analytics on the left, a sticky Upcoming agenda
          rail on the right. Below xl it collapses to one column and the rail
          drops below the analytics.
          ================================================================ */}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px] items-start">
        <div className="space-y-6 min-w-0">
      <div className="grid gap-4 lg:grid-cols-2 items-stretch">
        {/* Rent collection pace — dark feature card, now carrying the Collected figure */}
        <div
          onClick={() => navigate('/rents')}
          className="group relative overflow-hidden rounded-[18px] cursor-pointer h-full shadow-[0_18px_38px_-20px_rgba(16,51,42,0.75)]"
          style={{ background: 'radial-gradient(130% 150% at 100% 0%, rgba(201,169,110,0.22) 0%, transparent 45%), radial-gradient(120% 160% at 0% 0%, #1f5240 0%, transparent 55%), linear-gradient(160deg, #143127 0%, #0b1f19 100%)' }}
        >
            <div className="relative z-10 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-end gap-6">
                  <div>
                    <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Collected this month</p>
                    <p className="font-display text-[30px] leading-none font-semibold text-white tnum mt-1">{formatCurrency(stats.monthlyIncome)}</p>
                    {heroDeltas.incomePct !== null && (
                      <p className="flex items-center gap-1 text-[12px] font-medium mt-1.5" style={{ color: heroDeltas.incomePct >= 0 ? MINT : '#f3b0a8' }}>
                        {heroDeltas.incomePct >= 0 ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
                        {Math.abs(heroDeltas.incomePct).toFixed(1)}% vs {heroDeltas.prevName}
                      </p>
                    )}
                  </div>
                  <div className="pb-0.5">
                    <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">Collection rate</p>
                    <p className="text-[22px] leading-none font-semibold tnum mt-1" style={{ color: '#e8cf9a' }}>{collectionRate}%</p>
                    <p className="text-[11px] text-white/50 mt-1.5">{unitsPaid.paid} of {unitsPaid.total} paid</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-[13px] font-medium text-white/80">
                  <span className="w-8 h-8 rounded-lg grid place-items-center [&_svg]:h-4 [&_svg]:w-4 text-[#8ee6b0]" style={{ background: 'rgba(142,230,176,0.15)', border: '0.5px solid rgba(142,230,176,0.3)' }}><Activity /></span>
                  Collection pace
                  <ArrowRight className="h-4 w-4 text-white/40 opacity-0 group-hover:opacity-100 transition-opacity" />
                </div>
              </div>
              {/* Month stepper: walk back to compare any month with the one before it */}
              <div className="flex items-center gap-1.5 mt-3" onClick={e => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => setPaceMonthsBack(b => b + 1)}
                  className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                  title="Earlier month"
                  aria-label="Earlier month"
                ><ChevronLeft className="h-4 w-4" /></button>
                <span className="text-sm font-medium text-white min-w-[120px] text-center tabular-nums">{collectionPace.thisLabel}</span>
                <button
                  type="button"
                  onClick={() => setPaceMonthsBack(b => Math.max(0, b - 1))}
                  disabled={collectionPace.monthsBack === 0}
                  className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed"
                  title="Later month"
                  aria-label="Later month"
                ><ChevronRight className="h-4 w-4" /></button>
                {collectionPace.monthsBack > 0 && (
                  <button
                    type="button"
                    onClick={() => setPaceMonthsBack(0)}
                    className="ml-1 text-xs font-medium hover:underline"
                    style={{ color: MINT }}
                  >This month</button>
                )}
              </div>
              <div className="mt-4">
                {!collectionPace.hasData ? (
                  <p className="text-center text-sm text-white/60 py-12">No rent collected in {collectionPace.thisLabel} or {collectionPace.lastLabel}. Step to another month, or the line fills in as payments come in.</p>
                ) : (
                  <>
                    <div className="flex gap-4 mb-2 text-[11px] text-white/60">
                      <span className="flex items-center gap-1.5"><span className="w-3 h-0.5 rounded-sm" style={{ background: MINT }} />{collectionPace.thisLabel}</span>
                      <span className="flex items-center gap-1.5"><span className="w-3 border-t-2 border-dashed" style={{ borderColor: GOLD }} />{collectionPace.lastLabel}</span>
                    </div>
                    <ResponsiveContainer width="100%" height={240}>
                      <LineChart data={collectionPace.rows} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid {...DARK_GRID} />
                        <XAxis dataKey="day" {...DARK_AXIS} tickFormatter={(v) => String(v)} interval="preserveStartEnd" minTickGap={16} />
                        <YAxis tickFormatter={(value) => `$${Number(value) / 1000}k`} {...DARK_AXIS} />
                        <Tooltip
                          formatter={(value) => formatCurrency(Number(value))}
                          labelFormatter={(label) => `Day ${label}`}
                          cursor={{ stroke: 'rgba(255,255,255,0.2)' }}
                          contentStyle={DARK_TOOLTIP}
                          labelStyle={{ color: '#fff' }}
                          itemStyle={{ color: '#fff' }}
                        />
                        <Line
                          type="monotone"
                          dataKey="lastMonth"
                          name={collectionPace.lastLabel}
                          stroke={GOLD}
                          strokeWidth={2}
                          strokeDasharray="4 4"
                          dot={false}
                          connectNulls
                        />
                        <Line
                          type="monotone"
                          dataKey="thisMonth"
                          name={collectionPace.thisLabel}
                          stroke={MINT}
                          strokeWidth={2.5}
                          dot={false}
                          activeDot={{ r: 4 }}
                          connectNulls={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </>
                )}
              </div>
            </div>
        </div>

        {/* Expense pace — the warm espresso twin of the collection pace */}
        <div
          onClick={() => navigate('/finances')}
          className="group relative overflow-hidden rounded-[18px] cursor-pointer h-full shadow-[0_18px_38px_-20px_rgba(58,36,27,0.75)]"
          style={{ background: 'radial-gradient(130% 150% at 100% 0%, rgba(241,176,106,0.2) 0%, transparent 45%), radial-gradient(120% 160% at 0% 0%, #5a3a28 0%, transparent 55%), linear-gradient(160deg, #38231a 0%, #1c0f0b 100%)' }}
        >
          <div className="relative z-10 p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-end gap-6">
              <div>
                <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">
                  Spent {expensePace.isCurrentMonth ? 'this month' : `in ${expensePace.thisLabel}`}
                </p>
                <p className="font-display text-[30px] leading-none font-semibold text-white tnum mt-1">{formatCurrency(expensePace.thisToDate)}</p>
                {expensePace.deltaPct !== null && (
                  <p className="flex items-center gap-1 text-[12px] font-medium mt-1.5" style={{ color: expensePace.deltaPct <= 0 ? MINT : '#f3b0a8' }}>
                    {expensePace.deltaPct <= 0 ? <ArrowDownRight className="h-3.5 w-3.5" /> : <ArrowUpRight className="h-3.5 w-3.5" />}
                    {Math.abs(expensePace.deltaPct).toFixed(1)}% vs {expensePace.lastLabel} {expensePace.isCurrentMonth ? 'same day' : 'full month'}
                  </p>
                )}
              </div>
              <div className="pb-0.5">
                <p className="text-[11px] uppercase tracking-[0.1em] text-white/60">{expensePace.lastLabel} total</p>
                <p className="text-[22px] leading-none font-semibold tnum mt-1" style={{ color: '#e8cf9a' }}>{formatCurrency(expensePace.lastTotal)}</p>
              </div>
            </div>
            <div className="flex items-center gap-2 text-[13px] font-medium text-white/80">
              <span className="w-8 h-8 rounded-lg grid place-items-center [&_svg]:h-4 [&_svg]:w-4" style={{ background: 'rgba(241,176,106,0.15)', border: '0.5px solid rgba(241,176,106,0.3)', color: AMBER }}><Wallet /></span>
              Expense pace
              <ArrowRight className="h-4 w-4 text-white/40 opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
          </div>
          {/* Month stepper: walk back to compare any month with the one before it */}
          <div className="flex items-center gap-1.5 mt-3" onClick={e => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setExpensePaceMonthsBack(b => b + 1)}
              className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors"
              title="Earlier month"
              aria-label="Earlier month"
            ><ChevronLeft className="h-4 w-4" /></button>
            <span className="text-sm font-medium text-white min-w-[120px] text-center tabular-nums">{expensePace.thisLabel}</span>
            <button
              type="button"
              onClick={() => setExpensePaceMonthsBack(b => Math.max(0, b - 1))}
              disabled={expensePace.monthsBack === 0}
              className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed"
              title="Later month"
              aria-label="Later month"
            ><ChevronRight className="h-4 w-4" /></button>
            {expensePace.monthsBack > 0 && (
              <button
                type="button"
                onClick={() => setExpensePaceMonthsBack(0)}
                className="ml-1 text-xs font-medium hover:underline"
                style={{ color: AMBER }}
              >This month</button>
            )}
          </div>
          <div className="mt-4">
            {!expensePace.hasData ? (
              <p className="text-center text-sm text-white/60 py-12">No expenses recorded in {expensePace.thisLabel} or {expensePace.lastLabel}. Step to another month, or the line fills in as expenses are logged.</p>
            ) : (
              <>
                <div className="flex gap-4 mb-2 text-[11px] text-white/60">
                  <span className="flex items-center gap-1.5"><span className="w-3 h-0.5 rounded-sm" style={{ background: AMBER }} />{expensePace.thisLabel}</span>
                  <span className="flex items-center gap-1.5"><span className="w-3 border-t-2 border-dashed" style={{ borderColor: GOLD }} />{expensePace.lastLabel}</span>
                </div>
                <ResponsiveContainer width="100%" height={240}>
                  <LineChart data={expensePace.rows} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid {...DARK_GRID} />
                    <XAxis dataKey="day" {...DARK_AXIS} tickFormatter={(v) => String(v)} interval="preserveStartEnd" minTickGap={16} />
                    <YAxis tickFormatter={(value) => `$${Number(value) / 1000}k`} {...DARK_AXIS} />
                    <Tooltip
                      formatter={(value) => formatCurrency(Number(value))}
                      labelFormatter={(label) => `Day ${label}`}
                      cursor={{ stroke: 'rgba(255,255,255,0.2)' }}
                      contentStyle={ESPRESSO_TOOLTIP}
                      labelStyle={{ color: '#fff' }}
                      itemStyle={{ color: '#fff' }}
                    />
                    <Line
                      type="monotone"
                      dataKey="lastMonth"
                      name={expensePace.lastLabel}
                      stroke={GOLD}
                      strokeWidth={2}
                      strokeDasharray="4 4"
                      dot={false}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="thisMonth"
                      name={expensePace.thisLabel}
                      stroke={AMBER}
                      strokeWidth={2.5}
                      dot={false}
                      activeDot={{ r: 4 }}
                      connectNulls={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </>
            )}
          </div>
        </div>
        </div>
      </div>

      {/* ================================================================
          ZONES 3 & 4: the Action center + Upcoming events row is lifted above
          the financial charts with order utilities, so what needs doing sits
          higher than the deeper-dive charts.
          ================================================================ */}
      <div className="flex flex-col gap-6">
      {/* Income vs expenses + Expense breakdown */}
      <div className="grid gap-4 md:grid-cols-[3fr_2fr] order-2">
        {/* Income vs Expenses bar chart */}
        <Card className={`${PREMIUM_CLASS} group cursor-pointer transition-all hover:-translate-y-0.5`} style={PREMIUM_STYLE} onClick={() => navigate('/finances')}>
          <CardHeader>
            <div className="flex items-start justify-between gap-2">
              <CardTitle className="flex items-center gap-2.5">
                <span className="w-10 h-10 rounded-xl bg-primary-soft text-primary grid place-items-center [&_svg]:h-[20px] [&_svg]:w-[20px] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]"><BarChart3 /></span>
                Income vs expenses
              </CardTitle>
              <div className="text-right flex-shrink-0">
                <p className="eyebrow !text-[10px]">Net income, year</p>
                {(() => { const net = monthlyData.reduce((s, m) => s + m.net, 0); return (
                  <p className={`text-[17px] font-semibold tnum leading-none mt-0.5 ${net >= 0 ? 'text-positive' : 'text-danger'}`}>{net >= 0 ? '+' : ''}{formatCurrency(net)}</p>
                ); })()}
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="flex gap-4 mb-2 text-[11px] text-muted">
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-sm" style={{ background: INCOME_COLOR }} />Income</span>
              <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-sm" style={{ background: EXPENSE_COLOR }} />Expenses</span>
            </div>
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={monthlyData}>
                <CartesianGrid {...CHART_GRID} />
                <XAxis dataKey="name" {...CHART_AXIS} />
                <YAxis tickFormatter={(value) => `$${Number(value) / 1000}k`} {...CHART_AXIS} />
                <Tooltip
                  formatter={(value) => formatCurrency(Number(value))}
                  cursor={{ fill: 'rgba(27,26,23,0.04)' }}
                  contentStyle={CHART_TOOLTIP}
                />
                <Bar dataKey="income" fill={INCOME_COLOR} radius={[4, 4, 0, 0]} maxBarSize={22} />
                <Bar dataKey="expenses" fill={EXPENSE_COLOR} radius={[4, 4, 0, 0]} maxBarSize={22} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        {/* Expense breakdown */}
        <Card className={`${PREMIUM_CLASS} group cursor-pointer transition-all hover:-translate-y-0.5`} style={PREMIUM_STYLE} onClick={() => navigate('/finances')}>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2.5">
                <span className="w-10 h-10 rounded-xl bg-primary-soft text-primary grid place-items-center [&_svg]:h-[20px] [&_svg]:w-[20px] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]"><PieChartIcon /></span>
                Expense breakdown
              </CardTitle>
              <div
                className="flex rounded-lg border border-line overflow-hidden text-xs"
                onClick={e => e.stopPropagation()}
              >
                <button
                  className={`px-2.5 py-1 transition-colors ${expenseView === 'monthly' ? 'bg-primary text-white' : 'text-muted hover:bg-canvas'}`}
                  onClick={() => setExpenseView('monthly')}
                >Monthly</button>
                <button
                  className={`px-2.5 py-1 transition-colors ${expenseView === 'annual' ? 'bg-primary text-white' : 'text-muted hover:bg-canvas'}`}
                  onClick={() => setExpenseView('annual')}
                >Annual</button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {expenseByCategory.length === 0 ? (
              <p className="text-center text-sm text-muted py-8">No expenses this {expenseView === 'monthly' ? 'month' : 'year'}</p>
            ) : (
              <>
                <div className="relative">
                <ResponsiveContainer width="100%" height={180}>
                  <PieChart>
                    <Pie
                      data={expenseByCategory}
                      cx="50%"
                      cy="50%"
                      innerRadius={45}
                      outerRadius={65}
                      paddingAngle={5}
                      dataKey="value"
                    >
                      {expenseByCategory.map((_entry, index) => (
                        <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(value) => formatCurrency(Number(value))} contentStyle={CHART_TOOLTIP} />
                  </PieChart>
                </ResponsiveContainer>
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                    {expenseView === 'annual' ? (
                      <>
                        {/* The year total has no other home on the dashboard, so
                            it stays in Annual mode. */}
                        <span className="text-[10px] uppercase tracking-wide text-faint">Total</span>
                        <span className="font-display text-[18px] font-semibold text-ink tnum">{formatCurrency(expenseByCategory.reduce((s, c) => s + c.value, 0))}</span>
                      </>
                    ) : (
                      <>
                        {/* Monthly total already shows on the Expense pace card,
                            so the center shows the category count instead. */}
                        <span className="font-display text-[20px] font-semibold text-ink tnum leading-none">{expenseByCategory.length}</span>
                        <span className="text-[10px] uppercase tracking-wide text-faint mt-0.5">{expenseByCategory.length === 1 ? 'category' : 'categories'}</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="space-y-1.5 mt-2 max-h-48 overflow-y-auto">
                  {expenseByCategory.map((cat, idx) => (
                    <button
                      key={cat.name}
                      onClick={(e) => {
                        e.stopPropagation();
                        openDrill(
                          `${expenseCategoryLabel(cat.name)} Expenses`,
                          filteredDashExpenses.filter(ex => ex.category === cat.name)
                        );
                      }}
                      className="flex items-center justify-between text-sm w-full text-left hover:bg-black/[0.02] rounded-lg px-2 py-1 -mx-2 transition-colors"
                    >
                      <div className="flex items-center gap-2">
                        <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: COLORS[idx % COLORS.length] }} />
                        <span className="text-muted text-[12px]">{expenseCategoryLabel(cat.name)}</span>
                      </div>
                      <span className="font-semibold text-ink tnum text-[13px]">{formatCurrency(cat.value)} <span className="text-faint font-normal">{Math.round((cat.value / expenseByCategory.reduce((s, c) => s + c.value, 0)) * 100)}%</span></span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Action center + Upcoming events, lifted above the charts via order-1 */}
      <div className="order-1">
        {/* Action center: financial attention, operational attention, and a past-due escalation */}
        <Card className={`${PREMIUM_CLASS} overflow-hidden order-1`} style={PREMIUM_STYLE}>
          <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-line">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-danger-soft text-danger grid place-items-center [&_svg]:h-[18px] [&_svg]:w-[18px]"><AlertTriangle /></span>
              <span className="text-[15px] font-medium text-ink">Action center</span>
            </div>
            <div className="flex items-center gap-2">
              {totalAttention > 0 && <span className="text-[11px] font-medium text-danger bg-danger-soft px-2.5 py-0.5 rounded-full">{totalAttention} items</span>}
              <button type="button" onClick={() => navigate('/rents?tab=needs_attention')} className="text-xs font-medium text-primary hover:underline flex items-center gap-0.5">View all <ArrowRight className="h-3.5 w-3.5" /></button>
            </div>
          </div>
          {totalAttention === 0 ? (
            <div className="py-10 text-center">
              <span className="w-10 h-10 rounded-full bg-positive-soft text-positive inline-flex items-center justify-center mb-3">
                <Check className="h-5 w-5" />
              </span>
              <p className="font-medium text-ink">Everything is running smoothly</p>
              <p className="text-sm text-muted mt-1">No overdue payments, no deadlines, no vacant units.</p>
            </div>
          ) : (
            <>
              {/* Compact summary, then the named items themselves. */}
              <div className="flex items-center gap-2.5 px-4 py-2.5 border-b border-line text-[12px] flex-wrap">
                <span className="font-semibold text-danger tnum">{formatCurrency(stats.totalOwed)} <span className="text-muted font-normal">due</span></span>
                <span className="text-faint">·</span>
                <span className="text-muted">{timeSensitive.length} time sensitive</span>
                <span className="text-faint">·</span>
                <span className="text-muted">{vacantRows.length} vacant</span>
              </div>
              <div className="p-3 space-y-2 max-h-[560px] overflow-y-auto">
                {overdueList.map(row => (
                  <button
                    key={`money-${row.key}`}
                    type="button"
                    onClick={() => row.firstTenantId && navigate(`/tenants/${row.firstTenantId}`)}
                    className="w-full flex items-center gap-3.5 rounded-xl border border-line bg-canvas/40 px-4 py-3.5 text-left transition-all hover:border-line-strong hover:bg-canvas/70 hover:shadow-[0_6px_16px_-10px_rgba(40,30,10,0.35)]"
                  >
                    <span className="w-11 h-11 rounded-xl bg-danger-soft text-danger grid place-items-center flex-shrink-0 [&_svg]:h-5 [&_svg]:w-5"><AlertTriangle /></span>
                    <div className="flex-1 min-w-0">
                      <p className="text-[14px] font-medium text-ink truncate">{row.tenantNames}</p>
                      <p className="text-[12px] text-muted truncate">{row.propertyName}{row.unitNumber ? ` · Unit ${row.unitNumber}` : ''}</p>
                      <TenantFlags flags={flagsFor(row.firstTenantId)} className="mt-1.5" />
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className="font-display text-[17px] font-semibold text-danger tnum leading-none">{formatCurrency(row.total)}</p>
                      <p className="text-[11px] text-muted mt-1">{row.months} {row.months === 1 ? 'month' : 'months'} behind</p>
                    </div>
                  </button>
                ))}
                {timeSensitive.map(item => {
                  const overdue = item.days < 0;
                  const label = overdue
                    ? `${Math.abs(item.days)}d overdue`
                    : item.days === 0
                      ? (item.kind === 'deposit' ? 'Due today' : 'Expires today')
                      : `${item.days}d left`;
                  return (
                    <button
                      key={`time-${item.id}`}
                      type="button"
                      onClick={() => item.tenantId && navigate(`/tenants/${item.tenantId}`)}
                      className="w-full flex items-center gap-3.5 rounded-xl border border-line bg-canvas/40 px-4 py-3.5 text-left transition-all hover:border-line-strong hover:bg-canvas/70 hover:shadow-[0_6px_16px_-10px_rgba(40,30,10,0.35)]"
                    >
                      <span className="w-11 h-11 rounded-xl bg-warning-soft text-warning grid place-items-center flex-shrink-0 [&_svg]:h-5 [&_svg]:w-5"><CalendarDays /></span>
                      <div className="flex-1 min-w-0">
                        <p className="text-[14px] font-medium text-ink truncate">{item.name}</p>
                        <p className="text-[12px] text-muted truncate">{item.kind === 'deposit' ? 'Deposit return' : 'Contract ending'}{item.place ? ` · ${item.place}` : ''}</p>
                      </div>
                      <Badge variant={overdue ? 'destructive' : 'warning'} className="whitespace-nowrap flex-shrink-0">{label}</Badge>
                    </button>
                  );
                })}
                {vacantRows.map(v => (
                  <button
                    key={`vac-${v.id}`}
                    type="button"
                    onClick={() => navigate('/properties')}
                    className="w-full flex items-center gap-3.5 rounded-xl border border-line bg-canvas/40 px-4 py-3.5 text-left transition-all hover:border-line-strong hover:bg-canvas/70 hover:shadow-[0_6px_16px_-10px_rgba(40,30,10,0.35)]"
                  >
                    <span className="w-11 h-11 rounded-xl bg-canvas text-muted grid place-items-center flex-shrink-0 [&_svg]:h-5 [&_svg]:w-5"><Home /></span>
                    <div className="flex-1 min-w-0">
                      <p className="text-[14px] font-medium text-ink truncate">{v.propertyName}</p>
                      <p className="text-[12px] text-muted truncate">Unit {v.unit.unitNumber} · vacant</p>
                    </div>
                    <span className="font-display text-[16px] font-semibold text-primary tnum flex-shrink-0">{formatCurrency(v.unit.monthlyRent)}<span className="text-[10px] text-faint font-normal">/mo</span></span>
                  </button>
                ))}
              </div>
              {(() => {
                const worst = overdueList.reduce((m, r) => Math.max(m, r.months), 0);
                const severe = overdueList.filter(r => r.months >= 3).length;
                if (severe === 0) return null;
                return (
                  <div className="flex items-start gap-2.5 px-5 py-3 border-t border-line text-[12.5px] text-danger" style={{ background: 'rgba(162,52,41,0.06)' }}>
                    <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                    <span>{severe} {severe === 1 ? 'account is' : 'accounts are'} up to {worst} {worst === 1 ? 'month' : 'months'} past due and may require immediate attention.</span>
                  </div>
                );
              })()}
            </>
          )}
        </Card>
      </div>
      </div>
        </div>

        {/* Right rail: compact Upcoming agenda, sticky beside the analytics */}
        <aside className="xl:sticky xl:top-6">
          <Card className={`${PREMIUM_CLASS} overflow-hidden`} style={PREMIUM_STYLE}>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2.5">
                  <span className="w-9 h-9 rounded-xl bg-primary-soft text-primary grid place-items-center [&_svg]:h-[18px] [&_svg]:w-[18px] shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]"><CalendarDays /></span>
                  Upcoming
                </CardTitle>
                <button type="button" onClick={() => navigate('/calendar')} className="text-xs font-medium text-primary hover:underline flex items-center gap-0.5 flex-shrink-0">Calendar <ArrowRight className="h-3.5 w-3.5" /></button>
              </div>
              <div className="flex gap-1 mt-2">
                {(() => {
                  const t = todayLocalDate();
                  const dleft = (d: string) => Math.round((new Date(d + 'T00:00:00').getTime() - new Date(t + 'T00:00:00').getTime()) / 86400000);
                  const counts = {
                    all: upcomingActivities.length,
                    week: upcomingActivities.filter(e => dleft(e.eventDate) <= 7).length,
                    month: upcomingActivities.filter(e => dleft(e.eventDate) <= 30).length,
                  };
                  return ([['week', `7 days (${counts.week})`], ['month', `30 days (${counts.month})`], ['all', `All (${counts.all})`]] as const).map(([key, label]) => (
                    <button key={key} type="button" onClick={() => setUpcomingTab(key)} className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors ${upcomingTab === key ? 'bg-primary text-white' : 'text-muted hover:bg-canvas'}`}>{label}</button>
                  ));
                })()}
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {(() => {
                const t = todayLocalDate();
                const list = upcomingActivities.filter(event => {
                  const d = Math.round((new Date(event.eventDate + 'T00:00:00').getTime() - new Date(t + 'T00:00:00').getTime()) / 86400000);
                  return upcomingTab === 'all' ? true : upcomingTab === 'week' ? d <= 7 : d <= 30;
                });
                if (list.length === 0) {
                  return (
                    <div className="px-4 py-10 text-center border-t border-line">
                      <span className="w-10 h-10 rounded-full bg-positive-soft text-positive inline-flex items-center justify-center mb-3"><Check className="h-5 w-5" /></span>
                      <p className="text-sm font-medium text-ink">Nothing coming up</p>
                      <p className="text-xs text-muted mt-1">No events in this window.</p>
                    </div>
                  );
                }
                return (
                  <div className="border-t border-line divide-y divide-line max-h-[calc(100vh-230px)] overflow-y-auto">
                    {list.map(event => {
                      const diffMs = new Date(event.eventDate + 'T00:00:00').getTime() - new Date(t + 'T00:00:00').getTime();
                      const daysLeft = Math.round(diffMs / 86400000);
                      const property = event.propertyId ? properties.find(p => p.id === event.propertyId) : null;
                      const catLabel = event.category.replace(/_/g, ' ');
                      const isUrgent = event.priority === 'urgent' || event.priority === 'high';
                      const eventMonth = new Date(event.eventDate + 'T00:00:00').toLocaleString('en-US', { month: 'short' });
                      const eventDay = new Date(event.eventDate + 'T00:00:00').getDate();
                      return (
                        <div
                          key={event.id}
                          className="flex items-center gap-2.5 px-3.5 py-2.5 cursor-pointer hover:bg-canvas/60 transition-colors"
                          onClick={() => navigate('/calendar')}
                        >
                          <div className="w-[34px] h-[34px] rounded-lg bg-canvas flex flex-col items-center justify-center flex-shrink-0">
                            <span className="text-[8.5px] uppercase text-faint leading-none tracking-wide">{eventMonth}</span>
                            <span className="text-[14px] font-semibold text-ink leading-none">{eventDay}</span>
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-[13px] font-medium text-ink truncate">{event.title}</p>
                            <p className="text-[11px] text-muted capitalize truncate mt-0.5">{catLabel}{property ? ` · ${property.name || property.address}` : ''}</p>
                          </div>
                          <Badge variant={daysLeft <= 3 ? (isUrgent ? 'destructive' : 'warning') : 'default'} className="flex-shrink-0 whitespace-nowrap text-[10px]">
                            {daysLeft === 0 ? 'Today' : daysLeft === 1 ? '1d' : `${daysLeft}d`}
                          </Badge>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </CardContent>
          </Card>
        </aside>
      </div>

      {/* Drill-down modal for expense categories */}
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

function DashboardSkeleton() {
  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      <div className="flex items-start justify-between gap-4">
        <div>
          <Skeleton className="h-3 w-28" />
          <Skeleton className="mt-2.5 h-8 w-48" />
        </div>
        <Skeleton className="h-4 w-24 mt-3" />
      </div>
      <div className="grid gap-3 sm:gap-4 grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <StatCardSkeleton key={i} />)}
      </div>
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => <StatCardSkeleton key={i} />)}
      </div>
      <Skeleton className="h-3 w-16" />
      <div className="grid gap-4 md:grid-cols-[5fr_3fr]">
        <div className="rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center gap-2 mb-4">
            <Skeleton className="h-7 w-7 rounded-lg" />
            <Skeleton className="h-5 w-36" />
          </div>
          <Skeleton className="h-[260px] w-full rounded-lg" />
        </div>
        <div className="rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Skeleton className="h-7 w-7 rounded-lg" />
              <Skeleton className="h-5 w-24" />
            </div>
            <Skeleton className="h-7 w-28 rounded-lg" />
          </div>
          <Skeleton className="h-[180px] w-full rounded-full mx-auto max-w-[180px]" />
        </div>
      </div>
    </div>
  );
}
