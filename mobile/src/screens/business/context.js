/** Shared handles for every Business tab and sheet: data, navigation, sheets. */
import { createContext, useContext, useEffect } from 'react';

export const BizContext = createContext(null);
export const useBiz = () => useContext(BizContext);

/** Cached hub read. Keeps the last good data while it refreshes or fails. */
export function useQuery(key, method, params, { maxAge = 30_000, enabled = true, timeout } = {}) {
  const { store, state, connected } = useBiz();
  const c = state.cache[key];
  const stale = c?.stale || 0;
  useEffect(() => {
    if (enabled && connected) store.query(key, method, params, { maxAge, timeout });
  }, [key, enabled, connected, stale, maxAge]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    data: c?.data ?? null,
    loading: enabled && !c?.data && !c?.error,
    refreshing: Boolean(c?.loading && c?.data),
    error: c?.error ? `Couldn’t load this: ${c.error}` : null,
    retry: () => store.query(key, method, params, { force: true, timeout }),
  };
}
