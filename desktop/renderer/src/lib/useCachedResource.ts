import { useCallback, useEffect, useRef, useState } from 'react';
import { loadCache, readCache, subscribeCache } from './resource-cache';

/** Cached resource with stale-while-revalidate: cached value renders at once,
 *  the loader always revalidates on mount, and invalidations re-run it.
 *  The cache never suppresses a fresh response (including an error). */
export function useCachedResource<T>(key: string, loader: () => Promise<T>) {
  const [data, setData] = useState<T | null>(() => (readCache(key)?.value as T) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const mounted = useRef(true);

  const run = useCallback(async (force: boolean) => {
    setRefreshing(true);
    try {
      const value = await loadCache(key, () => loaderRef.current(), { force });
      if (mounted.current) { setData(value); setError(null); }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  }, [key]);

  useEffect(() => {
    mounted.current = true;
    const cached = readCache(key);
    if (cached) setData(cached.value as T);
    void run(true);
    const off = subscribeCache(key, () => { void run(true); });
    return () => { mounted.current = false; off(); };
  }, [key, run]);

  const refresh = useCallback(() => run(true), [run]);
  return { data, error, refreshing, refresh };
}
