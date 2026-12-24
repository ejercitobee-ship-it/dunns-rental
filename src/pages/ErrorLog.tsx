import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { CheckCircle2, ChevronDown, ChevronUp, Bug } from 'lucide-react';
import { Card, CardContent } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { PageHeader } from '../components/ui/PageHeader';
import { useAuth } from '../context/AuthContext';
import { errorLogApi, type ErrorLogData } from '../lib/api';

function when(ts: number): string {
  return new Date(ts * 1000).toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/**
 * Owner-only error log. Every server failure and page crash lands here tagged
 * with the feature it came from, so a problem points straight at where to look.
 */
export function ErrorLog() {
  const { isSuperAdmin } = useAuth();
  const owner = isSuperAdmin();
  const [status, setStatus] = useState<'open' | 'resolved'>('open');
  const [feature, setFeature] = useState<string | null>(null);
  const [data, setData] = useState<ErrorLogData | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const [tick, setTick] = useState(0);
  const reload = () => setTick(t => t + 1);

  useEffect(() => {
    if (!owner) return;
    let alive = true;
    errorLogApi.list(status, feature ?? undefined)
      .then(d => { if (alive) { setData(d); setError(''); } })
      .catch(() => { if (alive) setError('Could not load the error log.'); });
    return () => { alive = false; };
  }, [owner, status, feature, tick]);

  if (!owner) return <Navigate to="/" replace />;

  const resolve = async (ids: string[]) => { await errorLogApi.resolve(ids); reload(); };
  const resolveAll = async () => { await errorLogApi.resolveAll(); reload(); };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Administration"
        title="Error Log"
        description="Every problem the app hit, and which feature it came from. One failing feature does not stop the others."
        actions={status === 'open' && data && data.total > 0 ? (
          <Button variant="secondary" onClick={resolveAll}>
            <CheckCircle2 className="h-4 w-4 mr-1.5" />Mark all resolved
          </Button>
        ) : undefined}
      />

      {error && <p className="text-sm text-red-600">{error}</p>}

      {status === 'open' && data && data.summary.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setFeature(null)}
            className={`px-3 py-1.5 rounded-lg text-sm border ${feature === null ? 'bg-primary text-white border-primary' : 'border-line text-muted hover:text-ink'}`}
          >
            All features
          </button>
          {data.summary.map(s => (
            <button
              key={s.feature}
              onClick={() => setFeature(feature === s.feature ? null : s.feature)}
              className={`px-3 py-1.5 rounded-lg text-sm border ${feature === s.feature ? 'bg-primary text-white border-primary' : 'border-line text-muted hover:text-ink'}`}
            >
              {s.feature} <span className="opacity-70">({s.count})</span>
            </button>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-line bg-surface p-1 flex gap-1 w-fit">
        {(['open', 'resolved'] as const).map(s => (
          <button
            key={s}
            onClick={() => { setStatus(s); setFeature(null); }}
            className={`px-3 py-1.5 rounded-lg text-sm font-medium ${status === s ? 'bg-primary text-white' : 'text-muted hover:text-ink'}`}
          >
            {s === 'open' ? 'Open' : 'Resolved'}
          </button>
        ))}
      </div>

      {data && data.entries.length === 0 && (
        <Card><CardContent className="py-12 text-center">
          <Bug className="h-8 w-8 mx-auto text-muted mb-2" />
          <p className="text-sm text-muted">
            {status === 'open' ? 'No open problems. Everything is running clean.' : 'Nothing resolved yet.'}
          </p>
        </CardContent></Card>
      )}

      <div className="space-y-2">
        {data?.entries.map(e => (
          <Card key={e.id}>
            <CardContent className="py-3">
              <div className="flex items-start justify-between gap-3">
                <button className="flex-1 min-w-0 text-left" onClick={() => setOpen(open === e.id ? null : e.id)}>
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className="font-medium text-ink text-sm">{e.feature}</span>
                    <Badge variant={e.source === 'page' ? 'warning' : 'destructive'}>
                      {e.source === 'page' ? 'Page crash' : 'Server'}
                    </Badge>
                    <span className="text-xs text-muted">{when(e.createdAt)}</span>
                  </div>
                  <p className="text-sm text-muted break-words">{e.message}</p>
                  {e.path && <p className="text-xs text-muted mt-0.5">{e.method ? `${e.method} ` : ''}{e.path}</p>}
                </button>
                <div className="flex items-center gap-2 flex-shrink-0">
                  {status === 'open' && (
                    <Button variant="secondary" onClick={() => resolve([e.id])}>Resolve</Button>
                  )}
                  {e.stack && (open === e.id ? <ChevronUp className="h-4 w-4 text-muted" /> : <ChevronDown className="h-4 w-4 text-muted" />)}
                </div>
              </div>
              {open === e.id && e.stack && (
                <pre className="mt-3 p-3 rounded-lg bg-canvas text-xs text-muted overflow-x-auto whitespace-pre-wrap">{e.stack}</pre>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
