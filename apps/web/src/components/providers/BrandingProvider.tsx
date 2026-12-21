'use client';

import {
  buildBrandingSnapshot,
  buildRootPaletteCss,
  isBrandScheme,
  type BrandingSnapshot,
} from '@studiq/palette';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useEntitlements } from '@/hooks/use-entitlements';
import { useOrgs } from '@/hooks/use-orgs';
import { BrandingContext, type Branding } from '@/hooks/use-branding';
import { BrandingDraftContext } from '@/hooks/use-branding-draft';
import {
  BRANDING_DRAFT_STORAGE_KEY,
  isBrandingDraftDirty,
  parseStoredBrandingDraft,
  type BrandingDraft,
} from '@/lib/branding-draft';
import { resolveRequestSurface } from '@/lib/surface';

function toBranding(snapshot: BrandingSnapshot | null): Branding {
  if (!snapshot) {
    return {
      orgId: null,
      logoUrl: null,
      primaryColor: null,
      backgroundColor: null,
      accentColor: null,
      scheme: 'user',
      palette: null,
      isEnabled: false,
    };
  }
  return {
    orgId: snapshot.orgId,
    logoUrl: snapshot.logoUrl,
    primaryColor: snapshot.primaryColor,
    backgroundColor: snapshot.backgroundColor,
    accentColor: snapshot.accentColor,
    scheme: snapshot.scheme,
    palette: snapshot.palette,
    isEnabled: true,
  };
}

/**
 * Apply the unsaved client draft over the saved snapshot. An invalid seed set
 * (for example an accent still too close to the primary while the manager is
 * editing) keeps the saved palette and previews only the chosen scheme.
 */
function applyBrandingDraft(
  base: BrandingSnapshot | null,
  draft: BrandingDraft | null,
): BrandingSnapshot | null {
  if (!base || draft?.orgId !== base.orgId) return base;
  const result = buildBrandingSnapshot({
    orgId: base.orgId,
    logoUrl: base.logoUrl,
    seeds: { primary: draft.primary, background: draft.background, accent: draft.accent },
    scheme: draft.scheme,
  });
  return result.ok ? result.snapshot : { ...base, scheme: draft.scheme };
}

/**
 * App-only branding reads. Mounted only while the route is on the app surface,
 * so signed-in visitors on public pages never issue org/entitlement queries for
 * branding. Reports the live snapshot to the outer provider so the child tree
 * (ThemeProvider and pages) keeps a stable identity across surface changes.
 */
function AppBrandingData({
  initial,
  onSnapshot,
}: {
  initial: BrandingSnapshot | null;
  onSnapshot: (snapshot: BrandingSnapshot | null) => void;
}) {
  const { user, isLoading: authLoading } = useAuth();
  const { orgs, activeOrg, activeScope, hasOrgsData } = useOrgs();
  const { data: entitlements } = useEntitlements();

  const live = useMemo<BrandingSnapshot | null>(() => {
    if (authLoading) return initial;
    if (!user) return null;
    if (!hasOrgsData) return initial;

    if (!activeOrg) {
      // First-org auto-selection is about to set the cookie; the server
      // already painted that same first membership.
      if (activeScope === 'unset' && orgs.length > 0) return initial;
      return null;
    }

    if (entitlements?.orgId !== activeOrg.id) {
      return initial?.orgId === activeOrg.id ? initial : null;
    }
    if (!entitlements.entitlements.includes('branding')) return null;

    const result = buildBrandingSnapshot({
      orgId: activeOrg.id,
      logoUrl: activeOrg.logo_url ?? null,
      seeds: {
        primary: activeOrg.brand_color ?? null,
        background: activeOrg.brand_background_color ?? null,
        accent: activeOrg.brand_accent_color ?? null,
      },
      scheme: isBrandScheme(activeOrg.brand_scheme) ? activeOrg.brand_scheme : 'user',
    });
    if (result.ok) return result.snapshot;
    return initial?.orgId === activeOrg.id ? initial : null;
  }, [authLoading, user, initial, hasOrgsData, activeOrg, activeScope, orgs.length, entitlements]);

  useLayoutEffect(() => {
    onSnapshot(live);
  }, [live, onSnapshot]);

  return null;
}

