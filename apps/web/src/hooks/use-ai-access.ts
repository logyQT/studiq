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

/** The key saved for the signed-in account on this device; `null` during SSR/hydration. */
export function useStoredAiKey(): StoredAiKey | null {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [stored, setStored] = useState<StoredAiKey | null>(null);

  useEffect(() => {
    setStored(readAiByok(userId));
    return subscribeAiByok(() => setStored(readAiByok(userId)));
  }, [userId]);

  return stored;
}

/** The key to attach to a chat request: only on a staging deployment that enabled BYOK. */
export function useAiByokKey(): string | null {
  const { data: capability, isError } = useAiByokCapability();
  const stored = useStoredAiKey();
  if (isError || capability?.enabled !== true) return null;
  return stored?.apiKey ?? null;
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
 * Whether the caller can use the AI surfaces: the `ai.chat` entitlement, or a
 * staging deployment with a key saved on this device. It is `false` during SSR
 * and hydration (nothing is known yet) and on any capability error, so a broken
 * check never opens the surface.
 */
export function useAiAccess(): boolean {
  const entitlement = useEntitlement();
  const { data: capability, isError } = useAiByokCapability();
  const stored = useStoredAiKey();

  return resolveAiAccess({
    entitled: entitlement('ai.chat'),
    capabilityEnabled: capability?.enabled === true,
    capabilityFailed: isError,
    hasStoredKey: stored !== null,
  });
}
