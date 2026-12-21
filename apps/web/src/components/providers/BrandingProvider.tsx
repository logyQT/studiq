'use client';

import {
  buildBrandingSnapshot,
  buildRootPaletteCss,
  isBrandScheme,
  type BrandingSnapshot,
} from '@studiq/palette';
import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useEntitlements } from '@/hooks/use-entitlements';
import { useOrgs } from '@/hooks/use-orgs';
import { BrandingContext, type Branding } from '@/hooks/use-branding';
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

  useLayoutEffect(() => {
    const root = document.documentElement;
    const palette = live?.palette ?? null;

    if (palette && live) {
      root.dataset.brandOrg = live.orgId;
    } else {
      delete root.dataset.brandOrg;
    }

    let style = document.getElementById('brand-palette-live');
    if (palette && live) {
      if (!style) {
        style = document.createElement('style');
        style.id = 'brand-palette-live';
        document.head.appendChild(style);
      }
      style.textContent = buildRootPaletteCss(palette, live.orgId);
    } else if (style) {
      style.textContent = '';
    }
  }, [live]);

  // An enforced `system` scheme follows the OS; next-themes cannot force it
  // through `forcedTheme`, so apply the resolved class while it is active.
  useLayoutEffect(() => {
    if (live?.scheme !== 'system') return undefined;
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
  }, [live?.scheme]);

  return null;
}

/**
 * Client surface gate for org branding. Public pages get no branding context
 * and no branding reads. The provider element stays the same across surface
 * changes, so a client navigation never remounts the app tree.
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

  useEffect(() => {
    setSnapshot(surface === 'app' ? initial : null);
  }, [initial, surface]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.routeSurface = surface;
    if (surface !== 'app') {
      delete root.dataset.brandOrg;
      const style = document.getElementById('brand-palette-live');
      if (style) style.textContent = '';
    }
  }, [surface]);

  return (
    <BrandingContext.Provider value={toBranding(surface === 'app' ? snapshot : null)}>
      {surface === 'app' ? <AppBrandingData initial={initial} onSnapshot={setSnapshot} /> : null}
      {children}
    </BrandingContext.Provider>
  );
}
