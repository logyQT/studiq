'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiQuery } from '@/hooks/use-api';
import { useEntitlement } from '@/hooks/use-entitlement';
import { readAiByok, subscribeAiByok, type StoredAiKey } from '@/lib/ai-byok';
import { aiKeys } from '@/lib/query-keys';

export interface AiByokCapability {
  enabled: boolean;
}

/**
 * The deployment's answer to "may I send my own key?". It is the staging
 * posture, so it changes only with a deploy; a failed read answers "no".
 */
export function useAiByokCapability() {
  const { user } = useAuth();

  return useApiQuery<AiByokCapability>({
    queryKey: aiKeys.byok,
    url: '/api/v1/ai/byok',
    staleTime: 5 * 60_000,
    // The endpoint is authenticated; asking before the user resolves caches a
    // 401 as the anonymous entry (#458).
    enabled: !!user,
  });
}

interface StoredAiKeyState {
  stored: StoredAiKey | null;
  /** The read has happened on the client; `false` during SSR and hydration. */
  resolved: boolean;
}

/** The stored key plus whether the client-side read has finished. */
function useStoredAiKeyState(): StoredAiKeyState {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [state, setState] = useState<StoredAiKeyState>({ stored: null, resolved: false });

  useEffect(() => {
    const read = () => setState({ stored: readAiByok(userId), resolved: true });
    read();
    return subscribeAiByok(read);
  }, [userId]);

  return state;
}

/** The key saved for the signed-in account on this device; `null` during SSR/hydration. */
export function useStoredAiKey(): StoredAiKey | null {
  return useStoredAiKeyState().stored;
}

/** The credential to attach to a chat request: only on a staging deployment that enabled BYOK. */
export function useAiByokConnection(): StoredAiKey | null {
  const { data: capability, isError } = useAiByokCapability();
  const stored = useStoredAiKey();
  if (isError || capability?.enabled !== true) return null;
  return stored;
}

/**
 * The access truth table. The entitlement opens the surface on its own; a
 * staging BYOK key opens it only when the capability says this account may use
 * one. A failed capability read never opens anything.
 */
export function resolveAiAccess(input: {
  entitled: boolean;
  capabilityEnabled: boolean;
  capabilityFailed: boolean;
  hasStoredKey: boolean;
}): boolean {
  if (input.entitled) return true;
  return !input.capabilityFailed && input.capabilityEnabled && input.hasStoredKey;
}

/**
 * Whether the access answer is final. Neither the capability query nor the
 * stored-key read may still be outstanding, so a caller that must not flash a
 * locked state waits on this.
 */
export function isAiAccessResolved(input: {
  capabilityPending: boolean;
  keyResolved: boolean;
}): boolean {
  return !input.capabilityPending && input.keyResolved;
}

interface AiAccessStatus {
  canUse: boolean;
  /** The entitlement and capability answers are in; `false` during SSR and hydration. */
  resolved: boolean;
}

/**
 * Whether the caller can use the AI surfaces, and whether that answer is final.
 * The entitlement opens the surface on its own; a staging BYOK key opens it
 * only when the capability says this account may use one. A failed capability
 * read never opens anything.
 */
export function useAiAccessStatus(): AiAccessStatus {
  const entitlement = useEntitlement();
  const { data: capability, isError, isPending } = useAiByokCapability();
  const { stored, resolved: keyResolved } = useStoredAiKeyState();

  return {
    canUse: resolveAiAccess({
      entitled: entitlement('ai.chat'),
      capabilityEnabled: capability?.enabled === true,
      capabilityFailed: isError,
      hasStoredKey: stored !== null,
    }),
    resolved: isAiAccessResolved({ capabilityPending: isPending, keyResolved }),
  };
}

/**
 * Whether the caller can use the AI surfaces. `false` during SSR and hydration
 * and on any capability error, so a broken check never opens the surface. A
 * consumer that must not flash a locked state uses `useAiAccessStatus()`.
 */
export function useAiAccess(): boolean {
  return useAiAccessStatus().canUse;
}
