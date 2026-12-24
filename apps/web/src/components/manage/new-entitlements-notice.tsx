'use client';

import type { EntitlementProfile } from '@studiq/authz';
import { Badge } from '@studiq/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiQuery } from '@/hooks/use-api';
import { useEntitlements } from '@/hooks/use-entitlements';
import { browserStorage } from '@/lib/browser-storage';
import { newGrantableKeys, seenKeysStorageKey, takeSeenKeys } from '@/lib/new-grantable-keys';
import { getFeatureLabel } from '@/lib/pricing-features';

/** The plan features of the organization that are new to this admin on this role (#1483). */
export function NewEntitlementsNotice({
  roleId,
  profile,
}: {
  roleId: string;
  profile: EntitlementProfile;
}) {
  const t = useTranslations('ManageRolesPage');
  const tFeatures = useTranslations('PricingPage');
  const { user } = useAuth();
  const { data: entitlements } = useEntitlements();
  const plansQuery = useApiQuery<{ key: string; features: string[] }[]>({
    queryKey: ['subscription-plans', 'active'],
    url: '/api/v1/subscription-plans',
  });
  const planKey = entitlements?.plan.sources.find((source) => source.origin === 'org')?.planKey;
  const ceiling = plansQuery.data?.find((plan) => plan.key === planKey)?.features;
  const storageKey = user ? seenKeysStorageKey(user.id, roleId) : null;
  const [visit, setVisit] = useState<{ key: string; seen: string[] | null } | null>(null);

  // Read once per role: the marker is rewritten on read, and the notice must stay for the visit.
  // A ref, not the state: Strict Mode runs the effect again before the state is applied.
  const readKey = useRef<string | null>(null);
  useEffect(() => {
    const storage = browserStorage();
    if (!storage || !storageKey || !ceiling || readKey.current === storageKey) return;
    readKey.current = storageKey;
    setVisit({ key: storageKey, seen: takeSeenKeys(storage, storageKey, ceiling) });
  }, [storageKey, ceiling]);

  if (!ceiling || visit?.key !== storageKey) return null;
  const added = newGrantableKeys({ ceiling, profile, seen: visit.seen });
  if (added.length === 0) return null;

  return (
    <output className="flex flex-wrap items-center gap-2 text-sm">
      <span>{t('profile_new_since_visit')}</span>
      {added.map((key) => (
        <Badge key={key} variant="secondary">
          {getFeatureLabel(key, tFeatures)}
        </Badge>
      ))}
    </output>
  );
}
