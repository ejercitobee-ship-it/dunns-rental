import { useEffect, useMemo, useState } from 'react';
import { Loader2, Users, ArrowRight } from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { useToast } from '../context/ToastContext';
import { vendorsApi } from '../lib/api';
import { suggestVendorGroups, type VendorRow } from '../lib/vendors';
import { formatCurrency } from '../lib/utils';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  /** Called after a successful merge so the page can refresh its expense data. */
  onMerged?: () => void;
}

interface GroupState {
  canonical: string;
  selected: Set<string>;
}

/**
 * Finds look-alike vendor names on expense records and lets the office merge
 * each group into one canonical name. Grouping is a suggestion (see
 * src/lib/vendors.ts); the user confirms the name to keep and which variants to
 * fold in before anything changes.
 */
export function VendorCleanupModal({ isOpen, onClose, onMerged }: Props) {
  const { showToast } = useToast();
  const [loading, setLoading] = useState(false);
  const [vendors, setVendors] = useState<VendorRow[]>([]);
  const [groupState, setGroupState] = useState<Record<number, GroupState>>({});
  const [merging, setMerging] = useState<number | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      setVendors(await vendorsApi.list());
    } catch {
      showToast('Could not load vendors', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) load();
    else { setVendors([]); setGroupState({}); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const groups = useMemo(() => suggestVendorGroups(vendors), [vendors]);

  // Seed per-group state (all members selected, highest-spend name as canonical)
  // whenever the suggested groups change.
  useEffect(() => {
    const next: Record<number, GroupState> = {};
    groups.forEach((g, i) => {
      next[i] = { canonical: g.canonical, selected: new Set(g.members.map(m => m.name)) };
    });
    setGroupState(next);
  }, [groups]);

  const toggleMember = (gi: number, name: string) => {
    setGroupState(prev => {
      const gs = prev[gi];
      if (!gs) return prev;
      const selected = new Set(gs.selected);
      if (selected.has(name)) selected.delete(name); else selected.add(name);
      return { ...prev, [gi]: { ...gs, selected } };
    });
  };

  const setCanonical = (gi: number, value: string) => {
    setGroupState(prev => ({ ...prev, [gi]: { ...prev[gi], canonical: value } }));
  };

  const mergeGroup = async (gi: number) => {
    const gs = groupState[gi];
    if (!gs) return;
    const to = gs.canonical.trim();
    const from = [...gs.selected];
    if (!to) { showToast('Enter the name to keep', 'error'); return; }
    if (from.filter(n => n !== to).length === 0) {
      showToast('Select at least one other name to merge into the one you are keeping', 'error');
      return;
    }
    setMerging(gi);
    try {
      const res = await vendorsApi.merge(from, to);
      showToast(
        `Merged into "${res.canonical}": ${res.expensesUpdated} expense${res.expensesUpdated === 1 ? '' : 's'} updated`,
        'success',
      );
      onMerged?.();
      await load();
    } catch {
      showToast('Could not merge those names', 'error');
    } finally {
      setMerging(null);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Clean up vendor names" size="lg">
      <p className="text-sm text-muted mb-4">
        These vendor names look like the same person or company spelled different ways, which splits
        their payments on your 1099 tracker. Pick the name to keep, uncheck anything that does not belong,
        then merge. This renames the vendor on every matching expense (and maintenance record) so their
        totals add up correctly.
      </p>

      {loading ? (
        <div className="flex items-center justify-center py-12 text-muted">
          <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading vendors…
        </div>
      ) : groups.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <span className="w-12 h-12 rounded-xl bg-positive-soft text-positive grid place-items-center mb-3">
            <Users className="h-6 w-6" />
          </span>
          <p className="text-sm font-medium text-ink">No look-alike names found</p>
          <p className="text-sm text-muted mt-1">
            {vendors.length > 0
              ? `All ${vendors.length} vendor name${vendors.length === 1 ? '' : 's'} on your expenses look distinct.`
              : 'There are no vendor names on your expenses yet.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {groups.map((g, gi) => {
            const gs = groupState[gi];
            const selectedCount = gs ? [...gs.selected].filter(n => n !== (gs.canonical.trim())).length : 0;
            return (
              <div key={g.members.map(m => m.name).join('|')} className="rounded-xl border border-line p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <span className="text-xs font-semibold text-muted uppercase tracking-wider">
                    {g.members.length} similar names · {formatCurrency(g.total)} total
                  </span>
                </div>

                <div className="space-y-1.5 mb-3">
                  {g.members.map(m => (
                    <label key={m.name} className="flex items-center gap-3 text-sm cursor-pointer">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-line accent-primary"
                        checked={gs ? gs.selected.has(m.name) : true}
                        onChange={() => toggleMember(gi, m.name)}
                      />
                      <span className="flex-1 text-ink">{m.name}</span>
                      <span className="text-muted tnum text-xs">
                        {m.count} expense{m.count === 1 ? '' : 's'} · {formatCurrency(m.total)}
                      </span>
                    </label>
                  ))}
                </div>

                <div className="flex flex-col sm:flex-row sm:items-end gap-2 pt-3 border-t border-line">
                  <div className="flex-1">
                    <label className="block text-xs font-medium text-muted mb-1">Name to keep</label>
                    <input
                      type="text"
                      value={gs?.canonical ?? ''}
                      onChange={e => setCanonical(gi, e.target.value)}
                      className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                  </div>
                  <Button
                    onClick={() => mergeGroup(gi)}
                    disabled={merging === gi || selectedCount === 0}
                    className="w-full sm:w-auto"
                  >
                    {merging === gi
                      ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Merging…</>
                      : <><ArrowRight className="h-4 w-4 mr-2" /> Merge {selectedCount} name{selectedCount === 1 ? '' : 's'}</>}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
