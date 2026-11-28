import type { QueryKey, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet } from '@/lib/api';
import { invalidateAfterWrite } from '@/lib/query-cache';

export interface OptimisticUpdate<TData, TVars> {
  queryKey: QueryKey;
  updater: (oldData: TData | undefined, vars: TVars) => TData | undefined;
}

export function useApiQuery<T>(opts: {
  queryKey: QueryKey;
  url: string;
  enabled?: boolean;
  staleTime?: number;
  gcTime?: number;
  /**
   * Authority payloads set this even though `QueryProvider` already defaults to
   * `true`: ADR-0015 §13 batch 7 makes "refetch on focus ≤60 s" a requirement of
   * these two queries, and a provider-wide default is not a place a requirement
   * can live — changing it would silently remove their only signal for a change
   * made elsewhere (another tab's role edit, an admin kill switch).
   */
  refetchOnWindowFocus?: boolean;
  /** Overrides the global retry policy; a function sees the failure count and the error. */
  retry?: boolean | number | ((failureCount: number, error: Error) => boolean);
}): UseQueryResult<T> {
  return useQuery({
    queryKey: opts.queryKey,
    queryFn: () => apiGet<T>(opts.url),
    staleTime: opts.staleTime ?? Infinity,
    gcTime: opts.gcTime ?? 30 * 60 * 1000,
    enabled: opts.enabled,
    ...(opts.refetchOnWindowFocus !== undefined
      ? { refetchOnWindowFocus: opts.refetchOnWindowFocus }
      : {}),
    // Only forward when set: an explicit `undefined` would clobber the global
    // `retry: 2` from `QueryProvider` with TanStack's built-in default.
    ...(opts.retry !== undefined ? { retry: opts.retry } : {}),
  });
}

export function useApiMutation<TData, TVars, TContext = unknown>(opts: {
  mutationFn: (vars: TVars) => Promise<TData>;
  invalidateKeys?: QueryKey[];
  optimisticUpdate?: OptimisticUpdate<TData, TVars>;
  onMutate?: (vars: TVars) => TContext | Promise<TContext>;
  onError?: (error: Error, vars: TVars, context: TContext | undefined) => void;
  onSettled?: () => void;
  /**
   * TanStack's default (`'online'`) pauses the mutation while the browser
   * reports offline: `mutationFn` never runs and the queued call replays on
   * reconnect. `'always'` sends the request now so its failure reaches the
   * caller's `catch` — the quiz editor needs that for `auto_save_failed` /
   * `save_failed` (EDU-QZ-04).
   */
  networkMode?: 'always' | 'online' | 'offlineFirst';
}): UseMutationResult<TData, Error, TVars, TContext | undefined> {
  const queryClient = useQueryClient();
  let snapshot: TData | undefined;

  return useMutation<TData, Error, TVars, TContext | undefined>({
    mutationFn: opts.mutationFn,
    // Only forward when set, so `useMutation` keeps TanStack's default for a
    // caller that does not opt in.
    ...(opts.networkMode !== undefined ? { networkMode: opts.networkMode } : {}),
    onMutate: async (vars) => {
      snapshot = undefined;
      if (opts.optimisticUpdate) {
        const { queryKey, updater } = opts.optimisticUpdate;
        await queryClient.cancelQueries({ queryKey });
        snapshot = queryClient.getQueryData<TData>(queryKey);
        queryClient.setQueryData(queryKey, updater(snapshot, vars));
      }
      // No context when the caller supplies none: `onMutate` is optional, so the
      // context type of the mutation carries `undefined`.
      return await opts.onMutate?.(vars);
    },
    onError: (error, vars, context) => {
      if (opts.optimisticUpdate && snapshot !== undefined) {
        queryClient.setQueryData(opts.optimisticUpdate.queryKey, snapshot);
        snapshot = undefined;
      }
      opts.onError?.(error, vars, context);
    },
    onSettled: () => {
      snapshot = undefined;
      if (opts.invalidateKeys?.length) {
        for (const key of opts.invalidateKeys) {
          void invalidateAfterWrite(queryClient, key);
        }
      }
      opts.onSettled?.();
    },
  });
}
