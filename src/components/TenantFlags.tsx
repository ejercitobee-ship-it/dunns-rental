import { useCallback, useEffect, useState } from 'react';
import { Gavel, CreditCard, PauseCircle, CalendarClock } from 'lucide-react';
import { Badge } from './ui/Badge';
import { STATUS_LABEL as EVICTION_STATUS_LABEL, STATUS_BADGE as EVICTION_STATUS_BADGE } from './EvictionSection';
import { evictionsApi, paymentPlansApi, type PaymentPlan } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { todayLocalDate, formatDate } from '../lib/utils';
import type { EvictionStatus, LeaseStatus } from '../types';

// ---------------------------------------------------------------------------
// At-a-glance status chips shown next to a tenant's name (profile + lists):
// in eviction, on a payment plan, payment plan behind, move-out scheduled,
// rent paused. "Months behind" is deliberately NOT here: the rent lists
// already surface that on their own.
// ---------------------------------------------------------------------------

type FlagVariant = 'destructive' | 'warning' | 'secondary';

export interface TenantFlag {
  key: 'eviction' | 'plan' | 'paused' | 'moveout';
  label: string;
  variant: FlagVariant;
}

/** The one payment plan worth flagging (active or defaulted), or null. */
export function relevantPlan(plans: PaymentPlan[]): PaymentPlan | null {
  return plans.find(p => p.status === 'active' || p.status === 'defaulted') ?? null;
}

/** A plan is "behind" if it defaulted, has a missed installment, or has a
 *  still-pending installment whose due date has already passed. */
export function planIsBehind(plan: PaymentPlan, today: string = todayLocalDate()): boolean {
  if (plan.status === 'defaulted') return true;
  return (plan.installments ?? []).some(
    i => i.status === 'missed' || (i.status === 'pending' && i.due_date < today),
  );
}

interface LeaseLike {
  status: LeaseStatus;
  endDate?: string;
  endReason?: string;
}

/** Pure: turn the raw per-tenant state into an ordered list of chips
 *  (most serious first). Eviction status colour mirrors the Evictions page. */
export function buildTenantFlags(opts: {
  evictionStatus?: EvictionStatus | null;
  plan?: { behind: boolean } | null;
  lease?: LeaseLike | null;
  today?: string;
}): TenantFlag[] {
  const { evictionStatus, plan, lease } = opts;
  const today = opts.today ?? todayLocalDate();
  const flags: TenantFlag[] = [];

  if (evictionStatus) {
    const v = EVICTION_STATUS_BADGE[evictionStatus];
    flags.push({
      key: 'eviction',
      label: EVICTION_STATUS_LABEL[evictionStatus],
      variant: v === 'destructive' ? 'destructive' : v === 'secondary' ? 'secondary' : 'warning',
    });
  }

  if (plan) {
    flags.push(
      plan.behind
        ? { key: 'plan', label: 'Payment plan behind', variant: 'destructive' }
        : { key: 'plan', label: 'Payment plan', variant: 'secondary' },
    );
  }

  if (lease?.status === 'paused') {
    flags.push({ key: 'paused', label: 'Rent paused', variant: 'warning' });
  }

  if (lease && lease.status !== 'ended' && lease.endDate && lease.endReason && lease.endDate >= today) {
    flags.push({ key: 'moveout', label: `Move-out ${formatDate(lease.endDate)}`, variant: 'warning' });
  }

  return flags;
}

const FLAG_ICON: Record<TenantFlag['key'], typeof Gavel> = {
  eviction: Gavel,
  plan: CreditCard,
  paused: PauseCircle,
  moveout: CalendarClock,
};

/** Renders the chips. Returns null when there are none. */
export function TenantFlags({ flags, className }: { flags: TenantFlag[]; className?: string }) {
  if (flags.length === 0) return null;
  return (
    <span className={`inline-flex flex-wrap items-center gap-1 ${className ?? ''}`}>
      {flags.map(f => {
        const Icon = FLAG_ICON[f.key];
        return (
          <Badge key={f.key} variant={f.variant} className="flex items-center gap-1 whitespace-nowrap">
            <Icon className="h-3 w-3" /> {f.label}
          </Badge>
        );
      })}
    </span>
  );
}

/**
 * Loads active evictions and payment plans ONCE for list views (Dashboard,
 * Rent Management), so a list of N tenants costs two requests, not 2N.
 * `flagsFor(tenantId, lease)` then composes the chips for any row.
 */
export function useTenantFlagMaps() {
  const { hasPermission } = useAuth();
  const [evictionByTenant, setEvictionByTenant] = useState<Map<string, EvictionStatus>>(new Map());
  const [planByTenant, setPlanByTenant] = useState<Map<string, { behind: boolean }>>(new Map());

  useEffect(() => {
    if (hasPermission('evictions_view')) {
      evictionsApi.getAll().then(list => {
        const m = new Map<string, EvictionStatus>();
        for (const e of list) {
          if (e.status === 'completed' || e.status === 'dismissed') continue;
          if (!m.has(e.tenantId)) m.set(e.tenantId, e.status); // list is newest-first
        }
        setEvictionByTenant(m);
      }).catch(() => {});
    }
    if (hasPermission('rents_view')) {
      paymentPlansApi.list().then(list => {
        const today = todayLocalDate();
        const m = new Map<string, { behind: boolean }>();
        for (const p of list) {
          if (p.status !== 'active' && p.status !== 'defaulted') continue;
          const behind = planIsBehind(p, today);
          const existing = m.get(p.tenant_id);
          // Prefer a behind plan over a healthy one if a tenant has several.
          if (!existing || (behind && !existing.behind)) m.set(p.tenant_id, { behind });
        }
        setPlanByTenant(m);
      }).catch(() => {});
    }
  }, [hasPermission]);

  const flagsFor = useCallback(
    (tenantId: string | undefined, lease?: LeaseLike | null): TenantFlag[] =>
      buildTenantFlags({
        evictionStatus: tenantId ? evictionByTenant.get(tenantId) ?? null : null,
        plan: tenantId ? planByTenant.get(tenantId) ?? null : null,
        lease,
      }),
    [evictionByTenant, planByTenant],
  );

  return { flagsFor };
}

/**
 * Self-contained payment-plan chip for the tenant profile header, mirroring
 * EvictionBadge (eviction, paused and move-out already render there).
 */
export function PaymentPlanBadge({ tenantId }: { tenantId: string }) {
  const { hasPermission } = useAuth();
  const [plan, setPlan] = useState<PaymentPlan | null>(null);

  useEffect(() => {
    if (!hasPermission('rents_view')) return;
    paymentPlansApi.list({ tenantId }).then(list => {
      setPlan(relevantPlan(list));
    }).catch(() => {});
  }, [tenantId, hasPermission]);

  if (!plan) return null;
  const behind = planIsBehind(plan);
  return (
    <Badge variant={behind ? 'destructive' : 'secondary'} className="flex items-center gap-1">
      <CreditCard className="h-3 w-3" /> {behind ? 'Payment plan behind' : 'Payment plan'}
    </Badge>
  );
}
