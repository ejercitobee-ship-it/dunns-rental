import { useCallback, useEffect, useState } from 'react';
import { Gavel, HandCoins, PauseCircle, DoorOpen, FileWarning, FileClock } from 'lucide-react';
import { Badge } from './ui/Badge';
import { STATUS_LABEL as EVICTION_STATUS_LABEL, STATUS_BADGE as EVICTION_STATUS_BADGE } from './EvictionSection';
import { evictionsApi, paymentPlansApi, noticesApi, type PaymentPlan } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { todayLocalDate, formatDate } from '../lib/utils';
import type { EvictionStatus, LeaseStatus } from '../types';

// ---------------------------------------------------------------------------
// At-a-glance status chips shown next to a tenant's name (profile + lists):
// in eviction, a served 5 day notice, a served pre 5 day warning, on a
// payment plan, payment plan behind, move-out scheduled, rent paused.
// "Months behind" is deliberately NOT here: the rent lists already surface
// that on their own.
// ---------------------------------------------------------------------------

type FlagVariant = 'destructive' | 'warning' | 'secondary';

export interface TenantFlag {
  key: 'eviction' | 'fiveday' | 'pre5day' | 'plan' | 'paused' | 'moveout';
  label: string;
  variant: FlagVariant;
}

/** The notice type worth flagging on the name: a served (sent, not yet
 *  acknowledged) 5 day notice, else a served pre 5 day warning. */
export type OpenNoticeFlag = 'five_day' | 'pre_5_day' | null;

/** Pick the most serious open escalation notice from a tenant's notice list.
 *  Only notices that have been served (status 'sent') count; a draft shows
 *  nothing and an acknowledged one has cleared. 5 day outranks pre 5 day. */
export function openNoticeFlag(notices: { type: string; status: string }[]): OpenNoticeFlag {
  let found: OpenNoticeFlag = null;
  for (const n of notices) {
    if (n.status !== 'sent') continue;
    if (n.type === 'five_day') return 'five_day';
    if (n.type === 'pre_5_day') found = 'pre_5_day';
  }
  return found;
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
  notice?: OpenNoticeFlag;
  plan?: { behind: boolean } | null;
  lease?: LeaseLike | null;
  today?: string;
}): TenantFlag[] {
  const { evictionStatus, notice, plan, lease } = opts;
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

  if (notice === 'five_day') {
    flags.push({ key: 'fiveday', label: '5 Day Notice', variant: 'destructive' });
  } else if (notice === 'pre_5_day') {
    flags.push({ key: 'pre5day', label: 'Pre 5 Day', variant: 'warning' });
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
  fiveday: FileWarning,
  pre5day: FileClock,
  plan: HandCoins,
  paused: PauseCircle,
  moveout: DoorOpen,
};

/** Renders the chips. Returns null when there are none. Pass `iconOnly` for
 *  compact, icon-only pills (the label moves to a hover tooltip + aria-label),
 *  used where the row is tight such as the Tenants list. */
export function TenantFlags({
  flags,
  className,
  iconOnly,
}: {
  flags: TenantFlag[];
  className?: string;
  iconOnly?: boolean;
}) {
  if (flags.length === 0) return null;
  return (
    <span className={`inline-flex flex-wrap items-center gap-1 ${className ?? ''}`}>
      {flags.map(f => {
        const Icon = FLAG_ICON[f.key];
        return iconOnly ? (
          <Badge
            key={f.key}
            variant={f.variant}
            title={f.label}
            aria-label={f.label}
            className="px-1.5 py-1"
          >
            <Icon className="h-3.5 w-3.5" />
          </Badge>
        ) : (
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
  const [noticeByTenant, setNoticeByTenant] = useState<Map<string, OpenNoticeFlag>>(new Map());

  useEffect(() => {
    if (hasPermission('tenants_view')) {
      noticesApi.getAll().then(list => {
        const m = new Map<string, OpenNoticeFlag>();
        for (const n of list) {
          if (!n.tenantId) continue;
          if (n.status !== 'sent') continue;
          if (n.type !== 'five_day' && n.type !== 'pre_5_day') continue;
          const existing = m.get(n.tenantId);
          // 5 day outranks pre 5 day; never downgrade.
          if (existing !== 'five_day') m.set(n.tenantId, n.type);
        }
        setNoticeByTenant(m);
      }).catch(() => {});
    }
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
        notice: tenantId ? noticeByTenant.get(tenantId) ?? null : null,
        plan: tenantId ? planByTenant.get(tenantId) ?? null : null,
        lease,
      }),
    [evictionByTenant, planByTenant, noticeByTenant],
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
      <HandCoins className="h-3 w-3" /> {behind ? 'Payment plan behind' : 'Payment plan'}
    </Badge>
  );
}

/**
 * Self-contained notice chip for the tenant profile header: shows a served
 * (sent, not acknowledged) 5 day notice, else a served pre 5 day warning.
 */
export function NoticeFlagBadge({ tenantId }: { tenantId: string }) {
  const { hasPermission } = useAuth();
  const [notice, setNotice] = useState<OpenNoticeFlag>(null);

  useEffect(() => {
    if (!hasPermission('tenants_view')) return;
    noticesApi.getAll({ tenantId }).then(list => {
      setNotice(openNoticeFlag(list.map(n => ({ type: n.type, status: n.status }))));
    }).catch(() => {});
  }, [tenantId, hasPermission]);

  if (!notice) return null;
  const isFive = notice === 'five_day';
  const Icon = isFive ? FileWarning : FileClock;
  return (
    <Badge variant={isFive ? 'destructive' : 'warning'} className="flex items-center gap-1">
      <Icon className="h-3 w-3" /> {isFive ? '5 Day Notice' : 'Pre 5 Day'}
    </Badge>
  );
}
