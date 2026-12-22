'use client';

import type { PlanInfo } from '@studiq/server/services/subscription-plan.service';
import {
  BRAND_HEX_PATTERN,
  BRAND_SCHEMES,
  DEFAULT_BACKGROUND_HEX,
  generatePalette,
  isBrandScheme,
  resolveEffectiveSeeds,
  type BrandingSeeds,
} from '@studiq/palette';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from '@studiq/ui';
import { Lock } from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { PlanUnionBadge } from '@/components/billing/plan-union-badge';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiMutation, useApiQuery } from '@/hooks/use-api';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useEntitlements } from '@/hooks/use-entitlements';
import { useBrandingDraft } from '@/hooks/use-branding-draft';
import { useOrgs } from '@/hooks/use-orgs';
import { apiPut, apiUploadFile } from '@/lib/api';
import { DEFAULT_BRAND_COLOR } from '@/lib/brand-color';
import { isSameBrandingFields, type BrandingFields } from '@/lib/branding-draft';
import { formatDate } from '@/lib/datetime';
import { ORGANIZATION_PRICING_URL } from '@/lib/pricing-urls';

function errorKeyFor(code: string): string | null {
  if (code === 'ACCENT_TOO_CLOSE_TO_PRIMARY') return 'error_accent_too_close_to_primary';
  if (code === 'ACCENT_TOO_CLOSE_TO_BACKGROUND') return 'error_accent_too_close_to_background';
  if (code === 'INVALID_COLOR') return 'error_invalid_color';
  return null;
}

function displayColor(value: string | null, fallback: string): string {
  return value && BRAND_HEX_PATTERN.test(value) ? value : fallback;
}

interface OrganizationDetail {
  id: string;
  name: string;
  created_at: string;
  logo_url: string | null;
  brand_color: string | null;
  brand_background_color: string | null;
  brand_accent_color: string | null;
  brand_scheme: string;
}

type BrandingDraft = BrandingFields;

/**
 * Locked state shown when the org's plan lacks the `branding` feature.
 * Mirrors the existing ai.chat upgrade affordance: disabled control with a
 * Lock icon, routed to the pricing page.
 */
function BrandingLockedCard({ onUpgrade }: { onUpgrade: () => void }) {
  const t = useTranslations('ManageSettingsPage');
  return (
    <div className="flex flex-col gap-3 rounded-md border border-dashed bg-muted/40 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-2">
        <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div>
          <p className="text-sm font-medium">{t('branding_locked_title')}</p>
          <p className="text-sm text-muted-foreground">{t('branding_locked_desc')}</p>
        </div>
      </div>
      <Button variant="outline" size="sm" onClick={onUpgrade}>
        {t('branding_locked_cta')}
      </Button>
    </div>
  );
}

