import { useEffect, useMemo, useState } from 'react';
import { Printer } from 'lucide-react';
import { Card, CardContent } from './ui/Card';
import { Button } from './ui/Button';
import type { VendorStatementData } from '../lib/api';
import { formatCurrency, formatDate, todayLocalDate } from '../lib/utils';

const inputClass =
  'px-3 py-2 border border-line rounded-lg bg-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/10';

/**
 * A vendor's payment statement: every job the office paid them in a period, with
 * a total, and a Print / Save as PDF button. Shared by the vendor's own portal
 * page and the staff view, so both always show the same numbers. The caller
 * supplies `load`, which is the only difference between them.
 */
export function VendorStatement({
  load,
}: {
  load: (from: string, to: string) => Promise<VendorStatementData>;
}) {
  const thisYear = Number(todayLocalDate().slice(0, 4));
  const years = useMemo(() => Array.from({ length: 5 }, (_, i) => thisYear - i), [thisYear]);
  const [period, setPeriod] = useState<string>(String(thisYear)); // a year, or 'custom'
  const [customFrom, setCustomFrom] = useState(`${thisYear}-01-01`);
  const [customTo, setCustomTo] = useState(todayLocalDate());
  const [data, setData] = useState<VendorStatementData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const range = useMemo(() => {
    if (period === 'custom') return { from: customFrom, to: customTo };
    return { from: `${period}-01-01`, to: `${period}-12-31` };
  }, [period, customFrom, customTo]);

  const rangeValid = !!range.from && !!range.to && range.from <= range.to;

  useEffect(() => {
    if (!rangeValid) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    load(range.from, range.to)
      .then((d) => { if (!cancelled) { setData(d); setError(null); } })
      .catch((e) => { if (!cancelled) setError((e as Error).message || 'Could not load the statement.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [load, range.from, range.to, rangeValid]);

  return (
    <div className="space-y-4">
      <div data-no-print className="flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="block text-xs font-medium text-muted mb-1">Period</span>
          <select className={inputClass} value={period} onChange={(e) => setPeriod(e.target.value)}>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
            <option value="custom">Custom range</option>
          </select>
        </label>
        {period === 'custom' && (
          <>
            <label className="block">
              <span className="block text-xs font-medium text-muted mb-1">From</span>
              <input type="date" className={inputClass} value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-muted mb-1">To</span>
              <input type="date" className={inputClass} value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
            </label>
          </>
        )}
        <Button variant="secondary" onClick={() => window.print()} disabled={!data || loading}>
          <Printer className="h-4 w-4 mr-1.5" /> Print or save as PDF
        </Button>
      </div>

      {!rangeValid && (
        <p data-no-print className="text-sm text-danger">The start date must be on or before the end date.</p>
      )}

      {error ? (
        <Card><CardContent className="py-8 text-center text-sm text-danger">{error}</CardContent></Card>
      ) : !data ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted">Loading.</CardContent></Card>
      ) : (
        <Card>
          <CardContent className={`py-6 px-6 ${loading ? 'opacity-60' : ''}`}>
            <div className="flex items-start justify-between gap-4 border-b border-line pb-4">
              <div>
                <div className="font-display text-xl font-semibold text-ink">{data.company.name}</div>
                {data.company.lines.map((l) => (
                  <div key={l} className="text-xs text-muted mt-0.5">{l}</div>
                ))}
              </div>
              <div className="text-right">
                <div className="text-[11px] uppercase tracking-[0.12em] text-muted">Payment statement</div>
                <div className="text-sm text-ink mt-1">{formatDate(data.from)} to {formatDate(data.to)}</div>
              </div>
            </div>

            <div className="py-4 text-sm">
              <div className="text-xs uppercase tracking-wider text-muted">Paid to</div>
              <div className="font-medium text-ink mt-0.5">{data.vendor.companyName || data.vendor.name}</div>
              {data.vendor.companyName && <div className="text-muted">{data.vendor.name}</div>}
            </div>

            {data.rows.length === 0 ? (
              <p className="text-sm text-muted py-6 text-center">No payments in this period.</p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wider text-muted border-b border-line">
                    <th className="py-2 pr-3 font-semibold">Date paid</th>
                    <th className="py-2 pr-3 font-semibold">Job</th>
                    <th className="py-2 pr-3 font-semibold">Property</th>
                    <th className="py-2 text-right font-semibold">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.id} className="border-b border-line/60 align-top">
                      <td className="py-2 pr-3 whitespace-nowrap">{formatDate(r.paidAt)}</td>
                      <td className="py-2 pr-3">{r.title}</td>
                      <td className="py-2 pr-3 text-muted">{r.location || '-'}</td>
                      <td className="py-2 text-right tabular-nums">{formatCurrency(r.amount)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={3} className="pt-3 pr-3 text-right font-semibold text-ink">
                      Total paid ({data.count} {data.count === 1 ? 'job' : 'jobs'})
                    </td>
                    <td className="pt-3 text-right font-semibold text-ink tabular-nums">{formatCurrency(data.total)}</td>
                  </tr>
                </tfoot>
              </table>
            )}

            <p className="text-xs text-muted mt-6">
              Lists jobs the office has marked paid, by the date of payment. Questions about a payment? Contact {data.company.name}.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
