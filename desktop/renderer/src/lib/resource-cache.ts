// Stale-while-revalidate cache for renderer resources. Framework-free so the
// unit suite can cover TTL, single-flight and invalidation races.
type CacheEntry = { value: unknown; at: number };
type Listener = () => void;

const entries = new Map<string, CacheEntry>();
const generations = new Map<string, number>(); // invalidation bumps it
const inflight = new Map<string, Promise<unknown>>();
const listeners = new Map<string, Set<Listener>>();

export function readCache<T>(key: string): { value: T; at: number } | null {
  const entry = entries.get(key);
  return entry ? { value: entry.value as T, at: entry.at } : null;
}

// `at` 0 marks an entry as stale: the value stays visible while it revalidates.
export function writeCache<T>(key: string, value: T, at = Date.now()): void {
  entries.set(key, { value, at });
}

export function isFresh(key: string, ttlMs: number, now = Date.now()): boolean {
  const entry = entries.get(key);
  return entry !== undefined && now - entry.at < ttlMs;
}

export function generationOf(key: string): number { return generations.get(key) || 0; }

export function invalidateCache(key: string): void {
  generations.set(key, generationOf(key) + 1);
  const entry = entries.get(key);
  if (entry) entries.set(key, { value: entry.value, at: 0 });
  for (const listener of listeners.get(key) || []) listener();
}

export function subscribeCache(key: string, listener: Listener): () => void {
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(listener);
  return () => { set.delete(listener); if (!set.size) listeners.delete(key); };
}

export async function loadCache<T>(key: string, loader: () => Promise<T>, { ttlMs = 0, force = false }: { ttlMs?: number; force?: boolean } = {}): Promise<T> {
  if (!force && isFresh(key, ttlMs)) return entries.get(key)!.value as T;
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const generation = generationOf(key);
  const promise = (async () => {
    try {
      const value = await loader();
      // A response that started before an invalidation must not commit.
      if (generationOf(key) === generation) writeCache(key, value);
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, promise);
  return promise;
}

export function resetResourceCache(): void { entries.clear(); generations.clear(); inflight.clear(); }