export default function SettingsPage() {
  const t = useTranslations('ManageSettingsPage');
  const locale = useLocale();
  const router = useRouter();
  const { user } = useAuth();
  // /me/plan resolves the active organization's plan first (personal plan only as fallback).
  const { data: myPlan, isLoading: planLoading } = useApiQuery<PlanInfo>({
    queryKey: ['me', 'plan'],
    url: '/api/v1/me/plan',
    enabled: !!user,
  });
  const { data: plans, isLoading: plansLoading } = useApiQuery<PlanInfo[]>({
    queryKey: ['subscription-plans', 'active'],
    url: '/api/v1/subscription-plans',
  });
  const { activeOrg } = useOrgs();
  const preview = useBrandingDraft();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Branding controls are plan-gated (issue #108). Org name and the
  // subscription badge below stay visible either way — only the logo
  // upload and palette controls are withheld.
  const canBrand = useEntitlement()('branding');
  // Same query as useEntitlement() — while it's in flight `canBrand` is a
  // provisional `false`, so the pending state shares the org-loading
  // skeleton below and entitled orgs never flash the locked card.
  const { isPending: entitlementsPending } = useEntitlements();

  const {
    data: organization,
    isLoading,
    refetch,
  } = useApiQuery<OrganizationDetail>({
    queryKey: ['organization', activeOrg?.id],
    url: `/api/v1/organization/${activeOrg?.id}`,
    enabled: !!activeOrg?.id,
  });

  const storedDraft = useMemo<BrandingDraft>(() => {
    const scheme: unknown = organization?.brand_scheme;
    return {
      primary: organization?.brand_color ?? null,
      background: organization?.brand_background_color ?? null,
      accent: organization?.brand_accent_color ?? null,
      scheme: isBrandScheme(scheme) ? scheme : 'user',
    };
  }, [
    organization?.brand_color,
    organization?.brand_background_color,
    organization?.brand_accent_color,
    organization?.brand_scheme,
  ]);

  const previewDraft = preview.draft?.orgId === organization?.id ? preview.draft : null;
  const draft: BrandingDraft = previewDraft
    ? {
        primary: previewDraft.primary,
        background: previewDraft.background,
        accent: previewDraft.accent,
        scheme: previewDraft.scheme,
      }
    : storedDraft;

  function updateDraft(patch: Partial<BrandingDraft>) {
    if (!organization) return;
    const next = { ...draft, ...patch };
    if (isSameBrandingFields(next, storedDraft)) {
      preview.clearDraft();
      return;
    }
    preview.setDraft({ orgId: organization.id, ...next });
  }

  const seeds = useMemo<BrandingSeeds>(
    () => ({ primary: draft.primary, background: draft.background, accent: draft.accent }),
    [draft.primary, draft.background, draft.accent],
  );
  const paletteResult = useMemo(() => generatePalette(seeds), [seeds]);
  const errors = paletteResult.ok ? [] : paletteResult.errors;
  const effective = resolveEffectiveSeeds(seeds);
  const primaryDisplay = displayColor(draft.primary, DEFAULT_BRAND_COLOR);
  const backgroundDisplay = displayColor(draft.background, DEFAULT_BACKGROUND_HEX);
  const accentDisplay = displayColor(draft.accent, effective.accent);

  const uploadLogo = useApiMutation({
    mutationFn: (file: File) => apiUploadFile(`/api/v1/organization/${activeOrg?.id}/logo`, file),
    invalidateKeys: [['orgs']],
    onSettled: () => {
      void refetch();
    },
  });

  const saveBranding = useApiMutation({
    mutationFn: (value: BrandingDraft) =>
      apiPut(`/api/v1/organization/${activeOrg?.id}`, {
        brandColor: value.primary,
        brandBackgroundColor: value.background,
        brandAccentColor: value.accent,
        brandScheme: value.scheme,
      }),
    invalidateKeys: [['orgs']],
    onSettled: () => {
      void refetch();
    },
  });

  async function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await uploadLogo.mutateAsync(file);
      toast.success(t('logo_updated'));
    } catch {
      toast.error(t('save_failed'));
    }
    e.target.value = '';
  }

  async function handleBrandingSave() {
    if (!paletteResult.ok) return;
    try {
      await saveBranding.mutateAsync(draft);
      toast.success(t('color_updated'));
    } catch {
      toast.error(t('save_failed'));
    }
  }

  const errorMessages = [
    ...new Set(errors.map((error) => errorKeyFor(error.code)).filter((key) => key !== null)),
  ];

  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-bold">{t('title')}</h2>

      <Card>
        <CardHeader>
          <CardTitle>{t('university_profile')}</CardTitle>
          <CardDescription>{t('university_desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading || entitlementsPending ? (
            <div className="space-y-3">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-4 w-32" />
            </div>
          ) : organization ? (
            <div className="space-y-5">
              <div>
                <p className="text-sm font-medium text-muted-foreground">
                  {t('name')} <Badge variant="outline">{t('read_only')}</Badge>
                </p>
                <p className="text-lg font-semibold">{organization.name}</p>
              </div>
              <div>
                <p className="text-sm font-medium text-muted-foreground">{t('created')}</p>
                <p className="text-sm">
                  {organization.created_at ? formatDate(organization.created_at, locale) : '—'}
                </p>
              </div>

              <div>
                <p className="text-sm font-medium text-muted-foreground mb-2">{t('logo_label')}</p>
                {!canBrand ? (
                  <BrandingLockedCard onUpgrade={() => router.push(ORGANIZATION_PRICING_URL)} />
                ) : (
                  <div className="flex items-center gap-3">
                    {organization.logo_url ? (
                      <Image
                        src={organization.logo_url}
                        alt={organization.name}
                        width={48}
                        height={48}
                        className="rounded-md border object-contain"
                        unoptimized
                      />
                    ) : (
                      <div className="h-12 w-12 rounded-md border border-dashed flex items-center justify-center text-xs text-muted-foreground">
                        {t('no_logo')}
                      </div>
                    )}
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/gif,image/webp"
                      className="hidden"
                      onChange={handleLogoChange}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={uploadLogo.isPending}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {uploadLogo.isPending ? t('uploading') : t('upload_logo')}
                    </Button>
                  </div>
                )}
              </div>

              {canBrand && (
                <div className="space-y-4">
                  <div>
                    <Label
                      htmlFor="brand-color"
                      className="text-sm font-medium text-muted-foreground"
                    >
                      {t('brand_color_label')}
                    </Label>
                    <div className="flex items-center gap-2 mt-2">
                      <Input
                        id="brand-color"
                        type="color"
                        value={primaryDisplay}
                        onChange={(e) => updateDraft({ primary: e.target.value })}
                        className="h-9 w-16 p-1"
                      />
                      <span className="text-sm text-muted-foreground">{primaryDisplay}</span>
                    </div>
                    {draft.primary !== null && (
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="mt-1.5 h-auto p-0 text-xs"
                        onClick={() => updateDraft({ primary: null })}
                      >
                        {t('use_default_primary')}
                      </Button>
                    )}
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <Label
                        htmlFor="brand-background-color"
                        className="text-sm font-medium text-muted-foreground"
                      >
                        {t('background_color_label')}
                      </Label>
                      <div className="flex flex-wrap items-center gap-2 mt-2">
                        <Input
                          id="brand-background-color"
                          type="color"
                          value={backgroundDisplay}
                          onChange={(e) => updateDraft({ background: e.target.value })}
                          className="h-9 w-16 p-1"
                        />
                        <span className="text-sm text-muted-foreground">{backgroundDisplay}</span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={draft.background === null}
                          onClick={() => updateDraft({ background: null })}
                        >
                          {t('use_default_background')}
                        </Button>
                      </div>
                    </div>

                    <div>
                      <Label
                        htmlFor="brand-accent-color"
                        className="text-sm font-medium text-muted-foreground"
                      >
                        {t('accent_color_label')}
                      </Label>
                      <div className="flex flex-wrap items-center gap-2 mt-2">
                        <Input
                          id="brand-accent-color"
                          type="color"
                          value={accentDisplay}
                          onChange={(e) => updateDraft({ accent: e.target.value })}
                          className="h-9 w-16 p-1"
                        />
                        <span className="text-sm text-muted-foreground">{accentDisplay}</span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={draft.accent === null}
                          onClick={() => updateDraft({ accent: null })}
                        >
                          {t('derive_accent')}
                        </Button>
                      </div>
                    </div>
                  </div>

                  <div>
                    <Label
                      htmlFor="brand-scheme"
                      className="text-sm font-medium text-muted-foreground"
                    >
                      {t('scheme_label')}
                    </Label>
                    <Select
                      value={draft.scheme}
                      onValueChange={(value) => {
                        if (isBrandScheme(value)) updateDraft({ scheme: value });
                      }}
                    >
                      <SelectTrigger id="brand-scheme" className="mt-2 w-full sm:w-56">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {BRAND_SCHEMES.map((scheme) => (
                          <SelectItem key={scheme} value={scheme}>
                            {t(`scheme_${scheme}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="mt-1 text-xs text-muted-foreground">{t('scheme_help')}</p>
                  </div>

                  {errorMessages.length > 0 && (
                    <div
                      role="alert"
                      className="space-y-1 rounded-md border border-destructive/40 p-3"
                    >
                      {errorMessages.map((key) => (
                        <p key={key} className="text-sm text-destructive">
                          {key ? t(key) : null}
                        </p>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      disabled={saveBranding.isPending || !paletteResult.ok}
                      onClick={handleBrandingSave}
                    >
                      {saveBranding.isPending ? t('saving') : t('save_button')}
                    </Button>
                    {preview.dirty && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={saveBranding.isPending}
                        onClick={preview.clearDraft}
                      >
                        {t('discard_changes')}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground">{t('no_university')}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('subscription')}</CardTitle>
          <CardDescription>{t('subscription_desc')}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-3">
            {planLoading || plansLoading ? (
              <Skeleton className="h-6 w-24" />
            ) : myPlan ? (
              <PlanUnionBadge
                plan={myPlan}
                plans={plans}
                variant="default"
                className="text-sm px-3 py-1"
              />
            ) : null}
            <span className="text-sm text-muted-foreground">{t('managed_by_admins')}</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
