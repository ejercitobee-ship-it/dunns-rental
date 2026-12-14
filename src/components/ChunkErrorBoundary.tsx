import { Component } from 'react';
import type { ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

/**
 * Drop the service worker's cached build assets before reloading. The service
 * worker serves `/assets/*` cache first, so a plain reload can keep handing
 * back the same stale files and the error screen just reappears. Clearing the
 * caches and pulling the latest worker guarantees the reload fetches fresh
 * code. Best effort: any failure falls through to the reload anyway.
 *
 * `unregisterWorker` controls how hard we go:
 *   - false (automatic first recovery): just clear caches and `update()` the
 *     worker, so push subscriptions survive the common post-deploy reload.
 *   - true (manual "Reload" button, i.e. the light path already failed):
 *     also unregister the worker so the reload loads uncontrolled and fetches
 *     everything fresh, exactly like a private window. This is the only way
 *     out when the controlling worker is wedged on a stale shell. The worker
 *     re-registers on the next load and push re-subscribes automatically.
 */
async function clearStaleAppCache(unregisterWorker = false): Promise<void> {
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => (unregisterWorker ? r.unregister() : r.update())));
    }
  } catch {
    /* best effort; reload regardless */
  }
}

/**
 * Catches chunk-load failures caused by Cloudflare deploying new JS bundles
 * while the browser still has old HTML cached (the old chunk filenames no
 * longer exist). On error, it clears the cached assets and reloads the page
 * so the browser fetches the new HTML with the correct chunk references.
 *
 * The reload uses a sessionStorage flag to avoid an infinite reload loop:
 * if the page has already been reloaded once in this session for this
 * reason, it shows a manual "Reload" button instead. That button also clears
 * the cache, so it can never loop on the same stale files.
 */
export class ChunkErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    const isChunkError =
      error.message?.includes('Failed to fetch dynamically imported module') ||
      error.message?.includes('Loading chunk') ||
      error.message?.includes('Importing a module script failed') ||
      error.name === 'ChunkLoadError';

    if (isChunkError) {
      const key = 'chunk-reload-attempted';
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        clearStaleAppCache().finally(() => window.location.reload());
        return;
      }
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-canvas flex items-center justify-center p-6">
          <div className="text-center max-w-sm">
            <p className="text-lg font-display font-semibold text-ink mb-2">
              Something went wrong
            </p>
            <p className="text-sm text-muted mb-6">
              A new version of the app was deployed. Please reload to get the latest version.
            </p>
            <button
              onClick={() => {
                sessionStorage.removeItem('chunk-reload-attempted');
                // The automatic cache-clear reload already failed to recover
                // (that is why this button is showing), so go all the way and
                // unregister the wedged worker for a guaranteed clean reload.
                clearStaleAppCache(true).finally(() => window.location.reload());
              }}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-white text-sm font-medium hover:bg-primary/90 transition-colors"
            >
              Reload
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