/**
 * Client surface gate and preview-mode controller for org branding. Public
 * pages get no branding context and no branding reads. App pages apply the
 * server snapshot plus any unsaved local draft for the whole app tree, so a
 * manager can walk around the product in preview mode before saving.
 */
export function BrandingProvider({
  initial,
  children,
}: {
  initial: BrandingSnapshot | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const surface = resolveRequestSurface(pathname || '/');
  const [snapshot, setSnapshot] = useState<BrandingSnapshot | null>(() =>
    surface === 'app' ? initial : null,
  );
  const [draft, setDraftState] = useState<BrandingDraft | null>(null);

  const setDraft = useCallback((next: BrandingDraft) => {
    setDraftState(next);
    try {
      window.sessionStorage.setItem(BRANDING_DRAFT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Preview still lives in React state when storage is unavailable.
    }
  }, []);

  const clearDraft = useCallback(() => {
    setDraftState(null);
    try {
      window.sessionStorage.removeItem(BRANDING_DRAFT_STORAGE_KEY);
    } catch {
      // Nothing to clear when storage is unavailable.
    }
  }, []);

  // Restore a tab-local preview draft after hydration (client-only state).
  useEffect(() => {
    try {
      const stored = parseStoredBrandingDraft(
        window.sessionStorage.getItem(BRANDING_DRAFT_STORAGE_KEY),
      );
      if (stored) setDraftState(stored);
    } catch {
      // Storage can be unavailable; no draft to restore.
    }
  }, []);

  useEffect(() => {
    setSnapshot(surface === 'app' ? initial : null);
  }, [initial, surface]);

  // A stale draft from another organization never applies to this session.
  useEffect(() => {
    if (snapshot && draft && draft.orgId !== snapshot.orgId) clearDraft();
  }, [clearDraft, draft, snapshot]);

  // Equal to the saved snapshot: preview mode is over (for example after Save
  // refetches the row, or after editing every field back).
  useEffect(() => {
    if (draft && draft.orgId === snapshot?.orgId && !isBrandingDraftDirty(draft, snapshot)) {
      clearDraft();
    }
  }, [clearDraft, draft, snapshot]);

  const effective = useMemo<BrandingSnapshot | null>(() => {
    if (surface !== 'app') return null;
    return applyBrandingDraft(snapshot, draft);
  }, [draft, snapshot, surface]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.routeSurface = surface;
    if (surface !== 'app') {
      delete root.dataset.brandOrg;
      const style = document.getElementById('brand-palette-live');
      if (style) style.textContent = '';
    }
  }, [surface]);

  useLayoutEffect(() => {
    if (surface !== 'app') return;
    const root = document.documentElement;
    const palette = effective?.palette ?? null;

    if (palette && effective) {
      root.dataset.brandOrg = effective.orgId;
    } else {
      delete root.dataset.brandOrg;
    }

    const existing = document.getElementById('brand-palette-live');
    if (palette && effective) {
      const style = existing ?? document.createElement('style');
      if (!existing) {
        style.id = 'brand-palette-live';
        document.head.appendChild(style);
      }
      style.textContent = buildRootPaletteCss(palette, effective.orgId);
    } else if (existing) {
      existing.textContent = '';
    }
  }, [effective, surface]);

  // An enforced `system` scheme follows the OS; next-themes cannot force it
  // through `forcedTheme`, so apply the resolved class while it is active.
  useLayoutEffect(() => {
    if (surface !== 'app' || effective?.scheme !== 'system') return undefined;
    const root = document.documentElement;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      root.classList.toggle('dark', media.matches);
      root.classList.toggle('light', !media.matches);
      root.style.colorScheme = media.matches ? 'dark' : 'light';
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [effective?.scheme, surface]);

  const dirty = surface === 'app' && isBrandingDraftDirty(draft, snapshot);
  const draftState = useMemo(
    () => ({ draft, dirty, setDraft, clearDraft }),
    [clearDraft, dirty, draft, setDraft],
  );

  return (
    <BrandingDraftContext.Provider value={draftState}>
      <BrandingContext.Provider value={toBranding(effective)}>
        {surface === 'app' ? <AppBrandingData initial={initial} onSnapshot={setSnapshot} /> : null}
        {children}
      </BrandingContext.Provider>
    </BrandingDraftContext.Provider>
  );
}
