import { Component } from 'react';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { errorLogApi } from '../lib/api';

function isChunkError(error: Error): boolean {
  return (
    error.message?.includes('Failed to fetch dynamically imported module') ||
    error.message?.includes('Loading chunk') ||
    error.message?.includes('Importing a module script failed') ||
    error.name === 'ChunkLoadError'
  );
}

interface Props {
  children: ReactNode;
  /** Changes when the user navigates, so the next page starts clean. */
  resetKey: string;
  /** Friendly area name shown in the error log. */
  feature: string;
  /** Where the crash happened, for the log. */
  path: string;
}
interface State { error: Error | null }

/**
 * Contains a crash to the page that caused it. The sidebar, header and every
 * other page keep working, the person sees a short "try again" card instead of
 * a blank screen, and the crash is sent to the error log. Chunk-load errors
 * (a new deploy) are passed up to ChunkErrorBoundary, which already handles
 * them with a cache-clearing reload.
 */
class Boundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    if (isChunkError(error)) return;
    errorLogApi.report(this.props.feature, error, this.props.path);
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (isChunkError(error)) throw error;
    return (
      <div className="rounded-2xl border border-line bg-surface p-8 text-center max-w-lg mx-auto my-10">
        <p className="text-lg font-display font-semibold text-ink mb-2">This page hit a problem</p>
        <p className="text-sm text-muted mb-5">
          The rest of the app is fine. The problem was reported so it can be fixed. Try again, or
          pick another page from the menu.
        </p>
        <div className="flex items-center justify-center gap-3">
          <button
            onClick={() => this.setState({ error: null })}
            className="px-4 py-2 rounded-xl bg-primary text-white text-sm font-medium hover:bg-primary/90 transition-colors"
          >
            Try again
          </button>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 rounded-xl border border-line text-sm font-medium text-ink hover:bg-canvas transition-colors"
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}

/** Turn a route into a readable area name, e.g. /payment-plans -> Payment plans. */
function featureFromRoute(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  const portal = parts[0] === 'portal';
  const seg = (portal ? parts[1] : parts[0]) || 'Dashboard';
  const base = seg.charAt(0).toUpperCase() + seg.slice(1).replace(/-/g, ' ');
  return portal ? `Portal: ${base}` : base;
}

export function PageErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <Boundary resetKey={pathname} feature={featureFromRoute(pathname)} path={pathname}>
      {children}
    </Boundary>
  );
}
